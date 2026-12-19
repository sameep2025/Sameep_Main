const assert = require("node:assert/strict");
const test = require("node:test");
const mongoose = require("mongoose");
const { MongoMemoryServer } = require("mongodb-memory-server");

const BillingPayment = require("../models/BillingPayment");
const BillingSession = require("../models/BillingSession");
const CustomerMembership = require("../models/CustomerMembership");
const Transaction = require("../models/Transaction");
const {
  getPaymentCollections,
  getTotalOutstanding,
} = require("../services/paymentCollectionReportingService");

let mongoServer;

test.before(async () => {
  mongoServer = await MongoMemoryServer.create();
  await mongoose.connect(mongoServer.getUri());
});

test.after(async () => {
  await mongoose.disconnect();
  if (mongoServer) await mongoServer.stop();
});

test.beforeEach(async () => {
  await Promise.all([
    BillingPayment.collection.deleteMany({}),
    BillingSession.collection.deleteMany({}),
    CustomerMembership.collection.deleteMany({}),
    Transaction.collection.deleteMany({}),
  ]);
});

test("collection reporting uses ledger timestamps, preserves legacy fallback, and reconciles methods", async () => {
  const vendorId = new mongoose.Types.ObjectId();
  const otherVendorId = new mongoose.Types.ObjectId();
  const trackedBillId = new mongoose.Types.ObjectId();
  const unpaidBillId = new mongoose.Types.ObjectId();
  const legacyBillId = new mongoose.Types.ObjectId();
  const cancelledBillId = new mongoose.Types.ObjectId();
  const prepaidBillId = new mongoose.Types.ObjectId();
  const customerId = new mongoose.Types.ObjectId();
  const planId = new mongoose.Types.ObjectId();

  await BillingSession.collection.insertMany([
    {
      _id: trackedBillId,
      vendorId,
      status: "COMPLETED",
      paymentTrackingVersion: 1,
      payablePaise: 50000,
      receivedPaise: 30000,
      outstandingPaise: 20000,
      paymentStatus: "PARTIALLY_PAID",
      totalAmount: 500,
      createdAt: new Date("2026-12-01T05:00:00.000Z"),
    },
    {
      _id: unpaidBillId,
      vendorId,
      status: "COMPLETED",
      paymentTrackingVersion: 1,
      payablePaise: 10000,
      receivedPaise: 0,
      outstandingPaise: 10000,
      paymentStatus: "UNPAID",
      totalAmount: 100,
      createdAt: new Date("2026-12-01T06:00:00.000Z"),
    },
    {
      _id: legacyBillId,
      vendorId,
      status: "COMPLETED",
      paymentMode: "CASH",
      totalAmount: 100,
      createdAt: new Date("2026-12-01T07:00:00.000Z"),
    },
    {
      _id: cancelledBillId,
      vendorId,
      status: "CANCELLED",
      paymentTrackingVersion: 1,
      payablePaise: 7000,
      receivedPaise: 7000,
      outstandingPaise: 0,
      paymentStatus: "CANCELLED",
      totalAmount: 70,
      createdAt: new Date("2026-12-01T08:00:00.000Z"),
    },
    {
      _id: prepaidBillId,
      vendorId,
      status: "COMPLETED",
      paymentTrackingVersion: 1,
      payablePaise: 8000,
      receivedPaise: 8000,
      outstandingPaise: 0,
      paymentStatus: "PAID",
      prepaidSettlementSnapshot: { walletType: "PREPAID_VALUE" },
      totalAmount: 80,
      createdAt: new Date("2026-12-01T09:00:00.000Z"),
    },
    {
      _id: new mongoose.Types.ObjectId(),
      vendorId: otherVendorId,
      status: "COMPLETED",
      paymentTrackingVersion: 1,
      payablePaise: 99900,
      receivedPaise: 0,
      outstandingPaise: 99900,
      paymentStatus: "UNPAID",
      totalAmount: 999,
      createdAt: new Date("2026-12-01T10:00:00.000Z"),
    },
  ]);

  await Transaction.collection.insertOne({
    _id: new mongoose.Types.ObjectId(),
    billingSessionId: legacyBillId,
    vendorId,
    finalPaidAmount: 90,
    paymentMode: "CASH",
    createdAt: new Date("2026-12-01T07:00:00.000Z"),
  });

  const actor = {
    actorType: "OWNER",
    actorId: String(vendorId),
    actorName: "Owner",
    designation: "",
    authMethod: "OTP",
  };
  const payment = (billingSessionId, amountPaise, collectedAt, paymentBreakdown) => ({
    _id: new mongoose.Types.ObjectId(),
    vendorId,
    billingSessionId,
    amountPaise,
    paymentMode: Object.values(paymentBreakdown).filter(Boolean).length > 1 ? "SPLIT" : "ONLINE",
    paymentBreakdown,
    collectedAt: new Date(collectedAt),
    collectedBy: actor,
    idempotencyKey: new mongoose.Types.ObjectId().toString(),
    operationHash: "test",
    createdAt: new Date(collectedAt),
    updatedAt: new Date(collectedAt),
  });
  await BillingPayment.collection.insertMany([
    payment(trackedBillId, 20000, "2026-12-01T18:29:59.999Z", {
      cashAmountPaise: 0,
      onlineAmountPaise: 20000,
      cardAmountPaise: 0,
    }),
    payment(trackedBillId, 10000, "2026-12-02T04:00:00.000Z", {
      cashAmountPaise: 5000,
      onlineAmountPaise: 0,
      cardAmountPaise: 5000,
    }),
    payment(cancelledBillId, 7000, "2026-12-01T10:00:00.000Z", {
      cashAmountPaise: 7000,
      onlineAmountPaise: 0,
      cardAmountPaise: 0,
    }),
    payment(prepaidBillId, 8000, "2026-12-01T11:00:00.000Z", {
      cashAmountPaise: 8000,
      onlineAmountPaise: 0,
      cardAmountPaise: 0,
    }),
  ]);

  const membership = (amount, method, createdAt, renewedFromMembershipId = null) => ({
    _id: new mongoose.Types.ObjectId(),
    vendorId,
    customerId,
    customerMobileSnapshot: "9876543210",
    membershipPlanId: planId,
    renewedFromMembershipId,
    membershipType: "DISCOUNT",
    payment: { amount, method, reference: "" },
    createdAt: new Date(createdAt),
    updatedAt: new Date(createdAt),
  });
  const firstMembershipId = new mongoose.Types.ObjectId();
  await CustomerMembership.collection.insertMany([
    { ...membership(200, "UPI", "2026-12-01T12:00:00.000Z"), _id: firstMembershipId },
    membership(300, "CASH", "2026-12-02T12:00:00.000Z", firstMembershipId),
  ]);

  const range = await getPaymentCollections({
    vendorId,
    from: new Date("2026-11-30T18:30:00.000Z"),
    to: new Date("2026-12-02T18:30:00.000Z"),
  });
  assert.equal(range.paymentCollectionsPaise, 89000);
  assert.equal(range.paymentCollections, 890);
  assert.equal(range.billCollections, 390);
  assert.equal(range.membershipCollections, 500);
  assert.equal(range.onlineCollected, 400);
  assert.equal(range.cashCollected, 440);
  assert.equal(range.cardCollected, 50);
  assert.equal(
    range.onlineCollected + range.cashCollected + range.cardCollected + range.notRecordedCollected,
    range.paymentCollections
  );

  const daily = await getPaymentCollections({
    vendorId,
    from: new Date("2026-11-30T18:30:00.000Z"),
    to: new Date("2026-12-02T18:30:00.000Z"),
    period: "day",
  });
  assert.equal(daily.get("2026-12-01").paymentCollections, 490);
  assert.equal(daily.get("2026-12-02").paymentCollections, 400);

  const outstanding = await getTotalOutstanding({ vendorId });
  assert.deepEqual(outstanding, { totalOutstandingPaise: 30000, totalOutstanding: 300 });
});
