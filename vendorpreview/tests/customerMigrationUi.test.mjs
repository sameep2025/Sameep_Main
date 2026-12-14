import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const source = fs.readFileSync(path.join(root, "app/components/dashboard/CustomerMigrationPanel.jsx"), "utf8");
const directory = fs.readFileSync(path.join(root, "app/components/dashboard/MyCustomersDirectory.jsx"), "utf8");
const css = fs.readFileSync(path.join(root, "app/components/dashboard/RevenuePanels.css"), "utf8");

test("customer migration UI is visible only for admin impersonation", () => {
  assert.match(source, /authMethod === "ADMIN_IMPERSONATION"/);
  assert.match(source, /if \(!isAdminImpersonation\) return null/);
  assert.match(source, /getVendorAuthHeaders\(vendorId\)/);
});

test("migration supports template, preview, confirmation, history and error reports", () => {
  for (const text of ["Download Template", "Validate & Preview", "Confirm Customer Import", "Import History", "Download Error Report"]) {
    assert.match(source, new RegExp(text.replace("&", "&")));
  }
  assert.match(source, /confirmGenuineCustomers: true/);
  assert.match(source, /Reason for this additional import/);
  assert.match(source, /preview\.confirmationToken/);
  assert.match(source, /Final persisted results/);
  assert.match(source, /downloadErrors\(finalResult\.previewId\)/);
});

test("successful import refreshes the My Customers directory", () => {
  assert.match(directory, /<CustomerMigrationPanel vendorId=\{vendorId\} onImported=/);
  assert.match(directory, /setRetryKey\(\(value\) => value \+ 1\)/);
});

test("migration layout is responsive and does not alter owner directory rendering", () => {
  assert.match(css, /\.customer-migration-summary[\s\S]*repeat\(4,/);
  assert.match(css, /@media[\s\S]*\.customer-migration-summary,[\s\S]*grid-template-columns:\s*repeat\(2,/);
  assert.match(source, /YNOT Admin only/);
});
