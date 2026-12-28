import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  formatAttendanceMonth,
  getIstMonthKey,
  shiftMonthKey,
} from "../app/components/dashboard/staffAttendanceUi.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (relativePath) => fs.readFileSync(path.join(root, relativePath), "utf8");

test("month helpers remain timezone-independent across year boundaries", () => {
  assert.equal(getIstMonthKey(new Date("2026-12-31T20:00:00.000Z")), "2027-01");
  assert.equal(shiftMonthKey("2027-01", -1), "2026-12");
  assert.equal(shiftMonthKey("2024-02", 12), "2025-02");
  assert.equal(formatAttendanceMonth("2024-02"), "February 2024");
});

test("Daily View remains default and Monthly View mounts only when selected", () => {
  const source = read("app/components/dashboard/StaffAttendanceDashboard.jsx");
  assert.match(source, /useState\("daily"\)/);
  assert.match(source, /Daily View/);
  assert.match(source, /Monthly View/);
  assert.match(source, /view === "daily"[\s\S]*?<StaffAttendanceDaily[\s\S]*?: <StaffAttendanceMonthly/);
});

test("monthly summary and staff calendar requests are lazy and stale-safe", () => {
  const source = read("app/components/dashboard/StaffAttendanceMonthly.jsx");
  assert.match(source, /\/monthly\?month=/);
  assert.match(source, /\/staff\/\$\{encodeURIComponent\(selectedStaffId\)\}\/monthly\?month=/);
  assert.match(source, /if \(!vendorId \|\| !selectedStaffId\) return/);
  assert.match(source, /const summarySequence = useRef\(0\)/);
  assert.match(source, /const calendarSequence = useRef\(0\)/);
  assert.match(source, /sequence === summarySequence\.current/);
  assert.match(source, /sequence === calendarSequence\.current/);
  assert.match(source, /summarySequence\.current \+= 1/);
  assert.match(source, /calendarSequence\.current \+= 1/);
});

test("month controls prohibit future selection while retaining historical navigation", () => {
  const source = read("app/components/dashboard/StaffAttendanceMonthly.jsx");
  assert.match(source, /type="month" max=\{currentMonth\}/);
  assert.match(source, /event\.target\.value <= currentMonth/);
  assert.match(source, /shiftMonthKey\(current, -1\)/);
  assert.match(source, /disabled=\{month >= currentMonth\}/);
  assert.match(source, /Current Month/);
});

test("individual calendar aligns weekdays and reuses the daily editor", () => {
  const source = read("app/components/dashboard/StaffAttendanceMonthly.jsx");
  const daily = read("app/components/dashboard/StaffAttendanceDaily.jsx");
  assert.match(source, /calendar\[0\]\?\.weekday/);
  assert.match(source, /WEEKDAYS\.map/);
  assert.match(source, /day\.canEdit && setEditingDay\(day\)/);
  assert.match(source, /<AttendanceDialog/);
  assert.match(daily, /expectedVersion: row\.attendance\.version/);
  assert.match(source, /method: reset \? "DELETE" : "PUT"/);
  assert.match(source, /Promise\.all\(\[loadSummary\(\{ quiet: true \}\), loadCalendar\(\{ quiet: true \}\)\]\)/);
  assert.match(source, /attendance_version_conflict|changed by another user/);
});

test("monthly UI distinguishes all calendar states and incomplete hours", () => {
  const source = read("app/components/dashboard/StaffAttendanceMonthly.jsx");
  for (const status of [
    "FUTURE_UNMARKED",
    "BEFORE_JOINING",
    "INACTIVE",
    "HISTORICAL_UNCERTAIN",
  ]) assert.match(source, new RegExp(status));
  assert.match(source, /uncertainNotMarkedCount/);
  assert.match(source, /Equivalent attendance days = Present \+ \(Half Day × 0\.5\)/);
  assert.match(source, /both Time In and Time Out/);
});

test("CSV download uses authenticated API response and revokes its object URL", () => {
  const api = read("app/components/dashboard/staffAttendanceApi.js");
  const source = read("app/components/dashboard/StaffAttendanceMonthly.jsx");
  assert.match(api, /monthly\.csv\?month=/);
  assert.match(api, /getVendorAuthHeaders\(vendorId\)/);
  assert.match(api, /response\.blob\(\)/);
  assert.match(source, /downloadStaffAttendanceCsv\(vendorId, month\)/);
  assert.match(source, /URL\.createObjectURL/);
  assert.match(source, /URL\.revokeObjectURL/);
});

test("monthly cards and calendar use responsive non-table layouts", () => {
  const css = read("app/components/dashboard/StaffAttendanceMonthly.css");
  assert.match(css, /attendance-monthly-staff-list[\s\S]*?display: grid/);
  assert.match(css, /attendance-calendar-grid[\s\S]*?repeat\(7,minmax\(0,1fr\)\)/);
  assert.match(css, /@media \(max-width: 640px\)/);
  assert.match(css, /@media \(max-width: 360px\)/);
  assert.doesNotMatch(css, /overflow-x:\s*auto/);
});

test("daily refinements remove redundant date treatment and technical placeholders", () => {
  const daily = read("app/components/dashboard/StaffAttendanceDaily.jsx");
  const utilities = read("app/components/dashboard/staffAttendanceUi.mjs");
  assert.match(daily, /Manage your daily staff attendance\./);
  assert.doesNotMatch(daily, /attendance-hero-date/);
  assert.doesNotMatch(daily, /Record and correct attendance/);
  assert.doesNotMatch(utilities, /Not recorded|Not available/);
});
