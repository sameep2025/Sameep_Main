const assert = require("node:assert/strict");
const { after, before, beforeEach, test } = require("node:test");

process.env.JWT_SECRET = "staff-attendance-isolated-test-secret";

const express = require("express");
const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");
const request = require("supertest");
const { MongoMemoryReplSet } = require("mongodb-memory-server");

const DummyVendor = require("../models/DummyVendor");
const Session = require("../models/Session");
const StaffAttendance = require("../models/StaffAttendance");
const VendorQuickLoginCredential = require("../models/VendorQuickLoginCredential");
const VendorResource = require("../models/VendorResource");
const attendanceRoutes = require("../routes/vendorAttendanceRoutes");
const resourceRoutes = require("../routes/vendorResourceRoutes");
const {
  effectiveJoiningDate,
  getMonthlyAttendanceReport,
  getIstDateKey,
  lifecycleForDate,
  monthDateKeys,
  parseMonthKey,
  validateAttendanceInput,
} = require("../services/staffAttendanceService");

let app;
let replSet;

async function createVendor(suffix = "1") {
  const customerId = new mongoose.Types.ObjectId();
  const vendor = await DummyVendor.create({
    customerId,
    categoryId: new mongoose.Types.ObjectId(),
    phone: `900000000${suffix}`,
    businessName: `Attendance Test ${suffix}`,
    contactName: "Owner",
    status: "Active",
  });
  return { customerId, vendor };
}

async function createStaff(vendorId, overrides = {}) {
  return VendorResource.create({
    vendorId,
    name: overrides.name || "Asha",
    role: overrides.role || "Stylist",
    status: overrides.status || "Active",
    joiningDate: overrides.joiningDate || "2020-01-01",
    showInBillingStylistSelection: overrides.showInBillingStylistSelection ?? true,
    dashboardPermissions: overrides.dashboardPermissions || [],
    ...(overrides.lifecycleHistory ? { lifecycleHistory: overrides.lifecycleHistory } : {}),
  });
}

async function ownerToken(context, { actorType = "OWNER", authMethod = "OTP" } = {}) {
  const session = await Session.create({
    userId: context.customerId,
    vendorId: String(context.vendor._id),
    categoryId: String(context.vendor.categoryId),
    authMethod,
    principalType: actorType,
    principalId: String(context.customerId),
    actorType,
    actorId: actorType === "ADMIN" ? "admin-session" : String(context.customerId),
    actorName: actorType === "ADMIN" ? "YNOT Admin" : "Owner",
    expiryTime: new Date(Date.now() + 60 * 60 * 1000),
  });
  return jwt.sign({
    customerId: String(context.customerId),
    vendorId: String(context.vendor._id),
    categoryId: String(context.vendor.categoryId),
    sessionId: String(session._id),
  }, process.env.JWT_SECRET, { expiresIn: "1h" });
}

async function staffToken(context, staff, permissions) {
  staff.dashboardPermissions = permissions;
  await staff.save();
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
    { adminId: "attendance-admin", email: "admin@ynot.example" },
    process.env.JWT_SECRET,
    { expiresIn: "1h" }
  );
}

function auth(token) {
  return { Authorization: `Bearer ${token}` };
}

function lifecycleEvent(status, effectiveDate) {
  return {
    status,
    effectiveDate,
    changedAt: new Date(`${effectiveDate}T06:00:00.000Z`),
    changedBy: { actorType: "OWNER", actorId: "owner", actorName: "Owner" },
  };
}

before(async () => {
  replSet = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: "wiredTiger" } });
  await mongoose.connect(replSet.getUri(), { dbName: "staff-attendance-tests" });
  for (const Model of [DummyVendor, Session, StaffAttendance, VendorQuickLoginCredential, VendorResource]) {
    await Model.createCollection();
    await Model.createIndexes();
  }
  app = express();
  app.use(express.json());
  app.use("/api/vendor/attendance", attendanceRoutes);
  app.use("/api/vendor-resources", resourceRoutes);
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

test("owner, admin and permitted staff are authorized while other staff and vendors are denied", async () => {
  const first = await createVendor("1");
  const second = await createVendor("2");
  const staff = await createStaff(first.vendor._id);
  const owner = await ownerToken(first);
  const permitted = await staffToken(first, staff, ["staff-attendance"]);

  await request(app).get(`/api/vendor/attendance/${first.vendor._id}/daily?date=2026-12-01`)
    .set(auth(owner)).expect(200);
  await request(app).get(`/api/vendor/attendance/${first.vendor._id}/daily?date=2026-12-01`)
    .set(auth(adminToken())).expect(200);
  await request(app).get(`/api/vendor/attendance/${first.vendor._id}/daily?date=2026-12-01`)
    .set(auth(permitted)).expect(200);

  const deniedStaff = await createStaff(first.vendor._id, { name: "Denied" });
  const denied = await staffToken(first, deniedStaff, ["appointments"]);
  const deniedResponse = await request(app)
    .get(`/api/vendor/attendance/${first.vendor._id}/daily?date=2026-12-01`)
    .set(auth(denied));
  assert.equal(deniedResponse.status, 403);
  assert.equal(deniedResponse.body.code, "staff_permission_required");

  const crossVendor = await request(app)
    .get(`/api/vendor/attendance/${second.vendor._id}/daily?date=2026-12-01`)
    .set(auth(permitted));
  assert.equal(crossVendor.status, 403);
  assert.equal(crossVendor.body.code, "vendor_mismatch");
});

test("strict calendar and timing validation is timezone-independent", () => {
  assert.equal(getIstDateKey(new Date("2026-12-31T20:00:00.000Z")), "2027-01-01");
  assert.equal(validateAttendanceInput(
    { status: "PRESENT", timeInMinutes: 540, timeOutMinutes: 600 },
    { attendanceDate: "2024-02-29", now: new Date("2024-02-29T06:00:00Z") }
  ).workingMinutes, 60);
  assert.equal(validateAttendanceInput(
    { status: "HALF_DAY", timeInMinutes: 600 },
    { attendanceDate: "2024-02-29", now: new Date("2024-02-29T06:00:00Z") }
  ).workingMinutes, null);
  assert.throws(
    () => validateAttendanceInput(
      { status: "PRESENT", timeOutMinutes: 600 },
      { attendanceDate: "2024-02-29", now: new Date("2024-02-29T06:00:00Z") }
    ),
    (error) => error.code === "attendance_time_in_required"
  );
  assert.throws(
    () => validateAttendanceInput(
      { status: "PRESENT", timeInMinutes: 600, timeOutMinutes: 500 },
      { attendanceDate: "2024-02-29", now: new Date("2024-02-29T06:00:00Z") }
    ),
    (error) => error.code === "attendance_overnight_not_supported"
  );
  assert.throws(
    () => validateAttendanceInput(
      { status: "LEAVE", timeInMinutes: 600 },
      { attendanceDate: "2024-02-29", now: new Date("2024-02-29T06:00:00Z") }
    ),
    (error) => error.code === "attendance_times_not_allowed"
  );
  const currentTime = validateAttendanceInput(
    { status: "PRESENT", currentTimeField: "timeInMinutes" },
    { attendanceDate: "2026-12-25", now: new Date("2026-12-25T06:00:00Z") }
  );
  assert.equal(currentTime.timeInMinutes, 690);
  assert.throws(
    () => validateAttendanceInput(
      { status: "PRESENT", currentTimeField: "timeInMinutes" },
      { attendanceDate: "2026-12-24", now: new Date("2026-12-25T06:00:00Z") }
    ),
    (error) => error.code === "current_time_date_mismatch"
  );
});

test("individual attendance supports every status, optimistic updates, soft reset and reset reuse", async () => {
  const context = await createVendor();
  const staff = await createStaff(context.vendor._id, { showInBillingStylistSelection: false });
  const token = await ownerToken(context);
  const base = `/api/vendor/attendance/${context.vendor._id}/staff/${staff._id}/date/2026-12-01`;

  const created = await request(app).put(base).set(auth(token)).send({
    status: "PRESENT", timeInMinutes: 540, timeOutMinutes: 1020, remarks: "Full shift",
  }).expect(200);
  assert.equal(created.body.attendance.workingMinutes, 480);
  assert.equal(created.body.attendance.version, 0);
  assert.equal(created.body.attendance.createdBy.actorType, "OWNER");

  const stale = await request(app).put(base).set(auth(token)).send({
    status: "HALF_DAY", expectedVersion: 7,
  });
  assert.equal(stale.status, 409);

  const updated = await request(app).put(base).set(auth(token)).send({
    status: "HALF_DAY", timeInMinutes: 600, expectedVersion: 0,
  }).expect(200);
  assert.equal(updated.body.attendance.workingMinutes, null);

  const reset = await request(app).delete(base).set(auth(token)).send({ expectedVersion: 1 }).expect(200);
  assert.equal(reset.body.attendance.status, "NOT_MARKED");
  assert.equal(reset.body.attendance.resetAudit.previousStatus, "HALF_DAY");

  const rerecorded = await request(app).put(base).set(auth(token)).send({
    status: "ABSENT", expectedVersion: 2,
  }).expect(200);
  assert.equal(rerecorded.body.attendance.status, "ABSENT");
  assert.equal(rerecorded.body.attendance.isReset, false);
  assert.equal(await StaffAttendance.countDocuments({}), 1);

  for (const status of ["LEAVE", "PAID_HOLIDAY"]) {
    const row = await createStaff(context.vendor._id, { name: status });
    await request(app)
      .put(`/api/vendor/attendance/${context.vendor._id}/staff/${row._id}/date/2026-12-01`)
      .set(auth(token)).send({ status }).expect(200);
  }
});

test("future, joining-date and invalid-date rules are enforced", async () => {
  const context = await createVendor();
  const staff = await createStaff(context.vendor._id, { joiningDate: "2026-01-01" });
  const token = await ownerToken(context);
  const prefix = `/api/vendor/attendance/${context.vendor._id}/staff/${staff._id}/date`;

  assert.equal((await request(app).put(`${prefix}/2025-12-31`).set(auth(token)).send({ status: "PRESENT" })).status, 409);
  assert.equal((await request(app).put(`${prefix}/2026-02-29`).set(auth(token)).send({ status: "PRESENT" })).status, 400);
  assert.equal((await request(app).put(`${prefix}/2099-01-01`).set(auth(token)).send({ status: "PRESENT" })).status, 400);
  await request(app).put(`${prefix}/2099-01-01`).set(auth(token)).send({ status: "LEAVE" }).expect(200);

  const futureJoining = await request(app)
    .post("/api/vendor-resources")
    .set(auth(token))
    .send({ vendorId: String(context.vendor._id), name: "Future", role: "Staff", joiningDate: "2099-01-01" });
  assert.equal(futureJoining.status, 400);
  assert.equal(futureJoining.body.code, "future_staff_joining_date");

  await request(app).put(`${prefix}/2026-12-01`).set(auth(token)).send({ status: "PRESENT" }).expect(200);
  const conflictingCorrection = await request(app)
    .put(`/api/vendor-resources/${staff._id}`)
    .set(auth(token))
    .send({ joiningDate: "2026-12-02" });
  assert.equal(conflictingCorrection.status, 409);
  assert.equal(conflictingCorrection.body.code, "joining_date_conflicts_with_attendance");
  await request(app)
    .put(`/api/vendor-resources/${staff._id}`)
    .set(auth(token))
    .send({ joiningDate: "2019-01-01" })
    .expect(200);
});

test("legacy lifecycle history stays unknown while new status transitions are date-effective", async () => {
  const context = await createVendor();
  const legacy = await createStaff(context.vendor._id);
  const historical = lifecycleForDate(legacy.toObject(), "2025-01-01", { todayKey: "2026-12-25" });
  assert.equal(historical.known, false);
  assert.equal(historical.eligible, true);
  const noJoiningDate = await VendorResource.create({
    vendorId: context.vendor._id,
    name: "Created-at fallback",
    role: "Staff",
  });
  assert.equal(effectiveJoiningDate(noJoiningDate), getIstDateKey(noJoiningDate.createdAt));

  const token = await ownerToken(context);
  const created = await request(app).post("/api/vendor-resources").set(auth(token)).send({
    vendorId: String(context.vendor._id), name: "Lifecycle", role: "Manager", joiningDate: "2020-01-01",
  }).expect(200);
  assert.equal(created.body.lifecycleHistory.length, 1);
  assert.equal(created.body.lifecycleHistory[0].status, "Active");

  const today = getIstDateKey();
  const attendanceUrl = `/api/vendor/attendance/${context.vendor._id}/staff/${created.body._id}/date/${today}`;
  await request(app).put(attendanceUrl).set(auth(token)).send({ status: "PRESENT" }).expect(200);
  await request(app).put(`/api/vendor-resources/${created.body._id}`).set(auth(token)).send({ status: "Inactive" }).expect(200);
  await request(app).put(attendanceUrl).set(auth(token)).send({ status: "ABSENT", expectedVersion: 0 }).expect(200);
  const inactiveAttempt = await request(app)
    .put(`/api/vendor/attendance/${context.vendor._id}/staff/${created.body._id}/date/2099-01-01`)
    .set(auth(token)).send({ status: "LEAVE" });
  assert.equal(inactiveAttempt.status, 409);
  const reactivated = await request(app).put(`/api/vendor-resources/${created.body._id}/activate`)
    .set(auth(token)).send({}).expect(200);
  assert.equal(reactivated.body.lifecycleHistory.length, 3);
  const current = lifecycleForDate(reactivated.body, today, { todayKey: today });
  assert.equal(current.known, true);
  assert.equal(current.eligible, true);
});

test("daily response reports logical Not Marked and uncertain historical eligibility", async () => {
  const context = await createVendor();
  const staff = await createStaff(context.vendor._id);
  const token = await ownerToken(context);
  const response = await request(app)
    .get(`/api/vendor/attendance/${context.vendor._id}/daily?date=2025-01-01`)
    .set(auth(token)).expect(200);
  assert.equal(response.body.staff[0].staffResourceId, String(staff._id));
  assert.equal(response.body.staff[0].logicalStatus, "NOT_MARKED");
  assert.equal(response.body.staff[0].eligibility.known, false);
  assert.equal(response.body.summary.NOT_MARKED, 1);
  assert.equal(response.body.summary.uncertainNotMarked, 1);
  assert.equal(JSON.stringify(response.body).includes("phone"), false);
  assert.equal(JSON.stringify(response.body).includes("dashboardPermissions"), false);
});

test("monthly routes enforce authorization, vendor isolation and strict month validation", async () => {
  const first = await createVendor("1");
  const second = await createVendor("2");
  const staff = await createStaff(first.vendor._id, {
    lifecycleHistory: [lifecycleEvent("Active", "2024-01-01")],
  });
  const owner = await ownerToken(first);
  const permitted = await staffToken(first, staff, ["staff-attendance"]);

  await request(app).get(`/api/vendor/attendance/${first.vendor._id}/monthly?month=2024-02`)
    .set(auth(owner)).expect(200);
  await request(app).get(`/api/vendor/attendance/${first.vendor._id}/monthly?month=2024-02`)
    .set(auth(permitted)).expect(200);
  await request(app).get(`/api/vendor/attendance/${first.vendor._id}/staff/${staff._id}/monthly?month=2024-02`)
    .set(auth(owner)).expect(200);
  await request(app).get(`/api/vendor/attendance/${first.vendor._id}/monthly.csv?month=2024-02`)
    .set(auth(owner)).expect(200).expect("Content-Type", /text\/csv/);

  const crossVendor = await request(app)
    .get(`/api/vendor/attendance/${second.vendor._id}/monthly?month=2024-02`)
    .set(auth(permitted));
  assert.equal(crossVendor.status, 403);
  assert.equal(crossVendor.body.code, "vendor_mismatch");
  assert.equal((await request(app).get(`/api/vendor/attendance/${first.vendor._id}/monthly?month=2024-2`).set(auth(owner))).status, 400);
  assert.equal((await request(app).get(`/api/vendor/attendance/${first.vendor._id}/monthly?month=2099-01`).set(auth(owner))).status, 400);
});

test("month boundaries support 28, 29, 30 and 31 days without server-timezone dependence", () => {
  const now = new Date("2026-12-25T06:00:00.000Z");
  assert.equal(parseMonthKey("2024-02", { now }), "2024-02");
  assert.equal(monthDateKeys("2023-02").length, 28);
  assert.equal(monthDateKeys("2024-02").length, 29);
  assert.equal(monthDateKeys("2026-04").length, 30);
  assert.equal(monthDateKeys("2026-12").length, 31);
  assert.throws(() => parseMonthKey("2026-13", { now }), (error) => error.code === "invalid_attendance_month");
  assert.throws(() => parseMonthKey("2027-01", { now }), (error) => error.code === "future_attendance_month");
});

test("monthly calculations separate confirmed, uncertain and future unmarked dates", async () => {
  const context = await createVendor();
  const staff = await createStaff(context.vendor._id, {
    joiningDate: "2024-02-01",
    lifecycleHistory: [lifecycleEvent("Active", "2024-02-01")],
  });
  const token = await ownerToken(context);
  const base = `/api/vendor/attendance/${context.vendor._id}/staff/${staff._id}/date`;
  const entries = [
    ["2024-02-01", { status: "PRESENT", timeInMinutes: 540, timeOutMinutes: 600 }],
    ["2024-02-02", { status: "HALF_DAY", timeInMinutes: 600 }],
    ["2024-02-03", { status: "LEAVE" }],
    ["2024-02-04", { status: "PAID_HOLIDAY" }],
    ["2024-02-05", { status: "ABSENT" }],
    ["2024-02-25", { status: "LEAVE" }],
    ["2024-02-26", { status: "PAID_HOLIDAY" }],
  ];
  for (const [date, body] of entries) {
    await request(app).put(`${base}/${date}`).set(auth(token)).send(body).expect(200);
  }
  const resetSeed = await request(app).put(`${base}/2024-02-06`).set(auth(token))
    .send({ status: "PRESENT" }).expect(200);
  await request(app).delete(`${base}/2024-02-06`).set(auth(token))
    .send({ expectedVersion: resetSeed.body.attendance.version }).expect(200);

  const report = await getMonthlyAttendanceReport({
    vendorId: context.vendor._id,
    month: "2024-02",
    staffId: staff._id,
    now: new Date("2024-02-20T06:00:00.000Z"),
  });
  const summary = report.staff[0];
  assert.equal(summary.PRESENT, 1);
  assert.equal(summary.HALF_DAY, 1);
  assert.equal(summary.LEAVE, 2);
  assert.equal(summary.PAID_HOLIDAY, 2);
  assert.equal(summary.ABSENT, 1);
  assert.equal(summary.NOT_MARKED, 15);
  assert.equal(summary.uncertainNotMarkedCount, 0);
  assert.equal(summary.equivalentAttendanceDays, 1.5);
  assert.equal(summary.totalWorkingMinutes, 60);
  assert.equal(summary.completeTimingRecordCount, 1);
  assert.equal(summary.calendar.length, 29);
  assert.equal(summary.calendar[0].weekday, 4);
  assert.equal(summary.calendar.find((day) => day.date === "2024-02-06").status, "NOT_MARKED");
  assert.equal(summary.calendar.find((day) => day.date === "2024-02-21").status, "FUTURE_UNMARKED");
  assert.equal(summary.calendar.find((day) => day.date === "2024-02-25").status, "LEAVE");
});

test("monthly lifecycle reporting excludes pre-joining and inactive dates without fabricating history", async () => {
  const context = await createVendor();
  const joined = await createStaff(context.vendor._id, {
    name: "Joined",
    joiningDate: "2024-02-10",
    lifecycleHistory: [lifecycleEvent("Active", "2024-02-10")],
  });
  const reactivated = await createStaff(context.vendor._id, {
    name: "Reactivated",
    joiningDate: "2024-02-01",
    lifecycleHistory: [
      lifecycleEvent("Active", "2024-02-01"),
      lifecycleEvent("Inactive", "2024-02-10"),
      lifecycleEvent("Active", "2024-02-20"),
    ],
  });
  const legacy = await createStaff(context.vendor._id, {
    name: "Legacy",
    joiningDate: "2024-02-01",
  });
  const actor = {
    actorType: "OWNER",
    actorId: String(context.customerId),
    actorName: "Owner",
    designation: "",
    authMethod: "OTP",
  };
  await StaffAttendance.create({
    vendorId: context.vendor._id,
    staffResourceId: reactivated._id,
    attendanceDate: "2024-02-15",
    status: "ABSENT",
    staffSnapshot: { name: reactivated.name, designation: reactivated.role },
    createdBy: actor,
    updatedBy: actor,
  });
  const now = new Date("2024-02-20T06:00:00.000Z");
  const joinedReport = await getMonthlyAttendanceReport({ vendorId: context.vendor._id, month: "2024-02", staffId: joined._id, now });
  assert.equal(joinedReport.staff[0].NOT_MARKED, 11);
  assert.equal(joinedReport.staff[0].calendar.filter((day) => day.status === "BEFORE_JOINING").length, 9);
  const reactivatedReport = await getMonthlyAttendanceReport({ vendorId: context.vendor._id, month: "2024-02", staffId: reactivated._id, now: new Date("2024-02-29T06:00:00.000Z") });
  assert.equal(reactivatedReport.staff[0].NOT_MARKED, 19);
  assert.equal(reactivatedReport.staff[0].ABSENT, 1);
  assert.equal(reactivatedReport.staff[0].calendar.filter((day) => day.status === "INACTIVE").length, 9);
  const legacyReport = await getMonthlyAttendanceReport({ vendorId: context.vendor._id, month: "2024-02", staffId: legacy._id, now });
  assert.equal(legacyReport.staff[0].NOT_MARKED, 1);
  assert.equal(legacyReport.staff[0].uncertainNotMarkedCount, 19);
  assert.equal(legacyReport.staff[0].hasHistoricalEligibilityUncertainty, true);
});

test("monthly CSV matches summary calculations and neutralizes spreadsheet formulas", async () => {
  const context = await createVendor();
  const staff = await createStaff(context.vendor._id, {
    name: "=DANGEROUS()",
    role: "+Manager",
    joiningDate: "2024-02-01",
    lifecycleHistory: [lifecycleEvent("Active", "2024-02-01")],
  });
  const token = await ownerToken(context);
  await request(app)
    .put(`/api/vendor/attendance/${context.vendor._id}/staff/${staff._id}/date/2024-02-01`)
    .set(auth(token)).send({ status: "PRESENT", timeInMinutes: 540, timeOutMinutes: 600 }).expect(200);
  const response = await request(app)
    .get(`/api/vendor/attendance/${context.vendor._id}/monthly.csv?month=2024-02`)
    .set(auth(token)).expect(200);
  assert.match(response.headers["content-disposition"], /staff-attendance-2024-02\.csv/);
  assert.match(response.text, /"'=DANGEROUS\(\)"/);
  assert.match(response.text, /"'\+Manager"/);
  assert.match(response.text, /"Equivalent Attendance Days"/);
  assert.match(response.text, /"1\.00"/);
  assert.doesNotMatch(response.text, /phone|passcode|salary|permission/i);
});

test("bulk attendance creates only new records without confirmation", async () => {
  const context = await createVendor();
  const first = await createStaff(context.vendor._id, { name: "New First" });
  const second = await createStaff(context.vendor._id, { name: "New Second" });
  const token = await ownerToken(context);
  const response = await request(app)
    .post(`/api/vendor/attendance/${context.vendor._id}/bulk`)
    .set(auth(token))
    .send({
      attendanceDate: "2026-12-01",
      status: "PRESENT",
      staffIds: [first._id, second._id],
    })
    .expect(200);

  assert.equal(response.body.attendance.length, 2);
  assert.equal(await StaffAttendance.countDocuments({ vendorId: context.vendor._id }), 2);
});

test("bulk attendance reuses soft-reset records without requiring confirmation", async () => {
  const context = await createVendor();
  const resetStaff = await createStaff(context.vendor._id, { name: "Reset" });
  const newStaff = await createStaff(context.vendor._id, { name: "New" });
  const token = await ownerToken(context);
  const date = "2026-12-01";
  const individualUrl = `/api/vendor/attendance/${context.vendor._id}/staff/${resetStaff._id}/date/${date}`;
  const bulkUrl = `/api/vendor/attendance/${context.vendor._id}/bulk`;
  const marked = await request(app).put(individualUrl).set(auth(token)).send({ status: "PRESENT" }).expect(200);
  const reset = await request(app).delete(individualUrl).set(auth(token))
    .send({ expectedVersion: marked.body.attendance.version }).expect(200);
  const originalId = reset.body.attendance.id;

  const softOnly = await request(app).post(bulkUrl).set(auth(token)).send({
    attendanceDate: date,
    status: "LEAVE",
    staffIds: [resetStaff._id],
  }).expect(200);
  assert.equal(softOnly.body.attendance[0].id, originalId);
  assert.equal(softOnly.body.attendance[0].isReset, false);
  assert.equal(softOnly.body.attendance[0].resetAudit, null);

  const resetAgain = await request(app).delete(individualUrl).set(auth(token))
    .send({ expectedVersion: softOnly.body.attendance[0].version }).expect(200);
  assert.equal(resetAgain.body.attendance.id, originalId);
  const mixed = await request(app).post(bulkUrl).set(auth(token)).send({
    attendanceDate: date,
    status: "PAID_HOLIDAY",
    staffIds: [resetStaff._id, newStaff._id],
  }).expect(200);
  assert.equal(mixed.body.attendance.length, 2);
  assert.equal(mixed.body.attendance.find((row) => row.staffResourceId === String(resetStaff._id)).id, originalId);
  assert.equal(await StaffAttendance.countDocuments({ vendorId: context.vendor._id }), 2);
});

test("marked bulk records require confirmation with exact backend review evidence", async () => {
  const context = await createVendor();
  const first = await createStaff(context.vendor._id, { name: "Marked First" });
  const second = await createStaff(context.vendor._id, { name: "Marked Second" });
  const token = await ownerToken(context);
  const date = "2026-12-01";
  for (const staff of [first, second]) {
    await request(app)
      .put(`/api/vendor/attendance/${context.vendor._id}/staff/${staff._id}/date/${date}`)
      .set(auth(token)).send({ status: "PRESENT" }).expect(200);
  }
  const bulkUrl = `/api/vendor/attendance/${context.vendor._id}/bulk`;
  const initial = await request(app).post(bulkUrl).set(auth(token)).send({
    attendanceDate: date,
    status: "ABSENT",
    staffIds: [first._id, second._id],
  });
  assert.equal(initial.status, 409);
  assert.equal(initial.body.details.conflicts.length, 2);
  assert.equal(initial.body.details.reviewedVersions.length, 2);

  await request(app).post(bulkUrl).set(auth(token)).send({
    attendanceDate: date,
    status: "ABSENT",
    staffIds: [first._id, second._id],
    overwrite: true,
    reviewedVersions: initial.body.details.reviewedVersions,
  }).expect(200);
  assert.equal(await StaffAttendance.countDocuments({ vendorId: context.vendor._id, status: "ABSENT" }), 2);
});

test("mixed marked and soft-reset records confirm with both physical versions", async () => {
  const context = await createVendor();
  const markedStaff = await createStaff(context.vendor._id, { name: "Marked" });
  const resetStaff = await createStaff(context.vendor._id, { name: "Reset" });
  const token = await ownerToken(context);
  const date = "2026-12-01";
  await request(app)
    .put(`/api/vendor/attendance/${context.vendor._id}/staff/${markedStaff._id}/date/${date}`)
    .set(auth(token)).send({ status: "PRESENT" }).expect(200);
  const resetUrl = `/api/vendor/attendance/${context.vendor._id}/staff/${resetStaff._id}/date/${date}`;
  const resetSeed = await request(app).put(resetUrl).set(auth(token)).send({ status: "PRESENT" }).expect(200);
  await request(app).delete(resetUrl).set(auth(token))
    .send({ expectedVersion: resetSeed.body.attendance.version }).expect(200);

  const bulkUrl = `/api/vendor/attendance/${context.vendor._id}/bulk`;
  const staffIds = [markedStaff._id, resetStaff._id];
  const initial = await request(app).post(bulkUrl).set(auth(token)).send({
    attendanceDate: date, status: "ABSENT", staffIds,
  });
  assert.equal(initial.status, 409);
  assert.equal(initial.body.details.conflicts.length, 1);
  assert.equal(initial.body.details.reviewedVersions.length, 2);
  await request(app).post(bulkUrl).set(auth(token)).send({
    attendanceDate: date,
    status: "ABSENT",
    staffIds,
    overwrite: true,
    reviewedVersions: initial.body.details.reviewedVersions,
  }).expect(200);
  assert.equal(await StaffAttendance.countDocuments({ vendorId: context.vendor._id, status: "ABSENT" }), 2);
});

test("mixed marked, soft-reset and new records use backend-provided versions", async () => {
  const context = await createVendor();
  const markedStaff = await createStaff(context.vendor._id, { name: "Marked" });
  const resetStaff = await createStaff(context.vendor._id, { name: "Reset" });
  const newStaff = await createStaff(context.vendor._id, { name: "New" });
  const token = await ownerToken(context);
  const date = "2026-12-01";
  const markedUrl = `/api/vendor/attendance/${context.vendor._id}/staff/${markedStaff._id}/date/${date}`;
  const resetUrl = `/api/vendor/attendance/${context.vendor._id}/staff/${resetStaff._id}/date/${date}`;
  await request(app).put(markedUrl).set(auth(token)).send({ status: "PRESENT" }).expect(200);
  const resetSeed = await request(app).put(resetUrl).set(auth(token)).send({ status: "HALF_DAY" }).expect(200);
  await request(app).delete(resetUrl).set(auth(token))
    .send({ expectedVersion: resetSeed.body.attendance.version }).expect(200);

  const bulkUrl = `/api/vendor/attendance/${context.vendor._id}/bulk`;
  const staffIds = [markedStaff._id, resetStaff._id, newStaff._id];
  const initial = await request(app).post(bulkUrl).set(auth(token)).send({
    attendanceDate: date, status: "LEAVE", staffIds,
  });
  assert.equal(initial.status, 409);
  assert.deepEqual(
    initial.body.details.conflicts.map((row) => row.staffResourceId),
    [String(markedStaff._id)]
  );
  assert.deepEqual(
    new Set(initial.body.details.reviewedVersions.map((row) => row.staffResourceId)),
    new Set([String(markedStaff._id), String(resetStaff._id)])
  );

  const completed = await request(app).post(bulkUrl).set(auth(token)).send({
    attendanceDate: date,
    status: "LEAVE",
    staffIds,
    overwrite: true,
    reviewedVersions: initial.body.details.reviewedVersions,
  }).expect(200);
  assert.equal(completed.body.attendance.length, 3);
  assert.equal(await StaffAttendance.countDocuments({ vendorId: context.vendor._id }), 3);
  assert.equal(await StaffAttendance.countDocuments({ vendorId: context.vendor._id, status: "LEAVE", isReset: false }), 3);
});

test("soft-reset or marked changes after review reject and roll back the complete batch", async () => {
  const context = await createVendor();
  const markedStaff = await createStaff(context.vendor._id, { name: "Marked" });
  const resetStaff = await createStaff(context.vendor._id, { name: "Reset" });
  const newStaff = await createStaff(context.vendor._id, { name: "New" });
  const token = await ownerToken(context);
  const date = "2026-12-01";
  const markedUrl = `/api/vendor/attendance/${context.vendor._id}/staff/${markedStaff._id}/date/${date}`;
  const resetUrl = `/api/vendor/attendance/${context.vendor._id}/staff/${resetStaff._id}/date/${date}`;
  const marked = await request(app).put(markedUrl).set(auth(token)).send({ status: "PRESENT" }).expect(200);
  const resetSeed = await request(app).put(resetUrl).set(auth(token)).send({ status: "PRESENT" }).expect(200);
  const reset = await request(app).delete(resetUrl).set(auth(token))
    .send({ expectedVersion: resetSeed.body.attendance.version }).expect(200);
  const bulkUrl = `/api/vendor/attendance/${context.vendor._id}/bulk`;
  const staffIds = [markedStaff._id, resetStaff._id, newStaff._id];

  const reviewedBeforeResetChange = await request(app).post(bulkUrl).set(auth(token)).send({
    attendanceDate: date, status: "ABSENT", staffIds,
  });
  assert.equal(reviewedBeforeResetChange.status, 409);
  const rerecorded = await request(app).put(resetUrl).set(auth(token)).send({
    status: "LEAVE", expectedVersion: reset.body.attendance.version,
  }).expect(200);
  await request(app).delete(resetUrl).set(auth(token))
    .send({ expectedVersion: rerecorded.body.attendance.version }).expect(200);
  const staleReset = await request(app).post(bulkUrl).set(auth(token)).send({
    attendanceDate: date,
    status: "ABSENT",
    staffIds,
    overwrite: true,
    reviewedVersions: reviewedBeforeResetChange.body.details.reviewedVersions,
  });
  assert.equal(staleReset.status, 409);
  assert.equal(staleReset.body.code, "attendance_overwrite_confirmation_stale");
  assert.equal(await StaffAttendance.exists({ staffResourceId: newStaff._id }), null);
  assert.equal((await StaffAttendance.findOne({ staffResourceId: markedStaff._id }).lean()).status, "PRESENT");
  assert.equal((await StaffAttendance.findOne({ staffResourceId: resetStaff._id }).lean()).isReset, true);

  const reviewedBeforeMarkedChange = await request(app).post(bulkUrl).set(auth(token)).send({
    attendanceDate: date, status: "ABSENT", staffIds,
  });
  assert.equal(reviewedBeforeMarkedChange.status, 409);
  await request(app).put(markedUrl).set(auth(token)).send({
    status: "HALF_DAY", expectedVersion: marked.body.attendance.version,
  }).expect(200);
  const staleMarked = await request(app).post(bulkUrl).set(auth(token)).send({
    attendanceDate: date,
    status: "ABSENT",
    staffIds,
    overwrite: true,
    reviewedVersions: reviewedBeforeMarkedChange.body.details.reviewedVersions,
  });
  assert.equal(staleMarked.status, 409);
  assert.equal(staleMarked.body.code, "attendance_overwrite_confirmation_stale");
  assert.equal(await StaffAttendance.exists({ staffResourceId: newStaff._id }), null);
  assert.equal((await StaffAttendance.findOne({ staffResourceId: markedStaff._id }).lean()).status, "HALF_DAY");
  assert.equal(await StaffAttendance.countDocuments({ vendorId: context.vendor._id }), 2);
});

test("bulk overwrite requires reviewed versions and stale confirmation rolls back atomically", async () => {
  const context = await createVendor();
  const first = await createStaff(context.vendor._id, { name: "First" });
  const second = await createStaff(context.vendor._id, { name: "Second" });
  const token = await ownerToken(context);
  const firstUrl = `/api/vendor/attendance/${context.vendor._id}/staff/${first._id}/date/2026-12-01`;
  await request(app).put(firstUrl).set(auth(token)).send({ status: "PRESENT" }).expect(200);

  const bulkUrl = `/api/vendor/attendance/${context.vendor._id}/bulk`;
  const duplicateSelection = await request(app).post(bulkUrl).set(auth(token)).send({
    attendanceDate: "2026-12-01", status: "PRESENT", staffIds: [first._id, first._id],
  });
  assert.equal(duplicateSelection.status, 400);
  const unsupportedBulk = await request(app).post(bulkUrl).set(auth(token)).send({
    attendanceDate: "2026-12-01", status: "HALF_DAY", staffIds: [first._id],
  });
  assert.equal(unsupportedBulk.status, 400);
  const initial = await request(app).post(bulkUrl).set(auth(token)).send({
    attendanceDate: "2026-12-01", status: "ABSENT", staffIds: [first._id, second._id],
  });
  assert.equal(initial.status, 409);
  assert.equal(initial.body.code, "attendance_overwrite_confirmation_required");
  const reviewedVersion = initial.body.details.conflicts[0].version;
  assert.deepEqual(initial.body.details.reviewedVersions, [{
    staffResourceId: String(first._id),
    version: reviewedVersion,
  }]);

  await request(app).put(firstUrl).set(auth(token)).send({
    status: "HALF_DAY", expectedVersion: reviewedVersion,
  }).expect(200);
  const stale = await request(app).post(bulkUrl).set(auth(token)).send({
    attendanceDate: "2026-12-01",
    status: "ABSENT",
    staffIds: [first._id, second._id],
    overwrite: true,
    reviewedVersions: initial.body.details.reviewedVersions,
  });
  assert.equal(stale.status, 409);
  assert.equal(stale.body.code, "attendance_overwrite_confirmation_stale");
  assert.equal(await StaffAttendance.countDocuments({ staffResourceId: second._id }), 0);

  const current = await StaffAttendance.findOne({ staffResourceId: first._id }).lean();
  const success = await request(app).post(bulkUrl).set(auth(token)).send({
    attendanceDate: "2026-12-01",
    status: "ABSENT",
    staffIds: [first._id, second._id],
    overwrite: true,
    reviewedVersions: [{ staffResourceId: first._id, version: current.__v }],
  }).expect(200);
  assert.equal(success.body.attendance.length, 2);
  assert.equal(await StaffAttendance.countDocuments({ status: "ABSENT" }), 2);
});

test("staff deletion is protected after attendance and remains available without attendance", async () => {
  const context = await createVendor();
  const protectedStaff = await createStaff(context.vendor._id, { name: "Protected" });
  const removableStaff = await createStaff(context.vendor._id, { name: "Removable" });
  const token = await ownerToken(context);
  await request(app)
    .put(`/api/vendor/attendance/${context.vendor._id}/staff/${protectedStaff._id}/date/2026-12-01`)
    .set(auth(token)).send({ status: "PRESENT" }).expect(200);

  const denied = await request(app).delete(`/api/vendor-resources/${protectedStaff._id}`).set(auth(token));
  assert.equal(denied.status, 409);
  assert.equal(denied.body.code, "staff_attendance_delete_forbidden");
  assert.ok(await VendorResource.exists({ _id: protectedStaff._id }));

  await request(app).delete(`/api/vendor-resources/${removableStaff._id}`).set(auth(token)).expect(200);
  assert.equal(await VendorResource.exists({ _id: removableStaff._id }), null);
});

test("concurrent attendance creation and staff deletion cannot create an orphan record", async () => {
  const context = await createVendor();
  const staff = await createStaff(context.vendor._id, { name: "Concurrent" });
  const token = await ownerToken(context);
  const [attendanceResult, deletionResult] = await Promise.all([
    request(app)
      .put(`/api/vendor/attendance/${context.vendor._id}/staff/${staff._id}/date/2026-12-01`)
      .set(auth(token)).send({ status: "PRESENT" }),
    request(app).delete(`/api/vendor-resources/${staff._id}`).set(auth(token)),
  ]);
  assert.ok([200, 404, 409].includes(attendanceResult.status));
  assert.ok([200, 409].includes(deletionResult.status));
  const [staffExists, attendanceExists] = await Promise.all([
    VendorResource.exists({ _id: staff._id }),
    StaffAttendance.exists({ staffResourceId: staff._id }),
  ]);
  assert.equal(Boolean(attendanceExists && !staffExists), false);
  if (attendanceResult.status === 200) assert.equal(deletionResult.status, 409);
});

test("the unique attendance index resolves concurrent creation without duplicates", async () => {
  const context = await createVendor();
  const staff = await createStaff(context.vendor._id, { name: "Unique" });
  const token = await ownerToken(context);
  const url = `/api/vendor/attendance/${context.vendor._id}/staff/${staff._id}/date/2026-12-01`;
  const results = await Promise.all([
    request(app).put(url).set(auth(token)).send({ status: "PRESENT" }),
    request(app).put(url).set(auth(token)).send({ status: "ABSENT" }),
  ]);
  assert.equal(results.filter((result) => result.status === 200).length, 1);
  assert.equal(results.filter((result) => result.status === 409).length, 1);
  assert.equal(await StaffAttendance.countDocuments({ staffResourceId: staff._id }), 1);
});

test("attendance actor snapshots come only from authenticated owner, admin and staff sessions", async () => {
  const context = await createVendor();
  const worker = await createStaff(context.vendor._id, { name: "Worker" });
  const manager = await createStaff(context.vendor._id, { name: "Raju", role: "Manager" });
  const staffAuth = await staffToken(context, manager, ["staff-attendance"]);
  const staffResponse = await request(app)
    .put(`/api/vendor/attendance/${context.vendor._id}/staff/${worker._id}/date/2026-12-01`)
    .set(auth(staffAuth))
    .send({ status: "PRESENT", actorName: "Forged Owner" })
    .expect(200);
  assert.equal(staffResponse.body.attendance.createdBy.actorType, "STAFF");
  assert.equal(staffResponse.body.attendance.createdBy.actorName, "Raju");
  assert.equal(staffResponse.body.attendance.createdBy.designation, "Manager");

  const adminStaff = await createStaff(context.vendor._id, { name: "Admin target" });
  const adminResponse = await request(app)
    .put(`/api/vendor/attendance/${context.vendor._id}/staff/${adminStaff._id}/date/2026-12-01`)
    .set(auth(adminToken())).send({ status: "LEAVE" }).expect(200);
  assert.equal(adminResponse.body.attendance.createdBy.actorType, "ADMIN");
  assert.equal(adminResponse.body.attendance.createdBy.actorName, "admin@ynot.example");
});
