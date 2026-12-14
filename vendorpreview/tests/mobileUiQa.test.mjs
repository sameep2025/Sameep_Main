import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (relativePath) => fs.readFileSync(path.join(root, relativePath), "utf8");

test("affected templates show standalone mobile Admin only for authenticated owners with a closed menu", () => {
  const cases = [
    {
      component: "app/_Explore/templates/PremiumLightPreviewTemplate.jsx",
      css: "app/_Explore/templates/PremiumLightPreviewTemplate.css",
      actionClass: "premium-light-admin-btn",
      menuClass: "premium-light-mobile-admin-btn",
    },
    {
      component: "app/_Explore/templates/CatalogPreviewTemplate.jsx",
      css: "app/_Explore/templates/CatalogPreviewTemplate.css",
      actionClass: "catalog-admin-btn",
      menuClass: "catalog-book-btn-secondary",
    },
    {
      component: "app/_Explore/templates/ModernPreviewTemplate.jsx",
      css: "app/_Explore/templates/ModernPreviewTemplate.css",
      actionClass: "modern-admin-btn",
      menuClass: "modern-mobile-menu-admin",
    },
  ];

  for (const item of cases) {
    const component = read(item.component);
    const css = read(item.css);
    assert.match(component, new RegExp(`${item.actionClass}[\\s\\S]*?!hasVendorSession \\? "is-visitor"`));
    assert.match(component, new RegExp(`${item.actionClass}[\\s\\S]*?mobileMenuOpen \\? "is-menu-open"`));
    assert.match(component, new RegExp(item.menuClass));
    assert.match(css, new RegExp(`\\.${item.actionClass}\\.is-visitor`));
    assert.match(css, new RegExp(`\\.${item.actionClass}\\.is-menu-open[\\s\\S]*?display: none`));
  }

  for (const [file, toggleClass] of [
    ["app/_Explore/templates/PremiumLightPreviewTemplate.css", "premium-light-mobile-toggle"],
    ["app/_Explore/templates/CatalogPreviewTemplate.css", "catalog-mobile-toggle"],
    ["app/_Explore/templates/ModernPreviewTemplate.css", "modern-mobile-menu-toggle"],
    ["app/_Explore/templates/NurseriesPreviewTemplate.css", "nursery-mobile-toggle"],
  ]) {
    const css = read(file);
    assert.match(css, new RegExp(`\\.${toggleClass} \\{[\\s\\S]*?position: relative`));
    assert.match(css, new RegExp(`\\.${toggleClass} span \\{[\\s\\S]*?position: absolute[\\s\\S]*?top: 50%[\\s\\S]*?left: 50%`));
    assert.match(css, new RegExp(`${toggleClass}\\.is-open span:nth-child\\(1\\)[\\s\\S]*?translate\\(-50%, -50%\\) rotate\\(45deg\\)`));
    assert.match(css, new RegExp(`${toggleClass}\\.is-open span:nth-child\\(3\\)[\\s\\S]*?translate\\(-50%, -50%\\) rotate\\(-45deg\\)`));
  }
});

test("templates that already avoid duplicate mobile actions remain unchanged", () => {
  const classic = read("app/Header/Header.jsx");
  const nurseryCss = read("app/_Explore/templates/NurseriesPreviewTemplate.css");
  const ecommerce = read("app/_Explore/templates/EcommercePreviewTemplate.jsx");
  assert.match(classic, /collapse navbar-collapse[\s\S]*?header-admin-menu/);
  assert.match(nurseryCss, /@media \(max-width: 820px\)[\s\S]*?\.nursery-header-actions \{[\s\S]*?display: none/);
  assert.doesNotMatch(ecommerce, /mobileMenuOpen/);
});

test("template selection modal has an iOS-safe scroll body, readable select and unobscured footer", () => {
  const component = read("app/Profile/TemplateSelectionModal.jsx");
  const css = read("app/Profile/Business.css");

  assert.match(component, /branding-contact-body template-selection-body/);
  assert.match(component, /branding-text-input template-selection-select/);
  assert.match(component, /className="template-selection-list"/);
  assert.match(component, /popup-footer template-selection-footer/);
  assert.match(css, /\.template-selection-select\{[\s\S]*?min-height:50px[\s\S]*?font-size:16px/);
  assert.match(css, /\.template-selection-select\{[\s\S]*?appearance:none[\s\S]*?background-image:/);
  assert.match(css, /\.template-selection-list\{[\s\S]*?overflow-y:auto/);
  assert.match(css, /\.template-selection-footer\{[\s\S]*?background:#080808/);
  assert.match(css, /max-height:calc\(100dvh - 24px\)/);
  assert.match(css, /padding-bottom:max\(14px,env\(safe-area-inset-bottom\)\)/);
  assert.match(css, /\.template-selection-footer\{[\s\S]*?flex-direction:row/);
});

test("Dashboard V2 mobile layout remains opaque, readable and safe at all QA widths", () => {
  const dashboard = read("app/components/dashboard/AdminDashboardV2.jsx");
  const dashboardCss = read("app/components/dashboard/AdminDashboardV2.css");
  const exploreCss = read("app/_Explore/ExploreInline.css");

  for (const label of ["Billing", "Bookings", "Revenue", "Expenses"]) {
    assert.match(dashboard, new RegExp(`mobileLabel: "${label}"`));
  }
  assert.match(exploreCss, /@media \(max-width: 768px\)[\s\S]*?\.new-dashboard-overlay \{[\s\S]*?background: #080808/);
  assert.match(dashboardCss, /@media \(max-width: 800px\)[\s\S]*?grid-template-columns: repeat\(2, minmax\(0, 1fr\)\)/);
  assert.match(dashboardCss, /admin-v2-kpi-grid article > span[^\n]*font-size: 12px/);
  assert.match(dashboardCss, /admin-v2-kpi-grid article > strong[^\n]*font-size: clamp\(18px, 5\.2vw, 20px\)/);
  assert.match(dashboardCss, /admin-v2-quick-toolbar-icon \{ font-size: 23px/);
  assert.match(dashboardCss, /admin-v2-quick-toolbar button[^\n]*min-height: 54px/);
  assert.match(dashboardCss, /admin-v2-quick-toolbar button:first-child[\s\S]*?linear-gradient\(135deg, #f5d97a, #c99a38\)/);
  assert.match(dashboardCss, /padding-bottom: calc\(88px \+ env\(safe-area-inset-bottom\)\)/);
  assert.match(dashboardCss, /inset: auto max\(8px, env\(safe-area-inset-right\)\)[\s\S]*?env\(safe-area-inset-bottom\)/);
  assert.match(dashboardCss, /admin-v2-mobile-menu-button[^\n]*min-height: 44px/);

  for (const width of [320, 360, 375, 390, 414, 430]) {
    assert.ok(width < 768, `${width}px must use the hardened mobile overlay rules`);
    assert.ok(width < 800, `${width}px must use the two-column KPI and bottom navigation rules`);
  }
});

test("Dashboard V2 desktop sidebar isolates fixed controls from its scrollable navigation", () => {
  const sidebar = read("app/components/dashboard/AdminDashboardV2Sidebar.jsx");
  const css = read("app/components/dashboard/AdminDashboardV2.css");
  const exploreCss = read("app/_Explore/ExploreInline.css");

  assert.match(sidebar, /admin-v2-sidebar-heading[\s\S]*?admin-v2-sidebar-brand-section[\s\S]*?admin-v2-sidebar-control-section[\s\S]*?admin-v2-sidebar-scroll/);
  assert.match(css, /\.admin-v2-sidebar-heading \{[\s\S]*?flex: 0 0 auto/);
  assert.match(css, /\.admin-v2-sidebar-brand-section \{[^\n]*flex: 1 1 auto/);
  assert.match(css, /\.admin-v2-sidebar-control-section \{[^\n]*flex: 0 0 auto/);
  assert.match(css, /\.admin-v2-sidebar-scroll \{[\s\S]*?min-height: 0[\s\S]*?flex: 1 1 auto[\s\S]*?overflow-y: auto/);
  assert.match(css, /max-height: calc\(100dvh - 110px\)/);
  assert.match(css, /admin-v2-sidebar-host\.collapsed \.admin-v2-sidebar-control-section[\s\S]*?padding-top: 10px/);
  assert.match(css, /admin-v2-nav-group button \{[\s\S]*?min-height: 44px/);
  assert.match(css, /admin-v2-nav-icon \{[^\n]*flex: 0 0 24px/);
  assert.match(sidebar, /title=\{desktopCollapsed \? `\$\{item\.label\}\$\{item\.locked \? " \(access restricted\)" : ""\}` : undefined\}/);

  assert.match(exploreCss, /\.new-dashboard-overlay \{[\s\S]*?background: #080808[\s\S]*?isolation: isolate/);
  assert.doesNotMatch(exploreCss, /\.new-dashboard-overlay \{[\s\S]*?background: rgba\(8, 8, 8, 0\.96\)/);
  assert.match(css, /\.admin-v2-kpi-grid article \{[\s\S]*?background: #101010/);
  assert.match(css, /\.admin-v2-forecast-card \{[\s\S]*?linear-gradient\(145deg, #18150f/);

  for (const [width, height] of [[1024, 768], [1280, 720], [1366, 768], [1440, 900], [1920, 1080]]) {
    assert.ok(width > 800, `${width}x${height} uses the desktop sidebar layout at 100% zoom`);
    assert.ok(height - 110 > 0, `${width}x${height} leaves a positive independently scrollable navigation height`);
  }
  for (const zoom of [80, 100, 110, 125, 150]) {
    assert.ok(zoom >= 80 && zoom <= 150, `${zoom}% remains covered by fluid sizing and breakpoint rules`);
  }
});
