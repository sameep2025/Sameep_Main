import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  formatProfitLossCurrency,
  getProfitLossMonthKey,
  warningMessage,
} from "../app/components/dashboard/profitLossUi.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dashboard = fs.readFileSync(
  path.join(root, "app/components/dashboard/ProfitLossDashboard.jsx"),
  "utf8"
);
const css = fs.readFileSync(
  path.join(root, "app/components/dashboard/ProfitLossDashboard.css"),
  "utf8"
);
const explore = fs.readFileSync(path.join(root, "app/_Explore/Explore.jsx"), "utf8");

test("profit and loss UI helpers use IST and exact paise formatting", () => {
  assert.equal(getProfitLossMonthKey(new Date("2026-11-30T19:00:00.000Z")), "2026-12");
  assert.equal(formatProfitLossCurrency(12345), "₹123.45");
  assert.match(warningMessage({ code: "INVENTORY_COST_INCOMPLETE" }), /inventory cost is unknown/i);
  assert.match(warningMessage({ code: "REVENUE_SNAPSHOT_FALLBACK", count: 2 }), /2 GST bills/);
});

test("Revenue Dashboard includes a fifth Profit & Loss card and standalone panel", () => {
  assert.match(explore, /import ProfitLossDashboard/);
  assert.match(explore, /key: "profit-loss"/);
  assert.match(explore, /title: "Profit & Loss"/);
  assert.match(explore, /<ProfitLossDashboard vendorId=\{vendorId\}/);
});

test("dashboard fetch is authenticated, vendor-scoped and month-selectable", () => {
  assert.match(dashboard, /\/api\/vendor\/dashboard\/profit-loss/);
  assert.match(dashboard, /vendorId: String\(vendorId\), month/);
  assert.match(dashboard, /getVendorAuthHeaders\(vendorId\)/);
  assert.match(dashboard, /type="month"/);
  assert.match(dashboard, /max=\{getProfitLossMonthKey\(\)\}/);
});

test("dashboard shows required known-cost breakdown and incomplete estimate warnings", () => {
  for (const label of [
    "Revenue excluding GST",
    "Inventory Cost",
    "Full Monthly Salaries",
    "Estimated Incentives",
    "Operating Expenses",
  ]) {
    assert.match(dashboard, new RegExp(label));
  }
  assert.match(dashboard, /Incomplete Estimate/);
  assert.match(dashboard, /report\.warnings\.map/);
  assert.match(dashboard, /Operating expenses by category/);
});

test("profit and loss layout remains compact and mobile responsive", () => {
  assert.match(css, /grid-template-columns: repeat\(5,minmax\(0,1fr\)\)/);
  assert.match(css, /@media \(max-width:640px\)/);
  assert.match(css, /grid-template-columns: repeat\(2,minmax\(0,1fr\)\)/);
  assert.match(css, /flex-direction: column/);
});
