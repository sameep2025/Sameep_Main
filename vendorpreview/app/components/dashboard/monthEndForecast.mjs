const IST_OFFSET_MS = 330 * 60 * 1000;

export const FORECAST_REVENUE_BLOCKING_WARNING_CODES = new Set([
  "REVENUE_INCOMPLETE",
  "REVENUE_SNAPSHOT_FALLBACK",
]);

function validPaise(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function validSignedPaise(value) {
  return Number.isSafeInteger(value);
}

function roundedRatio(numerator, denominator) {
  if (denominator <= 0n) throw new RangeError("Forecast denominator must be positive");
  const negative = numerator < 0n;
  const absolute = negative ? -numerator : numerator;
  const rounded = (absolute + (denominator / 2n)) / denominator;
  return negative ? -rounded : rounded;
}

function safeNumber(value) {
  const number = Number(value);
  if (!Number.isSafeInteger(number)) throw new RangeError("Forecast amount exceeds the supported range");
  return number;
}

export function getIstMonthContext(value = new Date()) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) throw new TypeError("Valid forecast date required");
  const shifted = new Date(date.getTime() + IST_OFFSET_MS);
  const year = shifted.getUTCFullYear();
  const monthIndex = shifted.getUTCMonth();
  const elapsedDays = shifted.getUTCDate();
  return {
    monthKey: `${year}-${String(monthIndex + 1).padStart(2, "0")}`,
    monthLabel: new Intl.DateTimeFormat("en-IN", {
      month: "long",
      year: "numeric",
      timeZone: "Asia/Kolkata",
    }).format(date),
    asOfDate: `${year}-${String(monthIndex + 1).padStart(2, "0")}-${String(elapsedDays).padStart(2, "0")}`,
    elapsedDays,
    totalDays: new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate(),
    earlyMonth: elapsedDays <= 7,
  };
}

function unavailable(reason, warnings = [], context = null) {
  return { status: "UNAVAILABLE", reason, warnings, context };
}

export function calculateMonthEndForecast(report, options = {}) {
  const warnings = Array.isArray(report?.warnings) ? report.warnings : [];
  const cutoff = report?.period?.reportingCutoff || options.now || new Date();
  let context;
  try {
    context = getIstMonthContext(cutoff);
  } catch {
    return unavailable("INVALID_REPORTING_PERIOD", warnings);
  }

  if (report?.period?.current !== true || report?.period?.month !== context.monthKey) {
    return unavailable("CURRENT_MONTH_REPORT_REQUIRED", warnings, context);
  }

  const earnedRevenuePaise = report?.revenue?.earnedRevenuePaise;
  const revenueBlockingWarnings = warnings.filter((warning) =>
    FORECAST_REVENUE_BLOCKING_WARNING_CODES.has(String(warning?.code || ""))
  );
  if (!validPaise(earnedRevenuePaise) || revenueBlockingWarnings.length) {
    return unavailable("FINANCIAL_FIELDS_MISSING", warnings, context);
  }

  const rawCosts = {
    knownInventoryCostPaise: report?.inventory?.knownInventoryCostPaise,
    fullMonthlySalaryPaise: report?.staff?.fullMonthlySalaryPaise,
    estimatedIncentivePaise: report?.staff?.estimatedIncentivePaise,
    operatingExpensesPaise: report?.expenses?.totalAmountPaise,
  };
  const availability = Object.fromEntries(
    Object.entries(rawCosts).map(([key, value]) => [key, validPaise(value)])
  );
  const source = {
    earnedRevenuePaise,
    ...Object.fromEntries(
      Object.entries(rawCosts).map(([key, value]) => [key, validPaise(value) ? value : 0])
    ),
  };
  const inventoryIncomplete =
    report?.inventory?.complete !== true ||
    warnings.some((warning) => warning?.code === "INVENTORY_COST_INCOMPLETE");
  const partial =
    warnings.length > 0 ||
    !Object.values(availability).every(Boolean) ||
    inventoryIncomplete ||
    report?.staff?.complete !== true ||
    report?.result?.status !== "COMPLETE_ESTIMATE";

  try {
    const knownCostsPaise = safeNumber(
      BigInt(source.knownInventoryCostPaise) +
      BigInt(source.fullMonthlySalaryPaise) +
      BigInt(source.estimatedIncentivePaise) +
      BigInt(source.operatingExpensesPaise)
    );
    const calculatedCurrentProfitLossPaise = safeNumber(
      BigInt(source.earnedRevenuePaise) - BigInt(knownCostsPaise)
    );
    const responseProfitLossPaise = report?.result?.estimatedProfitLossPaise;
    const allCostsAvailable = Object.values(availability).every(Boolean);
    if (
      allCostsAvailable &&
      (!validSignedPaise(responseProfitLossPaise) || responseProfitLossPaise !== calculatedCurrentProfitLossPaise)
    ) {
      return unavailable("FINANCIAL_RECONCILIATION_FAILED", warnings, context);
    }
    const currentProfitLossPaise = allCostsAvailable
      ? responseProfitLossPaise
      : calculatedCurrentProfitLossPaise;
    const scale = (amount) => safeNumber(roundedRatio(
      BigInt(amount) * BigInt(context.totalDays),
      BigInt(context.elapsedDays)
    ));
    const projectedEarnedRevenuePaise = scale(source.earnedRevenuePaise);
    const projectedInventoryCostPaise = scale(source.knownInventoryCostPaise);
    const includedCostsPaise = safeNumber(
      BigInt(projectedInventoryCostPaise) +
      BigInt(source.fullMonthlySalaryPaise) +
      BigInt(source.estimatedIncentivePaise) +
      BigInt(source.operatingExpensesPaise)
    );
    const projectedProfitLossPaise = safeNumber(
      BigInt(projectedEarnedRevenuePaise) - BigInt(includedCostsPaise)
    );
    const projectedMarginPercent = projectedEarnedRevenuePaise > 0
      ? safeNumber(roundedRatio(
          BigInt(projectedProfitLossPaise) * 10000n,
          BigInt(projectedEarnedRevenuePaise)
        )) / 100
      : null;

    return {
      status: "READY",
      label: partial ? "Partial" : "Recorded Data",
      partial,
      context,
      warnings,
      availability,
      source,
      inventoryIncomplete,
      unknownCostMovementCount: Number.isSafeInteger(report?.inventory?.unknownCostMovementCount) &&
        report.inventory.unknownCostMovementCount >= 0
        ? report.inventory.unknownCostMovementCount
        : null,
      knownCostsPaise,
      currentProfitLossPaise,
      currentTone: currentProfitLossPaise > 0
        ? "positive"
        : currentProfitLossPaise < 0 ? "negative" : "neutral",
      projectedEarnedRevenuePaise,
      projectedInventoryCostPaise,
      includedCostsPaise,
      projectedProfitLossPaise,
      projectedMarginPercent,
      tone: projectedProfitLossPaise > 0
        ? "positive"
        : projectedProfitLossPaise < 0 ? "negative" : "neutral",
    };
  } catch {
    return unavailable("FORECAST_AMOUNT_OUT_OF_RANGE", warnings, context);
  }
}

