import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  buildYesterdayComparison,
  getDashboardVariantStorageKey,
  getBusinessInitials,
  getIstDateKey,
  getLastSevenDaysIstRange,
  getYesterdayIstDateKey,
  normalizeDashboardVariant,
} from "../app/components/dashboard/dashboardV2Utils.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (relativePath) => fs.readFileSync(path.join(root, relativePath), "utf8");

test("Classic is the safe default and dashboard preferences are vendor scoped", () => {
  assert.equal(normalizeDashboardVariant(undefined), "classic");
  assert.equal(normalizeDashboardVariant("invalid"), "classic");
  assert.equal(normalizeDashboardVariant("classic"), "classic");
  assert.equal(normalizeDashboardVariant("v2"), "v2");
  assert.equal(getDashboardVariantStorageKey("vendor-a"), "ynotDashboardVariant:vendor-a");
  assert.equal(getDashboardVariantStorageKey(" vendor-b "), "ynotDashboardVariant:vendor-b");
  assert.equal(getDashboardVariantStorageKey(""), "");
});

test("business branding creates compact, deterministic logo fallbacks", () => {
  assert.equal(getBusinessInitials("Hassan Urban Salon"), "HS");
  assert.equal(getBusinessInitials(" ReLook "), "RE");
  assert.equal(getBusinessInitials(""), "B");
});

test("seven-day dashboard ranges use exact Asia Kolkata boundaries", () => {
  const now = new Date("2026-12-04T04:30:00.000Z");
  assert.deepEqual(getLastSevenDaysIstRange(now), {
    from: "2026-11-27T18:30:00.000Z",
    to: "2026-12-04T18:30:00.000Z",
    endMode: "exclusive",
  });
  assert.equal(getIstDateKey(now), "2026-12-04");
  assert.equal(getYesterdayIstDateKey(now), "2026-12-03");
  assert.equal(getYesterdayIstDateKey(new Date("2026-12-31T18:30:00.000Z")), "2026-12-31");
});

test("yesterday comparisons handle increases, decreases and zero without division errors", () => {
  assert.deepEqual(buildYesterdayComparison(0, 0), {
    status: "both-zero", percentage: null, direction: "none",
  });
  assert.deepEqual(buildYesterdayComparison(500, 0), {
    status: "yesterday-zero", percentage: null, direction: "up",
  });
  assert.equal(buildYesterdayComparison(150, 100).percentage, 50);
  assert.equal(buildYesterdayComparison(50, 100).direction, "down");
  assert.equal(buildYesterdayComparison(undefined, 100).status, "unavailable");
});

test("V2 uses only approved authenticated APIs and net-collected fields", () => {
  const component = read("app/components/dashboard/AdminDashboardV2.jsx");
  assert.match(component, /\/api\/vendor\/dashboard\/summary/);
  assert.match(component, /\/api\/vendor\/dashboard\/daily-trend/);
  assert.match(component, /\/api\/enquiries\/appointments\/today/);
  assert.match(component, /getVendorAuthHeaders\(vendorId\)/);
  assert.match(component, /summary\?\.todayNetCollected/);
  assert.match(component, /summary\?\.monthNetCollected/);
  assert.match(component, /<RevenueTrendChart[\s\S]*?defaultType="line"/);
  assert.doesNotMatch(component, /top-services|service category/i);
  assert.match(component, /if \(!active \|\| !vendorId\) return undefined/);
});

test("Classic and V2 coexist under the existing dashboard view mode", () => {
  const explore = read("app/_Explore/Explore.jsx");
  const dashboard = read("app/components/dashboard/AdminDashboardV2.jsx");
  const sidebar = read("app/components/dashboard/AdminDashboardV2Sidebar.jsx");
  const switcher = read("app/components/dashboard/DashboardVersionSwitcher.jsx");
  const trend = read("app/components/dashboard/RevenueTrendChart.jsx");
  assert.match(explore, /viewMode === "new-dashboard"/);
  assert.match(explore, /import AdminDashboardV2 from "\.\.\/components\/dashboard\/AdminDashboardV2\.jsx"/);
  assert.match(explore, /import DashboardVersionSwitcher from "\.\.\/components\/dashboard\/DashboardVersionSwitcher\.jsx"/);
  assert.match(dashboard, /export default function AdminDashboardV2/);
  assert.match(dashboard, /import RevenueTrendChart from "\.\/RevenueTrendChart\.jsx"/);
  assert.match(dashboard, /import AdminDashboardV2Sidebar, \{ DashboardNavIcon \} from "\.\/AdminDashboardV2Sidebar\.jsx"/);
  assert.match(sidebar, /export default function AdminDashboardV2Sidebar/);
  assert.match(sidebar, /export function DashboardNavIcon/);
  assert.match(switcher, /export default function DashboardVersionSwitcher/);
  assert.match(trend, /export default function RevenueTrendChart/);
  assert.match(explore, /const \[dashboardPreference, setDashboardPreference\] = useState/);
  assert.match(explore, /dashboardPreference\.vendorId === String\(vendorId \|\| ""\)/);
  assert.match(explore, /<DashboardVersionSwitcher/);
  assert.match(explore, /dashboardVariant === "classic"/);
  assert.match(explore, /<AdminDashboardV2/);
  assert.match(explore, /active=\{dashboardVariant === "v2"\}/);
  assert.match(explore, /getDashboardVariantStorageKey\(vendorId\)/);
});

test("dashboard component resolution has one unambiguous JavaScript module", () => {
  const dashboardDirectory = path.join(root, "app/components/dashboard");
  const matchingModules = fs.readdirSync(dashboardDirectory).filter((fileName) => {
    const extension = path.extname(fileName).toLowerCase();
    const stem = path.basename(fileName, extension).toLowerCase();
    return stem === "admindashboardv2" && [".js", ".jsx", ".mjs"].includes(extension);
  });
  assert.deepEqual(matchingModules, ["AdminDashboardV2.jsx"]);
});

test("V2 navigation covers existing destinations and preserves conditional access", () => {
  const explore = read("app/_Explore/Explore.jsx");
  for (const destination of [
    "appointment-calendar",
    "enquiries-dashboard",
    "profile-dashboard",
    "membership-plans-dashboard",
    "inventory-dashboard",
    "stylists-dashboard",
    "loyalty",
    "revenue-dashboard",
    "expense-management-dashboard",
    "gst-reports-dashboard",
    "customer-analytics-dashboard",
    "website-analytics-dashboard",
    "whatsapp-business-dashboard",
    "whatsapp-marketing-dashboard",
    "subscription-dashboard",
  ]) {
    assert.match(explore, new RegExp(`setViewMode\\("${destination}"\\)`));
  }
  assert.match(explore, /id: "quick-billing"[\s\S]*?onSelect: enterVendorBilling/);
  assert.match(explore, /id: "menu-pricing"[\s\S]*?handleOpenServices\("packages"\)/);
  assert.match(explore, /id: "profit-loss"[\s\S]*?setActiveRevenueTab\("profit-loss"\)/);
  assert.match(explore, /\.\.\.\(hrEnabled[\s\S]*?id: "staff"/);
  assert.match(explore, /\.\.\.\(!isAdminImpersonationSession[\s\S]*?id: "quick-login-passcode"/);
});

test("mobile sidebar includes keyboard close, focus restoration and scroll locking", () => {
  const sidebar = read("app/components/dashboard/AdminDashboardV2Sidebar.jsx");
  const css = read("app/components/dashboard/AdminDashboardV2.css");
  assert.match(sidebar, /event\.key === "Escape"/);
  assert.match(sidebar, /document\.body\.style\.overflow = "hidden"/);
  assert.match(sidebar, /openButton\?\.focus\(\)/);
  assert.match(sidebar, /aria-controls="admin-v2-navigation"/);
  assert.match(sidebar, /aria-label="Admin dashboard navigation"/);
  assert.match(css, /@media \(max-width: 800px\)/);
  assert.match(css, /width: min\(84vw, 310px\)/);
  assert.match(css, /grid-template-columns: repeat\(2, minmax\(0, 1fr\)\)/);
});

test("V2 quick actions stay accessible without duplicating navigation behavior", () => {
  const dashboard = read("app/components/dashboard/AdminDashboardV2.jsx");
  const sidebar = read("app/components/dashboard/AdminDashboardV2Sidebar.jsx");
  const css = read("app/components/dashboard/AdminDashboardV2.css");

  for (const [id, desktopLabel, mobileLabel] of [
    ["quick-billing", "Quick Billing", "Billing"],
    ["appointments", "Appointments", "Bookings"],
    ["revenues", "Revenues", "Revenue"],
    ["expenses", "Expenses", "Expenses"],
  ]) {
    assert.match(dashboard, new RegExp(`id: "${id}"[\\s\\S]*?desktopLabel: "${desktopLabel}"[\\s\\S]*?mobileLabel: "${mobileLabel}"`));
  }
  assert.match(dashboard, /navigationItems\.find\(\(item\) => item\.id === action\.id\)/);
  assert.match(dashboard, /active && !drawerOpen/);
  assert.match(dashboard, /className="admin-v2-quick-toolbar"[\s\S]*?onClick=\{item\.onSelect\}/);
  assert.doesNotMatch(dashboard, /<h2>Quick Actions<\/h2>/);
  assert.match(dashboard, /onDrawerOpenChange=\{setDrawerOpen\}/);
  assert.match(sidebar, /onDrawerOpenChange\?\.\(open\)/);

  assert.match(css, /\.admin-v2-quick-toolbar \{[\s\S]*?position: sticky;[\s\S]*?top: 8px/);
  assert.match(css, /\.admin-v2-quick-toolbar button:focus-visible[\s\S]*?outline: 2px solid #f5d97a/);
  assert.match(css, /@media \(max-width: 800px\)[\s\S]*?\.admin-v2-quick-toolbar \{[\s\S]*?position: fixed/);
  assert.match(css, /env\(safe-area-inset-bottom\)/);
  assert.match(css, /z-index: 10020/);
  assert.match(css, /\.admin-v2-drawer-backdrop[\s\S]*?z-index: 10030/);
  assert.match(css, /\.admin-v2-main \{ padding-bottom: calc\(76px \+ env\(safe-area-inset-bottom\)\)/);
});

test("V2 sidebar uses existing vendor branding with resilient compact fallbacks", () => {
  const explore = read("app/_Explore/Explore.jsx");
  const dashboard = read("app/components/dashboard/AdminDashboardV2.jsx");
  const sidebar = read("app/components/dashboard/AdminDashboardV2Sidebar.jsx");
  const css = read("app/components/dashboard/AdminDashboardV2.css");

  assert.match(explore, /businessName=\{vendorInfo\?\.businessName \|\| vendorInfo\?\.vendor\?\.businessName \|\| vendorInfo\?\.name\}/);
  assert.match(explore, /logoUrl=\{vendorInfo\?\.logoUrl\}/);
  assert.match(dashboard, /<AdminDashboardV2Sidebar[\s\S]*?businessName=\{businessName\}[\s\S]*?logoUrl=\{logoUrl\}/);
  assert.match(sidebar, /Business Dashboard/);
  assert.match(sidebar, /getBusinessInitials\(displayBusinessName\)/);
  assert.match(sidebar, /onError=\{\(\) => setFailedLogoUrl\(normalizedLogoUrl\)\}/);
  assert.doesNotMatch(sidebar, /fetch\s*\(/);
  assert.match(css, /text-overflow: ellipsis/);
  assert.match(css, /\.admin-v2-sidebar-host\.collapsed \.admin-v2-business-copy \{ display: none; \}/);
  assert.match(css, /@media \(max-width: 800px\)[\s\S]*?\.admin-v2-sidebar-host\.collapsed \.admin-v2-business-copy \{ display: grid; \}/);
});
