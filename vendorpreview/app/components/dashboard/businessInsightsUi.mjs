export const DEFAULT_INSIGHTS_PERIOD = "today";

export function normalizeInsightsPeriod(value) {
  return value === "month" ? "month" : DEFAULT_INSIGHTS_PERIOD;
}

export function getInsightsPeriod(data, period) {
  return data?.periods?.[normalizeInsightsPeriod(period)] || null;
}

export function clampPercentage(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 0;
  return Math.min(100, Math.max(0, number));
}

export function formatInsightsCurrency(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return "₹0";
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 2,
  }).format(number);
}
