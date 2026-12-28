import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  clampPercentage,
  DEFAULT_INSIGHTS_PERIOD,
  formatInsightsCurrency,
  getInsightsPeriod,
  normalizeInsightsPeriod,
} from "../app/components/dashboard/businessInsightsUi.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (relativePath) => fs.readFileSync(path.join(root, relativePath), "utf8");

test("Business Insights defaults to Today and switches both sections from one response", () => {
  const data = {
    periods: {
      today: { customers: { totalCustomers: 2 }, categorySales: { totalSalesValue: 200 } },
      month: { customers: { totalCustomers: 8 }, categorySales: { totalSalesValue: 900 } },
    },
  };
  assert.equal(DEFAULT_INSIGHTS_PERIOD, "today");
  assert.equal(normalizeInsightsPeriod("invalid"), "today");
  assert.equal(normalizeInsightsPeriod("month"), "month");
  assert.equal(getInsightsPeriod(data, "today").customers.totalCustomers, 2);
  assert.equal(getInsightsPeriod(data, "month").categorySales.totalSalesValue, 900);
});

test("Business Insights formats Indian currency and bounds backend percentages defensively", () => {
  assert.match(formatInsightsCurrency(123456.5), /₹1,23,456\.5/);
  assert.equal(formatInsightsCurrency(undefined), "₹0");
  assert.equal(clampPercentage(-4), 0);
  assert.equal(clampPercentage(42.75), 42.75);
  assert.equal(clampPercentage(120), 100);
});

test("component uses authenticated independent fetch with retry and stale-response protection", () => {
  const component = read("app/components/dashboard/BusinessInsights.jsx");
  const dashboard = read("app/components/dashboard/AdminDashboardV2.jsx");
  assert.match(component, /\/api\/vendor\/dashboard\/glance-analytics\?vendorId=/);
  assert.match(component, /getVendorAuthHeaders\(vendorId\)/);
  assert.match(component, /requestVersionRef\.current === requestVersion/);
  assert.match(component, /controller\.abort\(\)/);
  assert.match(component, /setData\(null\)/);
  assert.match(component, /\[active, vendorId, retryVersion\]/);
  assert.doesNotMatch(component, /\[active, vendorId, period/);
  assert.match(component, /setRetryVersion\(\(value\) => value \+ 1\)/);
  assert.match(dashboard, /<BusinessInsights key=\{vendorId\} active=\{active\} vendorId=\{vendorId\} \/>/);
  assert.match(dashboard, /permissionsLoaded && overviewAllowed/);
});

test("customer, dynamic category, zero and reconciliation states use backend values", () => {
  const component = read("app/components/dashboard/BusinessInsights.jsx");
  for (const label of ["Total Customers", "New Customers", "Existing Customers", "New Customer"]) {
    assert.match(component, new RegExp(label));
  }
  assert.match(component, /customers\?\.newCustomerPercentage/);
  assert.match(component, /Includes identified billing customers only\./);
  assert.match(component, /categorySales\.categories\.map/);
  assert.match(component, /category\.name/);
  assert.match(component, /category\.salesAmount/);
  assert.match(component, /category\.contributionPercentage/);
  assert.doesNotMatch(component, />Men<|>Women<|>Unisex</);
  assert.match(component, /No completed sales in this period\./);
  assert.match(component, /categorySales\?\.reconciliation\?\.complete === false/);
  assert.match(component, /Some historical sales could not be fully attributed to menu categories\./);
});

test("responsive styles avoid fixed content widths and stack cleanly on small screens", () => {
  const css = read("app/components/dashboard/BusinessInsights.css");
  assert.match(css, /grid-template-columns: minmax\(0,\.9fr\) minmax\(0,1\.1fr\)/);
  assert.match(css, /@media \(max-width: 900px\)[\s\S]*?grid-template-columns: 1fr/);
  assert.match(css, /@media \(max-width: 560px\)/);
  assert.match(css, /overflow-wrap: anywhere/);
  assert.match(css, /width: 100%; min-width: 0/);
  assert.doesNotMatch(css, /overflow-x:\s*(auto|scroll)/);
});
