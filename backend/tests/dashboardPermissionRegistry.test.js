const assert = require("node:assert/strict");
const test = require("node:test");

const {
  DASHBOARD_PERMISSION_GROUPS,
  permissionCandidatesForRequest,
  resolveStaffPermission,
  validatePermissionIds,
} = require("../services/dashboardPermissionRegistry");

const EXPECTED_PERMISSION_IDS = [
  "dashboard",
  "quick-billing",
  "appointments",
  "enquiries",
  "staff-attendance",
  "profile",
  "menu-pricing",
  "memberships",
  "inventory",
  "staff",
  "loyalty",
  "revenues",
  "profit-loss",
  "expenses",
  "gst-reports",
  "customer-analytics",
  "website-analytics",
  "whatsapp-business",
  "whatsapp-marketing",
  "campaigns",
  "subscription",
];

function requestFor(path, method = "GET") {
  return { originalUrl: path, method };
}

test("central permission registry exposes every configurable screen once", () => {
  const actual = DASHBOARD_PERMISSION_GROUPS.flatMap((group) => group.permissions.map((item) => item.id));
  assert.deepEqual(actual, EXPECTED_PERMISSION_IDS);
  assert.equal(new Set(actual).size, actual.length);
});

test("unknown permissions are rejected and newly registered permissions remain opt-in", () => {
  assert.deepEqual(validatePermissionIds(undefined), { permissions: [], invalid: [] });
  assert.deepEqual(validatePermissionIds(["dashboard", "dashboard", "unknown"]), {
    permissions: ["dashboard", "unknown"],
    invalid: ["unknown"],
  });
});

test("protected operation mapping grants supporting APIs only when a candidate is enabled", () => {
  const cases = [
    ["/api/vendor/dashboard/summary?vendorId=v1", "dashboard"],
    ["/api/vendor/dashboard/profit-loss?vendorId=v1", "profit-loss"],
    ["/api/enquiries/appointments/today?vendorId=v1", "appointments"],
    ["/api/vendor/attendance/v1/daily?date=2026-12-25", "staff-attendance"],
    ["/api/vendor/inventory/v1/products", "inventory"],
    ["/api/upload?vendorId=v1", "profile"],
    ["/api/vendor/whatsapp-marketing/v1/campaigns", "whatsapp-marketing"],
    ["/api/vendor/campaigns", "campaigns"],
  ];
  for (const [path, permissionId] of cases) {
    const result = resolveStaffPermission(requestFor(path), [permissionId]);
    assert.equal(result.permissionId, permissionId, path);
  }
});

test("unmapped protected operations fail closed for staff", () => {
  const req = requestFor("/api/future-protected-operation/v1");
  assert.deepEqual(permissionCandidatesForRequest(req), []);
  assert.deepEqual(resolveStaffPermission(req, EXPECTED_PERMISSION_IDS), {
    candidates: [],
    permissionId: "",
  });
});

test("owner-sensitive payment configuration is not unlocked by Profile access", () => {
  const result = resolveStaffPermission(requestFor("/api/vendor-payment-config/v1", "PUT"), ["profile"]);
  assert.deepEqual(result, { candidates: [], permissionId: "" });
});

test("Quick Billing grants only its required inventory and GST support operations", () => {
  const allowed = [
    requestFor("/api/vendor/inventory/v1/retail-catalog"),
    requestFor("/api/vendor/inventory/v1/consumption-preview", "POST"),
    requestFor("/api/vendor/gst-settings/v1", "GET"),
  ];
  for (const req of allowed) {
    assert.equal(resolveStaffPermission(req, ["quick-billing"]).permissionId, "quick-billing");
  }

  const denied = [
    requestFor("/api/vendor/inventory/v1/products", "POST"),
    requestFor("/api/vendor/gst-settings/v1", "PATCH"),
    requestFor("/api/vendor/gst-item-overrides/v1", "PUT"),
  ];
  for (const req of denied) {
    assert.equal(resolveStaffPermission(req, ["quick-billing"]).permissionId, "");
  }
});

test("outstanding collection APIs require Quick Billing rather than Revenue access", () => {
  const operations = [
    requestFor("/api/billing/outstanding?vendorId=v1"),
    requestFor("/api/billing/690000000000000000000001/settlement"),
    requestFor("/api/billing/690000000000000000000001/payments", "POST"),
  ];
  for (const req of operations) {
    assert.equal(resolveStaffPermission(req, ["quick-billing"]).permissionId, "quick-billing");
    assert.equal(resolveStaffPermission(req, ["revenues"]).permissionId, "");
  }
});

test("Revenue access can read dashboard collection summaries without granting collection APIs", () => {
  for (const path of [
    "/api/vendor/dashboard/summary?vendorId=v1",
    "/api/vendor/dashboard/daily-trend?vendorId=v1&month=2026-12",
  ]) {
    assert.equal(resolveStaffPermission(requestFor(path), ["revenues"]).permissionId, "revenues");
  }
  assert.equal(
    resolveStaffPermission(requestFor("/api/billing/outstanding?vendorId=v1"), ["revenues"]).permissionId,
    ""
  );
});
