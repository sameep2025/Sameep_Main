const IST_OFFSET_MS = 330 * 60 * 1000;

export const DASHBOARD_VARIANTS = Object.freeze({
  CLASSIC: "classic",
  V2: "v2",
});

export function normalizeDashboardVariant(value) {
  return value === DASHBOARD_VARIANTS.V2
    ? DASHBOARD_VARIANTS.V2
    : DASHBOARD_VARIANTS.CLASSIC;
}

export function getDashboardVariantStorageKey(vendorId) {
  const normalizedVendorId = String(vendorId || "").trim();
  return normalizedVendorId ? `ynotDashboardVariant:${normalizedVendorId}` : "";
}

export function getBusinessInitials(businessName) {
  const words = String(businessName || "")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (!words.length) return "B";
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return `${words[0][0]}${words[words.length - 1][0]}`.toUpperCase();
}

function getIstDateParts(value = new Date()) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) throw new TypeError("Valid date required");
  const shifted = new Date(date.getTime() + IST_OFFSET_MS);
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth(),
    day: shifted.getUTCDate(),
  };
}

function toIstUtcBoundary({ year, month, day }) {
  return new Date(Date.UTC(year, month, day) - IST_OFFSET_MS);
}

export function getIstDateKey(value = new Date()) {
  const { year, month, day } = getIstDateParts(value);
  return `${year}-${String(month + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

export function getLastSevenDaysIstRange(value = new Date()) {
  const parts = getIstDateParts(value);
  const from = toIstUtcBoundary({ ...parts, day: parts.day - 6 });
  const to = toIstUtcBoundary({ ...parts, day: parts.day + 1 });
  return {
    from: from.toISOString(),
    to: to.toISOString(),
    endMode: "exclusive",
  };
}

export function getYesterdayIstDateKey(value = new Date()) {
  const parts = getIstDateParts(value);
  const calendarDate = new Date(Date.UTC(parts.year, parts.month, parts.day - 1));
  return `${calendarDate.getUTCFullYear()}-${String(calendarDate.getUTCMonth() + 1).padStart(2, "0")}-${String(calendarDate.getUTCDate()).padStart(2, "0")}`;
}

export function finiteNumberOrNull(value) {
  if (value === null || value === undefined || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

export function buildYesterdayComparison(todayValue, yesterdayValue) {
  const today = finiteNumberOrNull(todayValue);
  const yesterday = finiteNumberOrNull(yesterdayValue);
  if (today === null || yesterday === null) {
    return { status: "unavailable", percentage: null, direction: "none" };
  }
  if (yesterday === 0) {
    return {
      status: today === 0 ? "both-zero" : "yesterday-zero",
      percentage: null,
      direction: today > 0 ? "up" : "none",
    };
  }
  const percentage = ((today - yesterday) / yesterday) * 100;
  return {
    status: "comparable",
    percentage,
    direction: percentage > 0 ? "up" : percentage < 0 ? "down" : "same",
  };
}
