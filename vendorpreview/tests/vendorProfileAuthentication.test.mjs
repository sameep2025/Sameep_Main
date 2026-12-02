import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { persistAdminVendorSession } from "../app/utils/adminVendorSession.mjs";
import { selectActiveSessionToken } from "../app/utils/vendorSessionToken.mjs";

const root = path.resolve(import.meta.dirname, "..");
const source = (relativePath) => fs.readFileSync(path.join(root, relativePath), "utf8");

function createStorage(initial = {}) {
  const values = new Map(Object.entries(initial));
  return {
    getItem(key) {
      return values.has(key) ? values.get(key) : null;
    },
    setItem(key, value) {
      values.set(key, String(value));
    },
  };
}

test("active vendor session token takes precedence over a stale customer token", () => {
  const storage = createStorage({
    authToken: "stale-customer-token",
    vendorSessionVendorId: "vendor-a",
    "vendorToken:vendor-a": "active-vendor-token",
  });

  assert.equal(selectActiveSessionToken(storage), "active-vendor-token");
});

test("vendor mode fails closed when its scoped token is missing", () => {
  const storage = createStorage({
    authToken: "unrelated-customer-token",
    vendorSessionVendorId: "vendor-a",
  });

  assert.equal(selectActiveSessionToken(storage), "");
});

test("customer authentication remains available outside vendor mode", () => {
  const storage = createStorage({ authToken: "customer-token" });
  assert.equal(selectActiveSessionToken(storage), "customer-token");
});

test("admin handoff remains the active selected-vendor session", () => {
  const storage = createStorage({ deviceId: "device-1", authToken: "stale-token" });
  persistAdminVendorSession({
    storage,
    expectedVendorId: "vendor-a",
    response: { vendorId: "vendor-a", token: "admin-vendor-token" },
  });

  assert.equal(selectActiveSessionToken(storage), "admin-vendor-token");
});

test("vendor-owned Profile mutations use the shared vendor authentication helper", () => {
  const files = [
    "app/Profile/HeroTextModal.jsx",
    "app/Profile/BrandingContactModal.jsx",
    "app/Profile/WhyUsModal.jsx",
    "app/Profile/AboutFounderModal.jsx",
    "app/Profile/ShowcaseSectionModal.jsx",
    "app/Profile/TemplateSelectionModal.jsx",
    "app/Profile/HomeLocationModal.jsx",
  ];

  for (const file of files) {
    const content = source(file);
    assert.match(content, /getVendorAuthHeaders\(vendorId\)/, file);
    assert.doesNotMatch(content, /localStorage\.getItem\(["'](?:authToken|token)["']\)/, file);
  }
});

test("logo upload and vendor persistence both use vendor-scoped authentication", () => {
  const content = source("app/Profile/BrandingContactModal.jsx");
  assert.match(content, /api\/upload\?vendorId=/);
  assert.match(content, /method: "POST",[\s\S]*headers: getVendorAuthHeaders\(vendorId\)/);
  assert.match(content, /api\/dummy-vendors\/\$\{vendorId\}[\s\S]*method: "PUT"[\s\S]*getVendorAuthHeaders\(vendorId\)/);
});

test("normal passcode and OTP vendor login supersede a stale legacy token", () => {
  const content = source("app/_Explore/Explore.jsx");
  const start = content.indexOf("const completeVendorLogin");
  const end = content.indexOf("const handleVendorLogin", start);
  const loginCompletion = content.slice(start, end);

  assert.match(loginCompletion, /localStorage\.setItem\(`vendorToken:\$\{vendorId\}`, data\.token\)/);
  assert.match(loginCompletion, /localStorage\.setItem\("authToken", data\.token\)/);
  assert.match(content, /await completeVendorLogin\(data, deviceId\)/);
});

test("session guard validates the selected token and retains fail-closed logout behavior", () => {
  const content = source("app/Login/useSessionGuard.jsx");
  assert.match(content, /selectActiveSessionToken\(localStorage\)/);
  assert.match(content, /res\.status === 401 \|\| res\.status === 403/);
  assert.match(content, /data\?\.status !== "active"/);
  assert.match(content, /clearSessionStorage\(\)/);
});
