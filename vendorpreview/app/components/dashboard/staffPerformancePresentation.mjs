import { formatIncentiveEffectiveMonth } from "./staffIncentiveDisplay.mjs";

const UNASSIGNED_STAFF_ID = "NO_STYLIST_SELECTED";

export function isUnassignedStaffRow(row = {}) {
  return (
    String(row?._id || "") === UNASSIGNED_STAFF_ID ||
    String(row?.stylist || "").trim().toLowerCase() === "no stylist selected"
  );
}

export function splitStaffPerformanceRows(rows = []) {
  const assigned = [];
  const unassigned = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    (isUnassignedStaffRow(row) ? unassigned : assigned).push(row);
  }
  return { assigned, unassigned };
}

export function getTargetProgress(incentive = null) {
  if (!incentive?.targetConfigured) return null;
  const achievement = Number(incentive.achievementPercentage || 0);
  return {
    achievementPercentage: Math.max(achievement, 0),
    progressBarPercentage: Math.min(Math.max(achievement, 0), 100),
    achievedSales: Number(incentive.actualEligibleSales || 0),
    target: Number(incentive.monthlySalesTarget || 0),
    remaining: Math.max(Number(incentive.remainingTarget || 0), 0),
  };
}

export function getUpcomingTargetSummary(plan = null) {
  const target = Number(plan?.monthlySalesTarget || 0);
  if (!plan || target <= 0) return null;
  return {
    effectiveMonthLabel: formatIncentiveEffectiveMonth(plan.effectiveMonth),
    target,
  };
}

export function shouldShowEstimatedIncentive(incentive = null) {
  return Boolean(
    incentive?.planConfigured &&
    incentive?.targetAchieved &&
    !incentive?.estimateSuppressed &&
    Number.isFinite(Number(incentive?.estimatedIncentive))
  );
}

export function mergeUpcomingPlansIntoPerformanceRows(rows = [], resources = []) {
  const merged = (Array.isArray(rows) ? rows : []).map((row) => ({ ...row }));
  const rowById = new Map(
    merged
      .filter((row) => !isUnassignedStaffRow(row) && row?._id)
      .map((row) => [String(row._id), row])
  );

  for (const resource of Array.isArray(resources) ? resources : []) {
    const resourceId = String(resource?._id || "");
    const upcomingPlan = resource?.upcomingIncentivePlan || null;
    if (!resourceId || !upcomingPlan) continue;
    const existing = rowById.get(resourceId);
    if (existing) {
      existing.upcomingIncentivePlan = upcomingPlan;
      continue;
    }
    if (resource.status !== "Active") continue;
    const row = {
      _id: resourceId,
      stylist: resource.name || "Staff member",
      netRevenue: 0,
      revenue: 0,
      services: 0,
      customersAttended: 0,
      upcomingIncentivePlan: upcomingPlan,
    };
    merged.push(row);
    rowById.set(resourceId, row);
  }

  return merged;
}

export function mergeMonthlyIncentivesIntoPeriodRows(periodRows = [], monthlyRows = []) {
  const merged = (Array.isArray(periodRows) ? periodRows : []).map((row) => ({ ...row }));
  const rowById = new Map(
    merged
      .filter((row) => !isUnassignedStaffRow(row) && row?._id)
      .map((row) => [String(row._id), row])
  );

  for (const monthlyRow of Array.isArray(monthlyRows) ? monthlyRows : []) {
    if (isUnassignedStaffRow(monthlyRow) || !monthlyRow?._id) continue;
    const key = String(monthlyRow._id);
    const existing = rowById.get(key);
    if (existing) {
      existing.incentive = monthlyRow.incentive || null;
      continue;
    }
    const row = {
      _id: key,
      stylist: monthlyRow.stylist,
      netRevenue: 0,
      revenue: 0,
      services: 0,
      customersAttended: 0,
      incentive: monthlyRow.incentive || null,
    };
    merged.push(row);
    rowById.set(key, row);
  }
  return merged;
}
