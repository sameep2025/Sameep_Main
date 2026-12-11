const APPOINTMENT_TIMEZONE = "Asia/Kolkata";
const IST_OFFSET_MINUTES = 330;
const DEFAULT_OPEN_MINUTES = 9 * 60;
const DEFAULT_CLOSE_MINUTES = 21 * 60;
const DEFAULT_DURATION_MINUTES = 30;
const ALLOWED_SLOT_INTERVALS = new Set([15, 30]);
const MAX_DURATION_MINUTES = 24 * 60;

const WEEKDAYS = [
  "sunday",
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
];

function parseCalendarDate(value) {
  const match = String(value || "").trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const candidate = new Date(Date.UTC(year, month - 1, day));
  if (
    candidate.getUTCFullYear() !== year ||
    candidate.getUTCMonth() !== month - 1 ||
    candidate.getUTCDate() !== day
  ) return null;
  return { value: `${match[1]}-${match[2]}-${match[3]}`, year, month, day };
}

function formatCalendarDate(date) {
  return [
    date.getUTCFullYear(),
    String(date.getUTCMonth() + 1).padStart(2, "0"),
    String(date.getUTCDate()).padStart(2, "0"),
  ].join("-");
}

function addCalendarDays(dateValue, amount) {
  const parsed = parseCalendarDate(dateValue);
  if (!parsed) return "";
  return formatCalendarDate(new Date(Date.UTC(parsed.year, parsed.month - 1, parsed.day + amount)));
}

function getWeekday(dateValue) {
  const parsed = parseCalendarDate(dateValue);
  if (!parsed) return "";
  return WEEKDAYS[new Date(Date.UTC(parsed.year, parsed.month - 1, parsed.day)).getUTCDay()];
}

function parseClockMinutes(hourText, minuteText, meridiem) {
  let hour = Number(hourText);
  const minute = Number(minuteText || 0);
  if (!Number.isInteger(hour) || hour < 1 || hour > 12 || minute < 0 || minute > 59) return null;
  const suffix = String(meridiem || "").toUpperCase();
  if (suffix === "AM" && hour === 12) hour = 0;
  if (suffix === "PM" && hour !== 12) hour += 12;
  return hour * 60 + minute;
}

function parseBusinessHoursRange(value) {
  const normalized = String(value || "")
    .replace(/[–—]/g, "-")
    .replace(/\./g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!normalized) return { kind: "malformed" };
  if (/^closed$/i.test(normalized)) return { kind: "closed" };
  if (/^(?:open\s*)?(?:24\s*(?:hours?|hrs?)|24\/7)$/i.test(normalized)) {
    return { kind: "hours", startMinutes: 0, endMinutes: 24 * 60 };
  }
  const match = normalized.match(
    /^(\d{1,2})(?::(\d{2}))?\s*(AM|PM)\s*(?:-|to)\s*(\d{1,2})(?::(\d{2}))?\s*(AM|PM)$/i
  );
  if (!match) return { kind: "malformed" };
  const startMinutes = parseClockMinutes(match[1], match[2], match[3]);
  let endMinutes = parseClockMinutes(match[4], match[5], match[6]);
  if (startMinutes === null || endMinutes === null) return { kind: "malformed" };
  if (endMinutes <= startMinutes) endMinutes += 24 * 60;
  return { kind: "hours", startMinutes, endMinutes };
}

function resolveBusinessWindow(businessHours, dateValue, { logger = console } = {}) {
  const weekday = getWeekday(dateValue);
  const entries = Array.isArray(businessHours) ? businessHours : [];
  const entry = entries.find((item) => String(item?.day || "").trim().toLowerCase() === weekday);
  if (!entry) {
    return {
      kind: "hours",
      source: "fallback",
      startMinutes: DEFAULT_OPEN_MINUTES,
      endMinutes: DEFAULT_CLOSE_MINUTES,
    };
  }
  const parsed = parseBusinessHoursRange(entry.hours);
  if (parsed.kind === "malformed") {
    logger?.warn?.("Appointment scheduling used fallback for malformed business hours", {
      weekday,
      hours: String(entry.hours || "").slice(0, 80),
    });
    return {
      kind: "hours",
      source: "malformed_fallback",
      startMinutes: DEFAULT_OPEN_MINUTES,
      endMinutes: DEFAULT_CLOSE_MINUTES,
    };
  }
  return { ...parsed, source: "configured" };
}

function normalizeDurationMinutes(value, fallback = DEFAULT_DURATION_MINUTES) {
  const duration = value === undefined || value === null || value === "" ? fallback : Number(value);
  if (!Number.isInteger(duration) || duration <= 0 || duration > MAX_DURATION_MINUTES) return null;
  return duration;
}

function normalizeIntervalMinutes(value, fallback = 30) {
  const interval = Number(value || fallback);
  return ALLOWED_SLOT_INTERVALS.has(interval) ? interval : fallback;
}

function istInstant(dateValue, totalMinutes) {
  const parsed = parseCalendarDate(dateValue);
  if (!parsed) return null;
  return new Date(
    Date.UTC(parsed.year, parsed.month - 1, parsed.day, 0, totalMinutes) -
      IST_OFFSET_MINUTES * 60 * 1000
  );
}

function getIstDateAndMinutes(date = new Date()) {
  const shifted = new Date(date.getTime() + IST_OFFSET_MINUTES * 60 * 1000);
  return {
    date: formatCalendarDate(shifted),
    minutes: shifted.getUTCHours() * 60 + shifted.getUTCMinutes(),
  };
}

function formatSlot(totalMinutes) {
  const normalized = ((totalMinutes % 1440) + 1440) % 1440;
  const hour24 = Math.floor(normalized / 60);
  const minute = normalized % 60;
  const hour12 = hour24 % 12 || 12;
  const period = hour24 >= 12 ? "PM" : "AM";
  return {
    value: `${String(hour24).padStart(2, "0")}:${String(minute).padStart(2, "0")}`,
    label: `${hour12}:${String(minute).padStart(2, "0")} ${period}`,
    group: hour24 < 12 ? "morning" : hour24 < 17 ? "afternoon" : "evening",
  };
}

function buildDayAvailability({
  businessHours,
  date,
  intervalMinutes = 30,
  durationMinutes = DEFAULT_DURATION_MINUTES,
  now = new Date(),
  logger = console,
}) {
  const parsedDate = parseCalendarDate(date);
  if (!parsedDate) return null;
  const interval = normalizeIntervalMinutes(intervalMinutes);
  const duration = normalizeDurationMinutes(durationMinutes);
  if (!duration) return null;
  const current = getIstDateAndMinutes(now);
  const isPast = date < current.date;
  const window = resolveBusinessWindow(businessHours, date, { logger });
  if (isPast || window.kind === "closed") {
    return {
      date,
      weekday: getWeekday(date),
      isPast,
      isClosed: window.kind === "closed",
      source: window.source,
      ...(window.kind === "hours" ? {
        opensAt: formatSlot(window.startMinutes).value,
        closesAt: formatSlot(window.endMinutes).value,
      } : {}),
      slots: [],
    };
  }
  const slots = [];
  for (
    let startMinutes = window.startMinutes;
    startMinutes + duration <= window.endMinutes && startMinutes < 1440;
    startMinutes += interval
  ) {
    const startAt = istInstant(date, startMinutes);
    if (!startAt || startAt.getTime() < now.getTime()) continue;
    slots.push(formatSlot(startMinutes));
  }
  return {
    date,
    weekday: getWeekday(date),
    isPast: false,
    isClosed: false,
    source: window.source,
    opensAt: formatSlot(window.startMinutes).value,
    closesAt: formatSlot(window.endMinutes).value,
    slots,
  };
}

function buildAvailability({
  businessHours,
  startDate,
  days = 1,
  intervalMinutes,
  durationMinutes,
  now,
  logger,
}) {
  if (!parseCalendarDate(startDate)) return null;
  const count = Math.max(1, Math.min(14, Number(days) || 1));
  return Array.from({ length: count }, (_, index) =>
    buildDayAvailability({
      businessHours,
      date: addCalendarDays(startDate, index),
      intervalMinutes,
      durationMinutes,
      now,
      logger,
    })
  );
}

function validateSchedule({
  businessHours,
  startAt,
  durationMinutes,
  allowOutsideBusinessHours = false,
  now = new Date(),
  logger = console,
}) {
  const duration = normalizeDurationMinutes(durationMinutes);
  if (!duration) {
    return { ok: false, code: "invalid_appointment_duration", message: "Appointment duration is invalid" };
  }
  if (!(startAt instanceof Date) || Number.isNaN(startAt.getTime())) {
    return { ok: false, code: "invalid_appointment_datetime", message: "Appointment date and time is invalid" };
  }
  if (startAt.getTime() < now.getTime()) {
    return { ok: false, code: "appointment_time_in_past", message: "Appointment time cannot be in the past" };
  }
  const local = getIstDateAndMinutes(startAt);
  const window = resolveBusinessWindow(businessHours, local.date, { logger });
  const outside =
    window.kind === "closed" ||
    local.minutes < window.startMinutes ||
    local.minutes + duration > window.endMinutes;
  if (outside && !allowOutsideBusinessHours) {
    return {
      ok: false,
      code: window.kind === "closed" ? "appointment_day_closed" : "appointment_outside_business_hours",
      message: window.kind === "closed"
        ? "The business is closed on the selected day"
        : "Appointment time must fit within business hours",
    };
  }
  return {
    ok: true,
    durationMinutes: duration,
    endAt: new Date(startAt.getTime() + duration * 60 * 1000),
    outsideBusinessHours: outside,
    scheduleSource: window.source,
  };
}

module.exports = {
  APPOINTMENT_TIMEZONE,
  DEFAULT_DURATION_MINUTES,
  addCalendarDays,
  buildAvailability,
  getIstDateAndMinutes,
  normalizeDurationMinutes,
  parseBusinessHoursRange,
  parseCalendarDate,
  resolveBusinessWindow,
  validateSchedule,
};
