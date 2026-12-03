export function formatIncentiveEffectiveMonth(monthKey) {
  const match = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(String(monthKey || "").trim());
  if (!match) return String(monthKey || "").trim();
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, 1));
  return new Intl.DateTimeFormat("en-IN", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(date);
}

export function getStaffIncentiveCardDisplay(stylist = {}) {
  const currentPlan = stylist?.incentivePlan || null;
  const upcomingPlan = stylist?.upcomingIncentivePlan || null;
  const primaryPlan = currentPlan || upcomingPlan;
  const upcomingOnly = !currentPlan && Boolean(upcomingPlan);

  return {
    primaryPlan,
    primaryEffectiveLabel: upcomingOnly
      ? `Effective from ${formatIncentiveEffectiveMonth(upcomingPlan.effectiveMonth)}`
      : "",
    upcomingChange: currentPlan && upcomingPlan
      ? {
          plan: upcomingPlan,
          effectiveLabel: `Changes effective from ${formatIncentiveEffectiveMonth(upcomingPlan.effectiveMonth)}`,
        }
      : null,
  };
}
