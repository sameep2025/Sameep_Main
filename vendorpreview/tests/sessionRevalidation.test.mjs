import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  createSessionRevalidationTracker,
  isRecentIntentionalLogout,
  markIntentionalLogout,
} from "../app/utils/sessionRevalidation.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const pageSource = fs.readFileSync(path.join(root, "app/page.jsx"), "utf8");
const exploreSource = fs.readFileSync(path.join(root, "app/_Explore/Explore.jsx"), "utf8");
const guardSource = fs.readFileSync(path.join(root, "app/Login/useSessionGuard.jsx"), "utf8");

function memoryStorage() {
  const values = new Map();
  return {
    getItem(key) { return values.has(key) ? values.get(key) : null; },
    setItem(key, value) { values.set(key, String(value)); },
    removeItem(key) { values.delete(key); },
  };
}

test("only initial session validation is blocking", () => {
  const tracker = createSessionRevalidationTracker();
  const initial = tracker.begin("", { blocking: true });
  const loginRevalidation = tracker.begin("vendor-token");
  const periodicRevalidation = tracker.begin("vendor-token");

  assert.equal(initial.blocking, true);
  assert.equal(loginRevalidation.blocking, false);
  assert.equal(periodicRevalidation.blocking, false);
  assert.match(pageSource, /checkSession\(\{ blocking: true \}\)/);
  assert.doesNotMatch(
    pageSource,
    /const onStorage = \(\) => \{\s*setCheckingSession\(true\)/
  );
});

test("background login revalidation preserves the mounted page tree", () => {
  assert.match(pageSource, /const onStorage = \(\) => \{\s*checkSession\(\);\s*\}/);
  assert.match(pageSource, /if \(checkingSession\) \{\s*return <Load \/>/);
  assert.match(pageSource, /if \(request\.blocking\) \{\s*setCheckingSession\(true\)/);
});

test("a newer logout check makes an older successful validation stale", async () => {
  const tracker = createSessionRevalidationTracker();
  const original = tracker.begin("vendor-token");
  let resolveOriginal;
  const originalResponse = new Promise((resolve) => {
    resolveOriginal = resolve;
  });

  const applied = [];
  const originalCheck = originalResponse.then(() => {
    if (tracker.isCurrent(original, "")) applied.push("old-success");
  });

  const logout = tracker.begin("");
  assert.equal(logout.hadAuthenticatedSession, true);
  assert.equal(tracker.isCurrent(logout, ""), true);
  assert.equal(tracker.clearObservedSession(), true);

  resolveOriginal();
  await originalCheck;
  assert.deepEqual(applied, []);
});

test("a newer authenticated session cannot be overwritten by an older response", () => {
  const tracker = createSessionRevalidationTracker();
  const oldSession = tracker.begin("old-token");
  const newSession = tracker.begin("new-token");

  assert.equal(tracker.isCurrent(oldSession, "new-token"), false);
  assert.equal(tracker.isCurrent(newSession, "new-token"), true);
});

test("token removal and invalid validation use the existing session-expired reset", () => {
  assert.match(pageSource, /reason: "token_removed"/);
  assert.match(pageSource, /res\.status === 401/);
  assert.match(pageSource, /res\.status === 403/);
  assert.match(pageSource, /\["no_session", "expired", "revoked", "invalid_token", "invalid_payload"\]\.includes/);
  assert.match(pageSource, /res\.ok && data\?\.status === "active"/);
  assert.match(pageSource, /reason: "invalid"/);
  assert.match(pageSource, /window\.dispatchEvent\([\s\S]*?new CustomEvent\("session-expired"/);
});

test("cleanup invalidates pending session checks", () => {
  const tracker = createSessionRevalidationTracker();
  const request = tracker.begin("vendor-token");
  tracker.invalidate();

  assert.equal(tracker.isCurrent(request, "vendor-token"), false);
  assert.match(pageSource, /disposed = true;\s*tracker\.invalidate\(\)/);
});

test("intentional logout is distinguished from genuine unexpected expiry", () => {
  const storage = memoryStorage();
  markIntentionalLogout(storage, 10_000);
  assert.equal(isRecentIntentionalLogout(storage, 14_999), true);
  assert.equal(isRecentIntentionalLogout(storage, 15_001), false);
  assert.match(pageSource, /sessionEnded && !isRecentIntentionalLogout\(localStorage\)/);
  assert.match(exploreSource, /if \(isRecentIntentionalLogout\(localStorage\)\)/);
  assert.match(pageSource, /new CustomEvent\("session-expired", \{ detail: \{ reason: "invalid" \} \}\)/);
});

test("Dashboard logout invalidates the current server session and clears operator state", () => {
  assert.match(exploreSource, /\/api\/customers\/logout/);
  assert.match(exploreSource, /body: JSON\.stringify\(\{ token: activeToken \}\)/);
  assert.match(exploreSource, /markIntentionalLogout\(localStorage, intentionalLogoutAt\)/);
  assert.match(exploreSource, /setHasActiveVendorSession\(false\)/);
  assert.match(exploreSource, /setAuthenticatedOperator\(null\)/);
  assert.match(exploreSource, /setStaffDashboardPermissions\(\[\]\)/);
  assert.match(exploreSource, /setShowSessionExpiredPopup\(false\)/);
});

test("session guard ignores stale validation and cancels intentional logout timers", () => {
  assert.match(guardSource, /if \(getSessionToken\(\) !== token\) return;/);
  assert.match(guardSource, /if \(!getSessionToken\(\)\) \{\s*clearLogoutTimer\(\);\s*return;/);
});
