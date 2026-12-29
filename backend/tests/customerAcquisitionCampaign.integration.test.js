const assert = require("node:assert/strict");
const { after, before, beforeEach, test } = require("node:test");

process.env.JWT_SECRET = "customer-acquisition-campaign-isolated-secret";

const express = require("express");
const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");
const request = require("supertest");
const { MongoMemoryReplSet } = require("mongodb-memory-server");

const Customer = require("../models/Customer");
const CustomerAcquisitionCampaign = require("../models/CustomerAcquisitionCampaign");
const CustomerAcquisitionCampaignRegistration = require("../models/CustomerAcquisitionCampaignRegistration");
const DummyVendor = require("../models/DummyVendor");
const LoyaltyLedger = require("../models/LoyaltyLedger");
const Plan = require("../models/Plan");
const Session = require("../models/Session");
const VendorLoyaltyRule = require("../models/VendorLoyaltyRule");
const VendorQuickLoginCredential = require("../models/VendorQuickLoginCredential");
const VendorResource = require("../models/VendorResource");
const VendorSubscription = require("../models/VendorSubscription");
const campaignRoutes = require("../routes/customerAcquisitionCampaignRoutes");
const vendorFlowRoutes = require("../routes/vendorFlowRoutes");
const { buildCampaignPublicUrl } = require("../utils/campaignPublicUrl");
const {
  CustomerAcquisitionCampaignError,
  createCampaign,
  deleteCampaign,
  deriveCampaignStatus,
  setCampaignPaused,
  updateCampaign,
} = require("../services/customerAcquisitionCampaignService");

let app;
let replSet;
let sequence = 0;

const actor = {
  actorType: "OWNER",
  actorId: "owner-test",
  actorName: "Owner",
  designation: "",
  authMethod: "OTP",
};

function campaignInput(overrides = {}) {
  return {
    name: "Invite & Earn",
    description: "Acquire new customers",
    registrationStartDate: "2027-01-01",
    registrationEndDate: "2027-01-31",
    rewardType: "PERCENTAGE_DISCOUNT",
    loyaltyPoints: null,
    discountPercent: 10,
    rewardValidFromDate: "2027-02-01",
    rewardValidUntilDate: "2027-03-01",
    whatsappConfirmationEnabled: false,
    ...overrides,
  };
}

async function createVendor({ subscription = "ACTIVE" } = {}) {
  sequence += 1;
  const customerId = new mongoose.Types.ObjectId();
  const vendor = await DummyVendor.create({
    customerId,
    categoryId: new mongoose.Types.ObjectId(),
    phone: `90000${String(sequence).padStart(5, "0")}`,
    businessName: `Campaign Vendor ${sequence}`,
    contactName: "Owner",
    subdomain: `campaign-vendor-${sequence}`,
    status: "Active",
  });
  const plan = await Plan.create({
    name: subscription === "TRIAL" ? `Trial ${sequence}` : `Standard ${sequence}`,
    price: subscription === "TRIAL" ? 0 : 1000,
    active: true,
  });
  await VendorSubscription.create({
    vendorId: vendor._id,
    planId: plan._id,
    active: subscription !== "INACTIVE",
    expiryDate: subscription === "EXPIRED"
      ? new Date("2020-01-01T00:00:00.000Z")
      : new Date("2099-01-01T00:00:00.000Z"),
  });
  return { customerId, vendor, plan };
}

async function ownerToken(context) {
  const session = await Session.create({
    userId: context.customerId,
    vendorId: String(context.vendor._id),
    categoryId: String(context.vendor.categoryId),
    authMethod: "OTP",
    principalType: "OWNER",
    principalId: String(context.customerId),
    actorType: "OWNER",
    actorId: String(context.customerId),
    actorName: "Owner",
    expiryTime: new Date(Date.now() + 60 * 60 * 1000),
  });
  return jwt.sign({
    customerId: String(context.customerId),
    vendorId: String(context.vendor._id),
    categoryId: String(context.vendor.categoryId),
    sessionId: String(session._id),
  }, process.env.JWT_SECRET, { expiresIn: "1h" });
}

async function staffToken(context, permissions) {
  const staff = await VendorResource.create({
    vendorId: context.vendor._id,
    name: "Campaign Manager",
    role: "Manager",
    status: "Active",
    dashboardPermissions: permissions,
  });
  await VendorQuickLoginCredential.create({
    vendorId: context.vendor._id,
    subjectType: "STAFF",
    subjectId: staff._id,
    configured: true,
    credentialVersion: 1,
    updatedByType: "OWNER",
    updatedById: String(context.customerId),
  });
  const session = await Session.create({
    userId: context.customerId,
    vendorId: String(context.vendor._id),
    categoryId: String(context.vendor.categoryId),
    authMethod: "STAFF_PASSCODE",
    principalType: "STAFF",
    principalId: String(staff._id),
    credentialVersion: 1,
    actorType: "STAFF",
    actorId: String(staff._id),
    actorName: staff.name,
    actorDesignation: staff.role,
    expiryTime: new Date(Date.now() + 60 * 60 * 1000),
  });
  return jwt.sign({
    vendorId: String(context.vendor._id),
    categoryId: String(context.vendor.categoryId),
    sessionId: String(session._id),
    principalType: "STAFF",
    principalId: String(staff._id),
    credentialVersion: 1,
  }, process.env.JWT_SECRET, { expiresIn: "1h" });
}

function adminToken() {
  return jwt.sign(
    { adminId: "campaign-admin", email: "campaign-admin@ynot.example" },
    process.env.JWT_SECRET,
    { expiresIn: "1h" }
  );
}

function auth(token) {
  return { Authorization: `Bearer ${token}` };
}

async function createRegistration(campaign, {
  phone,
  name = "Campaign Customer",
  classification = "NEW_BUSINESS_CUSTOMER",
  registeredAt = new Date(),
  loyaltyPoints = campaign.loyaltyPoints,
  discountPercent = campaign.discountPercent,
} = {}) {
  sequence += 1;
  const localPhone = phone || `8${String(sequence).padStart(9, "0")}`;
  const normalizedMobile = `91${localPhone}`;
  const customer = await Customer.create({
    countryCode: "91",
    phone: localPhone,
    fullNumber: normalizedMobile,
    displayName: name,
  });
  return CustomerAcquisitionCampaignRegistration.create({
    vendorId: campaign.vendorId,
    campaignId: campaign._id,
    customerId: customer._id,
    normalizedMobile,
    customerNameSnapshot: name,
    customerClassification: classification,
    otpVerifiedAt: registeredAt,
    consentVersion: "v1",
    consentedAt: registeredAt,
    consentEvidence: {
      consentTextHash: "c".repeat(64),
      ipHash: "d".repeat(64),
      userAgent: "Campaign test browser",
    },
    campaignSnapshot: {
      campaignPublicId: campaign.publicId,
      campaignName: campaign.name,
      registrationStartDate: campaign.registrationStartDate,
      registrationEndDate: campaign.registrationEndDate,
      rewardType: campaign.rewardType,
      loyaltyPoints: campaign.rewardType === "LOYALTY_REWARD" ? loyaltyPoints : null,
      discountPercent: campaign.rewardType === "PERCENTAGE_DISCOUNT" ? discountPercent : null,
      rewardValidFromDate: campaign.rewardValidFromDate,
      rewardValidUntilDate: campaign.rewardValidUntilDate,
      configurationVersion: campaign.configurationVersion,
    },
    registeredAt,
  });
}

before(async () => {
  replSet = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: "wiredTiger" } });
  await mongoose.connect(replSet.getUri(), { dbName: "customer-acquisition-campaign-tests", autoIndex: false });
  for (const Model of [
    Customer,
    CustomerAcquisitionCampaign,
    CustomerAcquisitionCampaignRegistration,
    DummyVendor,
    LoyaltyLedger,
    Plan,
    Session,
    VendorLoyaltyRule,
    VendorQuickLoginCredential,
    VendorResource,
    VendorSubscription,
  ]) {
    await Model.createCollection();
    await Model.createIndexes();
  }
  app = express();
  app.locals.campaignPublicUrlEnv = { VENDOR_PREVIEW_ROOT_URL: "https://sameep.app" };
  app.use(express.json());
  app.use("/api/vendor/campaigns", campaignRoutes);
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

test("reward validation respects loyalty activation without coupling percentage discounts", async () => {
  const context = await createVendor();
  await assert.rejects(
    createCampaign({
      vendorId: context.vendor._id,
      input: campaignInput({ rewardType: "LOYALTY_REWARD", loyaltyPoints: 100, discountPercent: null }),
      actor,
    }),
    (error) => error instanceof CustomerAcquisitionCampaignError && error.code === "campaign_loyalty_disabled"
  );

  const discount = await createCampaign({ vendorId: context.vendor._id, input: campaignInput(), actor });
  assert.equal(discount.rewardType, "PERCENTAGE_DISCOUNT");

  await VendorLoyaltyRule.create({ vendorId: context.vendor._id, isEnabled: true });
  const loyalty = await createCampaign({
    vendorId: context.vendor._id,
    input: campaignInput({
      name: "Loyalty acquisition",
      rewardType: "LOYALTY_REWARD",
      loyaltyPoints: 125,
      discountPercent: null,
    }),
    actor,
  });
  assert.equal(loyalty.loyaltyPoints, 125);
  assert.notEqual(loyalty.publicId, discount.publicId);
});

test("model rejects missing, contradictory, invalid amount, and invalid date configurations", async () => {
  const context = await createVendor();
  const requiredMissing = new CustomerAcquisitionCampaign({ vendorId: context.vendor._id, createdBy: actor, updatedBy: actor });
  await assert.rejects(requiredMissing.validate(), /required/);

  for (const input of [
    campaignInput({ discountPercent: 0 }),
    campaignInput({ discountPercent: 10, loyaltyPoints: 20 }),
    campaignInput({ registrationEndDate: "2026-12-31" }),
    campaignInput({ rewardValidUntilDate: "2027-01-31" }),
  ]) {
    await assert.rejects(
      createCampaign({ vendorId: context.vendor._id, input, actor }),
      (error) => error instanceof CustomerAcquisitionCampaignError
    );
  }

  const futureValidity = await createCampaign({
    vendorId: context.vendor._id,
    input: campaignInput({ rewardValidFromDate: "2028-01-01", rewardValidUntilDate: "2028-12-31" }),
    actor,
  });
  assert.equal(futureValidity.rewardValidFromDate, "2028-01-01");
});

test("derived lifecycle status uses IST boundaries and deterministic precedence", () => {
  const base = { registrationStartDate: "2027-01-01", registrationEndDate: "2027-01-31", isPaused: false };
  assert.equal(deriveCampaignStatus(base, { now: new Date("2026-12-31T18:29:59.999Z") }), "SCHEDULED");
  assert.equal(deriveCampaignStatus(base, { now: new Date("2026-12-31T18:30:00.000Z") }), "ACTIVE");
  assert.equal(deriveCampaignStatus({ ...base, isPaused: true }, { now: new Date("2027-01-15T00:00:00Z") }), "PAUSED");
  assert.equal(deriveCampaignStatus({ ...base, isPaused: true }, { now: new Date("2027-01-31T18:30:00.000Z") }), "EXPIRED");
  assert.equal(deriveCampaignStatus({ ...base, isPaused: true }, { now: new Date("2026-12-01T00:00:00Z") }), "SCHEDULED");
});

test("pause, resume, editing, and deletion use atomic configuration versions", async () => {
  const context = await createVendor();
  let campaign = await createCampaign({ vendorId: context.vendor._id, input: campaignInput(), actor });
  const publicId = campaign.publicId;

  campaign = await updateCampaign({
    vendorId: context.vendor._id,
    campaignId: campaign._id,
    input: { configurationVersion: 1, discountPercent: 15 },
    actor,
  });
  assert.equal(campaign.discountPercent, 15);
  assert.equal(campaign.configurationVersion, 2);
  assert.equal(campaign.publicId, publicId);

  campaign = await setCampaignPaused({
    vendorId: context.vendor._id,
    campaignId: campaign._id,
    isPaused: true,
    configurationVersion: 2,
    actor,
  });
  assert.equal(campaign.isPaused, true);
  campaign = await setCampaignPaused({
    vendorId: context.vendor._id,
    campaignId: campaign._id,
    isPaused: false,
    configurationVersion: 3,
    actor,
  });
  assert.equal(campaign.isPaused, false);

  await CustomerAcquisitionCampaign.updateOne({ _id: campaign._id }, { $inc: { successfulRegistrationCount: 1 } });
  const allowed = await updateCampaign({
    vendorId: context.vendor._id,
    campaignId: campaign._id,
    input: {
      configurationVersion: 4,
      name: "Updated name",
      description: "Updated description",
      registrationStartDate: "2027-01-02",
      registrationEndDate: "2027-02-15",
      rewardType: "PERCENTAGE_DISCOUNT",
      discountPercent: 20,
      loyaltyPoints: null,
      rewardValidFromDate: "2027-01-10",
      rewardValidUntilDate: "2027-03-01",
    },
    actor,
  });
  assert.equal(allowed.name, "Updated name");
  assert.equal(allowed.description, "Updated description");
  assert.equal(allowed.discountPercent, 20);
  assert.equal(allowed.configurationVersion, 5);
  await assert.rejects(deleteCampaign({
    vendorId: context.vendor._id,
    campaignId: campaign._id,
    configurationVersion: 5,
  }), /cannot be deleted/);

  const deletable = await createCampaign({
    vendorId: context.vendor._id,
    input: campaignInput({ name: "Delete me" }),
    actor,
  });
  const deleted = await deleteCampaign({
    vendorId: context.vendor._id,
    campaignId: deletable._id,
    configurationVersion: 1,
  });
  assert.equal(String(deleted._id), String(deletable._id));
});

test("post-registration reward changes are prospective and preserve immutable registration snapshots", async () => {
  const context = await createVendor();
  await VendorLoyaltyRule.create({ vendorId: context.vendor._id, isEnabled: true });
  let campaign = await createCampaign({
    vendorId: context.vendor._id,
    input: campaignInput({ rewardType: "LOYALTY_REWARD", loyaltyPoints: 50, discountPercent: null }),
    actor,
  });
  const first = await createRegistration(campaign, {
    phone: "9876500011",
    name: "First Customer",
    registeredAt: new Date("2027-01-10T05:00:00.000Z"),
    loyaltyPoints: 50,
  });
  await CustomerAcquisitionCampaign.updateOne({ _id: campaign._id }, { $inc: { successfulRegistrationCount: 1 } });

  campaign = await updateCampaign({
    vendorId: context.vendor._id,
    campaignId: campaign._id,
    input: {
      configurationVersion: 1,
      rewardType: "LOYALTY_REWARD",
      loyaltyPoints: 100,
      discountPercent: null,
      rewardValidFromDate: "2027-02-01",
      rewardValidUntilDate: "2027-12-31",
    },
    actor,
  });
  assert.equal(campaign.loyaltyPoints, 100);
  assert.equal(campaign.configurationVersion, 2);

  campaign = await updateCampaign({
    vendorId: context.vendor._id,
    campaignId: campaign._id,
    input: {
      configurationVersion: 2,
      rewardType: "PERCENTAGE_DISCOUNT",
      loyaltyPoints: null,
      discountPercent: 20,
    },
    actor,
  });
  assert.equal(campaign.rewardType, "PERCENTAGE_DISCOUNT");
  assert.equal(campaign.configurationVersion, 3);

  campaign = await updateCampaign({
    vendorId: context.vendor._id,
    campaignId: campaign._id,
    input: {
      configurationVersion: 3,
      rewardType: "LOYALTY_REWARD",
      loyaltyPoints: 120,
      discountPercent: null,
    },
    actor,
  });
  assert.equal(campaign.rewardType, "LOYALTY_REWARD");
  assert.equal(campaign.loyaltyPoints, 120);
  assert.equal(campaign.configurationVersion, 4);

  const persistedFirst = await CustomerAcquisitionCampaignRegistration.findById(first._id).lean();
  assert.equal(persistedFirst.campaignSnapshot.loyaltyPoints, 50);
  assert.equal(persistedFirst.campaignSnapshot.rewardValidFromDate, "2027-02-01");
  assert.equal(persistedFirst.campaignSnapshot.rewardValidUntilDate, "2027-03-01");
});

test("concurrent updates permit one writer and reject the stale configuration version", async () => {
  const context = await createVendor();
  const campaign = await createCampaign({ vendorId: context.vendor._id, input: campaignInput(), actor });
  const outcomes = await Promise.allSettled([
    updateCampaign({
      vendorId: context.vendor._id,
      campaignId: campaign._id,
      input: { configurationVersion: 1, description: "First" },
      actor,
    }),
    updateCampaign({
      vendorId: context.vendor._id,
      campaignId: campaign._id,
      input: { configurationVersion: 1, description: "Second" },
      actor,
    }),
  ]);
  assert.equal(outcomes.filter((entry) => entry.status === "fulfilled").length, 1);
  const rejected = outcomes.find((entry) => entry.status === "rejected");
  assert.equal(rejected.reason.code, "campaign_version_conflict");
});

test("campaign and registration indexes enforce public, participation, and loyalty uniqueness", async () => {
  const context = await createVendor();
  const campaign = await createCampaign({ vendorId: context.vendor._id, input: campaignInput(), actor });
  const customer = await Customer.create({ countryCode: "91", phone: "9876543210", fullNumber: "919876543210" });
  const ledgerId = new mongoose.Types.ObjectId();
  const registration = {
    vendorId: context.vendor._id,
    campaignId: campaign._id,
    customerId: customer._id,
    normalizedMobile: customer.fullNumber,
    customerNameSnapshot: "Asha",
    birthdayMonthDay: "02/29",
    anniversaryMonthDay: "12/01",
    customerClassification: "NEW_BUSINESS_CUSTOMER",
    otpVerifiedAt: new Date(),
    consentVersion: "v1",
    consentedAt: new Date(),
    consentEvidence: { consentTextHash: "a".repeat(64), ipHash: "b".repeat(64), userAgent: "Browser" },
    campaignSnapshot: {
      campaignPublicId: campaign.publicId,
      campaignName: campaign.name,
      registrationStartDate: campaign.registrationStartDate,
      registrationEndDate: campaign.registrationEndDate,
      rewardType: campaign.rewardType,
      loyaltyPoints: campaign.loyaltyPoints,
      discountPercent: campaign.discountPercent,
      rewardValidFromDate: campaign.rewardValidFromDate,
      rewardValidUntilDate: campaign.rewardValidUntilDate,
      configurationVersion: campaign.configurationVersion,
    },
    loyaltyLedgerId: ledgerId,
  };
  await CustomerAcquisitionCampaignRegistration.create(registration);
  await assert.rejects(CustomerAcquisitionCampaignRegistration.create(registration), (error) => error.code === 11000);
  await assert.rejects(
    CustomerAcquisitionCampaignRegistration.create({
      ...registration,
      normalizedMobile: "919876543211",
      customerId: new mongoose.Types.ObjectId(),
    }),
    (error) => error.code === 11000
  );
  await assert.rejects(
    CustomerAcquisitionCampaign.create({ ...campaign.toObject(), _id: new mongoose.Types.ObjectId() }),
    (error) => error.code === 11000
  );

  const campaignIndexes = await CustomerAcquisitionCampaign.collection.indexes();
  const registrationIndexes = await CustomerAcquisitionCampaignRegistration.collection.indexes();
  assert.equal(campaignIndexes.find((index) => index.name === "customer_acquisition_campaign_public_id_unique").unique, true);
  assert.equal(
    registrationIndexes.find((index) => index.name === "customer_acquisition_registration_vendor_campaign_mobile_unique").unique,
    true
  );
  assert.equal(
    registrationIndexes.find((index) => index.name === "customer_acquisition_registration_loyalty_ledger_unique").unique,
    true
  );
});

test("owner, admin, and permitted staff can manage campaigns with strict vendor isolation", async () => {
  const first = await createVendor();
  const second = await createVendor();
  const owner = await ownerToken(first);
  const permitted = await staffToken(first, ["campaigns"]);
  const denied = await staffToken(first, ["appointments"]);

  const ownerCreate = await request(app).post("/api/vendor/campaigns").set(auth(owner)).send(campaignInput()).expect(201);
  assert.equal(ownerCreate.body.data.campaign.createdBy.actorType, "OWNER");

  await request(app).get("/api/vendor/campaigns").set(auth(permitted)).expect(200);
  await request(app).get("/api/vendor/campaigns").set(auth(denied)).expect(403);
  await request(app).get("/api/vendor/campaigns").set(auth(owner)).set("x-vendor-id", String(second.vendor._id)).expect(403);
  await request(app).get("/api/vendor/campaigns")
    .set(auth(adminToken()))
    .set("x-vendor-id", String(first.vendor._id))
    .expect(200);
});

test("authenticated QR generation is vendor-scoped, permission-aware and URL-stable", async () => {
  const first = await createVendor();
  const second = await createVendor();
  const owner = await ownerToken(first);
  const permitted = await staffToken(first, ["campaigns"]);
  const denied = await staffToken(first, ["appointments"]);
  const campaign = await createCampaign({
    vendorId: first.vendor._id,
    input: campaignInput({ registrationStartDate: "2028-01-01", registrationEndDate: "2028-01-31" }),
    actor,
  });
  const expectedUrl = `https://${first.vendor.subdomain}.sameep.app/campaign/${campaign.publicId}`;

  const ownerQr = await request(app)
    .get(`/api/vendor/campaigns/${campaign._id}/qr.png`)
    .set(auth(owner))
    .expect(200)
    .expect("Content-Type", "image/png");
  assert.deepEqual(ownerQr.body.subarray(0, 8), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  assert.equal(ownerQr.headers["x-campaign-public-url"], expectedUrl);
  assert.match(ownerQr.headers["content-disposition"], /^attachment; filename="invite-earn-qr\.png"$/);

  await request(app)
    .get(`/api/vendor/campaigns/${campaign._id}/qr.png`)
    .set(auth(permitted))
    .expect(200);
  await request(app)
    .get(`/api/vendor/campaigns/${campaign._id}/qr.png`)
    .set(auth(denied))
    .expect(403);
  await request(app)
    .get(`/api/vendor/campaigns/${campaign._id}/qr.png`)
    .set(auth(await ownerToken(second)))
    .expect(404);
  await request(app)
    .get(`/api/vendor/campaigns/${campaign._id}/qr.png`)
    .set(auth(adminToken()))
    .set("x-vendor-id", String(first.vendor._id))
    .expect(200);

  const updated = await updateCampaign({
    vendorId: first.vendor._id,
    campaignId: campaign._id,
    input: { configurationVersion: 1, name: "Renamed Campaign" },
    actor,
  });
  const paused = await setCampaignPaused({
    vendorId: first.vendor._id,
    campaignId: campaign._id,
    isPaused: true,
    configurationVersion: updated.configurationVersion,
    actor,
  });
  const pausedQr = await request(app)
    .get(`/api/vendor/campaigns/${campaign._id}/qr.png`)
    .set(auth(owner))
    .expect(200);
  assert.equal(pausedQr.headers["x-campaign-public-url"], expectedUrl);
  await setCampaignPaused({
    vendorId: first.vendor._id,
    campaignId: campaign._id,
    isPaused: false,
    configurationVersion: paused.configurationVersion,
    actor,
  });
  const resumedQr = await request(app)
    .get(`/api/vendor/campaigns/${campaign._id}/qr.png`)
    .set(auth(owner))
    .expect(200);
  assert.equal(resumedQr.headers["x-campaign-public-url"], expectedUrl);
});

test("active trials are eligible while expired subscriptions are rejected", async () => {
  const trial = await createVendor({ subscription: "TRIAL" });
  const expired = await createVendor({ subscription: "EXPIRED" });
  await request(app).get("/api/vendor/campaigns").set(auth(await ownerToken(trial))).expect(200);
  const response = await request(app).get("/api/vendor/campaigns").set(auth(await ownerToken(expired))).expect(403);
  assert.equal(response.body.code, "subscription_expired");
});

test("management APIs provide bounded search, status filtering, immutable IDs, and cross-vendor 404s", async () => {
  const first = await createVendor();
  const second = await createVendor();
  const token = await ownerToken(first);
  const created = await request(app).post("/api/vendor/campaigns").set(auth(token)).send(campaignInput({ name: "January Invite" })).expect(201);
  const campaign = created.body.data.campaign;

  const listed = await request(app)
    .get("/api/vendor/campaigns?search=January&status=SCHEDULED&page=1&limit=10")
    .set(auth(token))
    .expect(200);
  assert.equal(listed.body.data.campaigns.length, 1);
  assert.equal(listed.body.data.pagination.total, 1);

  const forbidden = await request(app).patch(`/api/vendor/campaigns/${campaign.id}`)
    .set(auth(token))
    .send({ configurationVersion: 1, publicId: "cmp_aaaaaaaaaaaaaaaaaaaaaaaa" })
    .expect(400);
  assert.equal(forbidden.body.code, "campaign_server_fields_forbidden");

  const secondOwner = await ownerToken(second);
  await request(app).get(`/api/vendor/campaigns/${campaign.id}`).set(auth(secondOwner)).expect(404);
  await request(app).get("/api/vendor/campaigns?limit=101").set(auth(token)).expect(400);
});

test("server route ordering keeps campaigns ahead of the legacy vendor flow catch-all", async () => {
  const serverSource = require("node:fs").readFileSync(require.resolve("../server"), "utf8");
  const campaignMount = 'app.use("/api/vendor/campaigns", customerAcquisitionCampaignRoutes);';
  const legacyMount = 'app.use("/api", require("./routes/vendorFlowRoutes"));';
  assert.ok(serverSource.indexOf(campaignMount) >= 0);
  assert.ok(serverSource.indexOf(campaignMount) < serverSource.indexOf(legacyMount));

  const shadowedApp = express();
  shadowedApp.use("/api", vendorFlowRoutes);
  shadowedApp.use("/api/vendor/campaigns", campaignRoutes);
  const originalConsoleError = console.error;
  let shadowedError;
  console.error = (message, error) => {
    if (message === "Error getting vendor flows:") shadowedError = error;
  };
  try {
    const shadowed = await request(shadowedApp)
      .get("/api/vendor/campaigns?page=1&limit=12")
      .expect(500);
    assert.equal(shadowed.body.message, "Server error");
  } finally {
    console.error = originalConsoleError;
  }
  assert.equal(shadowedError?.name, "CastError");
  assert.equal(shadowedError?.path, "vendorId");
  assert.equal(shadowedError?.value, "campaigns");
  assert.match(shadowedError?.stack || "", /vendorFlowController/);

  const orderedApp = express();
  orderedApp.use("/api/vendor/campaigns", campaignRoutes);
  orderedApp.use("/api", vendorFlowRoutes);
  const response = await request(orderedApp)
    .get("/api/vendor/campaigns?page=1&limit=12")
    .expect(401);
  assert.equal(response.body.code, "no_token");
  assert.notEqual(response.body.message, "Server error");
});

test("localhost campaign listing generates canonical URLs for empty and zero-registration pages", async () => {
  assert.equal(
    buildCampaignPublicUrl({
      subdomain: "qa-salon",
      publicId: "cmp_aaaaaaaaaaaaaaaaaaaaaaaa",
      env: { VENDOR_PREVIEW_ROOT_URL: "http://localhost:4000" },
    }),
    "http://qa-salon.localhost:4000/campaign/cmp_aaaaaaaaaaaaaaaaaaaaaaaa"
  );

  const context = await createVendor();
  const token = await ownerToken(context);
  const previousEnv = app.locals.campaignPublicUrlEnv;
  app.locals.campaignPublicUrlEnv = { VENDOR_PREVIEW_ROOT_URL: "http://localhost:4000" };
  try {
    const empty = await request(app)
      .get("/api/vendor/campaigns?page=1&limit=12")
      .set(auth(token))
      .expect(200);
    assert.deepEqual(empty.body.data.campaigns, []);

    const created = await request(app)
      .post("/api/vendor/campaigns")
      .set(auth(token))
      .send(campaignInput({ name: "Localhost Campaign" }))
      .expect(201);
    const listed = await request(app)
      .get("/api/vendor/campaigns?page=1&limit=12")
      .set(auth(token))
      .expect(200);
    assert.equal(listed.body.data.campaigns.length, 1);
    assert.equal(listed.body.data.campaigns[0].id, created.body.data.campaign.id);
    assert.equal(
      listed.body.data.campaigns[0].publicUrl,
      `http://${context.vendor.subdomain}.localhost:4000/campaign/${created.body.data.campaign.publicId}`
    );
    assert.deepEqual(listed.body.data.campaigns[0].metrics, {
      available: true,
      totalSuccessfulRegistrations: 0,
      newCustomersAcquired: 0,
      existingCustomersRegistered: 0,
      totalLoyaltyPointsIssued: null,
    });
  } finally {
    app.locals.campaignPublicUrlEnv = previousEnv;
  }
});

test("registration reporting is permission-aware, vendor-scoped, reconciled and snapshot-based", async () => {
  const first = await createVendor();
  const second = await createVendor();
  await VendorLoyaltyRule.create({ vendorId: first.vendor._id, isEnabled: true });
  const campaign = await createCampaign({
    vendorId: first.vendor._id,
    input: campaignInput({
      name: "Loyalty Report",
      rewardType: "LOYALTY_REWARD",
      loyaltyPoints: 125,
      discountPercent: null,
    }),
    actor,
  });
  const before = await createRegistration(campaign, {
    name: "Asha One",
    classification: "NEW_BUSINESS_CUSTOMER",
    registeredAt: new Date("2027-01-10T05:00:00.000Z"),
    loyaltyPoints: 75,
  });
  await createRegistration(campaign, {
    name: "Bina Two",
    classification: "EXISTING_BUSINESS_CUSTOMER",
    registeredAt: new Date("2027-01-11T05:00:00.000Z"),
    loyaltyPoints: 50,
  });
  await CustomerAcquisitionCampaign.updateOne(
    { _id: campaign._id },
    { $set: { successfulRegistrationCount: 2 } }
  );
  await updateCampaign({
    vendorId: first.vendor._id,
    campaignId: campaign._id,
    input: { configurationVersion: 1, rewardType: "PERCENTAGE_DISCOUNT", loyaltyPoints: null, discountPercent: 15 },
    actor,
  });

  const owner = await ownerToken(first);
  const permitted = await staffToken(first, ["campaigns"]);
  const denied = await staffToken(first, ["appointments"]);
  const reportPath = `/api/vendor/campaigns/${campaign._id}/registrations`;
  const report = await request(app).get(`${reportPath}?page=1&limit=1`).set(auth(owner)).expect(200);
  assert.deepEqual(report.body.data.metrics, {
    available: true,
    totalSuccessfulRegistrations: 2,
    newCustomersAcquired: 1,
    existingCustomersRegistered: 1,
    totalLoyaltyPointsIssued: 125,
  });
  assert.equal(report.body.data.registrations.length, 1);
  assert.equal(report.body.data.registrations[0].customerName, "Bina Two");
  assert.equal(report.body.data.pagination.totalPages, 2);
  assert.deepEqual(Object.keys(report.body.data.campaign).sort(), [
    "discountPercent",
    "id",
    "loyaltyPoints",
    "name",
    "rewardType",
    "rewardValidFromDate",
    "rewardValidUntilDate",
    "status",
    "successfulRegistrationCount",
  ]);
  const serialized = JSON.stringify(report.body);
  for (const privateField of ["otpVerifiedAt", "consentEvidence", "consentVersion", "loyaltyLedgerId", "customerId", "createdBy", "updatedBy"]) {
    assert.equal(serialized.includes(privateField), false);
  }

  await request(app).get(reportPath).set(auth(permitted)).expect(200);
  await request(app).get(reportPath).set(auth(denied)).expect(403);
  await request(app).get(reportPath).set(auth(await ownerToken(second))).expect(404);
  await request(app).get(reportPath)
    .set(auth(adminToken()))
    .set("x-vendor-id", String(first.vendor._id))
    .expect(200);

  const after = await CustomerAcquisitionCampaignRegistration.findById(before._id).lean();
  assert.deepEqual(after.campaignSnapshot, before.toObject().campaignSnapshot);
  assert.equal(after.customerClassification, before.customerClassification);
});

test("registration reporting supports safe search, stable pagination and secure all-match CSV export", async () => {
  const context = await createVendor();
  const campaign = await createCampaign({
    vendorId: context.vendor._id,
    input: campaignInput({ name: "Unsafe / Export: Name" }),
    actor,
  });
  await createRegistration(campaign, {
    phone: "9876500001",
    name: "=HYPERLINK(\"https://example.test\")",
    registeredAt: new Date("2027-01-12T05:00:00.000Z"),
  });
  await createRegistration(campaign, {
    phone: "9876500002",
    name: "Asha, \"Gold\"",
    classification: "EXISTING_BUSINESS_CUSTOMER",
    registeredAt: new Date("2027-01-12T05:00:00.000Z"),
  });
  await createRegistration(campaign, {
    phone: "9876500003",
    name: "Later Customer",
    registeredAt: new Date("2027-01-13T05:00:00.000Z"),
  });
  await CustomerAcquisitionCampaign.updateOne(
    { _id: campaign._id },
    { $set: { successfulRegistrationCount: 3 } }
  );
  const token = await ownerToken(context);
  const path = `/api/vendor/campaigns/${campaign._id}/registrations`;

  const firstPage = await request(app).get(`${path}?page=1&limit=2`).set(auth(token)).expect(200);
  const secondPage = await request(app).get(`${path}?page=2&limit=2`).set(auth(token)).expect(200);
  assert.equal(firstPage.body.data.registrations[0].customerName, "Later Customer");
  assert.equal(new Set([
    ...firstPage.body.data.registrations.map((row) => row.mobile),
    ...secondPage.body.data.registrations.map((row) => row.mobile),
  ]).size, 3);

  const nameSearch = await request(app).get(`${path}?search=gold`).set(auth(token)).expect(200);
  assert.equal(nameSearch.body.data.pagination.total, 1);
  const mobileSearch = await request(app).get(`${path}?search=00001`).set(auth(token)).expect(200);
  assert.equal(mobileSearch.body.data.pagination.total, 1);

  const csv = await request(app).get(`${path}.csv`).set(auth(token)).expect(200);
  assert.match(csv.headers["content-disposition"], /filename="unsafe-export-name-registrations\.csv"/);
  assert.match(csv.text, /^\uFEFF"Customer Name"/);
  assert.match(csv.text, /"'=HYPERLINK\(""https:\/\/example\.test""\)"/);
  assert.match(csv.text, /"Asha, ""Gold"""/);
  assert.match(csv.text, /"'919876500001"/);
  assert.equal((csv.text.match(/\r\n/g) || []).length, 4);
  for (const privateField of ["otpVerifiedAt", "consentEvidence", "loyaltyLedgerId", "customerId"]) {
    assert.equal(csv.text.includes(privateField), false);
  }
});

test("zero, percentage-discount and unreconciled campaign metrics remain semantically distinct", async () => {
  const context = await createVendor();
  const token = await ownerToken(context);
  const zero = await createCampaign({
    vendorId: context.vendor._id,
    input: campaignInput({ name: "Zero Campaign" }),
    actor,
  });
  const mismatch = await createCampaign({
    vendorId: context.vendor._id,
    input: campaignInput({ name: "Mismatch Campaign" }),
    actor,
  });
  await createRegistration(mismatch, { name: "Mismatch Customer" });
  await CustomerAcquisitionCampaign.updateOne(
    { _id: mismatch._id },
    { $set: { successfulRegistrationCount: 2 } }
  );

  const response = await request(app).get("/api/vendor/campaigns?limit=10").set(auth(token)).expect(200);
  const zeroRow = response.body.data.campaigns.find((row) => row.id === String(zero._id));
  const mismatchRow = response.body.data.campaigns.find((row) => row.id === String(mismatch._id));
  assert.deepEqual(zeroRow.metrics, {
    available: true,
    totalSuccessfulRegistrations: 0,
    newCustomersAcquired: 0,
    existingCustomersRegistered: 0,
    totalLoyaltyPointsIssued: null,
  });
  assert.deepEqual(mismatchRow.metrics, {
    available: false,
    totalSuccessfulRegistrations: null,
    newCustomersAcquired: null,
    existingCustomersRegistered: null,
    totalLoyaltyPointsIssued: null,
  });
});
