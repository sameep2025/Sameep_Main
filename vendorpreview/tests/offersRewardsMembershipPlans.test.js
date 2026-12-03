/* eslint-disable @typescript-eslint/no-require-imports */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const component = fs.readFileSync(
  path.resolve(__dirname, "../app/components/OffersRewardsPopup.jsx"),
  "utf8"
);
const styles = fs.readFileSync(
  path.resolve(__dirname, "../app/components/OffersRewardsPopup.css"),
  "utf8"
);

test("existing offers, loyalty rewards and popup lifecycle remain in the shared popup", () => {
  assert.match(component, /Current Offers/);
  assert.match(component, /rewards\.programEnabled/);
  assert.match(component, /Reward Points Issued So Far/);
  assert.match(component, /closedForVisitRef/);
  assert.match(component, /handleClose/);
  assert.match(component, /Explore Products & Services/);
});

test("membership plans render only when present with public display fields", () => {
  assert.match(component, /membershipPlans\.length > 0/);
  assert.match(component, /Membership Plans/);
  assert.match(component, /plan\.typeLabel/);
  assert.match(component, /plan\.name/);
  assert.match(component, /plan\.sellingPrice/);
  assert.match(component, /plan\.benefits/);
  assert.match(component, /plan\.validity/);
  assert.doesNotMatch(component, /customerMembership|wallet|activation|purchase/i);
});

test("membership carousel supports desktop navigation, keyboard control and mobile swipe", () => {
  assert.match(component, /scrollToMembershipPlan/);
  assert.match(component, /handleMembershipsScroll/);
  assert.match(component, /handleMembershipsKeyDown/);
  assert.match(component, /Show previous membership plan/);
  assert.match(component, /Show next membership plan/);
  assert.match(styles, /scroll-snap-type:\s*x mandatory/);
  assert.match(styles, /-webkit-overflow-scrolling:\s*touch/);
  assert.match(styles, /flex:\s*0 0 84%/);
  assert.match(styles, /\.offers-rewards-popup__membership-arrows[\s\S]*display:\s*flex/);
  assert.match(styles, /@media \(max-width: 720px\)[\s\S]*\.offers-rewards-popup__membership-arrows \{[\s\S]*display:\s*none/);
});
