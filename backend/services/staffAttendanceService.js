const mongoose = require("mongoose");
const StaffAttendance = require("../models/StaffAttendance");
const VendorResource = require("../models/VendorResource");

const IST_OFFSET_MS = 330 * 60 * 1000;
const ATTENDANCE_STATUSES = new Set(StaffAttendance.constants.ATTENDANCE_STATUSES);
const BULK_STATUSES = new Set(["PRESENT", "LEAVE", "PAID_HOLIDAY", "ABSENT"]);
const TIMED_STATUSES = new Set(["PRESENT", "HALF_DAY"]);

class StaffAttendanceError extends Error {
  constructor(message, code, statusCode = 400, details = undefined) {
    super(message);
    this.name = "StaffAttendanceError";
    this.code = code;
    this.statusCode = statusCode;
    this.details = details;
  }
}

function cleanText(value, maxLength = 500) {
  return String(value ?? "").normalize("NFKC").trim().slice(0, maxLength);
}

function getIstParts(value = new Date()) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) throw new TypeError("Valid date required");
  const shifted = new Date(date.getTime() + IST_OFFSET_MS);
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
    hour: shifted.getUTCHours(),
    minute: shifted.getUTCMinutes(),
  };
}

function getIstDateKey(value = new Date()) {
  const parts = getIstParts(value);
  return `${parts.year}-${String(parts.month).padStart(2, "0")}-${String(parts.day).padStart(2, "0")}`;
}

function parseDateKey(value, field = "attendanceDate") {
  const normalized = String(value || "").trim();
  const match = normalized.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) {
    throw new StaffAttendanceError(`${field} must use YYYY-MM-DD`, "invalid_attendance_date");
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  if (
    parsed.getUTCFullYear() !== year ||
    parsed.getUTCMonth() !== month - 1 ||
    parsed.getUTCDate() !== day
  ) {
    throw new StaffAttendanceError(`${field} is invalid`, "invalid_attendance_date");
  }
  return normalized;
}

function parseMonthKey(value, { now = new Date() } = {}) {
  const normalized = String(value || "").trim();
  const match = normalized.match(/^(\d{4})-(0[1-9]|1[0-2])$/);
  if (!match) {
    throw new StaffAttendanceError("month must use YYYY-MM", "invalid_attendance_month");
  }
  const currentMonth = getIstDateKey(now).slice(0, 7);
  if (normalized > currentMonth) {
    throw new StaffAttendanceError("Future attendance months are not available", "future_attendance_month");
  }
  return normalized;
}

function monthDateKeys(month) {
  const [year, monthNumber] = month.split("-").map(Number);
  const dayCount = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
  return Array.from({ length: dayCount }, (_, index) => (
    `${month}-${String(index + 1).padStart(2, "0")}`
  ));
}

function effectiveJoiningDate(resource) {
  if (resource?.joiningDate) return parseDateKey(resource.joiningDate, "joiningDate");
  if (resource?.createdAt) return getIstDateKey(resource.createdAt);
  throw new StaffAttendanceError("Staff joining date is unavailable", "staff_joining_date_unavailable", 409);
}

function validateJoiningDate(value, { now = new Date() } = {}) {
  if (value === undefined || value === null || value === "") return undefined;
  const joiningDate = parseDateKey(value, "joiningDate");
  if (joiningDate > getIstDateKey(now)) {
    throw new StaffAttendanceError("Date of Joining cannot be in the future", "future_staff_joining_date");
  }
  return joiningDate;
}

function lifecycleForDate(resource, dateKey, { todayKey = getIstDateKey() } = {}) {
  const joiningDate = effectiveJoiningDate(resource);
  if (dateKey < joiningDate) {
    return { eligible: false, known: true, reason: "before_joining_date", joiningDate };
  }

  // Lifecycle is calendar-date effective; the final transition recorded on a date wins that whole date.
  const events = Array.isArray(resource?.lifecycleHistory)
    ? resource.lifecycleHistory
      .filter((event) => event?.effectiveDate && event.effectiveDate <= dateKey)
      .sort((left, right) => {
        const dateOrder = String(left.effectiveDate).localeCompare(String(right.effectiveDate));
        if (dateOrder) return dateOrder;
        return new Date(left.changedAt || 0) - new Date(right.changedAt || 0);
      })
    : [];
  const event = events.at(-1);
  if (event) {
    return {
      eligible: event.status === "Active",
      known: true,
      reason: event.status === "Active" ? "active" : "inactive",
      joiningDate,
    };
  }

  if (dateKey >= todayKey) {
    return {
      eligible: resource?.status === "Active",
      known: true,
      reason: resource?.status === "Active" ? "active_current_status" : "inactive_current_status",
      joiningDate,
    };
  }

  // Legacy history before the first recorded transition is intentionally not inferred.
  return {
    eligible: true,
    known: false,
    reason: "historical_lifecycle_unknown",
    joiningDate,
  };
}

function validateMinute(value, field) {
  if (value === undefined || value === null || value === "") return null;
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 1439) {
    throw new StaffAttendanceError(`${field} must be a minute from 0 to 1439`, `invalid_${field}`);
  }
  return parsed;
}

function validateAttendanceInput(input, { attendanceDate, now = new Date(), bulk = false } = {}) {
  const status = String(input?.status || "").trim().toUpperCase();
  if (!ATTENDANCE_STATUSES.has(status) || (bulk && !BULK_STATUSES.has(status))) {
    throw new StaffAttendanceError("Attendance status is invalid", "invalid_attendance_status");
  }
  const todayKey = getIstDateKey(now);
  if (attendanceDate > todayKey && !["LEAVE", "PAID_HOLIDAY"].includes(status)) {
    throw new StaffAttendanceError(
      "Future attendance can only be Leave or Paid Holiday",
      "future_attendance_status_forbidden"
    );
  }

  if (bulk) {
    return { status, timeInMinutes: null, timeOutMinutes: null, workingMinutes: null, remarks: "" };
  }

  let timeInMinutes = validateMinute(input?.timeInMinutes, "timeInMinutes");
  let timeOutMinutes = validateMinute(input?.timeOutMinutes, "timeOutMinutes");
  const currentTimeField = String(input?.currentTimeField || "").trim();
  if (currentTimeField) {
    if (!["timeInMinutes", "timeOutMinutes"].includes(currentTimeField)) {
      throw new StaffAttendanceError("Current-time action is invalid", "invalid_current_time_action");
    }
    if (attendanceDate !== todayKey) {
      throw new StaffAttendanceError(
        "Current time can only be used for today's attendance",
        "current_time_date_mismatch"
      );
    }
    const parts = getIstParts(now);
    if (currentTimeField === "timeInMinutes") timeInMinutes = parts.hour * 60 + parts.minute;
    else timeOutMinutes = parts.hour * 60 + parts.minute;
  }

  if (!TIMED_STATUSES.has(status)) {
    if (timeInMinutes !== null || timeOutMinutes !== null) {
      throw new StaffAttendanceError(
        "Leave, Paid Holiday and Absent cannot include working times",
        "attendance_times_not_allowed"
      );
    }
  }
  if (timeOutMinutes !== null && timeInMinutes === null) {
    throw new StaffAttendanceError("Time Out requires Time In", "attendance_time_in_required");
  }
  if (timeInMinutes !== null && timeOutMinutes !== null && timeOutMinutes < timeInMinutes) {
    throw new StaffAttendanceError("Time Out cannot be earlier than Time In", "attendance_overnight_not_supported");
  }
  const remarks = cleanText(input?.remarks, 501);
  if (remarks.length > 500) {
    throw new StaffAttendanceError("Remarks cannot exceed 500 characters", "attendance_remarks_too_long");
  }
  return {
    status,
    timeInMinutes,
    timeOutMinutes,
    workingMinutes:
      timeInMinutes !== null && timeOutMinutes !== null ? timeOutMinutes - timeInMinutes : null,
    remarks,
  };
}

function actorFromRequest(req) {
  const writeAuth = req.vendorWriteAuth || {};
  const sessionAuth = req.vendorSessionAuth || {};
  const session = sessionAuth.session || {};
  if (writeAuth.authType === "admin") {
    const actorId = cleanText(writeAuth.admin?.id || writeAuth.admin?._id, 80);
    if (!actorId) throw new StaffAttendanceError("Authenticated actor is unavailable", "attendance_actor_unavailable", 403);
    return {
      actorType: "ADMIN",
      actorId,
      actorName: cleanText(writeAuth.admin?.email, 160) || "YNOT Admin",
      designation: "",
      authMethod: "ADMIN_IMPERSONATION",
    };
  }
  const actorType = String(session.principalType || session.actorType || "OWNER").toUpperCase();
  const actorId = cleanText(session.principalId || session.actorId || sessionAuth.principalId || sessionAuth.customerId, 80);
  if (!["OWNER", "ADMIN", "STAFF"].includes(actorType) || !actorId) {
    throw new StaffAttendanceError("Authenticated actor is unavailable", "attendance_actor_unavailable", 403);
  }
  return {
    actorType,
    actorId,
    actorName: cleanText(session.actorName, 160) || (actorType === "ADMIN" ? "YNOT Admin" : actorType === "OWNER" ? "Owner" : "Staff"),
    designation: cleanText(session.actorDesignation, 100),
    authMethod: cleanText(session.authMethod || sessionAuth.authMethod, 40) || "UNKNOWN",
  };
}

function serializeAttendance(record) {
  if (!record) return null;
  const row = typeof record.toObject === "function" ? record.toObject() : record;
  const logicalReset = row.isReset === true;
  return {
    id: String(row._id),
    staffResourceId: String(row.staffResourceId),
    attendanceDate: row.attendanceDate,
    status: logicalReset ? "NOT_MARKED" : row.status,
    timeInMinutes: logicalReset ? null : row.timeInMinutes ?? null,
    timeOutMinutes: logicalReset ? null : row.timeOutMinutes ?? null,
    workingMinutes: logicalReset ? null : row.workingMinutes ?? null,
    remarks: logicalReset ? "" : row.remarks || "",
    staffSnapshot: row.staffSnapshot,
    isReset: logicalReset,
    resetAudit: row.resetAudit || null,
    createdBy: row.createdBy,
    updatedBy: row.updatedBy,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    version: Number(row.__v || 0),
  };
}

function attendanceUpdate(values, actor, staff) {
  return {
    ...values,
    staffSnapshot: { name: cleanText(staff.name, 160), designation: cleanText(staff.role, 100) },
    updatedBy: actor,
    isReset: false,
    resetAudit: null,
  };
}

async function requireEligibleStaff({
  vendorId,
  staffId,
  attendanceDate,
  session,
  todayKey,
  allowIneligibleExisting = false,
}) {
  if (!mongoose.Types.ObjectId.isValid(staffId)) {
    throw new StaffAttendanceError("Staff member is invalid", "invalid_attendance_staff");
  }
  const staff = await VendorResource.findOne({ _id: staffId, vendorId })
    .select("+attendanceRevision name role status joiningDate lifecycleHistory createdAt")
    .session(session)
    .lean();
  if (!staff) throw new StaffAttendanceError("Staff member not found", "attendance_staff_not_found", 404);
  const eligibility = lifecycleForDate(staff, attendanceDate, { todayKey });
  if (!eligibility.eligible && !allowIneligibleExisting) {
    throw new StaffAttendanceError(
      eligibility.reason === "before_joining_date"
        ? "Attendance cannot be recorded before Date of Joining"
        : "Staff member is not eligible on the selected date",
      eligibility.reason === "before_joining_date" ? "attendance_before_joining" : "attendance_staff_ineligible",
      409
    );
  }
  return { staff, eligibility };
}

async function bumpAttendanceBarrier(staffId, vendorId, session) {
  const result = await VendorResource.updateOne(
    { _id: staffId, vendorId },
    { $inc: { attendanceRevision: 1 } },
    { session }
  );
  if (result.matchedCount !== 1) {
    throw new StaffAttendanceError("Staff member no longer exists", "attendance_staff_not_found", 404);
  }
}

async function withTransaction(work) {
  const session = await mongoose.startSession();
  try {
    let result;
    await session.withTransaction(async () => {
      result = await work(session);
    });
    return result;
  } finally {
    await session.endSession();
  }
}

async function putAttendance({ vendorId, staffId, attendanceDate, input, actor, now = new Date() }) {
  const dateKey = parseDateKey(attendanceDate);
  const values = validateAttendanceInput(input, { attendanceDate: dateKey, now });
  try {
    return await withTransaction(async (session) => {
      if (!mongoose.Types.ObjectId.isValid(staffId)) {
        throw new StaffAttendanceError("Staff member is invalid", "invalid_attendance_staff");
      }
      const existing = await StaffAttendance.findOne({ vendorId, staffResourceId: staffId, attendanceDate: dateKey })
        .session(session);
      const { staff } = await requireEligibleStaff({
        vendorId,
        staffId,
        attendanceDate: dateKey,
        session,
        todayKey: getIstDateKey(now),
        allowIneligibleExisting: Boolean(existing),
      });
      await bumpAttendanceBarrier(staff._id, vendorId, session);
      let record;
      if (existing) {
        const expectedVersion = Number(input?.expectedVersion);
        if (!Number.isInteger(expectedVersion) || expectedVersion !== existing.__v) {
          throw new StaffAttendanceError("Attendance record has changed", "attendance_version_conflict", 409, {
            current: serializeAttendance(existing),
          });
        }
        record = await StaffAttendance.findOneAndUpdate(
          { _id: existing._id, __v: expectedVersion },
          { $set: attendanceUpdate(values, actor, staff), $inc: { __v: 1 } },
          { new: true, runValidators: true, session }
        );
        if (!record) throw new StaffAttendanceError("Attendance record has changed", "attendance_version_conflict", 409);
      } else {
        if (input?.expectedVersion !== undefined && input?.expectedVersion !== null) {
          throw new StaffAttendanceError("Attendance record no longer exists", "attendance_version_conflict", 409);
        }
        [record] = await StaffAttendance.create([{
          vendorId,
          staffResourceId: staff._id,
          attendanceDate: dateKey,
          ...attendanceUpdate(values, actor, staff),
          createdBy: actor,
        }], { session });
      }
      return serializeAttendance(record);
    });
  } catch (error) {
    if (error?.code === 11000) {
      throw new StaffAttendanceError("Attendance was recorded concurrently", "attendance_version_conflict", 409);
    }
    throw error;
  }
}

async function resetAttendance({ vendorId, staffId, attendanceDate, expectedVersion, actor, now = new Date() }) {
  const dateKey = parseDateKey(attendanceDate);
  return withTransaction(async (session) => {
    if (!mongoose.Types.ObjectId.isValid(staffId)) {
      throw new StaffAttendanceError("Staff member is invalid", "invalid_attendance_staff");
    }
    const record = await StaffAttendance.findOne({ vendorId, staffResourceId: staffId, attendanceDate: dateKey })
      .session(session);
    const { staff } = await requireEligibleStaff({
      vendorId,
      staffId,
      attendanceDate: dateKey,
      session,
      todayKey: getIstDateKey(now),
      allowIneligibleExisting: Boolean(record),
    });
    await bumpAttendanceBarrier(staff._id, vendorId, session);
    if (!record) return null;
    if (record.isReset) return serializeAttendance(record);
    const version = Number(expectedVersion);
    if (!Number.isInteger(version) || version !== record.__v) {
      throw new StaffAttendanceError("Attendance record has changed", "attendance_version_conflict", 409, {
        current: serializeAttendance(record),
      });
    }
    const updated = await StaffAttendance.findOneAndUpdate(
      { _id: record._id, __v: version },
      {
        $set: {
          timeInMinutes: null,
          timeOutMinutes: null,
          workingMinutes: null,
          remarks: "",
          updatedBy: actor,
          isReset: true,
          resetAudit: { resetAt: now, resetBy: actor, previousStatus: record.status },
        },
        $inc: { __v: 1 },
      },
      { new: true, runValidators: true, session }
    );
    if (!updated) throw new StaffAttendanceError("Attendance record has changed", "attendance_version_conflict", 409);
    return serializeAttendance(updated);
  });
}

function reviewedVersionMap(values) {
  if (values === undefined) return new Map();
  if (!Array.isArray(values)) {
    throw new StaffAttendanceError("reviewedVersions must be an array", "invalid_attendance_review_versions");
  }
  const map = new Map();
  for (const item of values) {
    const id = String(item?.staffResourceId || "").trim();
    const version = Number(item?.version);
    if (!mongoose.Types.ObjectId.isValid(id) || !Number.isInteger(version) || map.has(id)) {
      throw new StaffAttendanceError("reviewedVersions is invalid", "invalid_attendance_review_versions");
    }
    map.set(id, version);
  }
  return map;
}

async function bulkMarkAttendance({ vendorId, staffIds, attendanceDate, input, actor, now = new Date() }) {
  const dateKey = parseDateKey(attendanceDate);
  const values = validateAttendanceInput(input, { attendanceDate: dateKey, now, bulk: true });
  if (!Array.isArray(staffIds) || staffIds.length < 1 || staffIds.length > 250) {
    throw new StaffAttendanceError("Select between 1 and 250 staff members", "invalid_attendance_staff_list");
  }
  const normalizedIds = staffIds.map((id) => String(id || "").trim());
  if (normalizedIds.some((id) => !mongoose.Types.ObjectId.isValid(id)) || new Set(normalizedIds).size !== normalizedIds.length) {
    throw new StaffAttendanceError("Staff selection contains invalid or duplicate IDs", "invalid_attendance_staff_list");
  }
  const overwrite = input?.overwrite === true;
  const reviewed = reviewedVersionMap(input?.reviewedVersions);

  return withTransaction(async (session) => {
    const staffRows = [];
    for (const staffId of normalizedIds) {
      const { staff } = await requireEligibleStaff({
        vendorId, staffId, attendanceDate: dateKey, session, todayKey: getIstDateKey(now),
      });
      staffRows.push(staff);
    }
    const records = await StaffAttendance.find({
      vendorId,
      staffResourceId: { $in: staffRows.map((staff) => staff._id) },
      attendanceDate: dateKey,
    }).session(session);
    const recordMap = new Map(records.map((record) => [String(record.staffResourceId), record]));
    const conflicts = records.filter((record) => !record.isReset).map((record) => serializeAttendance(record));
    const reviewedVersions = records.map((record) => ({
      staffResourceId: String(record.staffResourceId),
      version: record.__v,
    }));
    if (conflicts.length && !overwrite) {
      throw new StaffAttendanceError(
        "Existing attendance requires overwrite confirmation",
        "attendance_overwrite_confirmation_required",
        409,
        { conflicts, reviewedVersions }
      );
    }
    if (overwrite) {
      for (const record of records) {
        if (reviewed.get(String(record.staffResourceId)) !== record.__v) {
          throw new StaffAttendanceError(
            "Attendance changed after confirmation",
            "attendance_overwrite_confirmation_stale",
            409,
            { conflicts: records.map(serializeAttendance), reviewedVersions }
          );
        }
      }
    }

    const barrier = await VendorResource.updateMany(
      { _id: { $in: staffRows.map((staff) => staff._id) }, vendorId },
      { $inc: { attendanceRevision: 1 } },
      { session }
    );
    if (barrier.matchedCount !== staffRows.length) {
      throw new StaffAttendanceError("Staff selection changed", "attendance_staff_changed", 409);
    }

    const results = [];
    for (const staff of staffRows) {
      const existing = recordMap.get(String(staff._id));
      if (existing) {
        const updated = await StaffAttendance.findOneAndUpdate(
          { _id: existing._id, __v: existing.__v },
          { $set: attendanceUpdate(values, actor, staff), $inc: { __v: 1 } },
          { new: true, runValidators: true, session }
        );
        if (!updated) {
          throw new StaffAttendanceError("Attendance changed during bulk update", "attendance_version_conflict", 409);
        }
        results.push(serializeAttendance(updated));
      } else {
        const [created] = await StaffAttendance.create([{
          vendorId,
          staffResourceId: staff._id,
          attendanceDate: dateKey,
          ...attendanceUpdate(values, actor, staff),
          createdBy: actor,
        }], { session });
        results.push(serializeAttendance(created));
      }
    }
    return results;
  });
}

async function getDailyAttendance({ vendorId, attendanceDate, now = new Date() }) {
  const dateKey = parseDateKey(attendanceDate);
  const [staffRows, records] = await Promise.all([
    VendorResource.find({ vendorId })
      .select("name role status joiningDate lifecycleHistory createdAt")
      .sort({ name: 1, _id: 1 })
      .lean(),
    StaffAttendance.find({ vendorId, attendanceDate: dateKey }).lean(),
  ]);
  const recordMap = new Map(records.map((record) => [String(record.staffResourceId), record]));
  const summary = {
    PRESENT: 0,
    HALF_DAY: 0,
    LEAVE: 0,
    PAID_HOLIDAY: 0,
    ABSENT: 0,
    NOT_MARKED: 0,
    uncertainNotMarked: 0,
  };
  const staff = [];
  for (const resource of staffRows) {
    const record = recordMap.get(String(resource._id));
    const eligibility = lifecycleForDate(resource, dateKey, { todayKey: getIstDateKey(now) });
    if (!eligibility.eligible && !record) continue;
    const attendance = serializeAttendance(record);
    const logicalStatus = attendance?.status || "NOT_MARKED";
    summary[logicalStatus] += 1;
    if (logicalStatus === "NOT_MARKED" && !eligibility.known) summary.uncertainNotMarked += 1;
    staff.push({
      staffResourceId: String(resource._id),
      name: resource.name || "",
      designation: resource.role || "",
      currentStatus: resource.status || "Inactive",
      joiningDate: eligibility.joiningDate,
      eligibility,
      attendance,
      logicalStatus,
    });
  }
  return { attendanceDate: dateKey, staff, summary };
}

function emptyMonthlySummary() {
  return {
    PRESENT: 0,
    HALF_DAY: 0,
    LEAVE: 0,
    PAID_HOLIDAY: 0,
    ABSENT: 0,
    NOT_MARKED: 0,
    uncertainNotMarkedCount: 0,
    equivalentAttendanceDays: 0,
    totalWorkingMinutes: 0,
    completeTimingRecordCount: 0,
  };
}

function calendarDay({ dateKey, resource, record, todayKey }) {
  const eligibility = lifecycleForDate(resource, dateKey, { todayKey });
  const attendance = serializeAttendance(record);
  const weekday = new Date(`${dateKey}T00:00:00.000Z`).getUTCDay();
  let status;
  if (attendance && !attendance.isReset) status = attendance.status;
  else if (dateKey < eligibility.joiningDate) status = "BEFORE_JOINING";
  else if (!eligibility.eligible) status = "INACTIVE";
  else if (dateKey > todayKey) status = "FUTURE_UNMARKED";
  else if (!eligibility.known) status = "HISTORICAL_UNCERTAIN";
  else status = "NOT_MARKED";
  return {
    date: dateKey,
    day: Number(dateKey.slice(-2)),
    weekday,
    status,
    eligibility,
    attendance,
    canEdit: eligibility.eligible || Boolean(record),
  };
}

function summarizeCalendar(days) {
  const summary = emptyMonthlySummary();
  for (const day of days) {
    if (Object.hasOwn(summary, day.status) && day.status !== "NOT_MARKED") {
      summary[day.status] += 1;
    } else if (day.status === "NOT_MARKED") {
      summary.NOT_MARKED += 1;
    } else if (day.status === "HISTORICAL_UNCERTAIN") {
      summary.uncertainNotMarkedCount += 1;
    }
    if (["PRESENT", "HALF_DAY"].includes(day.status)) {
      const attendance = day.attendance;
      if (
        Number.isInteger(attendance?.timeInMinutes) &&
        Number.isInteger(attendance?.timeOutMinutes) &&
        Number.isInteger(attendance?.workingMinutes)
      ) {
        summary.totalWorkingMinutes += attendance.workingMinutes;
        summary.completeTimingRecordCount += 1;
      }
    }
  }
  summary.equivalentAttendanceDays = summary.PRESENT + summary.HALF_DAY * 0.5;
  return summary;
}

async function getMonthlyAttendanceReport({ vendorId, month, staffId, now = new Date() }) {
  const monthKey = parseMonthKey(month, { now });
  if (staffId && !mongoose.Types.ObjectId.isValid(staffId)) {
    throw new StaffAttendanceError("Staff member is invalid", "invalid_attendance_staff");
  }
  const dates = monthDateKeys(monthKey);
  const attendanceQuery = {
    vendorId,
    attendanceDate: { $gte: dates[0], $lte: dates.at(-1) },
    ...(staffId ? { staffResourceId: staffId } : {}),
  };
  const staffQuery = { vendorId, ...(staffId ? { _id: staffId } : {}) };
  const [staffRows, records] = await Promise.all([
    VendorResource.find(staffQuery)
      .select("name role status joiningDate lifecycleHistory createdAt")
      .sort({ name: 1, _id: 1 })
      .lean(),
    StaffAttendance.find(attendanceQuery).sort({ staffResourceId: 1, attendanceDate: 1 }).lean(),
  ]);
  if (staffId && !staffRows.length) {
    throw new StaffAttendanceError("Staff member not found", "attendance_staff_not_found", 404);
  }
  const recordsByStaff = new Map();
  for (const record of records) {
    const key = String(record.staffResourceId);
    if (!recordsByStaff.has(key)) recordsByStaff.set(key, new Map());
    recordsByStaff.get(key).set(record.attendanceDate, record);
  }
  const todayKey = getIstDateKey(now);
  const staff = [];
  for (const resource of staffRows) {
    const recordMap = recordsByStaff.get(String(resource._id)) || new Map();
    const days = dates.map((dateKey) => calendarDay({
      dateKey,
      resource,
      record: recordMap.get(dateKey),
      todayKey,
    }));
    const reportable = days.some((day) => (
      day.attendance || !["BEFORE_JOINING", "INACTIVE"].includes(day.status)
    ));
    if (!staffId && !reportable) continue;
    const summary = summarizeCalendar(days);
    staff.push({
      staffResourceId: String(resource._id),
      name: resource.name || "",
      designation: resource.role || "",
      currentStatus: resource.status || "Inactive",
      joiningDate: effectiveJoiningDate(resource),
      ...summary,
      hasHistoricalEligibilityUncertainty: summary.uncertainNotMarkedCount > 0,
      ...(staffId ? { calendar: days } : {}),
    });
  }
  return {
    month: monthKey,
    monthStart: dates[0],
    monthEnd: dates.at(-1),
    staff,
  };
}

module.exports = {
  ATTENDANCE_STATUSES,
  BULK_STATUSES,
  StaffAttendanceError,
  actorFromRequest,
  bulkMarkAttendance,
  effectiveJoiningDate,
  getDailyAttendance,
  getIstDateKey,
  getMonthlyAttendanceReport,
  lifecycleForDate,
  monthDateKeys,
  parseDateKey,
  parseMonthKey,
  putAttendance,
  resetAttendance,
  validateAttendanceInput,
  validateJoiningDate,
};
