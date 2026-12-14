import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { buildCustomerDirectoryProfilePatch } from "../app/_Explore/quickBillingCustomerProfile.mjs";

const dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(dirname, "..");
const analytics = fs.readFileSync(path.join(root, "app/components/dashboard/CustomerAnalyticsDashboard.jsx"), "utf8");
const directory = fs.readFileSync(path.join(root, "app/components/dashboard/MyCustomersDirectory.jsx"), "utf8");
const css = fs.readFileSync(path.join(root, "app/components/dashboard/RevenuePanels.css"), "utf8");

test("My Customers is the first analytics card and leaves analytics cards intact", () => {
  const directoryIndex = analytics.indexOf('{ key: "directory"');
  assert.ok(directoryIndex > -1);
  assert.ok(directoryIndex < analytics.indexOf('{ key: "top"'));
  for (const key of ["top", "inactive", "threshold", "items"]) {
    assert.match(analytics, new RegExp(`key: "${key}"`));
  }
  assert.match(analytics, /<MyCustomersDirectory vendorId=\{vendorId\}/);
  assert.match(analytics, />Billed Customers<\/div>/);
  assert.match(analytics, /customerLinked\.totalCustomers/);
});

test("directory uses authenticated server pagination and supports search and retry", () => {
  assert.match(directory, /customer-directory\?\$\{params\.toString\(\)\}/);
  assert.match(directory, /getVendorAuthHeaders\(vendorId\)/);
  assert.match(directory, /limit: String\(PAGE_LIMIT\)/);
  assert.match(directory, /offset: String\(offset\)/);
  assert.match(directory, /Name or mobile number/);
  assert.match(directory, />Retry<\/button>/);
});

test("directory edit supports name changes, explicit date clearing, and invalid date rejection", () => {
  assert.deepEqual(buildCustomerDirectoryProfilePatch({
    current: { name: "", birthdayMonthDay: "", anniversaryMonthDay: "02/29" },
    loaded: { name: "Old", birthdayMonthDay: "03/15", anniversaryMonthDay: "02/29" },
  }), {
    valid: true,
    error: "",
    patch: { birthdayMonthDay: "", name: "" },
  });
  assert.equal(buildCustomerDirectoryProfilePatch({
    current: { name: "Name", birthdayMonthDay: "02/30", anniversaryMonthDay: "" },
    loaded: {},
  }).valid, false);
  assert.match(directory, /Mobile number cannot be changed here/);
});

test("directory has compact responsive rows and a mobile-safe edit modal", () => {
  assert.match(css, /\.customer-directory-row[\s\S]*grid-template-columns:/);
  assert.match(css, /\.customer-directory-modal-overlay[\s\S]*position:\s*fixed/);
  assert.match(css, /\.customer-directory-date-grid[\s\S]*repeat\(2,/);
  assert.match(css, /@media[\s\S]*\.customer-directory-date-grid\s*\{[\s\S]*grid-template-columns:\s*1fr/);
});
