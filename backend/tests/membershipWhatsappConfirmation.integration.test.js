const assert = require("node:assert/strict");
const { after, before, test } = require("node:test");
const mongoose = require("mongoose");
const { MongoMemoryReplSet } = require("mongodb-memory-server");

const CustomerMembership = require("../models/CustomerMembership");
const VendorWallet = require("../models/VendorWallet");
const VendorWalletLedger = require("../models/VendorWalletLedger");
const {
  buildMembershipConfirmationOperationId,
  claimMembershipConfirmation,
} = require("../services/membershipWhatsappConfirmationService");
const {
  deductWhatsAppForMembershipConfirmation,
} = require("../services/vendorWalletService");

let mongoServer;

before(async () => {
  mongoServer = await MongoMemoryReplSet.create({
    replSet: { count: 1, storageEngine: "wiredTiger" },
  });
  await mongoose.connect(mongoServer.getUri(), {
    dbName: "membership-whatsapp-confirmation-tests",
    autoIndex: false,
  });
  await CustomerMembership.syncIndexes();
  await VendorWalletLedger.syncIndexes();
  await VendorWallet.createCollection();
});

after(async () => {
  if (mongoose.connection.readyState !== 0) {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  }
  if (mongoServer) await mongoServer.stop();
});

async function createMembership() {
  const planId = new mongoose.Types.ObjectId();
  return CustomerMembership.create({
    vendorId: new mongoose.Types.ObjectId(),
    customerId: new mongoose.Types.ObjectId(),
    customerMobileSnapshot: "919876543210",
    membershipPlanId: planId,
    membershipType: "DISCOUNT",
    planSnapshot: {
      planId,
      name: "Premium Membership",
      duration: "ANNUAL",
      sellingPrice: 5000,
      discountPercentage: 20,
    },
    sellingPriceAtPurchase: 5000,
    activatedAt: new Date("2026-12-27T04:30:00.000Z"),
    expiresAt: new Date("2027-12-27T04:30:00.000Z"),
    status: "ACTIVE",
    payment: { method: "UPI", amount: 5000, reference: "test-payment" },
  });
}

function prepared(membership) {
  return {
    ready: true,
    operationId: buildMembershipConfirmationOperationId(membership._id),
    membership: membership.toObject(),
    provider: "ynot_meta",
    senderPhoneNumberId: "test-sender-phone-id",
  };
}

test("historical membership persists without notification state", async () => {
  const membership = await createMembership();
  const stored = await CustomerMembership.findById(membership._id).lean();
  assert.equal(stored.whatsappConfirmation, undefined);
});

test("real Mongoose atomic claim persists once under concurrency", async () => {
  const membership = await createMembership();
  const notification = prepared(membership);
  const now = new Date("2026-12-27T10:00:00.000Z");

  const claims = await Promise.all([
    claimMembershipConfirmation(notification, { now }),
    claimMembershipConfirmation(notification, { now }),
  ]);
  assert.equal(claims.filter(Boolean).length, 1);

  const stored = await CustomerMembership.findById(membership._id).lean();
  assert.equal(stored.whatsappConfirmation.operationId, notification.operationId);
  assert.equal(stored.whatsappConfirmation.status, "CLAIMED");
  assert.equal(stored.whatsappConfirmation.senderType, "ynot_meta");
  assert.equal(stored.whatsappConfirmation.senderPhoneNumberId, "test-sender-phone-id");
  assert.equal(stored.whatsappConfirmation.walletDeductionStatus, "PENDING");
  assert.equal(stored.whatsappConfirmation.claimedAt.toISOString(), now.toISOString());
});

test("renewal records cannot be claimed", async () => {
  const source = await createMembership();
  const renewal = await createMembership();
  await CustomerMembership.updateOne(
    { _id: renewal._id },
    { $set: { renewedFromMembershipId: source._id, renewalRecordedAt: new Date() } }
  );
  const refreshed = await CustomerMembership.findById(renewal._id);
  const claimed = await claimMembershipConfirmation(prepared(refreshed));
  assert.equal(claimed, null);
  assert.equal((await CustomerMembership.findById(renewal._id).lean()).whatsappConfirmation, undefined);
});

async function acceptMembershipConfirmation(membership) {
  const notification = prepared(membership);
  await claimMembershipConfirmation(notification);
  await CustomerMembership.updateOne(
    { _id: membership._id, "whatsappConfirmation.status": "CLAIMED" },
    {
      $set: {
        "whatsappConfirmation.status": "ACCEPTED",
        "whatsappConfirmation.metaMessageId": `wamid.${membership._id}`,
        "whatsappConfirmation.acceptedAt": new Date(),
      },
    }
  );
  return notification;
}

test("concurrent wallet deductions charge once and write MEMBERSHIP_MESSAGE once", async () => {
  const membership = await createMembership();
  const notification = await acceptMembershipConfirmation(membership);
  await VendorWallet.create({ vendorId: membership.vendorId, whatsappBalance: 2 });

  const results = await Promise.all([
    deductWhatsAppForMembershipConfirmation({
      vendorId: membership.vendorId,
      membershipId: membership._id,
      operationId: notification.operationId,
    }),
    deductWhatsAppForMembershipConfirmation({
      vendorId: membership.vendorId,
      membershipId: membership._id,
      operationId: notification.operationId,
    }),
  ]);

  assert.equal(await VendorWalletLedger.countDocuments({
    vendorId: membership.vendorId,
    type: "MEMBERSHIP_MESSAGE",
    reference: notification.operationId,
  }), 1);
  assert.equal((await VendorWallet.findOne({ vendorId: membership.vendorId }).lean()).whatsappBalance, 1);
  const stored = await CustomerMembership.findById(membership._id).lean();
  assert.equal(stored.whatsappConfirmation.walletDeductionStatus, "DEDUCTED");
  assert.equal(stored.whatsappConfirmation.walletReference, notification.operationId);
  assert.ok(stored.whatsappConfirmation.walletDeductedAt);
  assert.equal(results.filter((result) => result.alreadyDeducted).length, 1);
});

test("membership status persistence failure rolls wallet and ledger changes back atomically", async () => {
  const membership = await createMembership();
  const notification = await acceptMembershipConfirmation(membership);
  await VendorWallet.create({ vendorId: membership.vendorId, whatsappBalance: 2 });

  const failingMembership = {
    whatsappConfirmation: {
      operationId: notification.operationId,
      status: "ACCEPTED",
      walletDeductedAt: null,
    },
    async save() { throw new Error("notification persistence failed"); },
  };
  await assert.rejects(
    deductWhatsAppForMembershipConfirmation({
      vendorId: membership.vendorId,
      membershipId: membership._id,
      operationId: notification.operationId,
      dependencies: {
        CustomerMembershipModel: {
          findOne: () => ({ session: async () => failingMembership }),
        },
      },
    }),
    /notification persistence failed/
  );

  assert.equal((await VendorWallet.findOne({ vendorId: membership.vendorId }).lean()).whatsappBalance, 2);
  assert.equal(await VendorWalletLedger.countDocuments({
    vendorId: membership.vendorId,
    reference: notification.operationId,
  }), 0);
});
