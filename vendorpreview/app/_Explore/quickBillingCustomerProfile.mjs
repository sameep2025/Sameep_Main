const MONTH_DAY_PATTERN = /^(0[1-9]|1[0-2])\/(0[1-9]|[12]\d|3[01])$/;
const DAYS_IN_MONTH = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

export function formatCustomerMonthDayInput(value) {
  const digits = String(value || "").replace(/\D/g, "").slice(0, 4);
  return digits.length > 2 ? `${digits.slice(0, 2)}/${digits.slice(2)}` : digits;
}

export function validateCustomerMonthDay(value, label = "Date") {
  const normalized = String(value || "").trim();
  if (!normalized) return { valid: true, value: "", error: "" };
  if (!MONTH_DAY_PATTERN.test(normalized)) {
    return { valid: false, value: normalized, error: `${label} must use MM/DD` };
  }

  const [month, day] = normalized.split("/").map(Number);
  if (day > DAYS_IN_MONTH[month - 1]) {
    return { valid: false, value: normalized, error: `${label} is not a valid calendar date` };
  }
  return { valid: true, value: normalized, error: "" };
}

export function buildCustomerProfilePatch({ current = {}, loaded = {} } = {}) {
  const patch = {};
  const currentName = String(current.name || "").trim().replace(/\s+/g, " ");
  const loadedName = String(loaded.name || "").trim().replace(/\s+/g, " ");
  if (currentName && currentName !== loadedName) patch.name = currentName;

  for (const [field, label] of [
    ["birthdayMonthDay", "Birthday"],
    ["anniversaryMonthDay", "Anniversary"],
  ]) {
    const validation = validateCustomerMonthDay(current[field], label);
    if (!validation.valid) return { valid: false, error: validation.error, patch: {} };
    const previous = String(loaded[field] || "").trim();
    if (validation.value !== previous) patch[field] = validation.value;
  }

  return { valid: true, error: "", patch };
}

export function buildCustomerDirectoryProfilePatch({ current = {}, loaded = {} } = {}) {
  const result = buildCustomerProfilePatch({ current, loaded });
  if (!result.valid) return result;

  const currentName = String(current.name || "").trim().replace(/\s+/g, " ");
  const loadedName = String(loaded.name || "").trim().replace(/\s+/g, " ");
  if (currentName !== loadedName) result.patch.name = currentName;
  return result;
}
