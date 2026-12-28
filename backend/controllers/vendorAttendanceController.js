const mongoose = require("mongoose");
const {
  StaffAttendanceError,
  actorFromRequest,
  bulkMarkAttendance,
  getDailyAttendance,
  getMonthlyAttendanceReport,
  putAttendance,
  resetAttendance,
} = require("../services/staffAttendanceService");

const MONTHLY_CSV_HEADERS = Object.freeze([
  "Month",
  "Staff Name",
  "Designation",
  "Current Staff Status",
  "Effective Joining Date",
  "Present",
  "Half Day",
  "Leave",
  "Paid Holiday",
  "Absent",
  "Confirmed Not Marked",
  "Equivalent Attendance Days",
  "Total Recorded Working Hours",
  "Complete Timing Record Count",
  "Historical Eligibility Uncertainty",
]);

function csvCell(value) {
  let text = String(value ?? "");
  if (/^\s*[=+\-@]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

function monthlyReportCsv(report) {
  const rows = report.staff.map((staff) => [
    report.month,
    staff.name,
    staff.designation,
    staff.currentStatus,
    staff.joiningDate,
    staff.PRESENT,
    staff.HALF_DAY,
    staff.LEAVE,
    staff.PAID_HOLIDAY,
    staff.ABSENT,
    staff.NOT_MARKED,
    staff.equivalentAttendanceDays,
    (staff.totalWorkingMinutes / 60).toFixed(2),
    staff.completeTimingRecordCount,
    staff.hasHistoricalEligibilityUncertainty ? "Yes" : "No",
  ]);
  return `\uFEFF${[
    MONTHLY_CSV_HEADERS,
    ...rows,
  ].map((row) => row.map(csvCell).join(",")).join("\r\n")}`;
}

function vendorIdFromAuth(req) {
  const vendorId = String(req.vendorWriteAuth?.vendorId || "").trim();
  if (!mongoose.Types.ObjectId.isValid(vendorId)) {
    throw new StaffAttendanceError("Vendor is invalid", "invalid_attendance_vendor", 400);
  }
  return new mongoose.Types.ObjectId(vendorId);
}

function sendError(res, error) {
  if (error instanceof StaffAttendanceError) {
    return res.status(error.statusCode || 400).json({
      success: false,
      code: error.code,
      message: error.message,
      ...(error.details ? { details: error.details } : {}),
    });
  }
  console.error("Staff attendance error:", error);
  return res.status(500).json({
    success: false,
    code: "staff_attendance_failed",
    message: "Staff attendance operation failed",
  });
}

async function daily(req, res) {
  try {
    const data = await getDailyAttendance({
      vendorId: vendorIdFromAuth(req),
      attendanceDate: req.query?.date,
    });
    return res.json({ success: true, ...data });
  } catch (error) {
    return sendError(res, error);
  }
}

async function monthly(req, res) {
  try {
    const data = await getMonthlyAttendanceReport({
      vendorId: vendorIdFromAuth(req),
      month: req.query?.month,
    });
    return res.json({ success: true, ...data });
  } catch (error) {
    return sendError(res, error);
  }
}

async function staffMonthly(req, res) {
  try {
    const data = await getMonthlyAttendanceReport({
      vendorId: vendorIdFromAuth(req),
      staffId: req.params.staffId,
      month: req.query?.month,
    });
    return res.json({ success: true, ...data, staff: data.staff[0] });
  } catch (error) {
    return sendError(res, error);
  }
}

async function monthlyCsv(req, res) {
  try {
    const data = await getMonthlyAttendanceReport({
      vendorId: vendorIdFromAuth(req),
      month: req.query?.month,
    });
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="staff-attendance-${data.month}.csv"`
    );
    return res.send(monthlyReportCsv(data));
  } catch (error) {
    return sendError(res, error);
  }
}

async function putIndividual(req, res) {
  try {
    const attendance = await putAttendance({
      vendorId: vendorIdFromAuth(req),
      staffId: req.params.staffId,
      attendanceDate: req.params.date,
      input: req.body || {},
      actor: actorFromRequest(req),
    });
    return res.json({ success: true, attendance });
  } catch (error) {
    return sendError(res, error);
  }
}

async function bulk(req, res) {
  try {
    const records = await bulkMarkAttendance({
      vendorId: vendorIdFromAuth(req),
      staffIds: req.body?.staffIds,
      attendanceDate: req.body?.attendanceDate,
      input: req.body || {},
      actor: actorFromRequest(req),
    });
    return res.json({ success: true, attendance: records });
  } catch (error) {
    return sendError(res, error);
  }
}

async function reset(req, res) {
  try {
    const attendance = await resetAttendance({
      vendorId: vendorIdFromAuth(req),
      staffId: req.params.staffId,
      attendanceDate: req.params.date,
      expectedVersion: req.body?.expectedVersion,
      actor: actorFromRequest(req),
    });
    return res.json({ success: true, attendance, logicalStatus: "NOT_MARKED" });
  } catch (error) {
    return sendError(res, error);
  }
}

module.exports = {
  bulk,
  daily,
  monthly,
  monthlyCsv,
  putIndividual,
  reset,
  staffMonthly,
  _private: { csvCell, monthlyReportCsv },
};
