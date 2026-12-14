const { isValidCustomerMonthDay } = require("../utils/customerOccasionDate");
const { getIstDateParts } = require("./revenueReportingTimezone");

const OCCASION_TYPES = new Set(["ALL", "BIRTHDAY", "ANNIVERSARY"]);
const UPCOMING_DAY_OPTIONS = new Set([1, 7, 15, 30]);

class CustomerOccasionError extends Error {
  constructor(message, code) {
    super(message);
    this.name = "CustomerOccasionError";
    this.code = code;
    this.statusCode = 400;
  }
}

function normalizeOccasionFilters(filters = {}) {
  const occasionType = String(filters.occasionType || "ALL").trim().toUpperCase();
  const rawUpcomingDays = filters.upcomingDays === undefined || filters.upcomingDays === ""
    ? 7
    : filters.upcomingDays;
  const upcomingDays = Number.parseInt(rawUpcomingDays, 10);
  if (!OCCASION_TYPES.has(occasionType)) {
    throw new CustomerOccasionError("Invalid occasion filter", "invalid_occasion_filter");
  }
  if (!/^\d+$/.test(String(rawUpcomingDays)) || !UPCOMING_DAY_OPTIONS.has(upcomingDays)) {
    throw new CustomerOccasionError("Invalid upcoming date range", "invalid_occasion_range");
  }
  return { occasionType, upcomingDays };
}

function isLeapYear(year) {
  return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
}

function calendarDayNumber({ year, month, day }) {
  return Math.floor(Date.UTC(year, month, day) / 86400000);
}

function occurrenceForYear(monthDay, year) {
  if (!monthDay || !isValidCustomerMonthDay(monthDay)) return null;
  const [monthNumber, storedDay] = monthDay.split("/").map(Number);
  const day = monthNumber === 2 && storedDay === 29 && !isLeapYear(year) ? 28 : storedDay;
  return { year, month: monthNumber - 1, day };
}

function nextAnnualOccurrence(monthDay, today) {
  let occurrence = occurrenceForYear(monthDay, today.year);
  if (!occurrence) return null;
  if (calendarDayNumber(occurrence) < calendarDayNumber(today)) {
    occurrence = occurrenceForYear(monthDay, today.year + 1);
  }
  return occurrence;
}

function dateKey(parts) {
  return `${parts.year}-${String(parts.month + 1).padStart(2, "0")}-${String(parts.day).padStart(2, "0")}`;
}

function buildCustomerOccasions(rows, filters = {}, now = new Date()) {
  const normalized = normalizeOccasionFilters(filters);
  const today = getIstDateParts(now);
  const todayNumber = calendarDayNumber(today);
  const definitions = [];
  if (normalized.occasionType !== "ANNIVERSARY") {
    definitions.push({ field: "birthdayMonthDay", type: "BIRTHDAY", label: "Birthday" });
  }
  if (normalized.occasionType !== "BIRTHDAY") {
    definitions.push({ field: "anniversaryMonthDay", type: "ANNIVERSARY", label: "Anniversary" });
  }

  const occasions = [];
  for (const row of rows || []) {
    for (const definition of definitions) {
      const storedMonthDay = String(row?.[definition.field] || "").trim();
      const occurrence = nextAnnualOccurrence(storedMonthDay, today);
      if (!occurrence) continue;
      const daysRemaining = calendarDayNumber(occurrence) - todayNumber;
      if (daysRemaining < 0 || daysRemaining >= normalized.upcomingDays) continue;
      occasions.push({
        associationKey: row.associationKey,
        customerId: row.customerId || "",
        name: row.name || "",
        phone: row.phone || "",
        marketingConsentStatus: row.marketingConsentStatus || "UNKNOWN",
        marketingConsentSource: row.marketingConsentSource || "UNKNOWN",
        occasionType: definition.type,
        occasionLabel: definition.label,
        storedMonthDay,
        occurrenceDate: dateKey(occurrence),
        daysRemaining,
      });
    }
  }

  occasions.sort((left, right) => (
    left.daysRemaining - right.daysRemaining ||
    left.occasionType.localeCompare(right.occasionType) ||
    String(left.name || "").localeCompare(String(right.name || ""), "en-IN", { sensitivity: "base" }) ||
    String(left.phone || "").localeCompare(String(right.phone || "")) ||
    String(left.associationKey).localeCompare(String(right.associationKey))
  ));
  return { filters: normalized, occasions };
}

function filterDirectoryRowsForOccasions(rows, filters = {}, now = new Date()) {
  const { occasions } = buildCustomerOccasions(rows, filters, now);
  const matchingKeys = new Set(occasions.map((occasion) => occasion.associationKey));
  return (rows || []).filter((row) => matchingKeys.has(row.associationKey));
}

function pageCustomerOccasions(rows, filters = {}, pagination = {}, now = new Date()) {
  const { occasions, filters: normalized } = buildCustomerOccasions(rows, filters, now);
  const limitValue = Number.parseInt(pagination.limit, 10);
  const offsetValue = Number.parseInt(pagination.offset, 10);
  const limit = Number.isInteger(limitValue) ? Math.min(Math.max(limitValue, 1), 100) : 20;
  const offset = Number.isInteger(offsetValue) ? Math.max(offsetValue, 0) : 0;
  const items = occasions.slice(offset, offset + limit);
  const customerCount = new Set(occasions.map((occasion) => occasion.associationKey)).size;
  return {
    items,
    counts: { customers: customerCount, occasions: occasions.length },
    filters: normalized,
    timezone: "Asia/Kolkata",
    asOfDate: dateKey(getIstDateParts(now)),
    pagination: {
      limit,
      offset,
      total: occasions.length,
      hasMore: offset + items.length < occasions.length,
      nextOffset: offset + items.length < occasions.length ? offset + items.length : null,
    },
  };
}

module.exports = {
  CustomerOccasionError,
  buildCustomerOccasions,
  filterDirectoryRowsForOccasions,
  normalizeOccasionFilters,
  pageCustomerOccasions,
  _private: { calendarDayNumber, isLeapYear, nextAnnualOccurrence, occurrenceForYear },
};
