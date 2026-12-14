const assert = require("node:assert/strict");
const { before, after, beforeEach, test } = require("node:test");

process.env.JWT_SECRET = "staff-quick-login-isolated-test-secret";

const bcrypt = require("bcrypt");
const express = require("express");
const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");
const request = require("supertest");
const { MongoMemoryReplSet } = require("mongodb-memory-server");

const DummyVendor = require("../models/DummyVendor");
const Session = require("../models/Session");
const VendorResource = require("../models/VendorResource");
const VendorQuickLoginCredential = require("../models/VendorQuickLoginCredential");
const vendorResourceRoutes = require("../routes/vendorResourceRoutes");
const {
  configureOwnerPasscode,
  configureStaffPasscode,
  removeStaffPasscode,
} = require("../services/vendorQuickLoginCredentialService");

let replSet;
let app;

const actor = { actorType: "OWNER", actorId: "690000000000000000000001" };

async function createVendor({ ownerPasscode = "", suffix = "1" } = {}) {
  const vendorId = new mongoose.Types.ObjectId();
  const customerId = new mongoose.Types.ObjectId();
  const categoryId = new mongoose.Types.ObjectId();
  const passcodeHash = ownerPasscode ? await bcrypt.hash(ownerPasscode, 10) : "";
  await DummyVendor.collection.insertOne({
    _id: vendorId,
    customerId,
    categoryId,
    phone: `900000000${suffix}`,
    businessName: `Credential Test ${suffix}`,
    contactName: "Owner",
    status: "Active",
    vendorLogin: { passcodeHash, passcodeUpdatedAt: ownerPasscode ? new Date() : null },
  });
  return { vendorId, customerId, categoryId };
}

async function createStaff(vendorId, name = "Asha") {
  return VendorResource.create({ vendorId, name, role: "Stylist", phone: "9999999999" });
}

async function createSessionToken({ vendor, authMethod = "OTP", actorType = "OWNER" }) {
  const session = await Session.create({
    userId: vendor.customerId,
    vendorId: String(vendor.vendorId),
    categoryId: String(vendor.categoryId),
    authMethod,
    actorType,
    actorId: actorType === "ADMIN" ? "admin-credential-test" : String(vendor.customerId),
    actorName: actorType === "ADMIN" ? "YNOT Admin" : "Owner",
    expiryTime: new Date(Date.now() + 60 * 60 * 1000),
    isActive: true,
  });
  return jwt.sign(
    {
      customerId: String(vendor.customerId),
      vendorId: String(vendor.vendorId),
      categoryId: String(vendor.categoryId),
      sessionId: String(session._id),
      authMethod,
    },
    process.env.JWT_SECRET,
    { expiresIn: "1h" }
  );
}

before(async () => {
  replSet = await MongoMemoryReplSet.create({
    replSet: { count: 1, storageEngine: "wiredTiger" },
  });
  await mongoose.connect(replSet.getUri(), { dbName: "staff-quick-login-tests" });
  await VendorQuickLoginCredential.createIndexes();
  app = express();
  app.use(express.json());
  app.use("/api/vendor-resources", vendorResourceRoutes);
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

test("staff creation without a passcode remains backward compatible", async () => {
  const vendor = await createVendor();
  const token = await createSessionToken({ vendor });
  const response = await request(app)
    .post("/api/vendor-resources")
    .set("Authorization", `Bearer ${token}`)
    .send({
      vendorId: String(vendor.vendorId),
      name: "No Login Staff",
      phone: "9888888888",
      role: "Receptionist",
      showInBillingStylistSelection: false,
    });

  assert.equal(response.status, 200);
  assert.equal(response.body.showInBillingStylistSelection, false);
  assert.equal(await VendorQuickLoginCredential.countDocuments({}), 0);
});

test("OTP owner and admin impersonation can configure leading-zero staff passcodes without exposing secrets", async () => {
  for (const identity of [
    { authMethod: "OTP", actorType: "OWNER" },
    { authMethod: "ADMIN_IMPERSONATION", actorType: "ADMIN" },
  ]) {
    const vendor = await createVendor({ suffix: identity.actorType === "ADMIN" ? "2" : "1" });
    const staff = await createStaff(vendor.vendorId, identity.actorType);
    const token = await createSessionToken({ vendor, ...identity });
    const response = await request(app)
      .put(`/api/vendor-resources/${staff._id}/quick-login-passcode`)
      .set("Authorization", `Bearer ${token}`)
      .send({ passcode: "0012" });

    assert.equal(response.status, 200);
    assert.deepEqual(response.body, { success: true, quickLoginPasscodeConfigured: true });
    assert.equal(response.text.includes("passcodeHash"), false);
    assert.equal(response.text.includes("passcodeFingerprint"), false);

    const defaultProjection = await VendorQuickLoginCredential.findOne({ subjectId: staff._id }).lean();
    assert.equal(defaultProjection.passcodeHash, undefined);
    assert.equal(defaultProjection.passcodeFingerprint, undefined);
    const privateCredential = await VendorQuickLoginCredential.findOne({ subjectId: staff._id })
      .select("+passcodeHash +passcodeFingerprint")
      .lean();
    assert.equal(await bcrypt.compare("0012", privateCredential.passcodeHash), true);
    assert.notEqual(privateCredential.passcodeFingerprint, "0012");
  }
});

test("invalid passcodes are rejected and owner Quick Login cannot manage staff credentials", async () => {
  const vendor = await createVendor();
  const staff = await createStaff(vendor.vendorId);
  const otpToken = await createSessionToken({ vendor });
  for (const passcode of ["123", "12345", "12a4", "12 4"]) {
    const response = await request(app)
      .put(`/api/vendor-resources/${staff._id}/quick-login-passcode`)
      .set("Authorization", `Bearer ${otpToken}`)
      .send({ passcode });
    assert.equal(response.status, 400, passcode);
  }

  const passcodeToken = await createSessionToken({ vendor, authMethod: "PASSCODE" });
  const forbidden = await request(app)
    .put(`/api/vendor-resources/${staff._id}/quick-login-passcode`)
    .set("Authorization", `Bearer ${passcodeToken}`)
    .send({ passcode: "1234" });
  assert.equal(forbidden.status, 403);
  assert.equal(await VendorQuickLoginCredential.countDocuments({}), 0);
});

test("authenticated staff lists expose only configuration state and removal is authorized", async () => {
  const vendor = await createVendor();
  const staff = await createStaff(vendor.vendorId);
  const token = await createSessionToken({ vendor });
  await request(app)
    .put(`/api/vendor-resources/${staff._id}/quick-login-passcode`)
    .set("Authorization", `Bearer ${token}`)
    .send({ passcode: "2468" })
    .expect(200);

  const configured = await request(app)
    .get(`/api/vendor-resources?vendorId=${vendor.vendorId}`)
    .set("Authorization", `Bearer ${token}`)
    .expect(200);
  assert.equal(configured.body[0].quickLoginPasscodeConfigured, true);
  assert.equal(JSON.stringify(configured.body).includes("passcodeHash"), false);
  assert.equal(JSON.stringify(configured.body).includes("passcodeFingerprint"), false);

  const removed = await request(app)
    .delete(`/api/vendor-resources/${staff._id}/quick-login-passcode`)
    .set("Authorization", `Bearer ${token}`)
    .expect(200);
  assert.deepEqual(removed.body, { success: true, quickLoginPasscodeConfigured: false });

  const afterRemoval = await request(app)
    .get(`/api/vendor-resources?vendorId=${vendor.vendorId}`)
    .set("Authorization", `Bearer ${token}`)
    .expect(200);
  assert.equal(afterRemoval.body[0].quickLoginPasscodeConfigured, false);
});

test("legacy owner collisions and staff-to-owner collisions are rejected in both directions", async () => {
  const legacyVendor = await createVendor({ ownerPasscode: "0123" });
  const legacyStaff = await createStaff(legacyVendor.vendorId);
  await assert.rejects(
    configureStaffPasscode({
      vendorId: legacyVendor.vendorId,
      resourceId: legacyStaff._id,
      passcode: "0123",
      actor,
    }),
    (error) => error.code === "quick_login_passcode_duplicate"
  );

  const vendor = await createVendor({ ownerPasscode: "1111", suffix: "2" });
  const staff = await createStaff(vendor.vendorId);
  await configureStaffPasscode({
    vendorId: vendor.vendorId,
    resourceId: staff._id,
    passcode: "2222",
    actor,
  });
  await assert.rejects(
    configureOwnerPasscode({
      vendorId: vendor.vendorId,
      ownerCustomerId: vendor.customerId,
      passcode: "2222",
      actor,
    }),
    (error) => error.code === "quick_login_passcode_duplicate"
  );
  const persistedVendor = await DummyVendor.findById(vendor.vendorId)
    .select("+vendorLogin.passcodeHash")
    .lean();
  assert.equal(await bcrypt.compare("1111", persistedVendor.vendorLogin.passcodeHash), true);
});

test("the database unique index resolves concurrent duplicate staff configuration", async () => {
  const vendor = await createVendor();
  const first = await createStaff(vendor.vendorId, "First");
  const second = await createStaff(vendor.vendorId, "Second");
  const attempts = await Promise.allSettled([
    configureStaffPasscode({ vendorId: vendor.vendorId, resourceId: first._id, passcode: "3333", actor }),
    configureStaffPasscode({ vendorId: vendor.vendorId, resourceId: second._id, passcode: "3333", actor }),
  ]);

  assert.equal(attempts.filter((entry) => entry.status === "fulfilled").length, 1);
  const rejected = attempts.find((entry) => entry.status === "rejected");
  assert.equal(rejected.reason.code, "quick_login_passcode_duplicate");
  assert.equal(await VendorQuickLoginCredential.countDocuments({ configured: true }), 1);
});

test("concurrent owner and staff changes cannot claim the same vendor passcode", async () => {
  const vendor = await createVendor({ ownerPasscode: "1111" });
  const staff = await createStaff(vendor.vendorId);
  const attempts = await Promise.allSettled([
    configureOwnerPasscode({
      vendorId: vendor.vendorId,
      ownerCustomerId: vendor.customerId,
      passcode: "8888",
      actor,
    }),
    configureStaffPasscode({
      vendorId: vendor.vendorId,
      resourceId: staff._id,
      passcode: "8888",
      actor,
    }),
  ]);

  assert.equal(attempts.filter((entry) => entry.status === "fulfilled").length, 1);
  const rejected = attempts.find((entry) => entry.status === "rejected");
  assert.equal(rejected.reason.code, "quick_login_passcode_duplicate");
  assert.equal(await VendorQuickLoginCredential.countDocuments({ configured: true }), 1);
});

test("identical passcodes are allowed across vendors", async () => {
  const firstVendor = await createVendor({ suffix: "1" });
  const secondVendor = await createVendor({ suffix: "2" });
  const firstStaff = await createStaff(firstVendor.vendorId, "First");
  const secondStaff = await createStaff(secondVendor.vendorId, "Second");
  await configureStaffPasscode({ vendorId: firstVendor.vendorId, resourceId: firstStaff._id, passcode: "4444", actor });
  await configureStaffPasscode({ vendorId: secondVendor.vendorId, resourceId: secondStaff._id, passcode: "4444", actor });
  assert.equal(await VendorQuickLoginCredential.countDocuments({ configured: true }), 2);
});

test("reset and removal increment credential versions and release the old passcode", async () => {
  const vendor = await createVendor();
  const first = await createStaff(vendor.vendorId, "First");
  const second = await createStaff(vendor.vendorId, "Second");
  const initial = await configureStaffPasscode({ vendorId: vendor.vendorId, resourceId: first._id, passcode: "5555", actor });
  const reset = await configureStaffPasscode({ vendorId: vendor.vendorId, resourceId: first._id, passcode: "6666", actor });
  const removed = await removeStaffPasscode({ vendorId: vendor.vendorId, resourceId: first._id, actor });
  await configureStaffPasscode({ vendorId: vendor.vendorId, resourceId: second._id, passcode: "6666", actor });

  assert.equal(initial.credentialVersion, 1);
  assert.equal(reset.credentialVersion, 2);
  assert.equal(removed.credentialVersion, 3);
  const privateRemoved = await VendorQuickLoginCredential.findOne({ subjectId: first._id })
    .select("+passcodeHash +passcodeFingerprint")
    .lean();
  assert.equal(privateRemoved.configured, false);
  assert.equal(privateRemoved.passcodeHash, "");
  assert.equal(privateRemoved.passcodeFingerprint, null);
});

test("cross-vendor and unauthenticated staff credential requests are rejected", async () => {
  const firstVendor = await createVendor({ suffix: "1" });
  const secondVendor = await createVendor({ suffix: "2" });
  const secondStaff = await createStaff(secondVendor.vendorId);
  const firstToken = await createSessionToken({ vendor: firstVendor });

  const crossVendor = await request(app)
    .put(`/api/vendor-resources/${secondStaff._id}/quick-login-passcode`)
    .set("Authorization", `Bearer ${firstToken}`)
    .send({ passcode: "7777" });
  assert.equal(crossVendor.status, 403);

  const unauthenticated = await request(app)
    .put(`/api/vendor-resources/${secondStaff._id}/quick-login-passcode`)
    .send({ passcode: "7777" });
  assert.equal(unauthenticated.status, 401);
  assert.equal(await VendorQuickLoginCredential.countDocuments({}), 0);
});
