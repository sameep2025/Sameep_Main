/* eslint-disable @typescript-eslint/no-require-imports */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { pathToFileURL } = require("node:url");

const root = path.resolve(__dirname, "..");
const dashboardRoot = path.join(root, "app/components/dashboard");

test("average service value uses existing revenue and service count", async () => {
  const metrics = await import(
    pathToFileURL(path.join(dashboardRoot, "staffPerformanceMath.mjs")).href
  );

  assert.equal(metrics.getAverageServiceValue(1500, 3), 500);
  assert.equal(metrics.getAverageServiceValue(1000, 0), null);
  assert.equal(metrics.getAverageServiceValue(1000, undefined), null);
});

test("Today, Month and Year use the shared compact list without changing API data", () => {
  for (const file of ["TodayRevenue.jsx", "MonthRevenue.jsx", "YearRevenue.jsx"]) {
    const source = fs.readFileSync(path.join(dashboardRoot, file), "utf8");
    assert.match(source, /import StaffPerformanceList/);
    assert.match(source, /<StaffPerformanceList/);
    assert.match(source, /rows=\{stylists\}/);
  }
  const today = fs.readFileSync(path.join(dashboardRoot, "TodayRevenue.jsx"), "utf8");
  assert.match(today, /range=mtd/);
  assert.match(today, /mergeMonthlyIncentivesIntoPeriodRows/);
});

test("compact cards show exactly the four owner-facing metrics", () => {
  const source = fs.readFileSync(
    path.join(dashboardRoot, "StaffPerformanceMetrics.jsx"),
    "utf8"
  );
  const css = fs.readFileSync(
    path.join(dashboardRoot, "StaffPerformanceMetrics.css"),
    "utf8"
  );

  assert.match(source, />Total Sales</);
  assert.match(source, />Customers</);
  assert.match(source, />Services</);
  assert.match(source, />Avg\. Service Value</);
  assert.match(source, /Monthly Sales Target/);
  assert.match(source, /Monthly target not configured\./);
  assert.match(source, /Estimated Incentive/);
  assert.match(source, /showEstimatedIncentive/);
  assert.match(source, /staff-performance-avatar/);
  assert.match(source, /staff-performance-sales/);
  assert.match(source, /to reach your target/);
  assert.match(source, /Target achieved/);
  assert.match(source, /minWidth: targetProgress\.progressBarPercentage > 0 \? "6px" : 0/);
  assert.match(source, /row\?\.customersAttended/);
  assert.match(source, /averageServiceValue === null \? "—"/);
  for (const removed of [
    "Gross Revenue",
    "Allocated Discounts",
    "Projected Month End",
    "Incentive Rate",
    "<details",
    "without customer identity",
  ]) {
    assert.doesNotMatch(source, new RegExp(removed));
  }
  assert.match(css, /grid-template-columns:\s*repeat\(4, minmax\(0, 1fr\)\)/);
  assert.match(css, /\.staff-target-track \{[\s\S]*height:\s*12px/);
  assert.match(css, /\.staff-performance-sales strong \{[\s\S]*font-size:\s*17px/);
  assert.match(css, /@media \(max-width: 640px\)/);
  assert.match(css, /\.staff-performance-primary \{ grid-template-columns: repeat\(2, minmax\(0, 1fr\)\); \}/);
  assert.match(css, /overflow-wrap:\s*anywhere/);
});

test("current and historical effective targets use supplied eligible-sales progress", async () => {
  const presentation = await import(
    pathToFileURL(path.join(dashboardRoot, "staffPerformancePresentation.mjs")).href
  );
  const current = presentation.getTargetProgress({
    targetConfigured: true,
    achievementPercentage: 50,
    actualEligibleSales: 25000,
    monthlySalesTarget: 50000,
    remainingTarget: 25000,
  });
  const historical = presentation.getTargetProgress({
    targetConfigured: true,
    achievementPercentage: 125.5,
    actualEligibleSales: 62750,
    monthlySalesTarget: 50000,
    remainingTarget: 0,
  });
  assert.deepEqual(current, {
    achievementPercentage: 50,
    progressBarPercentage: 50,
    achievedSales: 25000,
    target: 50000,
    remaining: 25000,
  });
  assert.equal(historical.achievementPercentage, 125.5);
  assert.equal(historical.progressBarPercentage, 100);
  assert.equal(historical.achievedSales, 62750);
  assert.equal(historical.target, 50000);
  assert.equal(historical.remaining, 0);
  assert.equal(presentation.getTargetProgress({ targetConfigured: false }), null);
  assert.equal(presentation.shouldShowEstimatedIncentive({
    planConfigured: true,
    targetAchieved: true,
    estimateSuppressed: false,
    estimatedIncentive: 3125,
  }), true);
  assert.equal(presentation.shouldShowEstimatedIncentive({
    planConfigured: true,
    targetAchieved: false,
    estimatedIncentive: 0,
  }), false);
  assert.equal(presentation.shouldShowEstimatedIncentive({
    planConfigured: true,
    targetAchieved: true,
    estimateSuppressed: true,
    estimatedIncentive: null,
  }), false);
});

test("upcoming-only targets are merged from authenticated resources without becoming effective", async () => {
  const presentation = await import(
    pathToFileURL(path.join(dashboardRoot, "staffPerformancePresentation.mjs")).href
  );
  const upcomingPlan = {
    effectiveMonth: "2027-01",
    monthlySalesTarget: 50000,
    incentivePercentage: 5,
  };
  const rows = presentation.mergeUpcomingPlansIntoPerformanceRows(
    [{ _id: "staff-1", stylist: "S1", netRevenue: 10000 }],
    [{ _id: "staff-1", name: "S1", status: "Active", upcomingIncentivePlan: upcomingPlan }]
  );
  assert.equal(rows[0].incentive, undefined);
  assert.equal(rows[0].upcomingIncentivePlan, upcomingPlan);
  assert.deepEqual(presentation.getUpcomingTargetSummary(upcomingPlan), {
    effectiveMonthLabel: "January 2027",
    target: 50000,
  });
  assert.equal(presentation.getUpcomingTargetSummary({ monthlySalesTarget: 0 }), null);

  const monthSource = fs.readFileSync(path.join(dashboardRoot, "MonthRevenue.jsx"), "utf8");
  assert.match(monthSource, /\/api\/vendor-resources\?vendorId=/);
  assert.match(monthSource, /mergeUpcomingPlansIntoPerformanceRows/);

  const cardSource = fs.readFileSync(path.join(dashboardRoot, "StaffPerformanceMetrics.jsx"), "utf8");
  assert.match(cardSource, /Starts \{upcomingTarget\.effectiveMonthLabel\}/);
  assert.match(cardSource, /staff-target-track-upcoming/);
  assert.match(cardSource, /aria-valuenow="0"/);
  assert.match(cardSource, /Upcoming target/);
});

test("Today keeps daily sales while reusing month-to-date target progress", async () => {
  const presentation = await import(
    pathToFileURL(path.join(dashboardRoot, "staffPerformancePresentation.mjs")).href
  );
  const incentive = { targetConfigured: true, actualEligibleSales: 25000 };
  const rows = presentation.mergeMonthlyIncentivesIntoPeriodRows(
    [{ _id: "staff-1", stylist: "S1", netRevenue: 1200, services: 2 }],
    [{ _id: "staff-1", stylist: "S1", netRevenue: 25000, incentive }]
  );
  assert.equal(rows[0].netRevenue, 1200);
  assert.equal(rows[0].services, 2);
  assert.equal(rows[0].incentive, incentive);
});

test("unassigned sales are separated from real staff and rendered without incentives", async () => {
  const presentation = await import(
    pathToFileURL(path.join(dashboardRoot, "staffPerformancePresentation.mjs")).href
  );
  const rows = [
    { _id: "staff-1", stylist: "S1" },
    { _id: "NO_STYLIST_SELECTED", stylist: "No Stylist Selected", incentive: { targetConfigured: true } },
  ];
  const split = presentation.splitStaffPerformanceRows(rows);
  assert.deepEqual(split.assigned, [rows[0]]);
  assert.deepEqual(split.unassigned, [rows[1]]);

  const source = fs.readFileSync(path.join(dashboardRoot, "StaffPerformanceList.jsx"), "utf8");
  assert.match(source, /Sales without stylist assignment/);
  assert.match(source, /assigned\.map[\s\S]*<StaffPerformanceMetrics/);
  assert.match(source, /unassignedSummary/);
  assert.doesNotMatch(source, /unassigned\.map/);
});
