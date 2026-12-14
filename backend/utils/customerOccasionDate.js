const MONTH_DAY_PATTERN = /^(0[1-9]|1[0-2])\/(0[1-9]|[12]\d|3[01])$/;
const DAYS_IN_MONTH = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

function normalizeCustomerMonthDay(value) {
  if (value === undefined) return undefined;
  if (value === null) return "";
  return String(value).trim();
}

function isValidCustomerMonthDay(value) {
  const normalized = normalizeCustomerMonthDay(value);
  if (normalized === "") return true;
  if (typeof normalized !== "string" || !MONTH_DAY_PATTERN.test(normalized)) return false;

  const [month, day] = normalized.split("/").map(Number);
  return day <= DAYS_IN_MONTH[month - 1];
}

function validateOptionalCustomerMonthDay(value, label = "Date") {
  const normalized = normalizeCustomerMonthDay(value);
  if (!isValidCustomerMonthDay(normalized)) {
    return {
      ok: false,
      value: normalized,
      message: `${label} must be a valid date in MM/DD format`,
    };
  }

  return { ok: true, value: normalized };
}

module.exports = {
  isValidCustomerMonthDay,
  normalizeCustomerMonthDay,
  validateOptionalCustomerMonthDay,
};
