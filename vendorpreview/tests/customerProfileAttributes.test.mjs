import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  buildCustomerProfilePatch,
  formatCustomerMonthDayInput,
  validateCustomerMonthDay,
} from "../app/_Explore/quickBillingCustomerProfile.mjs";

const dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(dirname, "..");
const explore = fs.readFileSync(path.join(root, "app/_Explore/Explore.jsx"), "utf8");
const css = fs.readFileSync(path.join(root, "app/_Explore/ExploreInline.css"), "utf8");

test("customer occasion inputs normalize compact mobile entry", () => {
  assert.equal(formatCustomerMonthDayInput("0315"), "03/15");
  assert.equal(formatCustomerMonthDayInput("03 / 15"), "03/15");
  assert.equal(formatCustomerMonthDayInput("12345"), "12/34");
});

test("frontend MM/DD validation accepts February 29 and rejects impossible dates", () => {
  assert.equal(validateCustomerMonthDay("02/29", "Birthday").valid, true);
  assert.equal(validateCustomerMonthDay("", "Birthday").valid, true);
  assert.equal(validateCustomerMonthDay("02/30", "Birthday").valid, false);
  assert.equal(validateCustomerMonthDay("04/31", "Anniversary").valid, false);
  assert.equal(validateCustomerMonthDay("13/01", "Birthday").valid, false);
});

test("profile patch detects date-only changes, clearing, and omitted values", () => {
  assert.deepEqual(
    buildCustomerProfilePatch({
      current: { name: "Reena", birthdayMonthDay: "03/15", anniversaryMonthDay: "11/22" },
      loaded: { name: "Reena", birthdayMonthDay: "", anniversaryMonthDay: "11/22" },
    }),
    { valid: true, error: "", patch: { birthdayMonthDay: "03/15" } }
  );
  assert.deepEqual(
    buildCustomerProfilePatch({
      current: { name: "Reena", birthdayMonthDay: "", anniversaryMonthDay: "" },
      loaded: { name: "Reena", birthdayMonthDay: "02/29", anniversaryMonthDay: "" },
    }).patch,
    { birthdayMonthDay: "" }
  );
  assert.deepEqual(
    buildCustomerProfilePatch({
      current: { name: "Updated", birthdayMonthDay: "", anniversaryMonthDay: "" },
      loaded: { name: "Old", birthdayMonthDay: "", anniversaryMonthDay: "" },
    }).patch,
    { name: "Updated" }
  );
});

test("Quick Billing populates attributes and guards stale profile responses", () => {
  assert.match(explore, /json\?\.data\?\.birthdayMonthDay/);
  assert.match(explore, /customerProfileEditRevisionRef\.current !== expectedEditRevision/);
  assert.match(explore, /expectedEditRevision = customerProfileMobileRevisionRef\.current/);
  assert.match(explore, /customerMobileLookupRef\.current !== mobile/);
  assert.match(explore, /setCustomerBirthday\(nextBirthday\)/);
  assert.match(explore, /setCustomerAnniversary\(nextAnniversary\)/);
  assert.match(explore, /renderBillingCustomerDetails\(\)/);
});

test("Quick Billing customer attributes are compact, optional, and mobile friendly", () => {
  assert.match(explore, /Birthday <small>\(optional\)<\/small>/);
  assert.match(explore, /Anniversary <small>\(optional\)<\/small>/);
  assert.match(explore, /placeholder="MM\/DD"/);
  assert.match(explore, /inputMode="numeric"/);
  assert.match(css, /\.quick-billing-customer-details[\s\S]*grid-template-columns:\s*repeat\(2,/);
  assert.match(css, /\.quick-billing-customer-detail input[\s\S]*font-size:\s*16px/);
});
