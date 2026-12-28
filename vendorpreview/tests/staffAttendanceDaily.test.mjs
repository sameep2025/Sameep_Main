import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  ATTENDANCE_STATUS_OPTIONS,
  ATTENDANCE_SUMMARY_STATUSES,
  attendanceFormFromRow,
  formatAttendanceTime,
  formatWorkingDuration,
  getIstDateKey,
  getIstMonthKey,
  getIstTimeInput,
  isFutureDate,
  minutesToTimeInput,
  shiftDateKey,
  shiftMonthKey,
  statusLabel,
  timeInputToMinutes,
  validateAttendanceForm,
} from "../app/components/dashboard/staffAttendanceUi.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (relativePath) => fs.readFileSync(path.join(root, relativePath), "utf8");

test("attendance date helpers use IST and navigate calendar boundaries", () => {
  assert.equal(getIstDateKey(new Date("2026-12-31T20:00:00.000Z")), "2027-01-01");
  assert.equal(getIstTimeInput(new Date("2026-12-31T20:00:00.000Z")), "01:30");
  assert.equal(shiftDateKey("2026-12-31", 1), "2027-01-01");
  assert.equal(shiftDateKey("2027-03-01", -1), "2027-02-28");
  assert.equal(isFutureDate("2027-01-02", new Date("2026-12-31T20:00:00.000Z")), true);
  assert.equal(isFutureDate("2027-01-01", new Date("2026-12-31T20:00:00.000Z")), false);
});

test("all six statuses have stable labels and summary coverage", () => {
  assert.deepEqual(ATTENDANCE_STATUS_OPTIONS.map(({ value }) => value), [
    "PRESENT", "HALF_DAY", "LEAVE", "PAID_HOLIDAY", "ABSENT",
  ]);
  assert.deepEqual(ATTENDANCE_SUMMARY_STATUSES.map(({ value }) => value), [
    "PRESENT", "HALF_DAY", "LEAVE", "PAID_HOLIDAY", "ABSENT", "NOT_MARKED",
  ]);
  assert.equal(statusLabel("PAID_HOLIDAY"), "Paid Holiday");
  assert.equal(statusLabel("NOT_MARKED"), "Not Marked");
});

test("optional attendance times and working duration follow SA-P1 rules", () => {
  assert.equal(validateAttendanceForm({ status: "PRESENT", timeIn: "", timeOut: "" }), "");
  assert.equal(validateAttendanceForm({ status: "PRESENT", timeIn: "09:15", timeOut: "" }), "");
  assert.match(validateAttendanceForm({ status: "PRESENT", timeIn: "", timeOut: "17:00" }), /requires Time In/);
  assert.match(validateAttendanceForm({ status: "HALF_DAY", timeIn: "14:00", timeOut: "13:45" }), /cannot be earlier/);
  assert.equal(validateAttendanceForm({ status: "LEAVE", timeIn: "09:00", timeOut: "08:00" }), "");
  assert.equal(timeInputToMinutes("09:15"), 555);
  assert.equal(timeInputToMinutes("24:00"), null);
  assert.equal(minutesToTimeInput(555), "09:15");
  assert.equal(formatAttendanceTime(555), "9:15 am");
  assert.equal(formatWorkingDuration(495), "8 hr 15 min");
  assert.equal(formatWorkingDuration(null), "-");
  assert.equal(formatAttendanceTime(null), "-");
  assert.equal(formatWorkingDuration(0), "0 min");
  assert.equal(getIstMonthKey(new Date("2026-12-31T20:00:00.000Z")), "2027-01");
  assert.equal(shiftMonthKey("2026-12", 1), "2027-01");
});

test("future attendance permits only leave and paid holiday", () => {
  assert.match(validateAttendanceForm({ status: "PRESENT", timeIn: "", timeOut: "" }, { future: true }), /Future dates/);
  assert.equal(validateAttendanceForm({ status: "LEAVE", timeIn: "", timeOut: "" }, { future: true }), "");
  assert.equal(validateAttendanceForm({ status: "PAID_HOLIDAY", timeIn: "", timeOut: "" }, { future: true }), "");
});

test("existing and reset records initialize the attendance editor safely", () => {
  assert.deepEqual(attendanceFormFromRow({ attendance: {
    status: "HALF_DAY", timeInMinutes: 600, timeOutMinutes: 840, remarks: "Training",
  } }), {
    status: "HALF_DAY", timeIn: "10:00", timeOut: "14:00", remarks: "Training", currentTimeField: "",
  });
  assert.equal(attendanceFormFromRow({ attendance: { isReset: true, status: "ABSENT" } }).status, "PRESENT");
});

test("Dashboard V2 navigation uses the registered attendance permission and locked-item behavior", () => {
  const explore = read("app/_Explore/Explore.jsx");
  const sidebar = read("app/components/dashboard/AdminDashboardV2Sidebar.jsx");
  assert.match(explore, /id: "staff-attendance"[\s\S]*?setViewMode\("staff-attendance-dashboard"\)/);
  assert.match(explore, /viewMode === "staff-attendance-dashboard"[\s\S]*?<StaffAttendanceDashboard key=\{vendorId\} vendorId=\{vendorId\}/);
  assert.match(sidebar, /attendance: LuCalendarCheck/);
  assert.match(sidebar, /disabled=\{item\.locked\}/);
  assert.match(sidebar, /aria-disabled=\{item\.locked \? "true"/);
});

test("daily screen prevents stale responses and preserves server-authoritative writes", () => {
  const source = read("app/components/dashboard/StaffAttendanceDaily.jsx");
  assert.match(source, /const requestSequence = useRef\(0\)/);
  assert.match(source, /const controller = new AbortController\(\)/);
  assert.match(source, /sequence === requestSequence\.current/);
  assert.match(source, /controller\.abort\(\)/);
  assert.match(source, /expectedVersion: row\.attendance\.version/);
  assert.match(source, /attendance_version_conflict/);
  assert.match(source, /await loadDaily\(\{ quiet: true \}\)/);
  assert.doesNotMatch(source, /setData\([^)]*map\(/);
});

test("individual, reset and bulk workflows preserve concurrency safeguards", () => {
  const source = read("app/components/dashboard/StaffAttendanceDaily.jsx");
  assert.match(source, /currentTimeField: field/);
  assert.match(source, /window\.confirm\(`Reset \$\{row\.name\}'s attendance to Not Marked\?`\)/);
  assert.match(source, /method: reset \? "DELETE" : "PUT"/);
  assert.match(source, /attendance_overwrite_confirmation_required/);
  assert.match(source, /conflict\?\.details\?\.reviewedVersions \|\| conflicts\.map/);
  assert.match(source, /overwrite: true, reviewedVersions/);
  assert.match(source, /attendance_overwrite_confirmation_stale/);
  assert.match(source, /if \(!selectedIds\.length \|\| bulkSubmitting\) return/);
  assert.match(source, /\["PRESENT", "LEAVE", "PAID_HOLIDAY", "ABSENT"\]/);
  assert.doesNotMatch(source, /\["PRESENT", "HALF_DAY", "LEAVE", "PAID_HOLIDAY", "ABSENT"\]\.map/);
});

test("uncertain eligibility and historical inactive attendance remain visible", () => {
  const source = read("app/components/dashboard/StaffAttendanceDaily.jsx");
  assert.match(source, /summary\?\.uncertainNotMarked/);
  assert.match(source, /Historical eligibility uncertain/);
  assert.match(source, /row\.currentStatus === "Inactive"/);
  assert.match(source, /const canSelect = row\.eligibility\?\.eligible === true/);
  assert.match(source, /onClick=\{\(\) => setEditingRow\(row\)\}/);
});

test("My Staff sends joining dates only when explicitly supplied and shows the fallback", () => {
  const source = read("app/components/dashboard/MyStylist.jsx");
  assert.match(source, /joiningDate: ""/);
  assert.match(source, /\.\.\.\(formData\.joiningDate \? \{ joiningDate: formData\.joiningDate \} : \{\}\)/);
  assert.match(source, /max=\{getIstDateKey\(\)\}/);
  assert.match(source, /Using staff creation date/);
  assert.match(source, /errorBody\.message/);
  assert.match(source, /showInBillingStylistSelection: formData\.showInBillingStylistSelection/);
  assert.match(source, /quickLoginPasscode/);
});

test("attendance layout stacks for small screens without primary horizontal scrolling", () => {
  const css = read("app/components/dashboard/StaffAttendanceDaily.css");
  assert.match(css, /@media \(max-width: 640px\)/);
  assert.match(css, /@media \(max-width: 360px\)/);
  assert.match(css, /\.attendance-staff-list article[\s\S]*?min-width: 0/);
  assert.match(css, /\.attendance-dialog-backdrop[\s\S]*?overflow-y: auto/);
  assert.match(css, /bottom: max\([^;]*env\(safe-area-inset-bottom\)/);
});

test("attendance API uses the existing authenticated vendor request contract", () => {
  const source = read("app/components/dashboard/staffAttendanceApi.js");
  assert.match(source, /getVendorAuthHeaders\(vendorId\)/);
  assert.match(source, /\/api\/vendor\/attendance\/\$\{encodeURIComponent\(vendorId\)\}/);
  assert.match(source, /signal/);
  assert.match(source, /payload\?\.code/);
  assert.match(source, /payload\?\.details/);
});
