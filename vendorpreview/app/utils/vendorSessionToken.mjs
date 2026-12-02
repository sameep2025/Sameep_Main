export function selectActiveSessionToken(storage) {
  const vendorId = String(storage?.getItem("vendorSessionVendorId") || "").trim();
  if (vendorId) {
    return String(storage?.getItem(`vendorToken:${vendorId}`) || "").trim();
  }

  return String(storage?.getItem("authToken") || "").trim();
}
