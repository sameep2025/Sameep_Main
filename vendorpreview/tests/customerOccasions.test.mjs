import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const analytics = fs.readFileSync(path.join(root, "app/components/dashboard/CustomerAnalyticsDashboard.jsx"), "utf8");
const occasions = fs.readFileSync(path.join(root, "app/components/dashboard/CustomerOccasions.jsx"), "utf8");
const marketing = fs.readFileSync(path.join(root, "app/components/dashboard/CustomerMarketingSelection.jsx"), "utf8");
const directory = fs.readFileSync(path.join(root, "app/components/dashboard/MyCustomersDirectory.jsx"), "utf8");
const css = fs.readFileSync(path.join(root, "app/components/dashboard/RevenuePanels.css"), "utf8");

test("Birthdays and Anniversaries follows My Customers with independent default filters", () => {
  const directoryIndex = analytics.indexOf('{ key: "directory"');
  const occasionIndex = analytics.indexOf('{ key: "occasions"');
  assert.ok(directoryIndex > -1 && occasionIndex > directoryIndex);
  assert.ok(occasionIndex < analytics.indexOf('{ key: "top"'));
  assert.match(analytics, /<CustomerOccasions vendorId=\{vendorId\}/);
  assert.match(occasions, /useState\("ALL"\)/);
  assert.match(occasions, /useState\(7\)/);
  assert.match(occasions, /Today/);
  assert.match(occasions, /Next 15 Days/);
  assert.match(occasions, /Next 30 Days/);
});

test("occasion list uses authenticated server pagination and shows required fields", () => {
  assert.match(occasions, /customer-occasions\?\$\{params\.toString\(\)\}/);
  assert.match(occasions, /getVendorAuthHeaders\(vendorId\)/);
  assert.match(occasions, /occasion\.occasionLabel/);
  assert.match(occasions, /formatOccasionDate\(occasion\.occurrenceDate\)/);
  assert.match(occasions, /daysLabel\(Number\(occasion\.daysRemaining\)\)/);
  assert.match(occasions, /marketingConsentStatus/);
  assert.match(occasions, /counts\?\.customers/);
  assert.match(occasions, /counts\?\.occasions/);
});

test("My Customers and occasions reuse one marketing selection and consent workflow", () => {
  assert.match(directory, /<CustomerMarketingSelection/);
  assert.match(occasions, /<CustomerMarketingSelection/);
  assert.match(marketing, /Select All Matching/);
  assert.match(marketing, /Deselect All/);
  assert.match(marketing, /marketing-consents\/bulk-preview/);
  assert.match(marketing, /marketing-consents\/bulk/);
  assert.match(marketing, /<WhatsappCampaignComposer/);
  assert.match(occasions, /directoryView: "occasions"/);
  assert.match(occasions, /key=\{`\$\{vendorId\}\|\$\{occasionType\}\|\$\{upcomingDays\}`\}/);
});

test("occasion rows remain compact and responsive", () => {
  assert.match(css, /\.customer-occasion-row[\s\S]*grid-template-columns:/);
  assert.match(css, /\.customer-occasion-filters[\s\S]*flex-wrap:\s*wrap/);
  assert.match(css, /@media[\s\S]*\.customer-occasion-row[\s\S]*grid-template-columns:/);
  assert.match(css, /\.customer-occasion-remaining\.soon/);
});
