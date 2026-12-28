const assert = require("node:assert/strict");
const { after, before, beforeEach, test } = require("node:test");
const express = require("express");
const mongoose = require("mongoose");
const request = require("supertest");
const { MongoMemoryReplSet } = require("mongodb-memory-server");

const AuthenticationThrottle = require("../models/AuthenticationThrottle");
const BillingSession = require("../models/BillingSession");
const CampaignOtpAttempt = require("../models/CampaignOtpAttempt");
const Customer = require("../models/Customer");
const CustomerAcquisitionCampaign = require("../models/CustomerAcquisitionCampaign");
const CustomerAcquisitionCampaignRegistration = require("../models/CustomerAcquisitionCampaignRegistration");
const CustomerMembership = require("../models/CustomerMembership");
const DummyVendor = require("../models/DummyVendor");
const LoyaltyLedger = require("../models/LoyaltyLedger");
const Plan = require("../models/Plan");
const Session = require("../models/Session");
const Transaction = require("../models/Transaction");
const VendorCustomerProfile = require("../models/VendorCustomerProfile");
const VendorLoyaltyRule = require("../models/VendorLoyaltyRule");
const VendorSubscription = require("../models/VendorSubscription");
const publicCampaignRoutes = require("../routes/publicCampaignRoutes");
const { generateCampaignQrPng } = require("../services/campaignQrService");
const { createCampaign } = require("../services/customerAcquisitionCampaignService");
const { buildCampaignPublicUrl } = require("../utils/campaignPublicUrl");

const NOW = new Date("2027-01-15T06:30:00.000Z");
const URL_ENV = { VENDOR_PREVIEW_ROOT_URL: "https://sameep.app" };
const actor = {
  actorType: "OWNER",
  actorId: "public-campaign-owner",
  actorName: "Owner",
  designation: "",
  authMethod: "OTP",
};
let app;
let replSet;
let sequence = 0;
let walletDebits = 0;

function campaignInput(overrides = {}) {
  return {
    name: "Welcome Campaign",
    description: "Register for a welcome reward",
    registrationStartDate: "2027-01-01",
    registrationEndDate: "2027-01-31",
    rewardType: "PERCENTAGE_DISCOUNT",
    loyaltyPoints: null,
    discountPercent: 10,
    rewardValidFromDate: "2027-02-01",
    rewardValidUntilDate: "2027-03-31",
    whatsappConfirmationEnabled: false,
    ...overrides,
  };
}

async function createVendor({ subscription = "ACTIVE", loyalty = false } = {}) {
  sequence += 1;
  const vendor = await DummyVendor.create({
    customerId: new mongoose.Types.ObjectId(),
    categoryId: new mongoose.Types.ObjectId(),
    phone: `90003${String(sequence).padStart(5, "0")}`,
    businessName: `Public Campaign Vendor ${sequence}`,
    contactName: "Owner",
    subdomain: `public-campaign-${sequence}`,
    logoUrl: `https://cdn.example.test/logo-${sequence}.png`,
    status: "Active",
  });
  const plan = await Plan.create({ name: `Public Campaign Plan ${sequence}`, price: 1000, active: true });
  await VendorSubscription.create({
    vendorId: vendor._id,
    planId: plan._id,
    active: subscription !== "INACTIVE",
    expiryDate: subscription === "EXPIRED"
      ? new Date("2020-01-01T00:00:00.000Z")
      : new Date("2099-01-01T00:00:00.000Z"),
  });
  if (loyalty) await VendorLoyaltyRule.create({ vendorId: vendor._id, isEnabled: true });
  return vendor;
}

async function createTestCampaign(vendor, overrides = {}) {
  return createCampaign({ vendorId: vendor._id, input: campaignInput(overrides), actor });
}

function origin(vendor) {
  return `https://${vendor.subdomain}.sameep.app`;
}

function registrationData(overrides = {}) {
  return {
    customerName: overrides.customerName || "Asha Customer",
    mobile: overrides.mobile || "9876543210",
    birthdayMonthDay: overrides.birthdayMonthDay ?? "02/29",
    anniversaryMonthDay: overrides.anniversaryMonthDay ?? "12/15",
    consent: {
      accepted: overrides.accepted !== false,
      consentedAt: overrides.consentedAt || "2027-01-15T06:25:00.000Z",
    },
    whatsappConfirmationConsent: overrides.whatsappConfirmationConsent === true,
  };
}

function requestOtp(campaign, vendor, data = registrationData()) {
  return request(app)
    .post(`/api/public/campaigns/${campaign.publicId}/otp/request`)
    .set("Origin", origin(vendor))
    .send(data);
}

async function verifiedRegistration(campaign, vendor, data = registrationData()) {
  const requested = await requestOtp(campaign, vendor, data).expect(201);
  return request(app)
    .post(`/api/public/campaigns/${campaign.publicId}/otp/verify-register`)
    .set("Origin", origin(vendor))
    .send({
      attemptId: requested.body.data.attempt.attemptId,
      otp: "123456",
      registrationData: data,
    })
    .expect(200);
}

function resetDependencies() {
  walletDebits = 0;
  app.locals.campaignNow = NOW;
  app.locals.campaignPublicUrlEnv = URL_ENV;
  app.locals.campaignOtpDependencies = {
    now: NOW,
    hasAvailableOTPBalance: async () => true,
    sendCampaignOtp: async () => ({ status: "ACCEPTED", reference: "public-send" }),
    verifyCampaignOtp: async () => ({ status: "VERIFIED", reference: "public-verify" }),
    deductOTP: async () => { walletDebits += 1; },
  };
  app.locals.campaignRegistrationDependencies = { now: NOW };
}

before(async () => {
  replSet = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: "wiredTiger" } });
  await mongoose.connect(replSet.getUri(), { dbName: "public-campaign-tests", autoIndex: false });
  for (const Model of [
    AuthenticationThrottle,
    BillingSession,
    CampaignOtpAttempt,
    Customer,
    CustomerAcquisitionCampaign,
    CustomerAcquisitionCampaignRegistration,
    CustomerMembership,
    DummyVendor,
    LoyaltyLedger,
    Plan,
    Session,
    Transaction,
    VendorCustomerProfile,
    VendorLoyaltyRule,
    VendorSubscription,
  ]) {
    await Model.createCollection();
    await Model.createIndexes();
  }
  app = express();
  app.use("/api/public/campaigns", express.json({ limit: "32kb", strict: true }), publicCampaignRoutes);
  app.use((error, _req, res, _next) => res.status(error.statusCode || error.status || 500).json({
    success: false,
    code: error.type === "entity.too.large" ? "request_too_large" : "invalid_json",
  }));
  resetDependencies();
});

beforeEach(async () => {
  const collections = await mongoose.connection.db.collections();
  await Promise.all(collections.map((collection) => collection.deleteMany({})));
  resetDependencies();
});

after(async () => {
  if (mongoose.connection.readyState) {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  }
  if (replSet) await replSet.stop();
});

test("canonical URL construction covers TEST, PRE-PROD and PROD without Host input", async () => {
  const cases = [
    ["https://sameep.app", "https://salon-name.sameep.app/campaign/cmp_aaaaaaaaaaaaaaaaaaaaaaaa"],
    ["https://ynot-dev.co.in", "https://salon-name.ynot-dev.co.in/campaign/cmp_aaaaaaaaaaaaaaaaaaaaaaaa"],
    ["https://ynot.co.in", "https://salon-name.ynot.co.in/campaign/cmp_aaaaaaaaaaaaaaaaaaaaaaaa"],
  ];
  for (const [root, expected] of cases) {
    assert.equal(buildCampaignPublicUrl({
      subdomain: "salon-name",
      publicId: "cmp_aaaaaaaaaaaaaaaaaaaaaaaa",
      env: { VENDOR_PREVIEW_ROOT_URL: root },
    }), expected);
  }

  let encodedValue = "";
  let encodedOptions = null;
  const generated = await generateCampaignQrPng({
    campaign: { publicId: "cmp_aaaaaaaaaaaaaaaaaaaaaaaa" },
    vendor: { subdomain: "salon-name" },
    env: { VENDOR_PREVIEW_ROOT_URL: "https://sameep.app" },
    toBuffer: async (value, options) => {
      encodedValue = value;
      encodedOptions = options;
      return Buffer.from("png-test");
    },
  });
  assert.equal(encodedValue, cases[0][1]);
  assert.equal(generated.publicUrl, cases[0][1]);
  assert.equal(encodedOptions.errorCorrectionLevel, "H");
  assert.equal(encodedOptions.margin, 4);
  assert.equal(encodedOptions.width, 1200);
});

test("public details expose only safe branding, lifecycle, reward and consent data", async () => {
  const vendor = await createVendor();
  const campaign = await createTestCampaign(vendor, { whatsappConfirmationEnabled: true });
  const response = await request(app)
    .get(`/api/public/campaigns/${campaign.publicId}`)
    .set("Origin", origin(vendor))
    .set("Host", "attacker.example")
    .expect(200);
  const exposed = response.body.data.campaign;

  assert.equal(exposed.publicId, campaign.publicId);
  assert.equal(exposed.business.name, vendor.businessName);
  assert.equal(exposed.business.logoUrl, vendor.logoUrl);
  assert.equal(exposed.registrationAvailable, true);
  assert.equal(exposed.reward.type, "PERCENTAGE_DISCOUNT");
  assert.equal(exposed.reward.discountPercent, 10);
  assert.equal(exposed.reward.loyaltyPoints, null);
  assert.equal(exposed.consent.required, true);
  assert.equal(exposed.whatsappConfirmationAvailable, true);
  assert.equal(response.headers["cache-control"], "no-store, max-age=0");
  const serialized = JSON.stringify(exposed);
  for (const privateField of ["vendorId", "_id", "successfulRegistrationCount", "configurationVersion", "createdBy", "updatedBy"]) {
    assert.equal(serialized.includes(privateField), false);
  }
  assert.equal(serialized.includes("attacker.example"), false);
});

test("public details derive loyalty display and safe unavailable states", async () => {
  const loyaltyVendor = await createVendor({ loyalty: true });
  const loyalty = await createTestCampaign(loyaltyVendor, {
    rewardType: "LOYALTY_REWARD",
    loyaltyPoints: 125,
    discountPercent: null,
  });
  let response = await request(app)
    .get(`/api/public/campaigns/${loyalty.publicId}`)
    .set("Origin", origin(loyaltyVendor))
    .expect(200);
  assert.equal(response.body.data.campaign.reward.loyaltyPoints, 125);
  assert.equal(response.body.data.campaign.reward.equivalentMonetaryValue, 125);

  await VendorLoyaltyRule.updateOne({ vendorId: loyaltyVendor._id }, { $set: { isEnabled: false } });
  response = await request(app)
    .get(`/api/public/campaigns/${loyalty.publicId}`)
    .set("Origin", origin(loyaltyVendor))
    .expect(200);
  assert.equal(response.body.data.campaign.registrationAvailable, false);
  assert.equal(response.body.data.campaign.availability, "UNAVAILABLE");
  assert.equal(JSON.stringify(response.body).includes("loyalty_disabled"), false);

  const discountVendor = await createVendor();
  const discount = await createTestCampaign(discountVendor);
  response = await request(app)
    .get(`/api/public/campaigns/${discount.publicId}`)
    .set("Origin", origin(discountVendor))
    .expect(200);
  assert.equal(response.body.data.campaign.registrationAvailable, true);
});

test("scheduled, paused, expired and subscription-ineligible campaigns remain safely viewable", async () => {
  const scheduledVendor = await createVendor();
  const scheduled = await createTestCampaign(scheduledVendor, {
    registrationStartDate: "2027-02-01",
    registrationEndDate: "2027-02-28",
  });
  const pausedVendor = await createVendor();
  const paused = await createTestCampaign(pausedVendor);
  await CustomerAcquisitionCampaign.updateOne({ _id: paused._id }, { $set: { isPaused: true } });
  const expiredVendor = await createVendor();
  const expired = await createTestCampaign(expiredVendor, {
    registrationStartDate: "2026-12-01",
    registrationEndDate: "2026-12-31",
  });
  const inactiveVendor = await createVendor({ subscription: "INACTIVE" });
  const inactive = await createTestCampaign(inactiveVendor);

  for (const [vendor, campaign, status] of [
    [scheduledVendor, scheduled, "SCHEDULED"],
    [pausedVendor, paused, "PAUSED"],
    [expiredVendor, expired, "EXPIRED"],
    [inactiveVendor, inactive, "ACTIVE"],
  ]) {
    const response = await request(app)
      .get(`/api/public/campaigns/${campaign.publicId}`)
      .set("Origin", origin(vendor))
      .expect(200);
    assert.equal(response.body.data.campaign.status, status);
    assert.equal(response.body.data.campaign.registrationAvailable, false);
  }
});

test("public campaign lookup enforces identifier and exact business origin isolation", async () => {
  const firstVendor = await createVendor();
  const secondVendor = await createVendor();
  const campaign = await createTestCampaign(firstVendor);
  await request(app)
    .get(`/api/public/campaigns/${campaign.publicId}`)
    .set("Origin", origin(secondVendor))
    .expect(404);
  await request(app)
    .get("/api/public/campaigns/not-a-public-id")
    .set("Origin", origin(firstVendor))
    .expect(404);
  await request(app).get(`/api/public/campaigns/${campaign.publicId}`).expect(403);
});

test("OTP request accepts only bounded approved data and creates no customer or reward", async () => {
  const vendor = await createVendor();
  const campaign = await createTestCampaign(vendor);
  const response = await requestOtp(campaign, vendor).expect(201);
  assert.match(response.body.data.attempt.attemptId, /^[A-Za-z0-9_-]{24,64}$/);
  assert.equal(response.body.data.attempt.providerReference, undefined);
  assert.equal(await CampaignOtpAttempt.countDocuments({ campaignId: campaign._id }), 1);
  assert.equal(await Customer.countDocuments({}), 0);
  assert.equal(await VendorCustomerProfile.countDocuments({}), 0);
  assert.equal(await CustomerAcquisitionCampaignRegistration.countDocuments({}), 0);
  assert.equal(await LoyaltyLedger.countDocuments({}), 0);

  await requestOtp(campaign, vendor, registrationData({ mobile: "123" })).expect(400);
  await requestOtp(campaign, vendor, registrationData({ birthdayMonthDay: "02/30" })).expect(400);
  await requestOtp(campaign, vendor, registrationData({ accepted: false })).expect(400);
  await requestOtp(campaign, vendor, { ...registrationData({ mobile: "9876543211" }), vendorId: vendor._id }).expect(400);
  await requestOtp(campaign, vendor, { ...registrationData({ mobile: "9876543212" }), loyaltyPoints: 999 }).expect(400);
});

test("public request body is limited and unavailable campaigns never invoke OTP delivery", async () => {
  const vendor = await createVendor();
  const campaign = await createTestCampaign(vendor);
  await request(app)
    .post(`/api/public/campaigns/${campaign.publicId}/otp/request`)
    .set("Origin", origin(vendor))
    .send({ ...registrationData(), customerName: "A".repeat(40_000) })
    .expect(413);

  await CustomerAcquisitionCampaign.updateOne({ _id: campaign._id }, { $set: { isPaused: true } });
  let sends = 0;
  app.locals.campaignOtpDependencies.sendCampaignOtp = async () => {
    sends += 1;
    return { status: "ACCEPTED" };
  };
  await requestOtp(campaign, vendor).expect(409);
  assert.equal(sends, 0);
});

test("resend endpoint preserves cooldown, binding and provider limits", async () => {
  const vendor = await createVendor();
  const campaign = await createTestCampaign(vendor);
  const data = registrationData();
  const requested = await requestOtp(campaign, vendor, data).expect(201);
  const attemptId = requested.body.data.attempt.attemptId;
  await request(app)
    .post(`/api/public/campaigns/${campaign.publicId}/otp/resend`)
    .set("Origin", origin(vendor))
    .send({ attemptId, registrationData: data })
    .expect(429);
  await request(app)
    .post(`/api/public/campaigns/${campaign.publicId}/otp/resend`)
    .set("Origin", origin(vendor))
    .send({ attemptId, registrationData: registrationData({ customerName: "Changed" }) })
    .expect(409);
});

test("verify-register creates one discount registration without sessions or financial records", async () => {
  const vendor = await createVendor();
  const campaign = await createTestCampaign(vendor);
  const response = await verifiedRegistration(campaign, vendor);
  const result = response.body.data.registration;
  assert.equal(result.outcome, "NEWLY_REGISTERED");
  assert.equal(result.businessName, vendor.businessName);
  assert.equal(result.reward.type, "PERCENTAGE_DISCOUNT");
  assert.equal(result.reward.discountPercent, 10);
  assert.equal(result.registrationId, undefined);
  assert.equal(walletDebits, 1);
  assert.equal(await CustomerAcquisitionCampaignRegistration.countDocuments({}), 1);
  assert.equal(await Session.countDocuments({}), 0);
  assert.equal(await BillingSession.countDocuments({}), 0);
  assert.equal(await Transaction.countDocuments({}), 0);
  assert.equal(await CustomerMembership.countDocuments({}), 0);
});

test("loyalty registration preserves existing customer data and allocates once", async () => {
  const vendor = await createVendor({ loyalty: true });
  const campaign = await createTestCampaign(vendor, {
    rewardType: "LOYALTY_REWARD",
    loyaltyPoints: 75,
    discountPercent: null,
  });
  const customer = await Customer.create({
    countryCode: "91",
    phone: "9876543210",
    fullNumber: "919876543210",
    displayName: "Existing Global Name",
  });
  const response = await verifiedRegistration(campaign, vendor, registrationData({
    customerName: "Vendor Campaign Name",
  }));
  assert.equal(response.body.data.registration.reward.loyaltyPoints, 75);
  assert.equal((await Customer.findById(customer._id)).displayName, "Existing Global Name");
  assert.equal((await VendorCustomerProfile.findOne({ vendorId: vendor._id })).displayName, "Vendor Campaign Name");
  assert.equal(await LoyaltyLedger.countDocuments({ sourceType: "CAMPAIGN" }), 1);
});

test("incorrect OTP, changed details and cross-campaign attempts cannot register", async () => {
  const firstVendor = await createVendor();
  const secondVendor = await createVendor();
  const first = await createTestCampaign(firstVendor);
  const second = await createTestCampaign(secondVendor);
  const data = registrationData();
  const requested = await requestOtp(first, firstVendor, data).expect(201);
  const attemptId = requested.body.data.attempt.attemptId;

  app.locals.campaignOtpDependencies.verifyCampaignOtp = async () => ({ status: "REJECTED" });
  await request(app)
    .post(`/api/public/campaigns/${first.publicId}/otp/verify-register`)
    .set("Origin", origin(firstVendor))
    .send({ attemptId, otp: "000000", registrationData: data })
    .expect(400);
  app.locals.campaignOtpDependencies.verifyCampaignOtp = async () => ({ status: "VERIFIED" });
  await request(app)
    .post(`/api/public/campaigns/${first.publicId}/otp/verify-register`)
    .set("Origin", origin(firstVendor))
    .send({ attemptId, otp: "123456", registrationData: registrationData({ customerName: "Changed" }) })
    .expect(409);
  await request(app)
    .post(`/api/public/campaigns/${second.publicId}/otp/verify-register`)
    .set("Origin", origin(secondVendor))
    .send({ attemptId, otp: "123456", registrationData: data })
    .expect(409);
  assert.equal(await CustomerAcquisitionCampaignRegistration.countDocuments({}), 0);
});

test("verified duplicate and lost-response retries return the original immutable snapshot", async () => {
  const vendor = await createVendor({ loyalty: true });
  const campaign = await createTestCampaign(vendor, {
    rewardType: "LOYALTY_REWARD",
    loyaltyPoints: 80,
    discountPercent: null,
  });
  const data = registrationData();
  const requested = await requestOtp(campaign, vendor, data).expect(201);
  const payload = { attemptId: requested.body.data.attempt.attemptId, otp: "123456", registrationData: data };
  const first = await request(app)
    .post(`/api/public/campaigns/${campaign.publicId}/otp/verify-register`)
    .set("Origin", origin(vendor))
    .send(payload)
    .expect(200);
  await CustomerAcquisitionCampaign.updateOne({ _id: campaign._id }, { $set: { name: "Renamed" } });
  const replay = await request(app)
    .post(`/api/public/campaigns/${campaign.publicId}/otp/verify-register`)
    .set("Origin", origin(vendor))
    .send(payload)
    .expect(200);

  assert.equal(first.body.data.registration.outcome, "NEWLY_REGISTERED");
  assert.equal(replay.body.data.registration.outcome, "ALREADY_REGISTERED");
  assert.equal(replay.body.data.registration.campaignName, "Welcome Campaign");
  assert.equal(replay.body.data.registration.reward.loyaltyPoints, 80);
  assert.equal(await CustomerAcquisitionCampaignRegistration.countDocuments({}), 1);
  assert.equal(await LoyaltyLedger.countDocuments({}), 1);
  assert.equal(walletDebits, 1);
});

test("concurrent public verification commits one registration and one reward", async () => {
  const vendor = await createVendor({ loyalty: true });
  const campaign = await createTestCampaign(vendor, {
    rewardType: "LOYALTY_REWARD",
    loyaltyPoints: 60,
    discountPercent: null,
  });
  const data = registrationData();
  const requested = await requestOtp(campaign, vendor, data).expect(201);
  const payload = { attemptId: requested.body.data.attempt.attemptId, otp: "123456", registrationData: data };
  const responses = await Promise.all([
    request(app).post(`/api/public/campaigns/${campaign.publicId}/otp/verify-register`).set("Origin", origin(vendor)).send(payload),
    request(app).post(`/api/public/campaigns/${campaign.publicId}/otp/verify-register`).set("Origin", origin(vendor)).send(payload),
  ]);
  assert.equal(responses.filter((response) => response.status === 200).length, 1);
  assert.equal(responses.filter((response) => response.status === 409).length, 1);
  assert.equal(await CustomerAcquisitionCampaignRegistration.countDocuments({}), 1);
  assert.equal(await LoyaltyLedger.countDocuments({}), 1);
});

test("distributed rate-limit responses are no-store and disclose no provider or customer state", async () => {
  const vendor = await createVendor();
  const campaign = await createTestCampaign(vendor);
  app.locals.campaignOtpDependencies.consumeCounter = async () => {
    const error = new Error("Too many requests. Please try again later.");
    error.code = "rate_limited";
    error.statusCode = 429;
    error.retryAfterSeconds = 90;
    throw error;
  };
  const response = await requestOtp(campaign, vendor).expect(429);
  assert.equal(response.headers["retry-after"], "90");
  assert.equal(response.headers["cache-control"], "no-store, max-age=0");
  assert.equal(JSON.stringify(response.body).includes("MSG91"), false);
  assert.equal(await CampaignOtpAttempt.countDocuments({}), 0);
});
