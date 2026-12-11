export function getVendorToken(vendorId) {
  if (typeof window === "undefined") return "";
  return (vendorId ? localStorage.getItem(`vendorToken:${vendorId}`) : "") ||
    localStorage.getItem("authToken") || "";
}

export function getVendorAuthHeaders(vendorId) {
  const token = getVendorToken(vendorId);
  return token ? { Authorization: `Bearer ${token}` } : {};
}

export function getVendorAuthMethodFromToken(token) {
  try {
    const payload = String(token || "").split(".")[1];
    if (!payload) return "";
    const normalized = payload.replace(/-/g, "+").replace(/_/g, "/");
    const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "=");
    const decoded = JSON.parse(atob(padded));
    return String(decoded?.authMethod || "").trim().toUpperCase();
  } catch {
    return "";
  }
}

export function getVendorAuthMethod(vendorId) {
  return getVendorAuthMethodFromToken(getVendorToken(vendorId));
}
