export function normalizeDashboardPermissions(values) {
  if (!Array.isArray(values)) return [];
  return [...new Set(values.map((value) => String(value || "").trim()).filter(Boolean))];
}

export function hasDashboardPermission(permissions, permissionId) {
  return normalizeDashboardPermissions(permissions).includes(String(permissionId || ""));
}

export function applyDashboardPermissions(groups, permissions, isStaffSession) {
  if (!isStaffSession) return groups;
  const enabled = new Set(normalizeDashboardPermissions(permissions));
  return groups.map((group) => ({
    ...group,
    items: group.items.map((item) => ({
      ...item,
      locked: !enabled.has(item.permissionId || item.id),
    })),
  }));
}

export function firstAvailableDashboardItem(groups) {
  return groups.flatMap((group) => group.items).find((item) => !item.locked) || null;
}
