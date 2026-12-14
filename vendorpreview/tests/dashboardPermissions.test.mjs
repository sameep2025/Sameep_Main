import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  applyDashboardPermissions,
  firstAvailableDashboardItem,
  hasDashboardPermission,
  normalizeDashboardPermissions,
} from "../app/components/dashboard/dashboardPermissions.mjs";

const currentDirectory = path.dirname(fileURLToPath(import.meta.url));
const dashboardRoot = path.resolve(currentDirectory, "../app/components/dashboard");
const explorePath = path.resolve(currentDirectory, "../app/_Explore/Explore.jsx");

const groups = [{
  id: "daily",
  label: "Daily",
  items: [
    { id: "quick-billing", label: "Quick Billing", onSelect() {} },
    { id: "appointments", label: "Appointments", onSelect() {} },
  ],
}];

test("staff dashboard permissions are normalized and default to all screens locked", () => {
  assert.deepEqual(normalizeDashboardPermissions([" quick-billing ", "quick-billing", ""]), ["quick-billing"]);
  const restricted = applyDashboardPermissions(groups, undefined, true);
  assert.equal(restricted[0].items.every((item) => item.locked), true);
  assert.equal(firstAvailableDashboardItem(restricted), null);
});

test("enabled staff screens stay interactive and owner navigation remains unchanged", () => {
  const staff = applyDashboardPermissions(groups, ["appointments"], true);
  assert.equal(staff[0].items[0].locked, true);
  assert.equal(staff[0].items[1].locked, false);
  assert.equal(firstAvailableDashboardItem(staff).id, "appointments");
  assert.equal(hasDashboardPermission(["dashboard"], "dashboard"), true);
  assert.equal(applyDashboardPermissions(groups, [], false), groups);
});

test("dashboard components disable locked navigation and suppress restricted overview requests", () => {
  const dashboard = fs.readFileSync(path.join(dashboardRoot, "AdminDashboardV2.jsx"), "utf8");
  const sidebar = fs.readFileSync(path.join(dashboardRoot, "AdminDashboardV2Sidebar.jsx"), "utf8");
  const explore = fs.readFileSync(explorePath, "utf8");
  assert.match(dashboard, /!overviewAllowed \|\| !permissionsLoaded/);
  assert.match(dashboard, /noScreenAccess \? "No dashboard access assigned"/);
  assert.match(dashboard, /disabled=\{item\.locked\}/);
  assert.match(sidebar, /aria-disabled=\{item\.locked \? "true"/);
  assert.match(sidebar, /className=\{item\.locked \? "locked"/);
  assert.match(sidebar, /<LuLogOut/);
  assert.match(dashboard, /admin-v2-authorized-shortcuts/);
  assert.match(dashboard, /authorizedNavigationItems\.map/);
  assert.doesNotMatch(explore, /firstAvailableStaffDestination/);
  assert.doesNotMatch(explore, /firstAvailableDashboardItem/);
});

test("My Staff access editor is registry-driven and does not duplicate screen identifiers", () => {
  const source = fs.readFileSync(path.join(dashboardRoot, "MyStylist.jsx"), "utf8");
  assert.match(source, /access-permissions\/registry/);
  assert.match(source, /accessRegistry\.map/);
  assert.match(source, /Select All/);
  assert.match(source, /Deselect All/);
  assert.match(source, /Manage Access/);
  assert.doesNotMatch(source, /const\s+dashboardPermissionGroups/);
});
