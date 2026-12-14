import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const directory = fs.readFileSync(path.join(root, "app/components/dashboard/MyCustomersDirectory.jsx"), "utf8");
const marketingSelection = fs.readFileSync(path.join(root, "app/components/dashboard/CustomerMarketingSelection.jsx"), "utf8");
const composer = fs.readFileSync(path.join(root, "app/components/dashboard/WhatsappCampaignComposer.jsx"), "utf8");
const css = fs.readFileSync(path.join(root, "app/components/dashboard/RevenuePanels.css"), "utf8");

test("My Customers supports persistent page selection and server-resolved Select All Matching", () => {
  assert.match(directory, /type="checkbox"/);
  assert.match(directory, /<CustomerMarketingSelection/);
  assert.match(marketingSelection, /Select All Matching/);
  assert.match(marketingSelection, /Deselect All/);
  assert.match(marketingSelection, /selectedRecipientKeys/);
  assert.match(marketingSelection, /excludedRecipientKeys/);
  assert.match(directory, /filters=\{\{ search \}\}/);
  assert.match(marketingSelection, /Changing filters resets the current selection/);
});

test("My Customers displays consent and requires explicit bulk confirmation", () => {
  assert.match(marketingSelection, /marketing-consents\/bulk-preview/);
  assert.match(marketingSelection, /marketing-consents\/bulk/);
  assert.match(marketingSelection, /I confirm that the selected customers requiring consent have previously agreed/);
  assert.match(marketingSelection, /Already opted in/);
  assert.match(marketingSelection, /Consent not recorded/);
  assert.match(marketingSelection, /Opted out \/ invalid/);
  assert.match(marketingSelection, /Final eligible after confirmation/);
  assert.match(marketingSelection, /operationKey/);
});

test("directory selection reuses the existing campaign composer", () => {
  assert.match(marketingSelection, /<WhatsappCampaignComposer/);
  assert.match(marketingSelection, /segment: "directory"/);
  assert.match(marketingSelection, /Create Marketing Campaign/);
  assert.match(composer, /selectedRecipientKeys/);
  assert.match(composer, /excludedRecipientKeys/);
  assert.match(composer, /recipientKey/);
});

test("directory marketing controls remain responsive", () => {
  assert.match(css, /customer-directory-marketing-toolbar/);
  assert.match(css, /customer-consent-summary/);
  assert.match(css, /customer-consent-status\.opted_in/);
  assert.match(css, /customer-directory-marketing-toolbar > button/);
  assert.match(css, /customer-directory-modal \.customer-migration-confirm[\s\S]*display:\s*flex/);
  assert.match(css, /customer-directory-modal \.customer-migration-confirm input[\s\S]*flex:\s*0 0 19px/);
});
