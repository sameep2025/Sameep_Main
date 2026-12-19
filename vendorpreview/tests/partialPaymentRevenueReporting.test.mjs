import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const source = (relativePath) => fs.readFileSync(path.join(root, relativePath), "utf8");

test("Revenue Dashboard distinguishes sales, collections, and all-date outstanding", () => {
  for (const file of [
    "app/components/dashboard/TodayRevenue.jsx",
    "app/components/dashboard/MonthRevenue.jsx",
    "app/components/dashboard/YearRevenue.jsx",
  ]) {
    const component = source(file);
    assert.match(component, /Sales Revenue/);
    assert.match(component, /Payment Collections/);
    assert.match(component, /Total Outstanding · All dates/);
  }

  const analytics = source("app/components/dashboard/RevenuePeriodAnalytics.jsx");
  assert.match(analytics, /Daily Payment Collections/);
  assert.match(analytics, /Received/);
  assert.match(analytics, /Outstanding/);

  const overview = source("app/components/dashboard/AdminDashboardV2.jsx");
  assert.match(overview, /Today&apos;s Payment Collections/);
  assert.match(overview, /Last Seven Days Payment Collections/);
});

test("Outstanding collection remains Quick Billing gated and refreshes reporting", () => {
  const explore = source("app/_Explore/Explore.jsx");
  const outstanding = source("app/components/dashboard/OutstandingPayments.jsx");

  assert.match(
    explore,
    /canCollectOutstanding = !isStaffDashboardSession \|\|\s*hasDashboardPermission\(staffDashboardPermissions, "quick-billing"\)/
  );
  assert.match(explore, /canCollectOutstanding \? \(/);
  assert.match(explore, /onCollectionComplete=\{\(\) => \{[\s\S]*setRevenueRefreshVersion/);
  assert.match(explore, /key=\{`today-\$\{revenueRefreshVersion\}`\}/);
  assert.match(explore, /key=\{`month-\$\{revenueRefreshVersion\}`\}/);
  assert.match(explore, /key=\{`year-\$\{revenueRefreshVersion\}`\}/);
  assert.match(outstanding, /onCollectionComplete\?\.\(updated\)/);
});

test("bill-level presentation no longer labels received settlement as net collected", () => {
  const analytics = source("app/components/dashboard/RevenuePeriodAnalytics.jsx");
  const customerSearch = source("app/components/dashboard/CustomerSearch.jsx");
  assert.match(analytics, />Received \{currencyFmt\.format/);
  assert.match(customerSearch, /<span>Amount Received<\/span>/);
});
