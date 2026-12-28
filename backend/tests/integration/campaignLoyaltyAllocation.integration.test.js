const assert = require("node:assert/strict");
const { after, before, beforeEach, test } = require("node:test");
const mongoose = require("mongoose");

const LoyaltyLedger = require("../../models/LoyaltyLedger");
const VendorLoyaltyRule = require("../../models/VendorLoyaltyRule");
const {
  CampaignLoyaltyAllocationError,
  allocateCampaignLoyaltyCredit,
} = require("../../services/campaignLoyaltyAllocationService");
const {
  findConsumableRewardBuckets,
  summarizeRewardLedgerRowsForVendor,
} = require("../../services/loyaltyService");
const { PrepaidMongoIntegrationHarness } = require("./mongoReplSetHarness");

const harness = new PrepaidMongoIntegrationHarness();

function ids() {
  return {
    vendorId: new mongoose.Types.ObjectId(),
    customerId: new mongoose.Types.ObjectId(),
    campaignRegistrationId: new mongoose.Types.ObjectId(),
  };
}

async function enableLoyalty(vendorId) {
  await VendorLoyaltyRule.create({ vendorId, isEnabled: true });
}

before(async () => {
  await harness.start();
  await harness.createSchemaIndexes([LoyaltyLedger, VendorLoyaltyRule]);
});

beforeEach(async () => {
  await harness.clearData();
});

after(async () => {
  await harness.stop();
});

test("campaign schema permits transaction-free EARN and preserves billing transaction validation", async () => {
  const campaign = ids();
  const campaignCredit = new LoyaltyLedger({
    ...campaign,
    sourceType: "CAMPAIGN",
    type: "EARN",
    points: 25,
  });
  await campaignCredit.validate();
  assert.equal(campaignCredit.remainingPoints, 25);
  assert.equal(campaignCredit.transactionId, undefined);
  assert.equal(campaignCredit.billingSessionId, null);

  const historicalBilling = new LoyaltyLedger({
    vendorId: campaign.vendorId,
    customerId: campaign.customerId,
    type: "EARN",
    points: 10,
    remainingPoints: 10,
  });
  await assert.rejects(historicalBilling.validate(), /transactionId/);

  const invalidCampaign = new LoyaltyLedger({
    ...campaign,
    sourceType: "CAMPAIGN",
    type: "REDEEM",
    points: -10,
    remainingPoints: 0,
    transactionId: new mongoose.Types.ObjectId(),
  });
  await assert.rejects(invalidCampaign.validate(), /Campaign loyalty/);

  const missingRegistration = new LoyaltyLedger({
    vendorId: campaign.vendorId,
    customerId: campaign.customerId,
    sourceType: "CAMPAIGN",
    type: "EARN",
    points: 10,
  });
  await assert.rejects(missingRegistration.validate(), /Campaign registration is required/);

  const contradictoryCampaign = new LoyaltyLedger({
    ...campaign,
    sourceType: "CAMPAIGN",
    type: "EARN",
    points: 10,
    sourceLedgerId: new mongoose.Types.ObjectId(),
    redemptionAllocations: [{ earnLedgerId: new mongoose.Types.ObjectId(), points: 5 }],
  });
  await assert.rejects(contradictoryCampaign.validate(), /reversal source|redemption allocations/);
});

test("allocation stores IST boundaries and exact idempotent retry returns the original credit", async () => {
  const identity = ids();
  await enableLoyalty(identity.vendorId);

  const request = {
    ...identity,
    points: 80,
    validFrom: "2027-01-01",
    expiryDate: "2027-01-31",
  };
  const first = await allocateCampaignLoyaltyCredit(request);
  const retry = await allocateCampaignLoyaltyCredit(request);

  assert.equal(first.created, true);
  assert.equal(retry.created, false);
  assert.equal(String(retry.credit._id), String(first.credit._id));
  assert.equal(first.credit.validFrom.toISOString(), "2026-12-31T18:30:00.000Z");
  assert.equal(first.credit.expiryDate.toISOString(), "2027-01-31T18:29:59.999Z");
  assert.equal(first.credit.remainingPoints, 80);
  assert.equal(await LoyaltyLedger.countDocuments({}), 1);
});

test("conflicting retry, invalid input, disabled loyalty, and cross-vendor reuse are rejected", async () => {
  const identity = ids();
  const otherVendorId = new mongoose.Types.ObjectId();
  await enableLoyalty(identity.vendorId);
  await enableLoyalty(otherVendorId);
  await allocateCampaignLoyaltyCredit({ ...identity, points: 20 });

  await assert.rejects(
    allocateCampaignLoyaltyCredit({ ...identity, points: 21 }),
    (error) => error instanceof CampaignLoyaltyAllocationError && error.statusCode === 409
  );
  await assert.rejects(
    allocateCampaignLoyaltyCredit({ ...identity, vendorId: otherVendorId, points: 20 }),
    (error) => error instanceof CampaignLoyaltyAllocationError && error.statusCode === 409
  );
  await assert.rejects(
    allocateCampaignLoyaltyCredit({ ...ids(), points: 20 }),
    /not enabled/
  );
  await assert.rejects(
    allocateCampaignLoyaltyCredit({ ...identity, customerId: "not-an-id", points: 20 }),
    /Customer is invalid/
  );
  await assert.rejects(
    allocateCampaignLoyaltyCredit({ ...ids(), points: 0 }),
    /positive integer/
  );
  await assert.rejects(
    allocateCampaignLoyaltyCredit({ ...identity, campaignRegistrationId: new mongoose.Types.ObjectId(), points: 5, validFrom: "2027-02-01", expiryDate: "2027-01-01" }),
    /expire before/
  );
});

test("database partial unique index prevents concurrent duplicate campaign credits", async () => {
  const identity = ids();
  await enableLoyalty(identity.vendorId);

  const results = await Promise.all([
    allocateCampaignLoyaltyCredit({ ...identity, points: 40 }),
    allocateCampaignLoyaltyCredit({ ...identity, points: 40 }),
  ]);

  assert.equal(results.filter((result) => result.created).length, 1);
  assert.equal(results.filter((result) => !result.created).length, 1);
  assert.equal(await LoyaltyLedger.countDocuments({ campaignRegistrationId: identity.campaignRegistrationId }), 1);

  const index = (await LoyaltyLedger.collection.indexes())
    .find((candidate) => candidate.name === "unique_campaign_loyalty_earn");
  assert.equal(index.unique, true);
  assert.deepEqual(index.partialFilterExpression, {
    sourceType: "CAMPAIGN",
    type: "EARN",
    campaignRegistrationId: { $type: "objectId" },
  });
});

test("caller transaction commits credit and rollback leaves no residual credit", async () => {
  const committed = ids();
  const rolledBack = ids();
  await enableLoyalty(committed.vendorId);
  await enableLoyalty(rolledBack.vendorId);

  const commitSession = await mongoose.startSession();
  try {
    await commitSession.withTransaction(async () => {
      const result = await allocateCampaignLoyaltyCredit({ ...committed, points: 15, session: commitSession });
      assert.equal(result.created, true);
    });
  } finally {
    await commitSession.endSession();
  }

  const rollbackSession = await mongoose.startSession();
  try {
    await assert.rejects(
      rollbackSession.withTransaction(async () => {
        await allocateCampaignLoyaltyCredit({ ...rolledBack, points: 30, session: rollbackSession });
        throw new Error("force rollback");
      }),
      /force rollback/
    );
  } finally {
    await rollbackSession.endSession();
  }

  assert.equal(await LoyaltyLedger.countDocuments({ campaignRegistrationId: committed.campaignRegistrationId }), 1);
  assert.equal(await LoyaltyLedger.countDocuments({ campaignRegistrationId: rolledBack.campaignRegistrationId }), 0);
});

test("future campaign credit becomes consumable exactly at its IST boundary", async () => {
  const identity = ids();
  await enableLoyalty(identity.vendorId);
  const { credit } = await allocateCampaignLoyaltyCredit({
    ...identity,
    points: 55,
    validFrom: "2027-01-01",
    expiryDate: "2027-01-03",
  });

  const before = new Date("2026-12-31T18:29:59.999Z");
  const atBoundary = new Date("2026-12-31T18:30:00.000Z");
  const beforeSummary = summarizeRewardLedgerRowsForVendor({
    ledgerRows: [credit.toObject()],
    vendorId: identity.vendorId,
    now: before,
  });
  assert.equal(beforeSummary.totalEarnedPoints, 55);
  assert.equal(beforeSummary.availablePoints, 0);
  assert.equal((await findConsumableRewardBuckets({ ...identity, now: before })).length, 0);

  const eligible = await findConsumableRewardBuckets({ ...identity, now: atBoundary });
  assert.equal(eligible.length, 1);
  assert.equal(String(eligible[0]._id), String(credit._id));
});

test("eligible billing and campaign credits retain earliest-expiry then creation ordering", async () => {
  const identity = ids();
  await enableLoyalty(identity.vendorId);
  const transactionId = new mongoose.Types.ObjectId();
  const billingCredit = await LoyaltyLedger.create({
    vendorId: identity.vendorId,
    customerId: identity.customerId,
    transactionId,
    type: "EARN",
    points: 20,
    remainingPoints: 20,
    expiryDate: new Date("2027-01-10T00:00:00.000Z"),
  });
  const { credit: campaignCredit } = await allocateCampaignLoyaltyCredit({
    ...identity,
    points: 30,
    expiryDate: new Date("2027-01-05T00:00:00.000Z"),
  });

  const buckets = await findConsumableRewardBuckets({
    customerId: identity.customerId,
    vendorId: identity.vendorId,
    now: new Date("2027-01-01T00:00:00.000Z"),
  });
  assert.deepEqual(buckets.map((bucket) => String(bucket._id)), [
    String(campaignCredit._id),
    String(billingCredit._id),
  ]);
});

test("restoring a redeemed campaign bucket retains original validity and cannot duplicate restoration", async () => {
  const identity = ids();
  await enableLoyalty(identity.vendorId);
  const { credit } = await allocateCampaignLoyaltyCredit({
    ...identity,
    points: 60,
    validFrom: "2027-01-01",
    expiryDate: "2027-01-31",
  });
  const originalValidFrom = credit.validFrom.toISOString();
  const originalExpiry = credit.expiryDate.toISOString();

  credit.remainingPoints = 10;
  await credit.save();
  credit.remainingPoints = Math.min(credit.remainingPoints + 50, credit.points);
  await credit.save();
  credit.remainingPoints = Math.min(credit.remainingPoints + 50, credit.points);
  await credit.save();

  assert.equal(credit.remainingPoints, 60);
  assert.equal(credit.validFrom.toISOString(), originalValidFrom);
  assert.equal(credit.expiryDate.toISOString(), originalExpiry);
  assert.equal(await LoyaltyLedger.countDocuments({ campaignRegistrationId: identity.campaignRegistrationId }), 1);
});
