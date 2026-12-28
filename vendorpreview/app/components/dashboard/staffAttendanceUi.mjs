const IST_OFFSET_MS = 330 * 60 * 1000;

export const ATTENDANCE_STATUS_OPTIONS = Object.freeze([
  { value: "PRESENT", label: "Present" },
  { value: "HALF_DAY", label: "Half Day" },
  { value: "LEAVE", label: "Leave" },
  { value: "PAID_HOLIDAY", label: "Paid Holiday" },
  { value: "ABSENT", label: "Absent" },
]);

export const ATTENDANCE_SUMMARY_STATUSES = Object.freeze([
  ...ATTENDANCE_STATUS_OPTIONS,
  { value: "NOT_MARKED", label: "Not Marked" },
]);

export function getIstDateKey(value = new Date()) {
  const date = value instanceof Date ? value : new Date(value);
  const shifted = new Date(date.getTime() + IST_OFFSET_MS);
  return `${shifted.getUTCFullYear()}-${String(shifted.getUTCMonth() + 1).padStart(2, "0")}-${String(shifted.getUTCDate()).padStart(2, "0")}`;
}

export function getIstMonthKey(value = new Date()) {
  return getIstDateKey(value).slice(0, 7);
}

export function shiftMonthKey(monthKey, months) {
  const [year, month] = String(monthKey).split("-").map(Number);
  const shifted = new Date(Date.UTC(year, month - 1 + months, 1));
  return `${shifted.getUTCFullYear()}-${String(shifted.getUTCMonth() + 1).padStart(2, "0")}`;
}

export function formatAttendanceMonth(monthKey) {
  const [year, month] = String(monthKey).split("-").map(Number);
  if (!year || !month) return "";
  return new Intl.DateTimeFormat("en-IN", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(year, month - 1, 1)));
}

export function shiftDateKey(dateKey, days) {
  const [year, month, day] = String(dateKey).split("-").map(Number);
  const shifted = new Date(Date.UTC(year, month - 1, day + days));
  return `${shifted.getUTCFullYear()}-${String(shifted.getUTCMonth() + 1).padStart(2, "0")}-${String(shifted.getUTCDate()).padStart(2, "0")}`;
}

export function formatAttendanceDate(dateKey, options = {}) {
  const [year, month, day] = String(dateKey).split("-").map(Number);
  if (!year || !month || !day) return "";
  return new Intl.DateTimeFormat("en-IN", {
    day: "numeric",
    month: options.short ? "short" : "long",
    year: "numeric",
    weekday: options.weekday === false ? undefined : "long",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(year, month - 1, day)));
}

export function minutesToTimeInput(value) {
  if (!Number.isInteger(value)) return "";
  return `${String(Math.floor(value / 60)).padStart(2, "0")}:${String(value % 60).padStart(2, "0")}`;
}

export function getIstTimeInput(value = new Date()) {
  const date = value instanceof Date ? value : new Date(value);
  const shifted = new Date(date.getTime() + IST_OFFSET_MS);
  return `${String(shifted.getUTCHours()).padStart(2, "0")}:${String(shifted.getUTCMinutes()).padStart(2, "0")}`;
}

export function timeInputToMinutes(value) {
  if (!value) return null;
  const match = String(value).match(/^(\d{2}):(\d{2})$/);
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59) return null;
  return hour * 60 + minute;
}

export function formatAttendanceTime(value) {
  if (!Number.isInteger(value)) return "-";
  const hour = Math.floor(value / 60);
  const minute = value % 60;
  return new Intl.DateTimeFormat("en-IN", {
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
    timeZone: "UTC",
  }).format(new Date(Date.UTC(2020, 0, 1, hour, minute)));
}

export function formatWorkingDuration(value) {
  if (!Number.isInteger(value)) return "-";
  const hours = Math.floor(value / 60);
  const minutes = value % 60;
  if (!hours) return `${minutes} min`;
  if (!minutes) return `${hours} hr`;
  return `${hours} hr ${minutes} min`;
}

export function statusLabel(status) {
  return ATTENDANCE_SUMMARY_STATUSES.find((option) => option.value === status)?.label || "Not Marked";
}

export function isFutureDate(dateKey, now = new Date()) {
  return String(dateKey) > getIstDateKey(now);
}

export function validateAttendanceForm({ status, timeIn, timeOut }, { future = false } = {}) {
  if (!ATTENDANCE_STATUS_OPTIONS.some((option) => option.value === status)) {
    return "Choose an attendance status.";
  }
  if (future && !["LEAVE", "PAID_HOLIDAY"].includes(status)) {
    return "Future dates allow only Leave or Paid Holiday.";
  }
  if (!["PRESENT", "HALF_DAY"].includes(status)) return "";
  const inMinutes = timeInputToMinutes(timeIn);
  const outMinutes = timeInputToMinutes(timeOut);
  if (timeOut && !timeIn) return "Time Out requires Time In.";
  if (timeIn && inMinutes === null) return "Enter a valid Time In.";
  if (timeOut && outMinutes === null) return "Enter a valid Time Out.";
  if (inMinutes !== null && outMinutes !== null && outMinutes < inMinutes) {
    return "Time Out cannot be earlier than Time In. Overnight shifts are not supported.";
  }
  return "";
}

export function attendanceFormFromRow(row) {
  const attendance = row?.attendance;
  const status = attendance && !attendance.isReset ? attendance.status : "PRESENT";
  return {
    status,
    timeIn: minutesToTimeInput(attendance && !attendance.isReset ? attendance.timeInMinutes : null),
    timeOut: minutesToTimeInput(attendance && !attendance.isReset ? attendance.timeOutMinutes : null),
    remarks: attendance && !attendance.isReset ? attendance.remarks || "" : "",
    currentTimeField: "",
  };
}
