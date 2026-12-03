const StaffIncentivePlan = require("../models/StaffIncentivePlan");
const StaffSalesEligibilityPlan = require("../models/StaffSalesEligibilityPlan");
const VendorResource = require("../models/VendorResource");
const {
  getIstDateParts,
  getIstMonthBounds,
  getIstMonthKey,
} = require("./revenueReportingTimezone");

const MAX_MONEY_PAISE = 100000000000;
const MAX_INCENTIVE_RATE_BPS = 10000;
const MONTH_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;

class StaffIncentiveValidationError extends Error {
  constructor(message, code) {
    super(message);
    this.name = "StaffIncentiveValidationError";
    this.code = code;
    this.statusCode = 400;
  }
}

function assertMonthKey(value, field = "effectiveMonth") {
  const month = String(value || "").trim();
  if (!MONTH_PATTERN.test(month)) {
    throw new StaffIncentiveValidationError(`${field} must use YYYY-MM`, "invalid_effective_month");
  }
  return month;
}

function getCurrentIstMonthKey(now = new Date()) {
  return getIstMonthKey(now);
}

function validateCurrentEffectiveMonth(value, now = new Date()) {
  const month = assertMonthKey(value);
  const expected = getCurrentIstMonthKey(now);
  if (month !== expected) {
    throw new StaffIncentiveValidationError(
      `Incentive changes must take effect in the current month ${expected}`,
      "effective_month_must_be_current_month"
    );
  }
  return month;
}

function moneyToPaise(value, field) {
  if (value === "" || value === null || value === undefined) return 0;
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount < 0 || amount > MAX_MONEY_PAISE / 100) {
    throw new StaffIncentiveValidationError(`${field} must be a valid non-negative amount`, `invalid_${field}`);
  }
  const paise = Math.round(amount * 100);
  if (!Number.isSafeInteger(paise)) {
    throw new StaffIncentiveValidationError(`${field} is too large`, `invalid_${field}`);
  }
  return paise;
}

function percentageToBps(value) {
  if (value === "" || value === null || value === undefined) return 0;
  const percent = Number(value);
  if (!Number.isFinite(percent) || percent < 0 || percent > 100) {
    throw new StaffIncentiveValidationError(
      "incentivePercentage must be between 0 and 100",
      "invalid_incentive_percentage"
    );
  }
  const bps = Math.round(percent * 100);
  if (!Number.isSafeInteger(bps) || bps > MAX_INCENTIVE_RATE_BPS) {
    throw new StaffIncentiveValidationError("Invalid incentive percentage", "invalid_incentive_percentage");
  }
  return bps;
}

function serializePlan(plan) {
  if (!plan) return null;
  return {
    _id: plan._id,
    vendorId: plan.vendorId,
    resourceId: plan.resourceId,
    effectiveMonth: plan.effectiveMonth,
    monthlySalary: Number(plan.monthlySalaryPaise || 0) / 100,
    monthlySalesTarget: Number(plan.monthlySalesTargetPaise || 0) / 100,
    incentivePercentage: Number(plan.incentiveRateBps || 0) / 100,
    createdAt: plan.createdAt,
    updatedAt: plan.updatedAt,
  };
}

function serializeEligibility(plan, fallbackMonth = null) {
  return {
    effectiveMonth: plan?.effectiveMonth || fallbackMonth,
    includeServiceSales: plan?.includeServiceSales !== false,
    includeRetailProductSales: plan?.includeRetailProductSales === true,
    configured: Boolean(plan),
  };
}

function firstApplicableByResource(plans = []) {
  const result = new Map();
  for (const plan of plans) {
    const key = String(plan.resourceId || "");
    if (key && !result.has(key)) result.set(key, plan);
  }
  return result;
}

function firstUpcomingByResource(plans = [], currentMonth) {
  const result = new Map();
  for (const plan of plans) {
    if (plan.effectiveMonth <= currentMonth) continue;
    const key = String(plan.resourceId || "");
    const existing = result.get(key);
    if (key && (!existing || plan.effectiveMonth < existing.effectiveMonth)) {
      result.set(key, plan);
    }
  }
  return result;
}

function firstUpcomingPlan(plans = [], currentMonth) {
  return plans
    .filter((plan) => plan.effectiveMonth > currentMonth)
    .sort((left, right) => left.effectiveMonth.localeCompare(right.effectiveMonth))[0] || null;
}

function resolveMonthlyIncentiveMonth(query = {}, now = new Date()) {
  if (query.range === "mtd") return getIstMonthKey(now);
  if (!query.from || !query.to) return null;
  const start = new Date(query.from);
  const end = new Date(query.to);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return null;
  const monthKey = getIstMonthKey(start);
  const bounds = getIstMonthBounds(monthKey);
  return start.getTime() === bounds.start.getTime() && end.getTime() === bounds.endExclusive.getTime()
    ? monthKey
    : null;
}

function calculateIncentiveMetrics({
  serviceSales = 0,
  retailSales = 0,
  plan = null,
  eligibility,
  monthKey,
  reconciliationComplete = true,
  now = new Date(),
}) {
  const includeServiceSales = eligibility?.includeServiceSales !== false;
  const includeRetailProductSales = eligibility?.includeRetailProductSales === true;
  const servicePaise = Math.round(Number(serviceSales || 0) * 100);
  const retailPaise = Math.round(Number(retailSales || 0) * 100);
  const eligibleSalesPaise =
    (includeServiceSales ? servicePaise : 0) +
    (includeRetailProductSales ? retailPaise : 0);
  const targetPaise = Number(plan?.monthlySalesTargetPaise || 0);
  const rateBps = Number(plan?.incentiveRateBps || 0);
  const targetConfigured = Boolean(plan) && targetPaise > 0;
  const targetAchieved = targetConfigured && eligibleSalesPaise >= targetPaise;
  const currentMonthKey = getIstMonthKey(now);
  let projectedPaise = eligibleSalesPaise;
  let projectionIsEstimate = false;

  if (monthKey === currentMonthKey) {
    const { year, month, day } = getIstDateParts(now);
    const daysInMonth = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
    projectedPaise = Math.round((eligibleSalesPaise / Math.max(day, 1)) * daysInMonth);
    projectionIsEstimate = true;
  }

  let estimatedIncentivePaise = null;
  if (targetConfigured && reconciliationComplete) {
    estimatedIncentivePaise = targetAchieved
      ? Math.round((eligibleSalesPaise * rateBps) / 10000)
      : 0;
  }

  return {
    month: monthKey,
    revenueBasis: "GST-inclusive net revenue after applicable discounts",
    planConfigured: Boolean(plan),
    targetConfigured,
    includeServiceSales,
    includeRetailProductSales,
    monthlySalary: Number(plan?.monthlySalaryPaise || 0) / 100,
    monthlySalesTarget: targetConfigured ? targetPaise / 100 : null,
    incentivePercentage: Boolean(plan) ? rateBps / 100 : null,
    serviceSales: servicePaise / 100,
    retailProductSales: retailPaise / 100,
    actualEligibleSales: eligibleSalesPaise / 100,
    achievementPercentage: targetConfigured
      ? Math.round((eligibleSalesPaise * 10000) / targetPaise) / 100
      : null,
    remainingTarget: targetConfigured ? Math.max(targetPaise - eligibleSalesPaise, 0) / 100 : null,
    projectedMonthEndSales: projectedPaise / 100,
    projectionIsEstimate,
    targetAchieved,
    estimatedIncentive: estimatedIncentivePaise === null ? null : estimatedIncentivePaise / 100,
    estimateSuppressed: targetConfigured && !reconciliationComplete,
    planEffectiveMonth: plan?.effectiveMonth || null,
    eligibilityEffectiveMonth: eligibility?.effectiveMonth || null,
  };
}

async function enrichStylistPerformance({
  vendorId,
  serviceRows = [],
  retailRows = [],
  reconciliation = { complete: true },
  monthKey,
  now = new Date(),
  dependencies = {},
}) {
  if (!monthKey) return serviceRows;
  const ResourceModel = dependencies.ResourceModel || VendorResource;
  const PlanModel = dependencies.PlanModel || StaffIncentivePlan;
  const EligibilityModel = dependencies.EligibilityModel || StaffSalesEligibilityPlan;
  const [resources, plans, eligibilityPlans] = await Promise.all([
    ResourceModel.find({ vendorId }).select("name status").lean(),
    PlanModel.find({ vendorId, effectiveMonth: { $lte: monthKey } })
      .sort({ effectiveMonth: -1, updatedAt: -1 })
      .lean(),
    EligibilityModel.find({ vendorId, effectiveMonth: { $lte: monthKey } })
      .sort({ effectiveMonth: -1, updatedAt: -1 })
      .lean(),
  ]);
  const plansByResource = firstApplicableByResource(plans);
  const eligibility = serializeEligibility(eligibilityPlans[0] || null);
  const rowsById = new Map(serviceRows.map((row) => [String(row._id || ""), { ...row }]));
  const retailById = new Map(
    retailRows
      .filter((row) => row.staffId)
      .map((row) => [String(row.staffId), row])
  );

  for (const resource of resources) {
    const key = String(resource._id);
    if (
      !rowsById.has(key) &&
      plansByResource.has(key) &&
      (resource.status === "Active" || retailById.has(key))
    ) {
      rowsById.set(key, {
        _id: key,
        stylist: resource.name || "Staff member",
        grossRevenue: 0,
        allocatedDiscounts: 0,
        netRevenue: 0,
        revenue: 0,
        services: 0,
        customersAttended: 0,
        unidentifiedCustomerBills: 0,
      });
    }
  }

  return Array.from(rowsById.values())
    .map((row) => {
      const key = String(row._id || "");
      const plan = plansByResource.get(key) || null;
      const retail = retailById.get(key);
      return {
        ...row,
        incentive: calculateIncentiveMetrics({
          serviceSales: row.netRevenue,
          retailSales: retail?.netRevenue,
          plan,
          eligibility,
          monthKey,
          reconciliationComplete: reconciliation?.complete !== false,
          now,
        }),
      };
    })
    .sort((left, right) => right.incentive.actualEligibleSales - left.incentive.actualEligibleSales);
}

module.exports = {
  MAX_MONEY_PAISE,
  StaffIncentiveValidationError,
  assertMonthKey,
  calculateIncentiveMetrics,
  enrichStylistPerformance,
  firstApplicableByResource,
  firstUpcomingByResource,
  firstUpcomingPlan,
  getCurrentIstMonthKey,
  moneyToPaise,
  percentageToBps,
  resolveMonthlyIncentiveMonth,
  serializeEligibility,
  serializePlan,
  validateCurrentEffectiveMonth,
};
