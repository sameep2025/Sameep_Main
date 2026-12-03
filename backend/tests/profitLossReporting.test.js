const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const mongoose = require("mongoose");

const {
  ProfitLossReportError,
  billDateFilter,
  buildProfitLossResult,
  loadProfitLossReport,
  operationalRevenueForBill,
  resolveProfitLossPeriod,
  summarizeExpenses,
  summarizeInventory,
  summarizeRevenue,
  summarizeStaff,
} = require("../services/profitLossReportingService");

const NOW = new Date("2026-12-03T07:00:00.000Z");

function emptyStaffSales(overrides = {}) {
  return {
    serviceSales: new Map(),
    retailSales: new Map(),
    issues: [],
    complete: true,
    ...overrides,
  };
}

test("profit and loss periods use Asia/Kolkata month boundaries", () => {
  const current = resolveProfitLossPeriod("2026-12", NOW);
  assert.equal(current.start.toISOString(), "2026-11-30T18:30:00.000Z");
  assert.equal(current.endExclusive.toISOString(), "2026-12-03T18:30:00.000Z");
  assert.equal(current.label, "Estimated Monthly Position");

  const historical = resolveProfitLossPeriod("2026-11", NOW);
  assert.equal(historical.start.toISOString(), "2026-10-31T18:30:00.000Z");
  assert.equal(historical.endExclusive.toISOString(), "2026-11-30T18:30:00.000Z");
  assert.equal(historical.current, false);
  assert.throws(
    () => resolveProfitLossPeriod("2027-01", NOW),
    (error) => error instanceof ProfitLossReportError && error.code === "future_profit_loss_month"
  );
});

test("completed bill date filter uses completedAt with a legacy createdAt fallback", () => {
  const period = resolveProfitLossPeriod("2026-11", NOW);
  const filter = billDateFilter(period);
  assert.deepEqual(filter.$or[0], {
    completedAt: { $gte: period.start, $lt: period.endExclusive },
  });
  assert.deepEqual(filter.$or[1].$and[1], {
    createdAt: { $gte: period.start, $lt: period.endExclusive },
  });
});

test("revenue uses GST taxable value and operational prepaid value without adding payments", () => {
  assert.deepEqual(
    operationalRevenueForBill({
      totalAmount: 118,
      gstInvoiceSnapshot: { totals: { taxableValuePaise: 10000 } },
      paymentBreakdown: { cash: 118, online: 0 },
    }),
    { revenuePaise: 10000, source: "GST_TAXABLE_VALUE", warning: null }
  );
  assert.deepEqual(
    operationalRevenueForBill({
      totalAmount: 0,
      prepaidSettlementSnapshot: { operationalServiceValuePaise: 25000 },
      loyaltyRedemption: { redeemedAmount: 100 },
    }),
    { revenuePaise: 25000, source: "PREPAID_OPERATIONAL_VALUE", warning: null }
  );
  assert.equal(operationalRevenueForBill({ totalAmount: 99.99 }).revenuePaise, 9999);
});

test("invalid GST snapshots and unavailable bill values make revenue incomplete", () => {
  const revenue = summarizeRevenue([
    { _id: "fallback", totalAmount: 100, gstInvoiceSnapshot: { totals: {} } },
    { _id: "invalid", totalAmount: "not-a-number" },
  ]);
  assert.equal(revenue.earnedRevenuePaise, 10000);
  assert.equal(revenue.unavailableBillCount, 1);
  assert.equal(revenue.warnings[0].code, "INVALID_GST_SNAPSHOT_FALLBACK");
});

test("inventory separates known, partial, unknown, pending, failed and paused costs", () => {
  const inventory = summarizeInventory(
    [
      { knownMovementCostPaise: 1200, unknownCostQuantityBaseUnits: 0 },
      { knownMovementCostPaise: 300, unknownCostQuantityBaseUnits: 2 },
      { knownMovementCostPaise: null, unknownCostQuantityBaseUnits: 5 },
    ],
    [
      { inventoryConsumptionSnapshot: { deductionStatus: "PENDING" } },
      { inventoryConsumptionSnapshot: { deductionStatus: "FAILED" } },
      {
        inventoryConsumptionSnapshot: {
          deductionStatus: "SKIPPED",
          settingsStatus: "PAUSED",
          aggregatedProducts: [{ deductionQuantityBaseUnits: 10 }],
        },
      },
    ]
  );
  assert.equal(inventory.knownInventoryCostPaise, 1500);
  assert.equal(inventory.unknownCostMovementCount, 2);
  assert.equal(inventory.partialCostMovementCount, 1);
  assert.equal(inventory.pendingDeductionCount, 1);
  assert.equal(inventory.failedDeductionCount, 1);
  assert.equal(inventory.untrackedConsumptionBillCount, 1);
  assert.equal(inventory.complete, false);
});

test("staff costs include full active salaries, exclude inactive staff and reuse incentive rules", () => {
  const staff = summarizeStaff({
    resources: [
      { _id: "active", name: "Asha", status: "Active" },
      { _id: "inactive", name: "Beena", status: "Inactive" },
    ],
    plans: [
      {
        resourceId: "active",
        effectiveMonth: "2026-12",
        monthlySalaryPaise: 1500000,
        monthlySalesTargetPaise: 5000000,
        incentiveRateBps: 500,
      },
      {
        resourceId: "inactive",
        effectiveMonth: "2026-12",
        monthlySalaryPaise: 1200000,
        monthlySalesTargetPaise: 100000,
        incentiveRateBps: 1000,
      },
    ],
    eligibilityPlans: [
      { effectiveMonth: "2026-12", includeServiceSales: true, includeRetailProductSales: false },
    ],
    staffSales: emptyStaffSales({ serviceSales: new Map([["active", 60000]]) }),
    month: "2026-12",
    now: NOW,
    historical: false,
  });
  assert.equal(staff.fullMonthlySalaryPaise, 1500000);
  assert.equal(staff.estimatedIncentivePaise, 300000);
  assert.equal(staff.activeStaffCount, 1);
  assert.equal(staff.complete, true);
});

test("missing salaries and unavailable historical staff status are explicit incomplete states", () => {
  const missing = summarizeStaff({
    resources: [{ _id: "active", name: "Asha", status: "Active" }],
    plans: [],
    eligibilityPlans: [],
    staffSales: emptyStaffSales(),
    month: "2026-12",
    now: NOW,
    historical: false,
  });
  assert.equal(missing.missingSalaryStaff.length, 1);
  assert.equal(missing.complete, false);

  const historical = summarizeStaff({
    resources: [],
    plans: [],
    eligibilityPlans: [],
    staffSales: emptyStaffSales(),
    month: "2026-11",
    now: NOW,
    historical: true,
  });
  assert.equal(historical.historicalStatusLimitation, true);
  assert.equal(historical.complete, false);
});

test("operating expenses retain category totals and flag possible manually recorded overlap", () => {
  const expenses = summarizeExpenses([
    { categoryId: "rent", categoryNameSnapshot: "Rent", amountPaise: 100000 },
    { categoryId: "rent", categoryNameSnapshot: "Rent", amountPaise: 25000 },
    { categoryId: "salary", categoryNameSnapshot: "Salary adjustment", amountPaise: 5000 },
  ]);
  assert.equal(expenses.totalAmountPaise, 130000);
  assert.equal(expenses.categories.find((row) => row.categoryId === "rent").totalAmountPaise, 125000);
  assert.equal(expenses.potentialOverlap, true);
});

test("known-cost P&L formula returns null margin at zero revenue and incomplete warnings", () => {
  const base = {
    period: resolveProfitLossPeriod("2026-12", NOW),
    revenue: { earnedRevenuePaise: 0, unavailableBillCount: 0, legacyDateFallbackCount: 0, warnings: [] },
    inventory: { knownInventoryCostPaise: 1000, complete: false },
    staff: {
      fullMonthlySalaryPaise: 2000,
      estimatedIncentivePaise: 0,
      missingSalaryStaff: [],
      unavailableIncentiveCount: 0,
      incentiveReconciliationIssueCount: 0,
      historicalStatusLimitation: false,
      complete: true,
    },
    expenses: { totalAmountPaise: 500, potentialOverlap: false },
  };
  const report = buildProfitLossResult(base);
  assert.equal(report.result.estimatedProfitLossPaise, -3500);
  assert.equal(report.result.estimatedMarginPercent, null);
  assert.equal(report.result.status, "INCOMPLETE_ESTIMATE");
  assert.ok(report.warnings.some((warning) => warning.code === "INVENTORY_COST_INCOMPLETE"));
});

test("report loaders receive only the authenticated vendor scope", async () => {
  const vendorId = new mongoose.Types.ObjectId();
  const seen = [];
  const scoped = (name, value = []) => async (receivedVendorId) => {
    seen.push([name, String(receivedVendorId)]);
    return value;
  };
  const report = await loadProfitLossReport({
    vendorId: String(vendorId),
    month: "2026-12",
    now: NOW,
    dependencies: {
      loadBills: scoped("bills"),
      loadLedgers: scoped("ledgers"),
      loadTransactions: scoped("transactions"),
      loadResources: scoped("resources"),
      loadPlans: scoped("plans"),
      loadEligibilityPlans: scoped("eligibility"),
      loadExpenses: scoped("expenses"),
      loadMemberships: async (_ids, receivedVendorId) => {
        seen.push(["memberships", String(receivedVendorId)]);
        return [];
      },
    },
  });
  assert.equal(report.result.status, "COMPLETE_ESTIMATE");
  assert.deepEqual(
    seen.map(([name]) => name).sort(),
    ["bills", "eligibility", "expenses", "ledgers", "memberships", "plans", "resources", "transactions"]
  );
  assert.ok(seen.every(([, received]) => received === String(vendorId)));
});

test("route and default queries preserve vendor authentication and source-record boundaries", () => {
  const routes = fs.readFileSync(path.join(__dirname, "../routes/vendorDashboardRoutes.js"), "utf8");
  const service = fs.readFileSync(path.join(__dirname, "../services/profitLossReportingService.js"), "utf8");
  assert.match(routes, /router\.get\("\/profit-loss", requireDashboardAccess/);
  assert.match(service, /status: "COMPLETED"/);
  assert.match(service, /movementType: \{ \$in: \["SERVICE_CONSUMPTION", "RETAIL_SALE"\] \}/);
  assert.match(service, /status: "ACTIVE",\s*expenseDate:/);
});
