import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  EMPTY_CAMPAIGN_FORM,
  campaignPayload,
  campaignToForm,
  displayCampaignMetric,
  safePublicCampaignUrl,
  validateCampaignForm,
} from "../app/components/dashboard/campaignManagementUi.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (relativePath) => fs.readFileSync(path.join(root, relativePath), "utf8");

function validForm(overrides = {}) {
  return {
    ...EMPTY_CAMPAIGN_FORM,
    name: "New Customer Welcome",
    registrationStartDate: "2027-01-07",
    registrationEndDate: "2027-01-31",
    rewardType: "PERCENTAGE_DISCOUNT",
    discountPercent: "10.5",
    rewardValidFromDate: "2027-01-15",
    rewardValidUntilDate: "2027-02-28",
    ...overrides,
  };
}

test("campaign form supports independent date ranges and approved reward validation", () => {
  assert.equal(validateCampaignForm(validForm()), "");
  assert.equal(validateCampaignForm(validForm({
    rewardType: "LOYALTY_REWARD",
    loyaltyPoints: "125",
    discountPercent: "",
  })), "");
  assert.match(validateCampaignForm(validForm({ name: "" })), /name is required/i);
  assert.match(validateCampaignForm(validForm({ discountPercent: "0" })), /greater than 0/i);
  assert.match(validateCampaignForm(validForm({ registrationEndDate: "2027-01-01" })), /registration end/i);
  assert.match(validateCampaignForm(validForm({ rewardValidUntilDate: "2027-01-01" })), /valid-until/i);
  assert.match(validateCampaignForm(validForm({
    rewardType: "LOYALTY_REWARD",
    loyaltyPoints: "100",
  }), { loyaltyEnabled: false }), /enable loyalty/i);
});

test("new campaigns default WhatsApp off and edits retain the full editable configuration", () => {
  assert.equal(campaignToForm(null).whatsappConfirmationEnabled, false);
  assert.equal(campaignToForm({ whatsappConfirmationEnabled: true }).whatsappConfirmationEnabled, false);
  const edited = campaignPayload(validForm());
  assert.deepEqual(Object.keys(edited).sort(), [
    "description",
    "discountPercent",
    "loyaltyPoints",
    "name",
    "registrationEndDate",
    "registrationStartDate",
    "rewardType",
    "rewardValidFromDate",
    "rewardValidUntilDate",
    "whatsappConfirmationEnabled",
  ]);

  const unlocked = campaignPayload(validForm({ whatsappConfirmationEnabled: false }));
  assert.equal(unlocked.whatsappConfirmationEnabled, false);
  assert.equal(unlocked.discountPercent, 10.5);
  assert.equal(unlocked.loyaltyPoints, null);
});

test("unavailable metrics are never represented as zero and public links are constrained", () => {
  assert.equal(displayCampaignMetric(null), "Unavailable");
  assert.equal(displayCampaignMetric(0), "0");
  assert.equal(safePublicCampaignUrl("https://salon.example/campaign/cmp_abc"), "https://salon.example/campaign/cmp_abc");
  assert.equal(safePublicCampaignUrl("javascript:alert(1)"), "");
  assert.equal(safePublicCampaignUrl("http://salon.example/campaign/cmp_abc"), "");
});

test("Campaigns uses the existing permission registry and guarded Dashboard V2 view", () => {
  const explore = read("app/_Explore/Explore.jsx");
  const sidebar = read("app/components/dashboard/AdminDashboardV2Sidebar.jsx");
  const permissionRegistry = read("../backend/services/dashboardPermissionRegistry.js");
  assert.match(permissionRegistry, /id: "campaigns", label: "Campaigns"/);
  assert.match(permissionRegistry, /pathStarts\(path, "\/api\/vendor\/campaigns"\)/);
  assert.match(explore, /id: "campaigns", label: "Campaigns"/);
  assert.match(explore, /"campaigns-dashboard": "campaigns"/);
  assert.match(explore, /item\.id !== "campaigns" \|\| !item\.locked/);
  assert.match(explore, /<CampaignDashboard vendorId=\{vendorId\} loyaltyEnabled=\{loyaltyEnabled\}/);
  assert.match(sidebar, /campaigns: LuMegaphone/);
});

test("management UI covers lifecycle actions, authoritative conflict refresh and post-registration edit notice", () => {
  const component = read("app/components/dashboard/CampaignDashboard.jsx");
  assert.match(component, /campaign_version_conflict/);
  assert.match(component, /Review the refreshed values/);
  assert.match(component, /successfulRegistrationCount \|\| 0\) > 0/);
  assert.match(component, /Changes will apply only to new registrations/);
  assert.doesNotMatch(component, /fieldset disabled=\{fieldLocked\}/);
  assert.match(component, /\/\$\{campaign\.id\}\/\$\{campaign\.isPaused \? "resume" : "pause"\}/);
  assert.match(component, /Delete campaign/);
  assert.match(component, /navigator\.clipboard\.writeText\(publicUrl\)/);
  assert.match(component, /window\.open\(publicUrl/);
  assert.match(component, /downloadCampaignQr\(vendorId, campaign\)/);
  assert.match(component, /Coming in a future release/);
  assert.match(component, /Equivalent value: ₹/);
});

test("campaign listing and registration reporting expose complete UI states", () => {
  const component = read("app/components/dashboard/CampaignDashboard.jsx");
  for (const expected of [
    "Loading campaigns",
    "Create your first customer acquisition campaign",
    "No campaigns match these filters",
    "Loading registrations",
    "No successful registrations yet",
    "No registrations match this search",
    "Export CSV",
    "Total registrations",
    "New customers",
    "Existing customers",
    "Points issued",
  ]) assert.match(component, new RegExp(expected));
  assert.match(component, /campaignQuery\(\{ search, status, page, limit: PAGE_LIMIT \}\)/);
  assert.match(component, /campaignQuery\(\{ search, page, limit: 25 \}\)/);
});

test("authenticated downloads keep tokens out of URLs and CSV retains the active search", () => {
  const api = read("app/components/dashboard/campaignApi.js");
  assert.match(api, /headers: campaignHeaders\(vendorId\)/);
  assert.match(api, /x-vendor-id/);
  assert.match(api, /registrations\.csv\$\{campaignQuery\(\{ search \}\)\}/);
  assert.match(api, /qrDownloadPath/);
  assert.doesNotMatch(api, /[?&](token|authorization)=/i);
  assert.doesNotMatch(api, /QRCode|canvas/);
});

test("campaign dashboard CSS provides responsive, accessible and overflow-safe layouts", () => {
  const css = read("app/components/dashboard/CampaignDashboard.css");
  assert.match(css, /@media\s*\(max-width:\s*900px\)/);
  assert.match(css, /@media\s*\(max-width:\s*640px\)/);
  assert.match(css, /min-width:\s*0/);
  assert.match(css, /min-height:\s*44px/);
  assert.match(css, /env\(safe-area-inset-bottom\)/);
  assert.match(css, /overflow-y:\s*auto/);
});

test("campaign date fields retain visible native calendar controls in dark and disabled states", () => {
  const component = read("app/components/dashboard/CampaignDashboard.jsx");
  const css = read("app/components/dashboard/CampaignDashboard.css");
  assert.equal((component.match(/type="date"/g) || []).length, 4);
  assert.match(css, /input\[type="date"\]\{color-scheme:dark;accent-color:#e6c37a;cursor:pointer\}/);
  assert.match(css, /::-webkit-calendar-picker-indicator\{[^}]*cursor:pointer;[^}]*opacity:1;[^}]*filter:/);
  assert.match(css, /:hover::-webkit-calendar-picker-indicator/);
  assert.match(css, /:focus::-webkit-calendar-picker-indicator/);
  assert.match(css, /:disabled::-webkit-calendar-picker-indicator\{cursor:not-allowed;opacity:\.62\}/);
  assert.doesNotMatch(css, /calendar-picker-indicator\{[^}]*display:none/);
  assert.doesNotMatch(css, /calendar-picker-indicator\{[^}]*pointer-events:none/);
});
