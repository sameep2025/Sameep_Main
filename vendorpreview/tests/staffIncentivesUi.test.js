/* eslint-disable @typescript-eslint/no-require-imports */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { pathToFileURL } = require("node:url");

const dashboardRoot = path.resolve(__dirname, "../app/components/dashboard");

test("My Staff exposes billing selection and preserves incentive settings", () => {
  const source = fs.readFileSync(path.join(dashboardRoot, "MyStylist.jsx"), "utf8");
  assert.match(source, /Show in Billing &amp; Appointments/);
  assert.match(source, /showInBillingStylistSelection: true/);
  assert.match(source, /stylist\?\.showInBillingStylistSelection !== false/);
  assert.match(source, /Monthly Salary \(₹\)/);
  assert.match(source, /Monthly Sales Target \(₹\)/);
  assert.match(source, /Incentive Percentage \(%\)/);
  assert.match(source, /Include Service Sales/);
  assert.match(source, /Include Retail Product Sales/);
  assert.match(source, /incentive-plans\/\$\{effectiveMonth\}/);
  assert.match(source, /incentive-settings/);
  assert.match(source, /Effective from this month/);
  assert.match(source, /Save for This Month/);
});

test("My Staff manages Quick Login passcodes without loading existing credential material", () => {
  const source = fs.readFileSync(path.join(dashboardRoot, "MyStylist.jsx"), "utf8");
  assert.match(source, /quickLoginPasscode: ""/);
  assert.match(source, /\["OTP", "ADMIN_IMPERSONATION"\]\.includes/);
  assert.match(source, /type="password"/);
  assert.match(source, /inputMode="numeric"/);
  assert.match(source, /pattern="\[0-9\]\{4\}"/);
  assert.match(source, /quick-login-passcode/);
  assert.match(source, /method: "DELETE"/);
  assert.match(source, /Remove Passcode/);
  assert.doesNotMatch(source, /passcodeHash|passcodeFingerprint/);
});

test("monthly staff performance renders owner-facing target and incentive metrics", () => {
  const source = fs.readFileSync(path.join(dashboardRoot, "StaffPerformanceMetrics.jsx"), "utf8");
  for (const label of [
    "Total Sales",
    "Customers",
    "Services",
    "Avg. Service Value",
    "Monthly Sales Target",
    "Estimated Incentive",
  ]) {
    assert.match(source, new RegExp(label));
  }
  assert.match(source, /estimateSuppressed/);
  assert.match(source, /Monthly target not configured\./);
  assert.doesNotMatch(source, /Gross Revenue|Allocated Discounts|Projected Month End|Incentive Rate|<details/);
});

test("staff incentive controls and metrics retain mobile layouts", () => {
  const stylistCss = fs.readFileSync(path.join(dashboardRoot, "MyStylists.css"), "utf8");
  const metricsCss = fs.readFileSync(path.join(dashboardRoot, "StaffPerformanceMetrics.css"), "utf8");
  assert.match(stylistCss, /@media \(max-width: 700px\)[\s\S]*\.stylist-incentive-settings[\s\S]*grid-template-columns: 1fr/);
  assert.match(metricsCss, /@media \(max-width: 640px\)[\s\S]*\.staff-performance-row/);
  assert.match(metricsCss, /@media \(max-width: 640px\)[\s\S]*\.staff-performance-primary[\s\S]*repeat\(2, minmax\(0, 1fr\)\)/);
});

test("newly configured staff display the upcoming plan with a readable effective month", async () => {
  const display = await import(
    pathToFileURL(path.join(dashboardRoot, "staffIncentiveDisplay.mjs")).href
  );
  const upcoming = {
    effectiveMonth: "2027-01",
    monthlySalary: 15000,
    monthlySalesTarget: 50000,
    incentivePercentage: 5,
  };
  const card = display.getStaffIncentiveCardDisplay({
    incentivePlan: null,
    upcomingIncentivePlan: upcoming,
  });

  assert.equal(card.primaryPlan, upcoming);
  assert.equal(card.primaryEffectiveLabel, "Effective from January 2027");
  assert.equal(card.upcomingChange, null);
});

test("current and upcoming plans remain separate on the card", async () => {
  const display = await import(
    pathToFileURL(path.join(dashboardRoot, "staffIncentiveDisplay.mjs")).href
  );
  const current = { effectiveMonth: "2026-10", monthlySalesTarget: 40000, incentivePercentage: 4 };
  const upcoming = { effectiveMonth: "2027-01", monthlySalesTarget: 50000, incentivePercentage: 5 };
  const card = display.getStaffIncentiveCardDisplay({
    incentivePlan: current,
    upcomingIncentivePlan: upcoming,
  });

  assert.equal(card.primaryPlan, current);
  assert.equal(card.primaryEffectiveLabel, "");
  assert.equal(card.upcomingChange.plan, upcoming);
  assert.equal(card.upcomingChange.effectiveLabel, "Changes effective from January 2027");
});

test("API-shaped data resolves identically after a page reload", async () => {
  const display = await import(
    pathToFileURL(path.join(dashboardRoot, "staffIncentiveDisplay.mjs")).href
  );
  const apiRow = JSON.parse(JSON.stringify({
    _id: "staff-s2",
    incentivePlan: null,
    upcomingIncentivePlan: {
      effectiveMonth: "2027-01",
      monthlySalary: 15000,
      monthlySalesTarget: 50000,
      incentivePercentage: 5,
    },
  }));
  const card = display.getStaffIncentiveCardDisplay(apiRow);
  assert.equal(card.primaryPlan.monthlySalary, 15000);
  assert.equal(card.primaryPlan.monthlySalesTarget, 50000);
  assert.equal(card.primaryPlan.incentivePercentage, 5);
  assert.equal(card.primaryEffectiveLabel, "Effective from January 2027");

  const source = fs.readFileSync(path.join(dashboardRoot, "MyStylist.jsx"), "utf8");
  assert.match(source, /await loadStylists\(\)/);
  assert.match(source, /getStaffIncentiveCardDisplay\(stylist\)/);
});
