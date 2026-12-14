const assert = require("node:assert/strict");
const { after, before, beforeEach, test } = require("node:test");

process.env.JWT_SECRET = "staff-authentication-session-isolated-secret";

const bcrypt = require("bcrypt");
const express = require("express");
const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");
const request = require("supertest");
const { MongoMemoryReplSet } = require("mongodb-memory-server");

const AuthenticationThrottle = require("../models/AuthenticationThrottle");
const BillingSession = require("../models/BillingSession");
const Customer = require("../models/Customer");
const DummyVendor = require("../models/DummyVendor");
const Session = require("../models/Session");
const VendorResource = require("../models/VendorResource");
const VendorQuickLoginCredential = require("../models/VendorQuickLoginCredential");
const customerRoutes = require("../routes/customerRoutes");
const vendorResourceRoutes = require("../routes/vendorResourceRoutes");
const authenticationThrottleService = require("../services/authenticationThrottleService");
const {
  configureStaffPasscode,
  removeStaffPasscode,
} = require("../services/vendorQuickLoginCredentialService");
const { createPrincipalSession } = require("../services/vendorPrincipalSessionService");
const { requireVendorAccessFromExistingAuth } = require("../utils/vendorWriteAuth");
const { attachBillingOperator } = require("../services/billingOperatorAttributionService");

let replSet;
let app;
let sequence = 0;
const actor = { actorType: "OWNER", actorId: "690000000000000000000001" };

async function createVendor({ ownerPasscode = "" } = {}) {
  sequence += 1;
  const phone = `900000${String(sequence).padStart(4, "0")}`;
  const customer = await Customer.create({
    countryCode: "91",
    phone,
    fullNumber: `91${phone}`,
    displayName: "Owner",
  });
  const vendor = await DummyVendor.create({
    customerId: customer._id,
    categoryId: new mongoose.Types.ObjectId(),
    phone,
    businessName: `Staff Auth Test ${sequence}`,
    contactName: "Owner",
    status: "Active",
    vendorLogin: {
      passcodeHash: ownerPasscode ? await bcrypt.hash(ownerPasscode, 10) : "",
      passcodeUpdatedAt: ownerPasscode ? new Date() : null,
    },
  });
  return { customer, vendor, phone };
}

async function createStaff(
  vendorId,
  {
    name = "Reena",
    status = "Active",
    passcode = "0012",
    showInBillingStylistSelection = true,
    dashboardPermissions = [],
  } = {}
) {
  const staff = await VendorResource.create({
    vendorId,
    name,
    role: "Manager",
    status,
    showInBillingStylistSelection,
    dashboardPermissions,
  });
  if (passcode) {
    await configureStaffPasscode({ vendorId, resourceId: staff._id, passcode, actor });
  }
  return staff;
}

function login(vendorContext, passcode) {
  return request(app).post("/api/customers/vendor-passcode-login").send({
    countryCode: "91",
    phone: vendorContext.phone,
    vendorId: String(vendorContext.vendor._id),
    categoryId: String(vendorContext.vendor.categoryId),
    passcode,
  });
}

before(async () => {
  replSet = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: "wiredTiger" } });
  await mongoose.connect(replSet.getUri(), { dbName: "staff-authentication-session-tests" });
  for (const Model of [
    AuthenticationThrottle,
    BillingSession,
    Customer,
    DummyVendor,
    Session,
    VendorResource,
    VendorQuickLoginCredential,
  ]) {
    await Model.createCollection();
    await Model.createIndexes();
  }
  app = express();
  app.set("trust proxy", false);
  app.use(express.json());
  app.use("/api/customers", customerRoutes);
  app.get(
    "/api/vendor/dashboard/summary",
    requireVendorAccessFromExistingAuth((req) => req.query.vendorId),
    (req, res) => res.json({ success: true, permissionId: req.vendorWriteAuth.permissionId || "owner" })
  );
  app.get(
    "/api/vendor/expenses/:vendorId/test-access",
    requireVendorAccessFromExistingAuth((req) => req.params.vendorId),
    (req, res) => res.json({ success: true, permissionId: req.vendorWriteAuth.permissionId || "owner" })
  );
  const supportingRoute = (req, res) => res.json({
    success: true,
    permissionId: req.vendorWriteAuth.permissionId || "owner",
  });
  app.get(
    "/api/vendor/inventory/:vendorId/retail-catalog",
    requireVendorAccessFromExistingAuth((req) => req.params.vendorId),
    supportingRoute
  );
  app.post(
    "/api/vendor/inventory/:vendorId/consumption-preview",
    requireVendorAccessFromExistingAuth((req) => req.params.vendorId),
    supportingRoute
  );
  app.post(
    "/api/vendor/inventory/:vendorId/products",
    requireVendorAccessFromExistingAuth((req) => req.params.vendorId),
    supportingRoute
  );
  app.get(
    "/api/vendor/gst-settings/:vendorId",
    requireVendorAccessFromExistingAuth((req) => req.params.vendorId),
    supportingRoute
  );
  app.patch(
    "/api/vendor/gst-settings/:vendorId",
    requireVendorAccessFromExistingAuth((req) => req.params.vendorId),
    supportingRoute
  );
  app.post(
    "/api/billing/complete",
    requireVendorAccessFromExistingAuth((req) => req.body.vendorId),
    attachBillingOperator,
    async (req, res) => {
      const bill = await BillingSession.create({ vendorId: req.body.vendorId, status: "ACTIVE" });
      const completed = await BillingSession.findOneAndUpdate(
        { _id: bill._id, status: "ACTIVE" },
        { $set: { status: "COMPLETED", completedAt: new Date(), billedBy: req.billingOperator } },
        { new: true, runValidators: true }
      ).lean();
      res.json({ success: true, billedBy: completed.billedBy });
    }
  );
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

test("configured active staff can log in without separate activation and preserves leading-zero identity", async () => {
  const context = await createVendor();
  const staff = await createStaff(context.vendor._id, { showInBillingStylistSelection: false });
  const response = await login(context, "0012");
  assert.equal(response.status, 200);
  assert.equal(response.body.role, "staff");
  assert.equal(response.body.actor.type, "STAFF");
  assert.equal(response.body.actor.id, String(staff._id));
  assert.equal(response.body.session.authMethod, "STAFF_PASSCODE");
  assert.equal(response.body.session.principalType, "STAFF");
  assert.equal(response.body.token.includes("0012"), false);
  const decoded = jwt.verify(response.body.token, process.env.JWT_SECRET);
  assert.equal(decoded.principalType, "STAFF");
  assert.equal(decoded.principalId, String(staff._id));
  assert.equal(decoded.customerId, undefined);
  assert.equal(response.body.session.userId, undefined);
});

test("owner, different staff, and admin sessions remain active independently", async () => {
  const context = await createVendor({ ownerPasscode: "7777" });
  const first = await createStaff(context.vendor._id, { name: "First", passcode: "1111" });
  const second = await createStaff(context.vendor._id, { name: "Second", passcode: "2222" });
  const ownerLogin = await login(context, "7777");
  const firstLogin = await login(context, "1111");
  const secondLogin = await login(context, "2222");
  assert.equal(ownerLogin.status, 200);
  assert.equal(firstLogin.status, 200);
  assert.equal(secondLogin.status, 200);

  const admin = await Session.create({
    userId: context.customer._id,
    vendorId: String(context.vendor._id),
    categoryId: String(context.vendor.categoryId),
    authMethod: "ADMIN_IMPERSONATION",
    principalType: "ADMIN",
    principalId: "admin-1",
    actorType: "ADMIN",
    actorId: "admin-1",
    expiryTime: new Date(Date.now() + 60_000),
    isActive: true,
  });

  const active = await Session.find({ vendorId: String(context.vendor._id), isActive: true }).lean();
  assert.equal(active.some((row) => row.principalType === "OWNER"), true);
  assert.equal(active.some((row) => String(row.principalId) === String(first._id)), true);
  assert.equal(active.some((row) => String(row.principalId) === String(second._id)), true);
  assert.equal(active.some((row) => String(row._id) === String(admin._id)), true);

  await request(app).post("/api/customers/logout").send({ token: firstLogin.body.token }).expect(200);
  const ownerStatus = await request(app)
    .post("/api/customers/session-status-token")
    .send({ token: ownerLogin.body.token });
  const secondStatus = await request(app)
    .post("/api/customers/session-status-token")
    .send({ token: secondLogin.body.token });
  assert.equal(ownerStatus.body.status, "active");
  assert.equal(secondStatus.body.status, "active");
  const adminAfterStaffLogout = await Session.findById(admin._id).lean();
  assert.equal(adminAfterStaffLogout.isActive, true);
});

test("same-staff concurrent login leaves one active session and replaces the earlier token", async () => {
  const context = await createVendor();
  const staff = await createStaff(context.vendor._id, { passcode: "3333" });
  const responses = await Promise.all([login(context, "3333"), login(context, "3333")]);
  assert.equal(responses.every((response) => response.status === 200), true);
  const active = await Session.find({
    vendorId: String(context.vendor._id),
    principalType: "STAFF",
    principalId: String(staff._id),
    isActive: true,
  }).lean();
  assert.equal(active.length, 1);
  const statuses = await Promise.all(responses.map((response) =>
    request(app).post("/api/customers/session-status-token").send({ token: response.body.token })
  ));
  assert.equal(statuses.filter((response) => response.body.status === "active").length, 1);
});

test("owner OTP and Quick Login replace the same owner principal without affecting staff", async () => {
  const context = await createVendor({ ownerPasscode: "1212" });
  const staff = await createStaff(context.vendor._id, { passcode: "3434" });
  const otpSession = await createPrincipalSession({
    ownerCustomerId: context.customer._id,
    vendorId: context.vendor._id,
    categoryId: context.vendor.categoryId,
    authMethod: "OTP",
    principalType: "OWNER",
    principalId: context.customer._id,
    actorName: "Owner",
  });
  const staffLogin = await login(context, "3434");
  const quickLogin = await login(context, "1212");
  assert.equal(quickLogin.status, 200);

  const oldOwnerStatus = await request(app)
    .post("/api/customers/session-status-token")
    .send({ token: otpSession.token });
  const staffStatus = await request(app)
    .post("/api/customers/session-status-token")
    .send({ token: staffLogin.body.token });
  assert.equal(oldOwnerStatus.body.status, "no_session");
  assert.equal(staffStatus.body.status, "active");
  assert.equal(
    await Session.countDocuments({
      vendorId: String(context.vendor._id),
      principalType: "OWNER",
      isActive: true,
    }),
    1
  );
  assert.equal(
    await Session.countDocuments({
      vendorId: String(context.vendor._id),
      principalType: "STAFF",
      principalId: String(staff._id),
      isActive: true,
    }),
    1
  );
});

test("expired staff sessions are rejected and deactivated independently", async () => {
  const context = await createVendor();
  const staff = await createStaff(context.vendor._id, { passcode: "5656" });
  const staffLogin = await login(context, "5656");
  await Session.updateOne(
    { _id: staffLogin.body.session._id },
    { $set: { expiryTime: new Date(Date.now() - 1000) } }
  );
  const expired = await request(app)
    .post("/api/customers/session-status-token")
    .send({ token: staffLogin.body.token });
  assert.equal(expired.body.status, "expired");
  const persisted = await Session.findById(staffLogin.body.session._id).lean();
  assert.equal(persisted.isActive, false);
  assert.equal(String(persisted.principalId), String(staff._id));
});

test("passcode reset, removal, and staff deactivation revoke only that staff principal", async () => {
  const context = await createVendor({ ownerPasscode: "7777" });
  const staff = await createStaff(context.vendor._id, { passcode: "4444" });
  const owner = await login(context, "7777");
  const staffLogin = await login(context, "4444");
  await configureStaffPasscode({
    vendorId: context.vendor._id,
    resourceId: staff._id,
    passcode: "5555",
    actor,
  });
  const revoked = await request(app)
    .post("/api/customers/session-status-token")
    .send({ token: staffLogin.body.token });
  const ownerStillActive = await request(app)
    .post("/api/customers/session-status-token")
    .send({ token: owner.body.token });
  assert.notEqual(revoked.body.status, "active");
  assert.equal(ownerStillActive.body.status, "active");

  const resetLogin = await login(context, "5555");
  assert.equal(resetLogin.status, 200);
  await removeStaffPasscode({ vendorId: context.vendor._id, resourceId: staff._id, actor });
  const removed = await request(app)
    .post("/api/customers/session-status-token")
    .send({ token: resetLogin.body.token });
  assert.notEqual(removed.body.status, "active");
  const removedLogin = await login(context, "5555");
  assert.equal(removedLogin.status, 401);
  assert.equal(removedLogin.body.message, "Invalid mobile number or passcode.");

  await configureStaffPasscode({ vendorId: context.vendor._id, resourceId: staff._id, passcode: "6666", actor });
  const activeLogin = await login(context, "6666");
  await VendorResource.updateOne({ _id: staff._id }, { $set: { status: "Inactive" } });
  const inactive = await request(app)
    .post("/api/customers/session-status-token")
    .send({ token: activeLogin.body.token });
  assert.equal(inactive.body.status, "revoked");
  const inactiveLogin = await login(context, "6666");
  assert.equal(inactiveLogin.status, 401);
  assert.equal(inactiveLogin.body.message, "Invalid mobile number or passcode.");
});

test("staff tokens cannot cross vendors or pass existing owner authorization", async () => {
  const first = await createVendor();
  const second = await createVendor();
  const staff = await createStaff(first.vendor._id, { passcode: "8888" });
  const staffLogin = await login(first, "8888");
  assert.equal(staffLogin.status, 200);

  const ownContext = await request(app)
    .get("/api/customers/session-context")
    .set("Authorization", `Bearer ${staffLogin.body.token}`);
  assert.equal(ownContext.status, 200);
  assert.equal(ownContext.body.role, "staff");
  assert.equal(ownContext.body.customer, null);
  assert.deepEqual(ownContext.body.actor, {
    type: "STAFF",
    id: String(staff._id),
    name: "Reena",
    designation: "Manager",
  });

  const ownerOperation = await request(app)
    .post("/api/customers/vendor-passcode")
    .set("Authorization", `Bearer ${staffLogin.body.token}`)
    .send({ passcode: "9999", confirmPasscode: "9999" });
  assert.equal(ownerOperation.status, 403);

  const foreignStaffList = await request(app)
    .get(`/api/vendor-resources?vendorId=${second.vendor._id}`)
    .set("Authorization", `Bearer ${staffLogin.body.token}`);
  assert.equal(foreignStaffList.status, 403);

  const foreignContext = await createPrincipalSession({
    ownerCustomerId: second.customer._id,
    vendorId: second.vendor._id,
    categoryId: second.vendor.categoryId,
    authMethod: "PASSCODE",
    principalType: "OWNER",
    principalId: second.customer._id,
    actorName: "Owner",
  });
  const mismatched = await request(app)
    .get("/api/customers/session-context")
    .set("Authorization", `Bearer ${foreignContext.token}`);
  assert.equal(mismatched.body.vendor._id, String(second.vendor._id));
  assert.equal(mismatched.body.actor.type, "OWNER");
  assert.equal(mismatched.body.actor.name, "Owner");
  assert.equal(mismatched.body.actor.designation, "Owner");
});

test("staff permissions default to none and grants or removals apply to an active session", async () => {
  const context = await createVendor();
  const staff = await createStaff(context.vendor._id, { passcode: "2323" });
  const staffLogin = await login(context, "2323");
  assert.equal(staffLogin.status, 200);
  assert.deepEqual(staffLogin.body.permissions, []);

  const initiallyDenied = await request(app)
    .get(`/api/vendor/dashboard/summary?vendorId=${context.vendor._id}`)
    .set("Authorization", `Bearer ${staffLogin.body.token}`);
  assert.equal(initiallyDenied.status, 403);
  assert.equal(initiallyDenied.body.code, "staff_permission_required");

  const owner = await createPrincipalSession({
    ownerCustomerId: context.customer._id,
    vendorId: context.vendor._id,
    categoryId: context.vendor.categoryId,
    authMethod: "OTP",
    principalType: "OWNER",
    principalId: context.customer._id,
    actorName: "Owner",
  });
  const granted = await request(app)
    .put(`/api/vendor-resources/${staff._id}/access-permissions`)
    .set("Authorization", `Bearer ${owner.token}`)
    .send({ permissions: ["dashboard", "expenses", "quick-billing"] });
  assert.equal(granted.status, 200);
  assert.deepEqual(granted.body.permissions, ["dashboard", "expenses", "quick-billing"]);

  const allowedWithoutRelogin = await request(app)
    .get(`/api/vendor/dashboard/summary?vendorId=${context.vendor._id}`)
    .set("Authorization", `Bearer ${staffLogin.body.token}`);
  assert.equal(allowedWithoutRelogin.status, 200);
  assert.equal(allowedWithoutRelogin.body.permissionId, "dashboard");

  const expenseAllowed = await request(app)
    .get(`/api/vendor/expenses/${context.vendor._id}/test-access`)
    .set("Authorization", `Bearer ${staffLogin.body.token}`);
  assert.equal(expenseAllowed.status, 200);
  assert.equal(expenseAllowed.body.permissionId, "expenses");

  const supportingStaffList = await request(app)
    .get(`/api/vendor-resources?vendorId=${context.vendor._id}`)
    .set("Authorization", `Bearer ${staffLogin.body.token}`);
  assert.equal(supportingStaffList.status, 200);
  assert.equal(supportingStaffList.body.length, 1);
  assert.equal(supportingStaffList.body[0].name, "Reena");
  assert.equal(supportingStaffList.body[0].dashboardPermissions, undefined);
  assert.equal(supportingStaffList.body[0].incentivePlan, undefined);
  assert.equal(supportingStaffList.body[0].quickLoginPasscodeConfigured, undefined);

  await request(app)
    .put(`/api/vendor-resources/${staff._id}/access-permissions`)
    .set("Authorization", `Bearer ${owner.token}`)
    .send({ permissions: [] })
    .expect(200);
  const removedDuringSession = await request(app)
    .get(`/api/vendor/dashboard/summary?vendorId=${context.vendor._id}`)
    .set("Authorization", `Bearer ${staffLogin.body.token}`);
  assert.equal(removedDuringSession.status, 403);
});

test("different staff retain independent permissions and permission management stays owner-admin only", async () => {
  const context = await createVendor();
  const dashboardStaff = await createStaff(context.vendor._id, {
    name: "Dashboard Staff",
    passcode: "2424",
    dashboardPermissions: ["dashboard"],
  });
  const expenseStaff = await createStaff(context.vendor._id, {
    name: "Expense Staff",
    passcode: "2525",
    dashboardPermissions: ["expenses", "staff"],
  });
  const dashboardLogin = await login(context, "2424");
  const expenseLogin = await login(context, "2525");

  await request(app)
    .get(`/api/vendor/dashboard/summary?vendorId=${context.vendor._id}`)
    .set("Authorization", `Bearer ${dashboardLogin.body.token}`)
    .expect(200);
  await request(app)
    .get(`/api/vendor/expenses/${context.vendor._id}/test-access`)
    .set("Authorization", `Bearer ${dashboardLogin.body.token}`)
    .expect(403);
  await request(app)
    .get(`/api/vendor/expenses/${context.vendor._id}/test-access`)
    .set("Authorization", `Bearer ${expenseLogin.body.token}`)
    .expect(200);

  const staffMutation = await request(app)
    .put(`/api/vendor-resources/${dashboardStaff._id}/access-permissions`)
    .set("Authorization", `Bearer ${expenseLogin.body.token}`)
    .send({ permissions: ["dashboard", "expenses"] });
  assert.equal(staffMutation.status, 403);
  assert.equal(staffMutation.body.code, "staff_access_manager_required");

  const persisted = await VendorResource.findById(expenseStaff._id).lean();
  assert.deepEqual(persisted.dashboardPermissions, ["expenses", "staff"]);
  const relogin = await login(context, "2525");
  assert.deepEqual(relogin.body.permissions, ["expenses", "staff"]);
});

test("staff with Quick Billing, Appointments and Enquiries can bill with staff attribution but cannot manage support data", async () => {
  const context = await createVendor();
  const staff = await createStaff(context.vendor._id, {
    name: "Raju",
    passcode: "2828",
    dashboardPermissions: ["quick-billing", "appointments", "enquiries"],
  });
  await VendorResource.updateOne(
    { _id: staff._id },
    { $set: { role: "Manager" } }
  );
  const staffLogin = await login(context, "2828");
  assert.equal(staffLogin.status, 200);
  const authorization = { Authorization: `Bearer ${staffLogin.body.token}` };

  const retail = await request(app)
    .get(`/api/vendor/inventory/${context.vendor._id}/retail-catalog`)
    .set(authorization);
  const consumption = await request(app)
    .post(`/api/vendor/inventory/${context.vendor._id}/consumption-preview`)
    .set(authorization);
  const gst = await request(app)
    .get(`/api/vendor/gst-settings/${context.vendor._id}`)
    .set(authorization);
  assert.equal(retail.status, 200);
  assert.equal(consumption.status, 200);
  assert.equal(gst.status, 200);
  assert.equal(retail.body.permissionId, "quick-billing");

  await request(app)
    .post(`/api/vendor/inventory/${context.vendor._id}/products`)
    .set(authorization)
    .expect(403);
  await request(app)
    .patch(`/api/vendor/gst-settings/${context.vendor._id}`)
    .set(authorization)
    .expect(403);
  await request(app)
    .get(`/api/vendor/expenses/${context.vendor._id}/test-access`)
    .set(authorization)
    .expect(403);

  const completion = await request(app)
    .post("/api/billing/complete")
    .set(authorization)
    .send({
      vendorId: String(context.vendor._id),
      billedBy: { actorType: "OWNER", actorId: "forged-owner" },
    });
  assert.equal(completion.status, 200);
  assert.equal(completion.body.billedBy.actorType, "STAFF");
  assert.equal(completion.body.billedBy.actorId, String(staff._id));
  assert.equal(completion.body.billedBy.actorName, "Raju");
  assert.equal(completion.body.billedBy.designation, "Manager");
  assert.equal(completion.body.billedBy.authMethod, "STAFF_PASSCODE");
});

test("permission management rejects unknown permissions and cross-vendor owner access", async () => {
  const first = await createVendor();
  const second = await createVendor();
  const firstStaff = await createStaff(first.vendor._id, { passcode: "2626" });
  const secondOwner = await createPrincipalSession({
    ownerCustomerId: second.customer._id,
    vendorId: second.vendor._id,
    categoryId: second.vendor.categoryId,
    authMethod: "OTP",
    principalType: "OWNER",
    principalId: second.customer._id,
    actorName: "Other Owner",
  });
  const crossVendor = await request(app)
    .put(`/api/vendor-resources/${firstStaff._id}/access-permissions`)
    .set("Authorization", `Bearer ${secondOwner.token}`)
    .send({ permissions: ["dashboard"] });
  assert.equal(crossVendor.status, 403);

  const firstOwner = await createPrincipalSession({
    ownerCustomerId: first.customer._id,
    vendorId: first.vendor._id,
    categoryId: first.vendor.categoryId,
    authMethod: "OTP",
    principalType: "OWNER",
    principalId: first.customer._id,
    actorName: "Owner",
  });
  const invalid = await request(app)
    .put(`/api/vendor-resources/${firstStaff._id}/access-permissions`)
    .set("Authorization", `Bearer ${firstOwner.token}`)
    .send({ permissions: ["future-unregistered-screen"] });
  assert.equal(invalid.status, 400);
  assert.equal(invalid.body.code, "invalid_dashboard_permissions");
  const unchanged = await VendorResource.findById(firstStaff._id).lean();
  assert.deepEqual(unchanged.dashboardPermissions, []);
});

test("authorized Admin impersonation can manage staff access for its scoped vendor", async () => {
  const context = await createVendor();
  const staff = await createStaff(context.vendor._id, { passcode: "2727" });
  const adminId = "admin-access-manager";
  const session = await Session.create({
    userId: context.customer._id,
    vendorId: String(context.vendor._id),
    categoryId: String(context.vendor.categoryId),
    authMethod: "ADMIN_IMPERSONATION",
    principalType: "ADMIN",
    principalId: adminId,
    actorType: "ADMIN",
    actorId: adminId,
    actorName: "YNOT Admin",
    expiryTime: new Date(Date.now() + 60_000),
    isActive: true,
  });
  const token = jwt.sign({
    customerId: String(context.customer._id),
    vendorId: String(context.vendor._id),
    categoryId: String(context.vendor.categoryId),
    sessionId: String(session._id),
    authMethod: "ADMIN_IMPERSONATION",
    principalType: "ADMIN",
    principalId: adminId,
  }, process.env.JWT_SECRET, { expiresIn: "1h" });

  const response = await request(app)
    .put(`/api/vendor-resources/${staff._id}/access-permissions`)
    .set("Authorization", `Bearer ${token}`)
    .send({ permissions: ["appointments", "customer-analytics"] });
  assert.equal(response.status, 200);
  assert.deepEqual(response.body.permissions, ["appointments", "customer-analytics"]);

  const contextResponse = await request(app)
    .get("/api/customers/session-context")
    .set("Authorization", `Bearer ${token}`);
  assert.equal(contextResponse.status, 200);
  assert.deepEqual(contextResponse.body.actor, {
    type: "ADMIN",
    id: adminId,
    name: "YNOT Admin",
    designation: "YNOT Admin",
  });
});

test("Mongo-backed counters enforce an IP limit across concurrent application workers", async () => {
  const calls = await Promise.allSettled(Array.from({ length: 11 }, () =>
    authenticationThrottleService.consumeVendorPasscodeAttempt({
      vendorId: new mongoose.Types.ObjectId(),
      ipAddress: "203.0.113.10",
    })
  ));
  const rejected = calls.filter((result) => result.status === "rejected");
  assert.equal(rejected.length, 1);
  assert.equal(rejected[0].reason.code, "rate_limited");
  assert.equal(await AuthenticationThrottle.countDocuments({ scope: "vendor_passcode_ip" }), 1);

  const vendorId = new mongoose.Types.ObjectId();
  const vendorCalls = await Promise.allSettled(Array.from({ length: 31 }, (_value, index) =>
    authenticationThrottleService.consumeVendorPasscodeAttempt({
      vendorId,
      ipAddress: `198.51.100.${index + 1}`,
    })
  ));
  const vendorRejected = vendorCalls.filter((result) => result.status === "rejected");
  assert.equal(vendorRejected.length, 1);
  assert.equal(vendorRejected[0].reason.code, "rate_limited");
});
