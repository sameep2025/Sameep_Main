import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  calculateMonthEndForecast,
  getIstMonthContext,
} from "../app/components/dashboard/monthEndForecast.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (relativePath) => fs.readFileSync(path.join(root, relativePath), "utf8");

function report(overrides = {}) {
  return {
    period: { current: true, month: "2026-12", reportingCutoff: "2026-12-10T06:00:00.000Z" },
    revenue: { earnedRevenuePaise: 100000 },
    inventory: { knownInventoryCostPaise: 10000, unknownCostMovementCount: 0, complete: true },
    staff: {
      fullMonthlySalaryPaise: 50000,
      estimatedIncentivePaise: 5000,
      complete: true,
    },
    expenses: { totalAmountPaise: 15000 },
    result: { estimatedProfitLossPaise: 20000, status: "COMPLETE_ESTIMATE" },
    warnings: [],
    ...overrides,
  };
}

test("IST context handles month boundaries, February and leap years", () => {
  assert.deepEqual(getIstMonthContext("2026-01-31T18:30:00.000Z"), {
    monthKey: "2026-02",
    monthLabel: "February 2026",
    asOfDate: "2026-02-01",
    elapsedDays: 1,
    totalDays: 28,
    earlyMonth: true,
  });
  assert.equal(getIstMonthContext("2028-02-14T18:30:00.000Z").totalDays, 29);
});

test("complete data uses P&L earned revenue and paise-safe calendar scaling", () => {
  const result = calculateMonthEndForecast(report());
  assert.equal(result.status, "READY");
  assert.equal(result.partial, false);
  assert.equal(result.label, "Recorded Data");
  assert.equal(result.knownCostsPaise, 80000);
  assert.equal(result.currentProfitLossPaise, 20000);
  assert.equal(result.currentTone, "positive");
  assert.equal(result.projectedEarnedRevenuePaise, 310000);
  assert.equal(result.projectedInventoryCostPaise, 31000);
  assert.equal(result.includedCostsPaise, 101000);
  assert.equal(result.projectedProfitLossPaise, 209000);
  assert.equal(result.projectedMarginPercent, 67.42);
});

test("incomplete inventory projects its known cost and marks the result partial", () => {
  const result = calculateMonthEndForecast(report({
    inventory: {
      knownInventoryCostPaise: 144000,
      unknownCostMovementCount: 28,
      complete: false,
    },
    result: { estimatedProfitLossPaise: -114000, status: "INCOMPLETE_ESTIMATE" },
    warnings: [{ code: "INVENTORY_COST_INCOMPLETE" }],
  }));
  assert.equal(result.status, "READY");
  assert.equal(result.partial, true);
  assert.equal(result.label, "Partial");
  assert.equal(result.projectedInventoryCostPaise, 446400);
  assert.equal(result.includedCostsPaise, 516400);
  assert.equal(result.projectedProfitLossPaise, -206400);
  assert.equal(result.unknownCostMovementCount, 28);
  assert.equal(result.inventoryIncomplete, true);
  assert.equal(result.knownCostsPaise, 214000);
  assert.equal(result.currentProfitLossPaise, -114000);
});

test("missing salaries and overlapping expenses retain recorded-data projections as partial", () => {
  const missingSalary = calculateMonthEndForecast(report({
    staff: { estimatedIncentivePaise: 5000, complete: false },
    result: { estimatedProfitLossPaise: 70000, status: "INCOMPLETE_ESTIMATE" },
    warnings: [{ code: "ACTIVE_STAFF_SALARY_MISSING", count: 1 }],
  }));
  assert.equal(missingSalary.status, "READY");
  assert.equal(missingSalary.partial, true);
  assert.equal(missingSalary.availability.fullMonthlySalaryPaise, false);
  assert.equal(missingSalary.projectedProfitLossPaise, 259000);

  const overlap = calculateMonthEndForecast(report({
    result: { estimatedProfitLossPaise: 20000, status: "INCOMPLETE_ESTIMATE" },
    warnings: [{ code: "MANUAL_EXPENSE_OVERLAP_POSSIBLE" }],
  }));
  assert.equal(overlap.status, "READY");
  assert.equal(overlap.partial, true);
  assert.equal(overlap.projectedProfitLossPaise, 209000);
});

test("missing expenses are excluded without being represented as confirmed zero", () => {
  const result = calculateMonthEndForecast(report({ expenses: {} }));
  assert.equal(result.status, "READY");
  assert.equal(result.partial, true);
  assert.equal(result.availability.operatingExpensesPaise, false);
  assert.equal(result.source.operatingExpensesPaise, 0);
  assert.equal(result.knownCostsPaise, 65000);
  assert.equal(result.currentProfitLossPaise, 35000);
  assert.equal(result.projectedProfitLossPaise, 224000);
});

test("valid zero costs remain complete and zero revenue is handled safely", () => {
  const zeroCosts = calculateMonthEndForecast(report({
    inventory: { knownInventoryCostPaise: 0, unknownCostMovementCount: 0, complete: true },
    staff: { fullMonthlySalaryPaise: 0, estimatedIncentivePaise: 0, complete: true },
    expenses: { totalAmountPaise: 0 },
    result: { estimatedProfitLossPaise: 100000, status: "COMPLETE_ESTIMATE" },
  }));
  assert.equal(zeroCosts.partial, false);
  assert.equal(zeroCosts.projectedProfitLossPaise, 310000);

  const zeroRevenue = calculateMonthEndForecast(report({
    period: { current: true, month: "2026-12", reportingCutoff: "2026-12-03T06:00:00.000Z" },
    revenue: { earnedRevenuePaise: 0 },
    inventory: { knownInventoryCostPaise: 0, unknownCostMovementCount: 0, complete: true },
    result: { estimatedProfitLossPaise: -70000, status: "COMPLETE_ESTIMATE" },
  }));
  assert.equal(zeroRevenue.projectedMarginPercent, null);
  assert.equal(zeroRevenue.context.earlyMonth, true);
});

test("negative projected P&L retains its true tone and value", () => {
  const result = calculateMonthEndForecast(report({
    revenue: { earnedRevenuePaise: 10000 },
    inventory: { knownInventoryCostPaise: 20000, unknownCostMovementCount: 0, complete: true },
    result: { estimatedProfitLossPaise: -80000, status: "COMPLETE_ESTIMATE" },
  }));
  assert.equal(result.currentTone, "negative");
  assert.equal(result.currentProfitLossPaise, -80000);
  assert.equal(result.tone, "negative");
  assert.equal(result.projectedProfitLossPaise, -101000);
});

test("missing or incomplete earned revenue keeps the outlook unavailable", () => {
  assert.equal(calculateMonthEndForecast(report({ revenue: {} })).status, "UNAVAILABLE");
  for (const code of ["REVENUE_INCOMPLETE", "REVENUE_SNAPSHOT_FALLBACK"]) {
    const result = calculateMonthEndForecast(report({ warnings: [{ code }] }));
    assert.equal(result.status, "UNAVAILABLE", code);
    assert.equal(result.reason, "FINANCIAL_FIELDS_MISSING", code);
  }
});

test("card renders Option 2 monthly financials and preserves warnings in details", () => {
  const card = read("app/components/dashboard/MonthEndForecastCard.jsx");
  const dashboard = read("app/components/dashboard/AdminDashboardV2.jsx");
  const css = read("app/components/dashboard/AdminDashboardV2.css");
  assert.match(card, /if \(!active \|\| !vendorId\) return undefined/);
  assert.match(card, /\/api\/vendor\/dashboard\/profit-loss/);
  assert.match(card, /getVendorAuthHeaders\(vendorId\)/);
  assert.match(card, /requestIdRef\.current === requestId/);
  assert.match(card, /controller\.abort\(\)/);
  for (const label of ["Monthly Financials", "MTD Earned Revenue", "Known Costs", "Current P&amp;L"]) {
    assert.match(card, new RegExp(label));
  }
  for (const label of ["Full Monthly Salaries", "Recorded Operating Expenses", "Known Inventory Consumption Cost"]) {
    assert.match(card, new RegExp(label));
  }
  assert.match(card, /forecast\.source\.estimatedIncentivePaise > 0/);
  assert.match(card, /Projected Month-End Revenue/);
  assert.match(card, /Projected Month-End P&amp;L/);
  assert.match(card, /forecast\.label/);
  assert.match(card, /Projected known inventory cost/);
  assert.match(card, /Inventory movements with unknown cost/);
  assert.match(card, /Missing costs are excluded, not treated as confirmed zero/);
  assert.match(card, /warnings\.map/);
  assert.match(card, /visibleState\.status === "error"[\s\S]*?Outlook unavailable/);
  assert.match(dashboard, /<MonthEndForecastCard[\s\S]*?active=\{active\}[\s\S]*?vendorId=\{vendorId\}/);
  assert.match(dashboard, /navigationItems\.find\(\(item\) => item\.id === "profit-loss"\)/);
  assert.match(css, /admin-v2-financial-primary-grid \{[^}]*repeat\(3/);
  assert.match(css, /@media \(max-width: 800px\)[\s\S]*?admin-v2-financial-primary-grid \{[^}]*repeat\(2/);
  assert.match(css, /current-profit-loss \{ grid-column: 1 \/ -1/);
  assert.match(css, /admin-v2-financial-projection-row \{ grid-template-columns: 1fr/);
});

test("Classic Dashboard and Quick Billing navigation remain untouched", () => {
  const explore = read("app/_Explore/Explore.jsx");
  assert.match(explore, /dashboardVariant === "classic"/);
  assert.match(explore, /id: "quick-billing"[\s\S]*?onSelect: enterVendorBilling/);
});
