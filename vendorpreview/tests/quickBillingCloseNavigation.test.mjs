import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const testDir = path.dirname(fileURLToPath(import.meta.url));
const explore = fs.readFileSync(path.join(testDir, "../app/_Explore/Explore.jsx"), "utf8");

test("Quick Billing remembers Dashboard V2 as its return view", () => {
  assert.match(explore, /const quickBillingReturnViewRef = useRef\("preview"\)/);
  assert.match(
    explore,
    /quickBillingReturnViewRef\.current = viewMode === "new-dashboard" \? "new-dashboard" : "preview"/
  );
});

test("Quick Billing Close uses the remembered view through existing navigation", () => {
  assert.match(explore, /persistViewMode\(quickBillingReturnViewRef\.current\)/);
  assert.doesNotMatch(
    explore,
    /className="menu-overlay-close-btn"[\s\S]{0,260}setViewMode\("preview"\)/
  );
});
