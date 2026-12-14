import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const testDir = path.dirname(fileURLToPath(import.meta.url));
const customerSearch = fs.readFileSync(
  path.join(testDir, "../app/components/dashboard/CustomerSearch.jsx"),
  "utf8"
);
const todayRevenue = fs.readFileSync(
  path.join(testDir, "../app/components/dashboard/TodayRevenue.jsx"),
  "utf8"
);
const periodRevenue = fs.readFileSync(
  path.join(testDir, "../app/components/dashboard/RevenuePeriodAnalytics.jsx"),
  "utf8"
);
const operatorPresentationPath = path.join(
  testDir,
  "../app/components/dashboard/billingOperatorPresentation.mjs"
);
const { formatBillingOperator } = await import(pathToFileURL(operatorPresentationPath).href);
const receiptSnapshot = fs.readFileSync(
  path.join(testDir, "../app/components/dashboard/billReceiptSnapshot.mjs"),
  "utf8"
);

test("internal bill details and customer bill lists show billing operators", () => {
  assert.match(customerSearch, /<span>Billed By<\/span>/);
  assert.match(customerSearch, /formatBillingOperator\(billDetail\.billedBy\)/);
  assert.equal((customerSearch.match(/Billed By: \{formatBillingOperator\(bill\.billedBy\)\}/g) || []).length, 2);
  assert.equal(formatBillingOperator({ actorType: "ADMIN", actorName: "admin@ynot.co.in" }), "YNOT Admin");
  assert.equal(formatBillingOperator({ actorType: "OWNER", actorName: "Salon Owner" }), "Owner");
  assert.equal(formatBillingOperator({ actorType: "STAFF", actorName: "Raju" }), "Raju");
  assert.equal(formatBillingOperator(null), "Not recorded");
});

test("today and period Revenue bill cards show bill-level operators", () => {
  assert.match(todayRevenue, /Billed By: \{formatBillingOperator\(bill\.billedBy\)\}/);
  assert.match(periodRevenue, /Billed By: \{formatBillingOperator\(bill\.billedBy\)\}/);
});

test("printed and customer-facing receipt snapshots do not include billing operator data", () => {
  assert.doesNotMatch(receiptSnapshot, /billedBy|Billed By/);
});
