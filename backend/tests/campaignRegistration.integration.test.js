const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { after, before, beforeEach, test } = require("node:test");
const mongoose = require("mongoose");
const { MongoMemoryReplSet } = require("mongodb-memory-server");

const BillingSession = require("../models/BillingSession");
const CampaignOtpAttempt = require("../models/CampaignOtpAttempt");
const Customer = require("../models/Customer");
const CustomerAcquisitionCampaign = require("../models/CustomerAcquisitionCampaign");
const CustomerAcquisitionCampaignRegistration = require("../models/CustomerAcquisitionCampaignRegistration");
const CustomerMembership = require("../models/CustomerMembership");
const DummyVendor = require("../models/DummyVendor");
const LoyaltyLedger = require("../models/LoyaltyLedger");
const Plan = require("../models/Plan");
const Transaction = require("../models/Transaction");
const VendorCustomerProfile = require("../models/VendorCustomerProfile");
const VendorLoyaltyRule = require("../models/VendorLoyaltyRule");
const VendorSubscription = require("../models/VendorSubscription");
const { createCampaign } = require("../services/customerAcquisitionCampaignService");
const {
  campaignRegistrationDataDigest,
  normalizeCampaignRegistrationData,
} = require("../services/campaignRegistrationBindingService");
const {
  CampaignRegistrationError,
  finalizeCampaignRegistration,
} = require("../services/campaignRegistrationService");
const { loadVendorCustomerDirectory } = require("../services/vendorCustomerDirectoryService");

const NOW = new Date("2027-01-15T06:30:00.000Z");
const actor = {
  actorType: "OWNER",
  actorId: "campaign-owner",
  actorName: "Owner",
  designation: "",
  authMethod: "OTP",
};
let replSet;
let sequence = 0;

async function createVendor({ loyalty = false, trial = false } = {}) {
  sequence += 1;
  const vendor = await DummyVendor.create({
    customerId: new mongoose.Types.ObjectId(),
    categoryId: new mongoose.Types.ObjectId(),
    phone: `90001${String(sequence).padStart(5, "0")}`,
    businessName: `Registration Vendor ${sequence}`,
    contactName: "Owner",
    subdomain: `registration-vendor-${sequence}`,
    status: "Active",
  });
  const plan = await Plan.create({
    name: `${trial ? "Trial" : "Standard"} ${sequence}`,
    price: trial ? 0 : 1000,
    active: true,
  });
  await VendorSubscription.create({
    vendorId: vendor._id,
    planId: plan._id,
    active: true,
    expiryDate: new Date("2099-01-01T00:00:00.000Z"),
  });
  if (loyalty) await VendorLoyaltyRule.create({ vendorId: vendor._id, isEnabled: true });
  return { vendor, plan };
}

async function createTestCampaign(vendorId, overrides = {}) {
  const rewardType = overrides.rewardType || "PERCENTAGE_DISCOUNT";
  return createCampaign({
    vendorId,
    actor,
    input: {
      name: overrides.name || "Welcome Campaign",
      description: "Registration integration test",
      registrationStartDate: overrides.registrationStartDate || "2027-01-01",
      registrationEndDate: overrides.registrationEndDate || "2027-01-31",
      rewardType,
      loyaltyPoints: rewardType === "LOYALTY_REWARD" ? (overrides.loyaltyPoints || 100) : null,
      discountPercent: rewardType === "PERCENTAGE_DISCOUNT" ? (overrides.discountPercent || 10) : null,
      rewardValidFromDate: overrides.rewardValidFromDate || "2027-02-01",
      rewardValidUntilDate: overrides.rewardValidUntilDate || "2027-03-31",
      whatsappConfirmationEnabled: false,
    },
  });
}

async function request(campaign, overrides = {}) {
  const registrationData = {
    customerName: overrides.customerName || "Asha Customer",
    mobile: overrides.mobile || "9876543210",
    birthdayMonthDay: overrides.birthdayMonthDay ?? "02/29",
    anniversaryMonthDay: overrides.anniversaryMonthDay ?? "12/15",
    consent: {
      accepted: true,
      version: "campaign-consent-v1",
      consentedAt: new Date("2027-01-15T06:26:00.000Z"),
      evidence: {
        consentTextHash: "a".repeat(64),
        ipHash: "b".repeat(64),
        userAgent: "Campaign test browser",
      },
    },
  };
  const normalized = normalizeCampaignRegistrationData(registrationData);
  const attemptId = crypto.randomBytes(24).toString("base64url");
  await CampaignOtpAttempt.create({
    attemptId,
    vendorId: campaign.vendorId,
    campaignId: campaign._id,
    campaignPublicId: campaign.publicId,
    campaignConfigurationVersion: overrides.verification?.configurationVersion || campaign.configurationVersion,
    normalizedMobile: normalized.normalizedMobile,
    registrationDataDigest: campaignRegistrationDataDigest(normalized),
    activeBindingKey: crypto.randomBytes(32).toString("hex"),
    status: overrides.verification?.status || "VERIFIED",
    expiresAt: overrides.verification?.expiresAt || new Date("2027-01-15T06:35:00.000Z"),
    purgeAt: new Date("2027-02-15T06:30:00.000Z"),
    resendAvailableAt: NOW,
    verifiedAt: (overrides.verification?.status || "VERIFIED") === "VERIFIED"
      ? (overrides.verification?.verifiedAt || new Date("2027-01-15T06:25:00.000Z"))
      : null,
  });
  return { attemptId, registrationData };
}

async function finalize(registrationRequest, dependencies = {}) {
  return finalizeCampaignRegistration(await registrationRequest, { now: NOW, ...dependencies });
}

before(async () => {
  replSet = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: "wiredTiger" } });
  await mongoose.connect(replSet.getUri(), { dbName: "campaign-registration-tests", autoIndex: false });
  for (const Model of [
    CampaignOtpAttempt,
    Customer,
    CustomerAcquisitionCampaign,
    CustomerAcquisitionCampaignRegistration,
    CustomerMembership,
    DummyVendor,
    LoyaltyLedger,
    Plan,
    Transaction,
    VendorCustomerProfile,
    VendorLoyaltyRule,
    VendorSubscription,
  ]) {
    await Model.createCollection();
    await Model.createIndexes();
  }
});

beforeEach(async () => {
  const collections = await mongoose.connection.db.collections();
  await Promise.all(collections.map((collection) => collection.deleteMany({})));
});

after(async () => {
  if (mongoose.connection.readyState) {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  }
  if (replSet) await replSet.stop();
});

test("new discount registration creates central identity and campaign association without loyalty", async () => {
  const { vendor } = await createVendor();
  const campaign = await createTestCampaign(vendor._id);
  const result = await finalize(request(campaign));

  assert.equal(result.outcome, "NEWLY_REGISTERED");
  assert.equal(result.rewardType, "PERCENTAGE_DISCOUNT");
  assert.equal(result.discountPercent, 10);
  assert.equal(result.loyaltyPoints, null);
  assert.equal(await Customer.countDocuments({ fullNumber: "919876543210" }), 1);
  const customer = await Customer.findOne({ fullNumber: "919876543210" });
  const profile = await VendorCustomerProfile.findOne({ vendorId: vendor._id, customerId: customer._id });
  assert.equal(profile.associationSource, "CAMPAIGN");
  assert.equal(profile.displayName, "Asha Customer");
  assert.equal(await LoyaltyLedger.countDocuments({}), 0);
  assert.equal((await CustomerAcquisitionCampaign.findById(campaign._id)).successfulRegistrationCount, 1);
  const directory = await loadVendorCustomerDirectory({ vendorId: vendor._id, search: "Asha", limit: 20, offset: 0 });
  assert.equal(directory.items.length, 1);
  assert.equal(directory.items[0].customerId, String(customer._id));
  assert.equal(directory.items[0].name, "Asha Customer");
  assert.equal(await BillingSession.countDocuments({}), 0);
  assert.equal(await Transaction.countDocuments({}), 0);
  assert.equal(await CustomerMembership.countDocuments({}), 0);
});

test("central customer and vendor profile unique indexes are enforced in isolated MongoDB", async () => {
  const { vendor } = await createVendor();
  const customer = await Customer.create({
    countryCode: "91",
    phone: "9876543210",
    fullNumber: "919876543210",
  });
  await assert.rejects(
    Customer.create({ countryCode: "91", phone: "9876543210", fullNumber: "919876543210" }),
    (error) => error.code === 11000
  );
  await VendorCustomerProfile.create({ vendorId: vendor._id, customerId: customer._id });
  await assert.rejects(
    VendorCustomerProfile.create({ vendorId: vendor._id, customerId: customer._id }),
    (error) => error.code === 11000
  );

  const customerIndex = (await Customer.collection.indexes())
    .find((index) => index.key?.fullNumber === 1 && index.unique === true);
  const profileIndex = (await VendorCustomerProfile.collection.indexes())
    .find((index) => index.key?.vendorId === 1 && index.key?.customerId === 1 && index.unique === true);
  assert.ok(customerIndex);
  assert.ok(profileIndex);
});

test("existing global customer becomes a new business customer without overwriting global identity", async () => {
  const { vendor } = await createVendor();
  const campaign = await createTestCampaign(vendor._id);
  const customer = await Customer.create({
    countryCode: "91",
    phone: "9876543210",
    fullNumber: "919876543210",
    displayName: "Global Existing Name",
  });
  const result = await finalize(request(campaign, { customerName: "Submitted Name" }));
  const registration = await CustomerAcquisitionCampaignRegistration.findById(result.registrationId);
  const profile = await VendorCustomerProfile.findOne({ vendorId: vendor._id, customerId: customer._id });

  assert.equal(registration.customerClassification, "NEW_BUSINESS_CUSTOMER");
  assert.equal((await Customer.findById(customer._id)).displayName, "Global Existing Name");
  assert.equal(profile.displayName, "Submitted Name");
});

test("existing business customer preserves populated profile data and enriches only missing fields", async () => {
  const { vendor } = await createVendor();
  const campaign = await createTestCampaign(vendor._id);
  const customer = await Customer.create({ countryCode: "91", phone: "9876543210", fullNumber: "919876543210" });
  await VendorCustomerProfile.create({
    vendorId: vendor._id,
    customerId: customer._id,
    displayName: "Preserved Name",
    birthdayMonthDay: "01/01",
    associationSource: "BILLING",
  });
  const result = await finalize(request(campaign, {
    customerName: "Ignored Name",
    birthdayMonthDay: "02/29",
    anniversaryMonthDay: "12/15",
  }));
  const registration = await CustomerAcquisitionCampaignRegistration.findById(result.registrationId);
  const profile = await VendorCustomerProfile.findOne({ vendorId: vendor._id, customerId: customer._id });

  assert.equal(registration.customerClassification, "EXISTING_BUSINESS_CUSTOMER");
  assert.equal(profile.displayName, "Preserved Name");
  assert.equal(profile.birthdayMonthDay, "01/01");
  assert.equal(profile.anniversaryMonthDay, "12/15");
  assert.equal(profile.associationSource, "BILLING");
});

test("loyalty registration allocates one future-valid credit and stores both references atomically", async () => {
  const { vendor } = await createVendor({ loyalty: true });
  const campaign = await createTestCampaign(vendor._id, { rewardType: "LOYALTY_REWARD", loyaltyPoints: 125 });
  const result = await finalize(request(campaign));
  const registration = await CustomerAcquisitionCampaignRegistration.findById(result.registrationId);
  const credit = await LoyaltyLedger.findById(registration.loyaltyLedgerId);

  assert.equal(result.loyaltyPoints, 125);
  assert.equal(result.equivalentMonetaryRewardValue, 125);
  assert.equal(credit.points, 125);
  assert.equal(credit.sourceType, "CAMPAIGN");
  assert.equal(String(credit.campaignRegistrationId), result.registrationId);
  assert.equal(credit.validFrom.toISOString(), "2027-01-31T18:30:00.000Z");
  assert.equal(credit.expiryDate.toISOString(), "2027-03-31T18:29:59.999Z");
  assert.equal(await BillingSession.countDocuments({}), 0);
  assert.equal(await Transaction.countDocuments({}), 0);
  assert.equal(await CustomerMembership.countDocuments({}), 0);
});

test("active trial registration is eligible without changing campaign behavior", async () => {
  const { vendor } = await createVendor({ trial: true });
  const campaign = await createTestCampaign(vendor._id);
  const result = await finalize(request(campaign));
  assert.equal(result.outcome, "NEWLY_REGISTERED");
  assert.equal(await CustomerAcquisitionCampaignRegistration.countDocuments({ campaignId: campaign._id }), 1);
});

test("verified retries return the immutable original snapshot without duplicate reward or count", async () => {
  const { vendor } = await createVendor({ loyalty: true });
  const campaign = await createTestCampaign(vendor._id, { rewardType: "LOYALTY_REWARD", loyaltyPoints: 80 });
  const first = await finalize(request(campaign));
  await CustomerAcquisitionCampaign.updateOne({ _id: campaign._id }, { $set: { name: "Renamed Campaign" } });
  const second = await finalize(request(campaign));

  assert.equal(second.outcome, "ALREADY_REGISTERED");
  assert.equal(second.registrationId, first.registrationId);
  assert.equal(second.campaignName, "Welcome Campaign");
  assert.equal(second.loyaltyPoints, 80);
  assert.equal(await CustomerAcquisitionCampaignRegistration.countDocuments({}), 1);
  assert.equal(await LoyaltyLedger.countDocuments({}), 1);
  assert.equal((await CustomerAcquisitionCampaign.findById(campaign._id)).successfulRegistrationCount, 1);
});

test("the same consumed attempt recovers a lost response without duplicate effects", async () => {
  const { vendor } = await createVendor({ loyalty: true });
  const campaign = await createTestCampaign(vendor._id, { rewardType: "LOYALTY_REWARD", loyaltyPoints: 90 });
  const registrationRequest = await request(campaign);
  const first = await finalize(registrationRequest);
  const replay = await finalize(registrationRequest);

  assert.equal(first.outcome, "NEWLY_REGISTERED");
  assert.equal(replay.outcome, "ALREADY_REGISTERED");
  assert.equal(replay.registrationId, first.registrationId);
  assert.equal(await CustomerAcquisitionCampaignRegistration.countDocuments({}), 1);
  assert.equal(await LoyaltyLedger.countDocuments({}), 1);
  assert.equal((await CustomerAcquisitionCampaign.findById(campaign._id)).successfulRegistrationCount, 1);
  const consumed = await CampaignOtpAttempt.findOne({ attemptId: registrationRequest.attemptId });
  assert.equal(consumed.status, "CONSUMED");
  assert.equal(String(consumed.registrationId), first.registrationId);
});

test("concurrent consumption of one verified attempt commits once and recovers once", async () => {
  const { vendor } = await createVendor({ loyalty: true });
  const campaign = await createTestCampaign(vendor._id, { rewardType: "LOYALTY_REWARD" });
  const registrationRequest = await request(campaign);
  const outcomes = await Promise.all([
    finalize(registrationRequest),
    finalize(registrationRequest),
  ]);

  assert.equal(outcomes.filter((row) => row.outcome === "NEWLY_REGISTERED").length, 1);
  assert.equal(outcomes.filter((row) => row.outcome === "ALREADY_REGISTERED").length, 1);
  assert.equal(new Set(outcomes.map((row) => row.registrationId)).size, 1);
  assert.equal(await CustomerAcquisitionCampaignRegistration.countDocuments({}), 1);
  assert.equal(await LoyaltyLedger.countDocuments({}), 1);
  assert.equal((await CustomerAcquisitionCampaign.findById(campaign._id)).successfulRegistrationCount, 1);
});

test("concurrent same-campaign registrations commit once and return one idempotent replay", async () => {
  const { vendor } = await createVendor({ loyalty: true });
  const campaign = await createTestCampaign(vendor._id, { rewardType: "LOYALTY_REWARD" });
  const outcomes = await Promise.all([
    finalize(request(campaign)),
    finalize(request(campaign)),
  ]);

  assert.equal(outcomes.filter((row) => row.outcome === "NEWLY_REGISTERED").length, 1);
  assert.equal(outcomes.filter((row) => row.outcome === "ALREADY_REGISTERED").length, 1);
  assert.equal(new Set(outcomes.map((row) => row.registrationId)).size, 1);
  assert.equal(await Customer.countDocuments({}), 1);
  assert.equal(await VendorCustomerProfile.countDocuments({}), 1);
  assert.equal(await LoyaltyLedger.countDocuments({}), 1);
  assert.equal((await CustomerAcquisitionCampaign.findById(campaign._id)).successfulRegistrationCount, 1);
});

test("concurrent different campaigns safely reuse one central customer and business profile", async () => {
  const { vendor } = await createVendor();
  const firstCampaign = await createTestCampaign(vendor._id, { name: "First Campaign" });
  const secondCampaign = await createTestCampaign(vendor._id, { name: "Second Campaign" });
  const outcomes = await Promise.all([
    finalize(request(firstCampaign)),
    finalize(request(secondCampaign)),
  ]);

  assert.equal(outcomes.every((row) => row.outcome === "NEWLY_REGISTERED"), true);
  assert.equal(await Customer.countDocuments({}), 1);
  assert.equal(await VendorCustomerProfile.countDocuments({}), 1);
  assert.equal(await CustomerAcquisitionCampaignRegistration.countDocuments({}), 2);
});

test("the same global customer remains isolated through separate vendor profiles", async () => {
  const first = await createVendor();
  const second = await createVendor();
  const firstCampaign = await createTestCampaign(first.vendor._id, { name: "First Vendor" });
  const secondCampaign = await createTestCampaign(second.vendor._id, { name: "Second Vendor" });
  await finalize(request(firstCampaign, { customerName: "First Vendor Name", mobile: "+91 98765 43210" }));
  await finalize(request(secondCampaign, { customerName: "Second Vendor Name", mobile: "919876543210" }));

  const customer = await Customer.findOne({ fullNumber: "919876543210" });
  const profiles = await VendorCustomerProfile.find({ customerId: customer._id }).sort({ displayName: 1 }).lean();
  assert.equal(await Customer.countDocuments({ fullNumber: "919876543210" }), 1);
  assert.equal(profiles.length, 2);
  assert.deepEqual(profiles.map((profile) => profile.displayName), ["First Vendor Name", "Second Vendor Name"]);
});

test("discount registration remains independent of enabled loyalty and all financial models", async () => {
  const { vendor } = await createVendor({ loyalty: true });
  const campaign = await createTestCampaign(vendor._id, { rewardType: "PERCENTAGE_DISCOUNT", discountPercent: 17.5 });
  const result = await finalize(request(campaign));
  const registration = await CustomerAcquisitionCampaignRegistration.findById(result.registrationId).lean();

  assert.equal(result.discountPercent, 17.5);
  assert.equal(registration.campaignSnapshot.discountPercent, 17.5);
  assert.equal(registration.loyaltyLedgerId, null);
  assert.equal(await LoyaltyLedger.countDocuments({}), 0);
  assert.equal(await BillingSession.countDocuments({}), 0);
  assert.equal(await Transaction.countDocuments({}), 0);
  assert.equal(await CustomerMembership.countDocuments({}), 0);
});

test("lifecycle, subscription, configuration and loyalty failures leave no registration writes", async () => {
  const scenarios = [
    { campaign: { registrationStartDate: "2027-02-01", registrationEndDate: "2027-02-28" }, code: "campaign_registration_closed" },
    { campaign: { registrationStartDate: "2026-12-01", registrationEndDate: "2026-12-31" }, code: "campaign_registration_closed" },
  ];
  for (const scenario of scenarios) {
    const { vendor } = await createVendor();
    const campaign = await createTestCampaign(vendor._id, scenario.campaign);
    await assert.rejects(
      finalize(request(campaign)),
      (error) => error instanceof CampaignRegistrationError && error.code === scenario.code
    );
  }

  const { vendor } = await createVendor();
  const paused = await createTestCampaign(vendor._id);
  paused.isPaused = true;
  await paused.save();
  await assert.rejects(finalize(request(paused)), /paused/);

  const stale = await createTestCampaign(vendor._id, { name: "Stale Campaign" });
  await assert.rejects(
    finalize(request(stale, { verification: { configurationVersion: 99 } })),
    /configuration changed/
  );
  await VendorSubscription.updateOne({ vendorId: vendor._id }, { $set: { active: false } });
  const inactive = await createTestCampaign(vendor._id, { name: "Inactive Subscription" });
  await assert.rejects(finalize(request(inactive)), /active subscription/);

  const loyaltyVendor = await createVendor({ loyalty: true });
  const loyaltyCampaign = await createTestCampaign(loyaltyVendor.vendor._id, {
    name: "Disabled Loyalty",
    rewardType: "LOYALTY_REWARD",
  });
  await VendorLoyaltyRule.updateOne(
    { vendorId: loyaltyVendor.vendor._id },
    { $set: { isEnabled: false } }
  );
  await assert.rejects(finalize(request(loyaltyCampaign)), /not enabled/);

  assert.equal(await Customer.countDocuments({}), 0);
  assert.equal(await VendorCustomerProfile.countDocuments({}), 0);
  assert.equal(await CustomerAcquisitionCampaignRegistration.countDocuments({}), 0);
  assert.equal(await LoyaltyLedger.countDocuments({}), 0);
});

test("loyalty allocation failure rolls back OTP consumption, customer, profile, registration and count", async () => {
  const { vendor } = await createVendor({ loyalty: true });
  const campaign = await createTestCampaign(vendor._id, { rewardType: "LOYALTY_REWARD" });
  const registrationRequest = await request(campaign);
  await assert.rejects(
    finalize(registrationRequest, {
      allocateCampaignLoyaltyCredit: async () => {
        throw new Error("simulated loyalty persistence failure");
      },
    }),
    /simulated loyalty/
  );

  assert.equal((await CampaignOtpAttempt.findOne({ attemptId: registrationRequest.attemptId })).status, "VERIFIED");
  assert.equal(await Customer.countDocuments({}), 0);
  assert.equal(await VendorCustomerProfile.countDocuments({}), 0);
  assert.equal(await CustomerAcquisitionCampaignRegistration.countDocuments({}), 0);
  assert.equal((await CustomerAcquisitionCampaign.findById(campaign._id)).successfulRegistrationCount, 0);

  const retried = await finalize(registrationRequest);
  assert.equal(retried.outcome, "NEWLY_REGISTERED");
  assert.equal((await CampaignOtpAttempt.findOne({ attemptId: registrationRequest.attemptId })).status, "CONSUMED");
});

test("customer, profile, registration and count failures each roll back the complete transaction", async () => {
  const stages = [
    {
      label: "customer",
      Model: Customer,
      method: "create",
      replacement: async () => { throw new Error("customer creation failed"); },
    },
    {
      label: "profile",
      Model: VendorCustomerProfile,
      method: "create",
      replacement: async () => { throw new Error("profile creation failed"); },
    },
    {
      label: "registration",
      Model: CustomerAcquisitionCampaignRegistration,
      method: "create",
      replacement: async () => { throw new Error("registration insertion failed"); },
    },
    {
      label: "count",
      Model: CustomerAcquisitionCampaign,
      method: "updateOne",
      replacement: async () => { throw new Error("registration count failed"); },
    },
  ];

  for (const [index, stage] of stages.entries()) {
    const { vendor } = await createVendor();
    const campaign = await createTestCampaign(vendor._id, { name: `${stage.label} failure` });
    const registrationRequest = await request(campaign, {
      mobile: `98765432${String(index).padStart(2, "0")}`,
    });
    const original = stage.Model[stage.method];
    stage.Model[stage.method] = stage.replacement;
    try {
      await assert.rejects(
        finalize(registrationRequest),
        new RegExp(`${stage.label} .*failed`)
      );
    } finally {
      stage.Model[stage.method] = original;
    }
    assert.equal(await Customer.countDocuments({}), 0);
    assert.equal(await VendorCustomerProfile.countDocuments({}), 0);
    assert.equal(await CustomerAcquisitionCampaignRegistration.countDocuments({}), 0);
    assert.equal((await CampaignOtpAttempt.findOne({ attemptId: registrationRequest.attemptId })).status, "VERIFIED");
    assert.equal((await CustomerAcquisitionCampaign.findById(campaign._id)).successfulRegistrationCount, 0);
  }
});

test("failed enrichment rolls back and preserves an existing customer profile", async () => {
  const { vendor } = await createVendor();
  const campaign = await createTestCampaign(vendor._id);
  const customer = await Customer.create({
    countryCode: "91",
    phone: "9876543210",
    fullNumber: "919876543210",
    displayName: "Global Name",
  });
  const profile = await VendorCustomerProfile.create({
    vendorId: vendor._id,
    customerId: customer._id,
    displayName: "Existing Name",
    birthdayMonthDay: "",
    anniversaryMonthDay: "",
    associationSource: "BILLING",
  });
  const originalSave = VendorCustomerProfile.prototype.save;
  VendorCustomerProfile.prototype.save = async function failProfileSave() {
    throw new Error("profile update failed");
  };
  try {
    await assert.rejects(finalize(request(campaign)), /profile update failed/);
  } finally {
    VendorCustomerProfile.prototype.save = originalSave;
  }

  const unchangedCustomer = await Customer.findById(customer._id).lean();
  const unchangedProfile = await VendorCustomerProfile.findById(profile._id).lean();
  assert.equal(unchangedCustomer.displayName, "Global Name");
  assert.equal(unchangedProfile.displayName, "Existing Name");
  assert.equal(unchangedProfile.birthdayMonthDay, "");
  assert.equal(unchangedProfile.anniversaryMonthDay, "");
  assert.equal(unchangedProfile.associationSource, "BILLING");
  assert.equal(await CustomerAcquisitionCampaignRegistration.countDocuments({}), 0);
});

test("invalid occasion and consent inputs are rejected before any persistence", async () => {
  const { vendor } = await createVendor();
  const campaign = await createTestCampaign(vendor._id);
  await assert.rejects(finalize(request(campaign, { birthdayMonthDay: "02/30" })), /Birthday/);
  const invalidConsent = await request(campaign, { mobile: "9876543211" });
  invalidConsent.registrationData.consent.evidence.consentTextHash = "";
  await assert.rejects(finalize(invalidConsent), /Consent text hash/);
  assert.equal(await Customer.countDocuments({}), 0);
  assert.equal(await VendorCustomerProfile.countDocuments({}), 0);
  assert.equal(await CustomerAcquisitionCampaignRegistration.countDocuments({}), 0);
});

test("only a persisted verified attempt can authorize registration", async () => {
  const { vendor } = await createVendor();
  const campaign = await createTestCampaign(vendor._id);
  const missing = await request(campaign);
  await CampaignOtpAttempt.deleteOne({ attemptId: missing.attemptId });
  await assert.rejects(
    finalize(missing),
    (error) => error.code === "campaign_verification_required"
  );

  const pending = await request(campaign, { mobile: "9876543211", verification: { status: "PENDING" } });
  await assert.rejects(
    finalize(pending),
    (error) => error.code === "campaign_verification_required"
  );

  const expired = await request(campaign, {
    mobile: "9876543212",
    verification: { expiresAt: new Date("2027-01-15T06:29:00.000Z") },
  });
  await assert.rejects(
    finalize(expired),
    (error) => error.code === "campaign_verification_expired"
  );
});

test("attempt binding rejects changed registration data and forbidden caller evidence", async () => {
  const { vendor } = await createVendor();
  const campaign = await createTestCampaign(vendor._id);
  const changed = await request(campaign);
  changed.registrationData.customerName = "Different Customer";
  await assert.rejects(
    finalize(changed),
    (error) => error.code === "campaign_verification_binding_changed"
  );

  const forged = await request(campaign, { mobile: "9876543211" });
  forged.verified = true;
  await assert.rejects(
    finalize(forged),
    (error) => error.code === "campaign_registration_fields_forbidden"
  );
  assert.equal(await CustomerAcquisitionCampaignRegistration.countDocuments({}), 0);
});

test("persisted purpose, vendor and campaign bindings are authoritative", async () => {
  const first = await createVendor();
  const second = await createVendor();
  const campaign = await createTestCampaign(first.vendor._id);
  const secondCampaign = await createTestCampaign(second.vendor._id);

  const wrongPurpose = await request(campaign);
  await CampaignOtpAttempt.collection.updateOne(
    { attemptId: wrongPurpose.attemptId },
    { $set: { purpose: "FORGED_PURPOSE" } }
  );
  await assert.rejects(finalize(wrongPurpose), /Verified OTP attempt is required/);

  const wrongVendor = await request(campaign, { mobile: "9876543211" });
  await CampaignOtpAttempt.collection.updateOne(
    { attemptId: wrongVendor.attemptId },
    { $set: { vendorId: second.vendor._id } }
  );
  await assert.rejects(finalize(wrongVendor), /Campaign not found/);

  const wrongCampaign = await request(campaign, { mobile: "9876543212" });
  await CampaignOtpAttempt.collection.updateOne(
    { attemptId: wrongCampaign.attemptId },
    { $set: { campaignId: secondCampaign._id } }
  );
  await assert.rejects(finalize(wrongCampaign), /Campaign not found/);
  assert.equal(await CustomerAcquisitionCampaignRegistration.countDocuments({}), 0);
});

test("stale campaign configuration, pause and deletion reject without consuming attempts", async () => {
  const { vendor } = await createVendor();
  const staleCampaign = await createTestCampaign(vendor._id, { name: "Stale Configuration" });
  const staleRequest = await request(staleCampaign);
  await CustomerAcquisitionCampaign.updateOne(
    { _id: staleCampaign._id },
    { $set: { discountPercent: 20 }, $inc: { configurationVersion: 1 } }
  );
  await assert.rejects(finalize(staleRequest), /configuration changed/);

  const pausedCampaign = await createTestCampaign(vendor._id, { name: "Paused Campaign" });
  const pausedRequest = await request(pausedCampaign, { mobile: "9876543211" });
  await CustomerAcquisitionCampaign.updateOne({ _id: pausedCampaign._id }, { $set: { isPaused: true } });
  await assert.rejects(finalize(pausedRequest), /paused/);

  const deletedCampaign = await createTestCampaign(vendor._id, { name: "Deleted Campaign" });
  const deletedRequest = await request(deletedCampaign, { mobile: "9876543212" });
  await CustomerAcquisitionCampaign.deleteOne({ _id: deletedCampaign._id });
  await assert.rejects(finalize(deletedRequest), /not found/);

  const attempts = await CampaignOtpAttempt.find({
    attemptId: { $in: [staleRequest.attemptId, pausedRequest.attemptId, deletedRequest.attemptId] },
  }).lean();
  assert.equal(attempts.every((attempt) => attempt.status === "VERIFIED"), true);
  assert.equal(await Customer.countDocuments({}), 0);
  assert.equal(await VendorCustomerProfile.countDocuments({}), 0);
  assert.equal(await CustomerAcquisitionCampaignRegistration.countDocuments({}), 0);
});
