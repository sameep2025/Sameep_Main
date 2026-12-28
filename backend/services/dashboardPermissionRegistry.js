const DASHBOARD_PERMISSION_GROUPS = [
  {
    id: "daily-operations",
    label: "Daily Operations",
    permissions: [
      { id: "dashboard", label: "Dashboard Overview" },
      { id: "quick-billing", label: "Quick Billing" },
      { id: "appointments", label: "Appointments" },
      { id: "enquiries", label: "Enquiries" },
      { id: "staff-attendance", label: "Staff Attendance" },
    ],
  },
  {
    id: "business-management",
    label: "Business Management",
    permissions: [
      { id: "profile", label: "Profile" },
      { id: "menu-pricing", label: "Menu & Pricing" },
      { id: "memberships", label: "Memberships" },
      { id: "inventory", label: "Inventory" },
      { id: "staff", label: "My Staff / Staff Incentives" },
      { id: "loyalty", label: "Loyalty" },
    ],
  },
  {
    id: "finance-reports",
    label: "Finance & Reports",
    permissions: [
      { id: "revenues", label: "Revenues" },
      { id: "profit-loss", label: "Profit & Loss" },
      { id: "expenses", label: "Expenses" },
      { id: "gst-reports", label: "GST Reports" },
      { id: "customer-analytics", label: "Customer Analytics" },
      { id: "website-analytics", label: "Website Analytics" },
    ],
  },
  {
    id: "marketing-settings",
    label: "Marketing & Settings",
    permissions: [
      { id: "whatsapp-business", label: "WhatsApp Business" },
      { id: "whatsapp-marketing", label: "WhatsApp Marketing" },
      { id: "campaigns", label: "Campaigns" },
      { id: "subscription", label: "Subscription" },
    ],
  },
];

const DASHBOARD_PERMISSION_IDS = new Set(
  DASHBOARD_PERMISSION_GROUPS.flatMap((group) => group.permissions.map((permission) => permission.id))
);

function normalizePermissionIds(values) {
  if (!Array.isArray(values)) return [];
  return Array.from(new Set(values.map((value) => String(value || "").trim()).filter(Boolean)));
}

function validatePermissionIds(values) {
  const normalized = normalizePermissionIds(values);
  const invalid = normalized.filter((permissionId) => !DASHBOARD_PERMISSION_IDS.has(permissionId));
  return { permissions: normalized, invalid };
}

function publicPermissionRegistry() {
  return DASHBOARD_PERMISSION_GROUPS.map((group) => ({
    id: group.id,
    label: group.label,
    permissions: group.permissions.map((permission) => ({ ...permission })),
  }));
}

function requestPath(req) {
  return String(req.originalUrl || `${req.baseUrl || ""}${req.path || ""}`).split("?")[0];
}

function pathStarts(path, prefix) {
  return path === prefix || path.startsWith(`${prefix}/`);
}

function permissionCandidatesForRequest(req) {
  const path = requestPath(req);
  const method = String(req.method || "GET").toUpperCase();

  if (pathStarts(path, "/api/vendor/dashboard")) {
    if (path.endsWith("/summary") || path.endsWith("/daily-trend")) {
      return ["dashboard", "revenues"];
    }
    if (path.endsWith("/profit-loss")) return ["profit-loss"];
    if (path.includes("/customer-analytics") || path.endsWith("/customers")) {
      return ["customer-analytics"];
    }
    if (path.includes("/customer")) return ["quick-billing", "appointments", "customer-analytics"];
    return ["revenues"];
  }

  if (pathStarts(path, "/api/enquiries/appointments")) return ["appointments", "dashboard"];
  if (pathStarts(path, "/api/enquiries")) return ["enquiries"];

  if (pathStarts(path, "/api/vendor/attendance")) return ["staff-attendance"];

  if (pathStarts(path, "/api/billing")) {
    if (path.endsWith("/payments") || path.endsWith("/settlement") || path.endsWith("/outstanding")) {
      return ["quick-billing"];
    }
    if (["POST", "PUT", "PATCH"].includes(method) && [
      "/create",
      "/update",
      "/membership-preview",
      "/request-otp",
      "/verify-otp",
      "/complete",
    ].some((suffix) => path.endsWith(suffix))) return ["quick-billing"];
    if (path.includes("/walk-in/recent")) return ["customer-analytics"];
    return ["quick-billing", "revenues", "customer-analytics"];
  }

  if (path === "/api/vendor-resources" && method === "GET") {
    return ["staff", "quick-billing", "appointments"];
  }
  if (pathStarts(path, "/api/vendor-resources")) return ["staff"];

  if (pathStarts(path, "/api/vendor/inventory")) {
    if (path.endsWith("/retail-catalog") || path.endsWith("/consumption-preview")) {
      return ["quick-billing", "inventory"];
    }
    return ["inventory"];
  }
  if (pathStarts(path, "/api/vendor/expenses")) return ["expenses"];
  if (pathStarts(path, "/api/vendor/membership-plans") ||
      pathStarts(path, "/api/vendor/customer-memberships")) return ["memberships"];
  if (pathStarts(path, "/api/vendor/prepaid-wallets")) return ["quick-billing", "memberships"];
  if (pathStarts(path, "/api/loyalty") ||
      pathStarts(path, "/api/vendor-billing-preferences")) return ["loyalty", "quick-billing"];

  if (pathStarts(path, "/api/vendor/gst-reports")) return ["gst-reports"];
  if (pathStarts(path, "/api/vendor/gst-preview")) return ["quick-billing", "gst-reports"];
  if (pathStarts(path, "/api/vendor/gst-settings")) {
    return method === "GET" ? ["quick-billing", "gst-reports"] : ["gst-reports"];
  }
  if (pathStarts(path, "/api/vendor/gst-item-overrides")) return ["gst-reports"];

  if (pathStarts(path, "/api/site-analytics/vendor")) return ["website-analytics"];
  if (pathStarts(path, "/api/vendor/whatsapp-business")) return ["whatsapp-business"];
  if (pathStarts(path, "/api/vendor/whatsapp-marketing")) return ["whatsapp-marketing"];
  if (pathStarts(path, "/api/vendor/campaigns")) return ["campaigns"];
  if (pathStarts(path, "/api/vendor/subscription")) return ["subscription"];

  if (pathStarts(path, "/api/vendor-menu") ||
      pathStarts(path, "/api/vendorPricing") ||
      pathStarts(path, "/api/vendor-price-nodes") ||
      pathStarts(path, "/api/vendor-custom-packages") ||
      pathStarts(path, "/api/vendor-combo-pricing") ||
      pathStarts(path, "/api/dummy-combos")) return ["menu-pricing"];

  if (pathStarts(path, "/api/upload")) return ["profile", "menu-pricing"];

  if (pathStarts(path, "/api/vendor-gallery") ||
      pathStarts(path, "/api/uploads") ||
      pathStarts(path, "/api/setup-progress")) return ["profile"];

  if (pathStarts(path, "/api/vendor-flow") ||
      pathStarts(path, "/api/categories") ||
      pathStarts(path, "/api/dummy-categories")) return ["menu-pricing", "profile"];

  if (pathStarts(path, "/api/dummy-vendors") || pathStarts(path, "/api/vendors")) {
    return ["profile"];
  }

  return [];
}

function resolveStaffPermission(req, enabledPermissions) {
  const enabled = new Set(normalizePermissionIds(enabledPermissions));
  const candidates = permissionCandidatesForRequest(req);
  return {
    candidates,
    permissionId: candidates.find((permissionId) => enabled.has(permissionId)) || "",
  };
}

module.exports = {
  DASHBOARD_PERMISSION_GROUPS,
  DASHBOARD_PERMISSION_IDS,
  normalizePermissionIds,
  validatePermissionIds,
  publicPermissionRegistry,
  permissionCandidatesForRequest,
  resolveStaffPermission,
};
