const IST_OFFSET_MS = 330 * 60 * 1000;

export function getProfitLossMonthKey(value = new Date()) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) throw new TypeError("Valid date required");
  const shifted = new Date(date.getTime() + IST_OFFSET_MS);
  return `${shifted.getUTCFullYear()}-${String(shifted.getUTCMonth() + 1).padStart(2, "0")}`;
}

export function formatProfitLossCurrency(amountPaise) {
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: Number(amountPaise) % 100 === 0 ? 0 : 2,
  }).format(Number(amountPaise || 0) / 100);
}

export function warningMessage(warning = {}, report = {}) {
  const messages = {
    REVENUE_INCOMPLETE: `${warning.count || "Some"} completed bills have unavailable revenue values.`,
    REVENUE_SNAPSHOT_FALLBACK: `${warning.count || "Some"} GST bills used fallback revenue because their taxable-value snapshot was unavailable.`,
    LEGACY_BILL_DATE_FALLBACK: `${warning.count || "Some"} legacy bills use their creation date because completion date is unavailable.`,
    INVENTORY_COST_INCOMPLETE: "Some inventory cost is unknown, pending, failed, or was not tracked.",
    ACTIVE_STAFF_SALARY_MISSING: `${warning.count || "Some"} active staff members do not have a salary configured.`,
    INCENTIVE_ESTIMATE_INCOMPLETE: "The staff incentive estimate is incomplete because sales attribution or configuration is unavailable.",
    HISTORICAL_STAFF_STATUS_UNAVAILABLE: "Historical staff status is unavailable, so current active staff status was used for salary estimates.",
    MANUAL_EXPENSE_OVERLAP_POSSIBLE: "Some manual expenses may overlap with salary, incentive, or inventory costs. No entries were removed automatically.",
  };
  return messages[warning.code] || report?.message || "Some report information is incomplete.";
}

