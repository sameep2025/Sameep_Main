const assert = require("node:assert/strict");
const { after, before, beforeEach, test } = require("node:test");
const mongoose = require("mongoose");
const { MongoMemoryReplSet } = require("mongodb-memory-server");

const AuthenticationThrottle = require("../models/AuthenticationThrottle");
const CampaignOtpAttempt = require("../models/CampaignOtpAttempt");
const Customer = require("../models/Customer");
const CustomerAcquisitionCampaign = require("../models/CustomerAcquisitionCampaign");
const CustomerAcquisitionCampaignRegistration = require("../models/CustomerAcquisitionCampaignRegistration");
const DummyVendor = require("../models/DummyVendor");
const LoyaltyLedger = require("../models/LoyaltyLedger");
const Plan = require("../models/Plan");
const VendorCustomerProfile = require("../models/VendorCustomerProfile");
const VendorLoyaltyRule = require("../models/VendorLoyaltyRule");
const VendorSubscription = require("../models/VendorSubscription");
const {
  CampaignOtpError,
  MAX_FAILED_VERIFICATIONS,
  MAX_OTP_SENDS,
  OTP_RESEND_COOLDOWN_MS,
  OTP_TTL_MS,
  requestCampaignOtp,
  resendCampaignOtp,
  verifyCampaignOtpAttempt,
} = require("../services/campaignOtpService");
const {
  MSG91_SEND_URL,
  MSG91_TIMEOUT_MS,
  MSG91_VERIFY_URL,
  sendCampaignOtp,
  verifyCampaignOtp,
} = require("../services/campaignOtpProviderService");
const { createCampaign } = require("../services/customerAcquisitionCampaignService");

const NOW = new Date("2027-01-15T06:30:00.000Z");
const actor = {
  actorType: "OWNER",
  actorId: "campaign-otp-owner",
  actorName: "Owner",
  designation: "",
  authMethod: "OTP",
};
let replSet;
let sequence = 0;

function at(milliseconds) {
  return new Date(NOW.getTime() + milliseconds);
}

async function createVendorAndCampaign() {
  sequence += 1;
  const vendor = await DummyVendor.create({
    customerId: new mongoose.Types.ObjectId(),
    categoryId: new mongoose.Types.ObjectId(),
    phone: `90002${String(sequence).padStart(5, "0")}`,
    businessName: `Campaign OTP Vendor ${sequence}`,
    contactName: "Owner",
    subdomain: `campaign-otp-vendor-${sequence}`,
    status: "Active",
  });
  const plan = await Plan.create({ name: `Campaign OTP Plan ${sequence}`, price: 1000, active: true });
  await VendorSubscription.create({
    vendorId: vendor._id,
    planId: plan._id,
    active: true,
    expiryDate: new Date("2099-01-01T00:00:00.000Z"),
  });
  const campaign = await createCampaign({
    vendorId: vendor._id,
    actor,
    input: {
      name: `OTP Campaign ${sequence}`,
      description: "Campaign OTP integration test",
      registrationStartDate: "2027-01-01",
      registrationEndDate: "2027-01-31",
      rewardType: "PERCENTAGE_DISCOUNT",
      discountPercent: 10,
      rewardValidFromDate: "2027-02-01",
      rewardValidUntilDate: "2027-03-31",
      whatsappConfirmationEnabled: false,
    },
  });
  return { vendor, campaign };
}

function registrationData(overrides = {}) {
  return {
    customerName: overrides.customerName || "Asha Customer",
    mobile: overrides.mobile || "9876543210",
    birthdayMonthDay: overrides.birthdayMonthDay ?? "02/29",
    anniversaryMonthDay: overrides.anniversaryMonthDay ?? "12/15",
    consent: {
      accepted: true,
      version: overrides.consentVersion || "campaign-consent-v1",
      consentedAt: overrides.consentedAt || new Date("2027-01-15T06:25:00.000Z"),
      evidence: {
        consentTextHash: overrides.consentTextHash || "a".repeat(64),
        ipHash: "b".repeat(64),
        userAgent: "Campaign test browser",
      },
    },
    whatsappConfirmationConsent: overrides.whatsappConfirmationConsent === true,
  };
}

function requestInput(campaign, data = registrationData()) {
  return {
    campaignPublicId: campaign.publicId,
    registrationData: data,
    requestContext: { ipAddress: "203.0.113.10", userAgent: "Campaign test browser" },
  };
}

function dependencies(overrides = {}) {
  return {
    ...overrides,
    now: overrides.now || NOW,
    hasAvailableOTPBalance: overrides.hasAvailableOTPBalance || (async () => true),
    sendCampaignOtp: overrides.sendCampaignOtp || (async () => ({ status: "ACCEPTED", reference: "send-ref" })),
    verifyCampaignOtp: overrides.verifyCampaignOtp || (async () => ({ status: "VERIFIED", reference: "verify-ref" })),
    deductOTP: overrides.deductOTP || (async () => ({ debited: true })),
  };
}

async function createAttempt(campaign, data = registrationData(), overrides = {}) {
  return requestCampaignOtp(requestInput(campaign, data), dependencies(overrides));
}

function operationInput(attemptId, data = registrationData()) {
  return {
    attemptId,
    registrationData: data,
    requestContext: { ipAddress: "203.0.113.10", userAgent: "Campaign test browser" },
  };
}

before(async () => {
  replSet = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: "wiredTiger" } });
  await mongoose.connect(replSet.getUri(), { dbName: "campaign-otp-tests", autoIndex: false });
  for (const Model of [
    AuthenticationThrottle,
    CampaignOtpAttempt,
    Customer,
    CustomerAcquisitionCampaign,
    CustomerAcquisitionCampaignRegistration,
    DummyVendor,
    LoyaltyLedger,
    Plan,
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

test("request persists one opaque bound attempt without OTP or customer/reward writes", async () => {
  const { campaign } = await createVendorAndCampaign();
  const response = await createAttempt(campaign);
  const raw = await CampaignOtpAttempt.collection.findOne({ attemptId: response.attemptId });

  assert.match(response.attemptId, /^[A-Za-z0-9_-]{24,64}$/);
  assert.equal(raw.status, "PENDING");
  assert.equal(raw.sendCount, 1);
  assert.equal(raw.providerSubmissionCount, 1);
  assert.equal(raw.normalizedMobile, "919876543210");
  assert.equal(raw.expiresAt.toISOString(), at(OTP_TTL_MS).toISOString());
  assert.equal(Object.keys(raw).some((key) => /otp(code|value|plain|hash)?$/i.test(key)), false);
  assert.equal(await Customer.countDocuments({}), 0);
  assert.equal(await VendorCustomerProfile.countDocuments({}), 0);
  assert.equal(await CustomerAcquisitionCampaignRegistration.countDocuments({}), 0);
  assert.equal(await LoyaltyLedger.countDocuments({}), 0);

  const indexes = await CampaignOtpAttempt.collection.indexes();
  assert.ok(indexes.find((index) => index.name === "campaign_otp_attempt_id_unique" && index.unique));
  assert.ok(indexes.find((index) => index.name === "campaign_otp_active_binding_unique" && index.unique));
  assert.ok(indexes.find((index) => index.name === "campaign_otp_attempt_ttl" && index.expireAfterSeconds === 0));
});

test("resend enforces cooldown and bounded attempts", async () => {
  const { campaign } = await createVendorAndCampaign();
  const data = registrationData();
  const attempt = await createAttempt(campaign, data);
  await assert.rejects(
    resendCampaignOtp(operationInput(attempt.attemptId, data), dependencies({ now: at(1000) })),
    (error) => error.code === "campaign_otp_resend_cooldown"
  );

  for (let send = 1; send < MAX_OTP_SENDS; send += 1) {
    await resendCampaignOtp(
      operationInput(attempt.attemptId, data),
      dependencies({ now: at(send * (OTP_RESEND_COOLDOWN_MS + 1000)) })
    );
  }
  await assert.rejects(
    resendCampaignOtp(
      operationInput(attempt.attemptId, data),
      dependencies({ now: at(MAX_OTP_SENDS * (OTP_RESEND_COOLDOWN_MS + 1000)) })
    ),
    (error) => error.code === "campaign_otp_resend_limit"
  );
  assert.equal((await CampaignOtpAttempt.findOne({ attemptId: attempt.attemptId })).sendCount, MAX_OTP_SENDS);
});

test("application expiry is enforced before TTL cleanup", async () => {
  const { campaign } = await createVendorAndCampaign();
  const data = registrationData();
  const attempt = await createAttempt(campaign, data);
  await assert.rejects(
    verifyCampaignOtpAttempt(
      { ...operationInput(attempt.attemptId, data), otp: "123456" },
      dependencies({ now: at(OTP_TTL_MS + 1) })
    ),
    (error) => error.code === "campaign_otp_expired"
  );
  const persisted = await CampaignOtpAttempt.findOne({ attemptId: attempt.attemptId }).select("+activeBindingKey");
  assert.equal(persisted.status, "EXPIRED");
  assert.equal(persisted.activeBindingKey, undefined);
});

test("provider rejection and timeout do not create a delivered attempt", async () => {
  const first = await createVendorAndCampaign();
  await assert.rejects(
    createAttempt(first.campaign, registrationData(), {
      sendCampaignOtp: async () => ({ status: "REJECTED", reference: "provider-rejected" }),
    }),
    (error) => error.code === "campaign_otp_delivery_failed"
  );
  assert.equal(await CampaignOtpAttempt.countDocuments({ campaignId: first.campaign._id }), 0);

  const second = await createVendorAndCampaign();
  await assert.rejects(
    createAttempt(second.campaign, registrationData({ mobile: "9876543211" }), {
      sendCampaignOtp: async () => ({ status: "UNKNOWN", reference: "" }),
    }),
    (error) => error.code === "campaign_otp_delivery_uncertain"
  );
  const uncertain = await CampaignOtpAttempt.findOne({ campaignId: second.campaign._id });
  assert.equal(uncertain.status, "PENDING");
  assert.equal(uncertain.sendCount, 0);
  assert.ok(uncertain.resendAvailableAt > NOW);
});

test("MSG91 adapter uses bounded calls and classifies transport uncertainty", async () => {
  const calls = [];
  const accepted = await sendCampaignOtp(
    { normalizedMobile: "919876543210" },
    {
      post: async (...args) => {
        calls.push(args);
        return { data: { type: "success", request_id: "msg91-send" } };
      },
    }
  );
  const uncertain = await verifyCampaignOtp(
    { normalizedMobile: "919876543210", otp: "123456" },
    { post: async () => { throw new Error("timeout"); } }
  );
  const rejected = await verifyCampaignOtp(
    { normalizedMobile: "919876543210", otp: "000000" },
    {
      post: async () => {
        const error = new Error("invalid OTP");
        error.response = { data: { type: "error", request_id: "msg91-rejected" } };
        throw error;
      },
    }
  );

  assert.deepEqual(accepted, { status: "ACCEPTED", reference: "msg91-send" });
  assert.deepEqual(uncertain, { status: "UNKNOWN", reference: "" });
  assert.deepEqual(rejected, { status: "REJECTED", reference: "msg91-rejected" });
  assert.equal(calls[0][0], MSG91_SEND_URL);
  assert.equal(calls[0][2].timeout, MSG91_TIMEOUT_MS);
  assert.match(MSG91_VERIFY_URL, /otp\/verify$/);
});

test("concurrent requests reserve one provider send", async () => {
  const { campaign } = await createVendorAndCampaign();
  let release;
  let sends = 0;
  const blocked = new Promise((resolve) => { release = resolve; });
  const deps = dependencies({
    sendCampaignOtp: async () => {
      sends += 1;
      await blocked;
      return { status: "ACCEPTED", reference: "one-send" };
    },
  });
  const first = requestCampaignOtp(requestInput(campaign), deps);
  await new Promise((resolve) => setTimeout(resolve, 20));
  const second = requestCampaignOtp(requestInput(campaign), deps);
  const settled = Promise.allSettled([first, second]);
  await new Promise((resolve) => setTimeout(resolve, 20));
  release();
  const results = await settled;

  assert.equal(results.filter((row) => row.status === "fulfilled").length, 1);
  assert.equal(results.filter((row) => row.status === "rejected").length, 1);
  assert.equal(sends, 1);
  assert.equal(await CampaignOtpAttempt.countDocuments({ campaignId: campaign._id }), 1);
});

test("failed verification limit is persisted and terminal", async () => {
  const { campaign } = await createVendorAndCampaign();
  const data = registrationData();
  const attempt = await createAttempt(campaign, data);
  for (let failure = 1; failure <= MAX_FAILED_VERIFICATIONS; failure += 1) {
    await assert.rejects(
      verifyCampaignOtpAttempt(
        { ...operationInput(attempt.attemptId, data), otp: "000000" },
        dependencies({ verifyCampaignOtp: async () => ({ status: "REJECTED", reference: "bad-code" }) })
      ),
      (error) => failure === MAX_FAILED_VERIFICATIONS
        ? error.code === "campaign_otp_attempt_limit"
        : error.code === "campaign_otp_invalid"
    );
  }
  const persisted = await CampaignOtpAttempt.findOne({ attemptId: attempt.attemptId }).select("+activeBindingKey");
  assert.equal(persisted.failedVerificationAttempts, MAX_FAILED_VERIFICATIONS);
  assert.equal(persisted.status, "EXPIRED");
  assert.equal(persisted.activeBindingKey, undefined);
});

test("concurrent verification allows one provider submission and one wallet debit", async () => {
  const { campaign } = await createVendorAndCampaign();
  const data = registrationData();
  const attempt = await createAttempt(campaign, data);
  let release;
  let verifies = 0;
  let debits = 0;
  const blocked = new Promise((resolve) => { release = resolve; });
  const deps = dependencies({
    verifyCampaignOtp: async () => {
      verifies += 1;
      await blocked;
      return { status: "VERIFIED", reference: "verified-once" };
    },
    deductOTP: async (_vendorId, reference) => {
      debits += 1;
      assert.equal(reference, `campaign-registration-otp:${attempt.attemptId}`);
    },
  });
  const input = { ...operationInput(attempt.attemptId, data), otp: "123456" };
  const first = verifyCampaignOtpAttempt(input, deps);
  await new Promise((resolve) => setTimeout(resolve, 20));
  const second = verifyCampaignOtpAttempt(input, deps);
  const settled = Promise.allSettled([first, second]);
  await new Promise((resolve) => setTimeout(resolve, 20));
  release();
  const results = await settled;

  assert.equal(results.filter((row) => row.status === "fulfilled").length, 1);
  assert.equal(results.filter((row) => row.status === "rejected").length, 1);
  assert.equal(verifies, 1);
  assert.equal(debits, 1);
  assert.equal((await CampaignOtpAttempt.findOne({ attemptId: attempt.attemptId })).status, "VERIFIED");
});

test("verification binds every registration and consent field", async () => {
  const { campaign } = await createVendorAndCampaign();
  const original = registrationData();
  const attempt = await createAttempt(campaign, original);
  const changes = [
    { customerName: "Changed Name" },
    { mobile: "9876543211" },
    { birthdayMonthDay: "03/01" },
    { anniversaryMonthDay: "12/16" },
    { consentTextHash: "c".repeat(64) },
    { whatsappConfirmationConsent: true },
  ];
  for (const change of changes) {
    await assert.rejects(
      verifyCampaignOtpAttempt(
        { ...operationInput(attempt.attemptId, registrationData(change)), otp: "123456" },
        dependencies()
      ),
      (error) => error.code === "campaign_otp_binding_changed"
    );
  }
  assert.equal((await CampaignOtpAttempt.findOne({ attemptId: attempt.attemptId })).status, "PENDING");
});

test("campaign configuration and authoritative identity binding cannot be changed", async () => {
  const { campaign } = await createVendorAndCampaign();
  const data = registrationData();
  const attempt = await createAttempt(campaign, data);
  await CustomerAcquisitionCampaign.updateOne(
    { _id: campaign._id },
    { $inc: { configurationVersion: 1 } }
  );
  await assert.rejects(
    verifyCampaignOtpAttempt(
      { ...operationInput(attempt.attemptId, data), otp: "123456" },
      dependencies()
    ),
    (error) => error.code === "campaign_configuration_changed"
  );

  await CampaignOtpAttempt.collection.updateOne(
    { attemptId: attempt.attemptId },
    { $set: { campaignPublicId: "forged-campaign" } }
  );
  await assert.rejects(
    verifyCampaignOtpAttempt(
      { ...operationInput(attempt.attemptId, data), otp: "123456" },
      dependencies()
    ),
    (error) => error.code === "campaign_not_found"
  );
});

test("unexpected authority and reward fields are rejected before persistence", async () => {
  const { campaign, vendor } = await createVendorAndCampaign();
  for (const field of ["vendorId", "customerId", "rewardType", "loyaltyPoints", "verified", "verifiedAt"]) {
    const data = { ...registrationData(), [field]: field === "vendorId" ? String(vendor._id) : true };
    await assert.rejects(
      requestCampaignOtp(requestInput(campaign, data), dependencies()),
      (error) => error.code === "campaign_registration_fields_forbidden"
    );
  }
  assert.equal(await CampaignOtpAttempt.countDocuments({}), 0);
});

test("provider verification uncertainty is retryable without consuming failure budget", async () => {
  const { campaign } = await createVendorAndCampaign();
  const data = registrationData();
  const attempt = await createAttempt(campaign, data);
  await assert.rejects(
    verifyCampaignOtpAttempt(
      { ...operationInput(attempt.attemptId, data), otp: "123456" },
      dependencies({ verifyCampaignOtp: async () => ({ status: "UNKNOWN", reference: "" }) })
    ),
    (error) => error.code === "campaign_otp_verify_unavailable"
  );
  const persisted = await CampaignOtpAttempt.findOne({ attemptId: attempt.attemptId });
  assert.equal(persisted.status, "PENDING");
  assert.equal(persisted.failedVerificationAttempts, 0);
});

test("successful verification persists provider evidence and charges once on replay", async () => {
  const { campaign } = await createVendorAndCampaign();
  const data = registrationData();
  const attempt = await createAttempt(campaign, data);
  let debits = 0;
  const deps = dependencies({ deductOTP: async () => { debits += 1; } });
  const input = { ...operationInput(attempt.attemptId, data), otp: "123456" };
  const first = await verifyCampaignOtpAttempt(input, deps);
  const second = await verifyCampaignOtpAttempt(input, deps);
  const persisted = await CampaignOtpAttempt.findOne({ attemptId: attempt.attemptId });

  assert.equal(first.status, "VERIFIED");
  assert.equal(second.status, "VERIFIED");
  assert.equal(debits, 1);
  assert.equal(persisted.providerVerificationReference, "verify-ref");
  assert.equal(persisted.verifiedAt.toISOString(), NOW.toISOString());
});

test("distributed request counters are consumed for mobile, campaign and IP", async () => {
  const { campaign } = await createVendorAndCampaign();
  const scopes = [];
  await requestCampaignOtp(requestInput(campaign), dependencies({
    consumeCounter: async ({ scope }) => { scopes.push(scope); },
  }));
  assert.deepEqual(scopes, ["campaign_otp_mobile", "campaign_otp_campaign", "campaign_otp_ip"]);
});

test("no general-purpose trusted verification factory is exported", () => {
  const registrationService = require("../services/campaignRegistrationService");
  assert.equal(registrationService.createTrustedCampaignVerificationContext, undefined);
  assert.equal(registrationService.OTP_PURPOSE, undefined);
});
