const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

process.env.JWT_SECRET = process.env.JWT_SECRET || "staff-incentive-test-secret";

const StaffIncentivePlan = require("../models/StaffIncentivePlan");
const StaffSalesEligibilityPlan = require("../models/StaffSalesEligibilityPlan");
const vendorResourceController = require("../controllers/vendorResourceController");
const {
  StaffIncentiveValidationError,
  calculateIncentiveMetrics,
  enrichStylistPerformance,
  firstUpcomingByResource,
  firstUpcomingPlan,
  getCurrentIstMonthKey,
  moneyToPaise,
  percentageToBps,
  resolveMonthlyIncentiveMonth,
  validateCurrentEffectiveMonth,
} = require("../services/staffIncentiveService");

function queryModel(rows) {
  return {
    find() {
      return {
        select() { return this; },
        sort() { return this; },
        async lean() { return rows; },
      };
    },
  };
}

function responseRecorder() {
  return {
    statusCode: 200,
    payload: null,
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.payload = payload; return this; },
  };
}

test("staff incentive schemas preserve effective-dated uniqueness", () => {
  const planIndexes = StaffIncentivePlan.schema.indexes();
  const eligibilityIndexes = StaffSalesEligibilityPlan.schema.indexes();
  assert.ok(planIndexes.some(([keys, options]) =>
    keys.vendorId === 1 && keys.resourceId === 1 && keys.effectiveMonth === 1 && options.unique
  ));
  assert.ok(eligibilityIndexes.some(([keys, options]) =>
    keys.vendorId === 1 && keys.effectiveMonth === 1 && options.unique
  ));
});

test("current-month configuration uses the Asia/Kolkata calendar boundary", () => {
  const beforeIstMidnight = new Date("2026-12-31T18:29:59.999Z");
  const afterIstMidnight = new Date("2026-12-31T18:30:00.000Z");
  assert.equal(getCurrentIstMonthKey(beforeIstMidnight), "2026-12");
  assert.equal(getCurrentIstMonthKey(afterIstMidnight), "2027-01");
  assert.equal(validateCurrentEffectiveMonth("2027-01", afterIstMidnight), "2027-01");
  assert.throws(
    () => validateCurrentEffectiveMonth("2027-02", afterIstMidnight),
    (error) => error instanceof StaffIncentiveValidationError && error.code === "effective_month_must_be_current_month"
  );
});

test("future-dated plans remain separate and the nearest future change is explicit", () => {
  const plans = [
    { resourceId: "staff-a", effectiveMonth: "2027-03", marker: "later" },
    { resourceId: "staff-a", effectiveMonth: "2027-01", marker: "nearest" },
    { resourceId: "staff-a", effectiveMonth: "2026-12", marker: "current" },
    { resourceId: "staff-b", effectiveMonth: "2027-02", marker: "staff-b" },
  ];
  const upcoming = firstUpcomingByResource(plans, "2026-12");
  assert.equal(upcoming.get("staff-a").marker, "nearest");
  assert.equal(upcoming.get("staff-b").marker, "staff-b");
  assert.equal(firstUpcomingPlan(plans, "2026-12").marker, "nearest");
  assert.equal(plans.length, 4);
});

test("money and percentage validation uses deterministic paise and basis points", () => {
  assert.equal(moneyToPaise("1234.567", "monthlySalary"), 123457);
  assert.equal(percentageToBps("7.255"), 726);
  assert.throws(() => moneyToPaise(-1, "monthlySalary"), StaffIncentiveValidationError);
  assert.throws(() => percentageToBps(100.01), StaffIncentiveValidationError);
});

test("service-only, retail-only and combined eligibility use existing net sales", () => {
  const plan = { monthlySalesTargetPaise: 100000, incentiveRateBps: 1000 };
  const shared = { plan, monthKey: "2026-11", now: new Date("2026-12-03T00:00:00Z") };
  const service = calculateIncentiveMetrics({
    ...shared,
    serviceSales: 1200,
    retailSales: 500,
    eligibility: { includeServiceSales: true, includeRetailProductSales: false },
  });
  const retail = calculateIncentiveMetrics({
    ...shared,
    serviceSales: 1200,
    retailSales: 500,
    eligibility: { includeServiceSales: false, includeRetailProductSales: true },
  });
  const combined = calculateIncentiveMetrics({
    ...shared,
    serviceSales: 1200,
    retailSales: 500,
    eligibility: { includeServiceSales: true, includeRetailProductSales: true },
  });
  assert.deepEqual(
    [service.actualEligibleSales, service.targetAchieved, service.estimatedIncentive],
    [1200, true, 120]
  );
  assert.deepEqual(
    [retail.actualEligibleSales, retail.targetAchieved, retail.estimatedIncentive],
    [500, false, 0]
  );
  assert.deepEqual(
    [combined.actualEligibleSales, combined.achievementPercentage, combined.estimatedIncentive],
    [1700, 170, 170]
  );
  const exactTarget = calculateIncentiveMetrics({
    ...shared,
    serviceSales: 1000,
    eligibility: { includeServiceSales: true, includeRetailProductSales: false },
  });
  assert.deepEqual(
    [exactTarget.achievementPercentage, exactTarget.targetAchieved, exactTarget.remainingTarget],
    [100, true, 0]
  );
});

test("incentive calculation rounds deterministically to paise", () => {
  const metrics = calculateIncentiveMetrics({
    serviceSales: 1000.01,
    plan: { monthlySalesTargetPaise: 100000, incentiveRateBps: 725 },
    eligibility: { includeServiceSales: true, includeRetailProductSales: false },
    monthKey: "2026-11",
    now: new Date("2026-12-03T00:00:00Z"),
  });
  assert.equal(metrics.targetAchieved, true);
  assert.equal(metrics.estimatedIncentive, 72.5);
});

test("missing and zero targets never create incentive eligibility", () => {
  const missing = calculateIncentiveMetrics({
    serviceSales: 500,
    monthKey: "2026-11",
    eligibility: { includeServiceSales: true },
  });
  const zero = calculateIncentiveMetrics({
    serviceSales: 500,
    plan: { monthlySalesTargetPaise: 0, incentiveRateBps: 1000 },
    monthKey: "2026-11",
    eligibility: { includeServiceSales: true },
  });
  assert.equal(missing.targetConfigured, false);
  assert.equal(missing.estimatedIncentive, null);
  assert.equal(zero.targetConfigured, false);
  assert.equal(zero.estimatedIncentive, null);
});

test("current-month projection uses elapsed IST calendar days and historical months use actuals", () => {
  const now = new Date("2026-12-10T12:00:00.000Z");
  const current = calculateIncentiveMetrics({
    serviceSales: 1000,
    plan: { monthlySalesTargetPaise: 500000, incentiveRateBps: 500 },
    monthKey: "2026-12",
    eligibility: { includeServiceSales: true },
    now,
  });
  const historical = calculateIncentiveMetrics({
    serviceSales: 1000,
    plan: { monthlySalesTargetPaise: 500000, incentiveRateBps: 500 },
    monthKey: "2026-11",
    eligibility: { includeServiceSales: true },
    now,
  });
  assert.equal(current.projectedMonthEndSales, 3100);
  assert.equal(current.projectionIsEstimate, true);
  assert.equal(historical.projectedMonthEndSales, 1000);
  assert.equal(historical.projectionIsEstimate, false);
});

test("partial reconciliation suppresses incentive estimates", () => {
  const metrics = calculateIncentiveMetrics({
    serviceSales: 2000,
    plan: { monthlySalesTargetPaise: 100000, incentiveRateBps: 1000 },
    monthKey: "2026-11",
    eligibility: { includeServiceSales: true },
    reconciliationComplete: false,
  });
  assert.equal(metrics.targetAchieved, true);
  assert.equal(metrics.estimatedIncentive, null);
  assert.equal(metrics.estimateSuppressed, true);
});

test("configured active zero-sales staff are included and plans carry forward", async () => {
  const rows = await enrichStylistPerformance({
    vendorId: "vendor-a",
    serviceRows: [],
    retailRows: [],
    monthKey: "2026-12",
    now: new Date("2026-12-03T00:00:00Z"),
    dependencies: {
      ResourceModel: queryModel([{ _id: "staff-a", name: "Asha", status: "Active" }]),
      PlanModel: queryModel([
        {
          resourceId: "staff-a",
          effectiveMonth: "2026-10",
          monthlySalaryPaise: 2000000,
          monthlySalesTargetPaise: 5000000,
          incentiveRateBps: 500,
        },
      ]),
      EligibilityModel: queryModel([]),
    },
  });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].stylist, "Asha");
  assert.equal(rows[0].incentive.actualEligibleSales, 0);
  assert.equal(rows[0].incentive.planEffectiveMonth, "2026-10");
});

test("monthly incentive enrichment never matches unidentified legacy rows by name", async () => {
  const rows = await enrichStylistPerformance({
    vendorId: "vendor-a",
    serviceRows: [{ _id: "NO_STYLIST_SELECTED", stylist: "Asha", netRevenue: 500 }],
    monthKey: "2026-12",
    dependencies: {
      ResourceModel: queryModel([{ _id: "staff-a", name: "Asha", status: "Active" }]),
      PlanModel: queryModel([{ resourceId: "staff-a", effectiveMonth: "2026-11", monthlySalesTargetPaise: 10000, incentiveRateBps: 500 }]),
      EligibilityModel: queryModel([]),
    },
  });
  const legacy = rows.find((row) => row._id === "NO_STYLIST_SELECTED");
  assert.equal(legacy.incentive.planConfigured, false);
});

test("only month-to-date and exact calendar-month ranges receive incentive metrics", () => {
  assert.equal(resolveMonthlyIncentiveMonth({ range: "mtd" }, new Date("2026-12-03T00:00:00Z")), "2026-12");
  assert.equal(resolveMonthlyIncentiveMonth({ range: "today" }, new Date("2026-12-03T00:00:00Z")), null);
  assert.equal(resolveMonthlyIncentiveMonth({
    from: "2026-10-31T18:30:00.000Z",
    to: "2026-11-30T18:30:00.000Z",
  }), "2026-11");
});

test("incentive routes retain vendor ownership middleware and public response allowlisting", () => {
  const routes = fs.readFileSync(path.join(__dirname, "../routes/vendorResourceRoutes.js"), "utf8");
  const controller = fs.readFileSync(path.join(__dirname, "../controllers/vendorResourceController.js"), "utf8");
  assert.match(routes, /incentive-settings[\s\S]*requireVendorAccessFromExistingAuth/);
  assert.match(routes, /:id\/incentive-plans[\s\S]*requireOwnedDocumentVendorAccess/);
  assert.match(controller, /function toPublicResource[\s\S]*name:[\s\S]*role:[\s\S]*status:/);
  assert.doesNotMatch(controller.match(/function toPublicResource[\s\S]*?\n}/)?.[0] || "", /monthlySalary|incentiveRate/);
});

test("staff plan writes and edits upsert the authorized resource's current month", async (t) => {
  const original = StaffIncentivePlan.findOneAndUpdate;
  const capturedFilters = [];
  t.after(() => { StaffIncentivePlan.findOneAndUpdate = original; });
  StaffIncentivePlan.findOneAndUpdate = async (filter, update) => {
    capturedFilters.push(filter);
    return { ...filter, ...update.$set };
  };
  const month = getCurrentIstMonthKey();
  const res = responseRecorder();
  await vendorResourceController.upsertStaffIncentivePlan({
    params: { id: "staff-owned", month },
    body: {
      vendorId: "foreign-vendor",
      monthlySalary: 25000,
      monthlySalesTarget: 100000,
      incentivePercentage: 7.5,
    },
    vendorOwnedDocument: { vendorId: "authorized-vendor" },
  }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(capturedFilters[0].vendorId, "authorized-vendor");
  assert.equal(capturedFilters[0].resourceId, "staff-owned");
  assert.equal(capturedFilters[0].effectiveMonth, month);
  assert.equal(res.payload.plan.monthlySalary, 25000);
  assert.equal(res.payload.plan.incentivePercentage, 7.5);

  const editResponse = responseRecorder();
  await vendorResourceController.upsertStaffIncentivePlan({
    params: { id: "staff-owned", month },
    body: {
      monthlySalary: 26000,
      monthlySalesTarget: 110000,
      incentivePercentage: 8,
    },
    vendorOwnedDocument: { vendorId: "authorized-vendor" },
  }, editResponse);
  assert.equal(editResponse.statusCode, 200);
  assert.deepEqual(capturedFilters[1], capturedFilters[0]);
  assert.equal(editResponse.payload.plan.monthlySalesTarget, 110000);
});

test("salon eligibility writes use authenticated vendor scope and allow either flag", async (t) => {
  const original = StaffSalesEligibilityPlan.findOneAndUpdate;
  let capturedFilter;
  t.after(() => { StaffSalesEligibilityPlan.findOneAndUpdate = original; });
  StaffSalesEligibilityPlan.findOneAndUpdate = async (filter, update) => {
    capturedFilter = filter;
    return { ...filter, ...update.$set };
  };
  const res = responseRecorder();
  await vendorResourceController.upsertStaffSalesEligibility({
    body: {
      vendorId: "foreign-vendor",
      effectiveMonth: getCurrentIstMonthKey(),
      includeServiceSales: false,
      includeRetailProductSales: true,
    },
    vendorWriteAuth: { vendorId: "authorized-vendor" },
  }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(capturedFilter.vendorId, "authorized-vendor");
  assert.equal(res.payload.plan.includeServiceSales, false);
  assert.equal(res.payload.plan.includeRetailProductSales, true);
});
