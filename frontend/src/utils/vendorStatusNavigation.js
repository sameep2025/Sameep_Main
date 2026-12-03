import { useEffect, useMemo, useRef, useState } from "react";

export function buildVendorStatusSelectionPath(linkedBusiness = {}) {
  const vendorId = String(linkedBusiness.vendorId || "").trim();
  const categoryId = String(linkedBusiness.categoryId || "").trim();
  const status = String(linkedBusiness.businessStatus || "").trim();
  if (!vendorId || !categoryId || !status) return "";
  const root = linkedBusiness.source === "legacy" ? "/vendors/status" : "/dummy-vendors/status";
  return `${root}/${encodeURIComponent(categoryId)}/${encodeURIComponent(status)}?vendorId=${encodeURIComponent(vendorId)}`;
}

export function targetVendorIdFromSearch(search = "") {
  return String(new URLSearchParams(search).get("vendorId") || "").trim();
}

export function useVendorStatusTarget({
  search,
  vendors,
  loading,
  setSelectedVendorId,
  setSelectedVendor,
}) {
  const targetVendorId = useMemo(() => targetVendorIdFromSearch(search), [search]);
  const rowRefs = useRef(new Map());
  const appliedTarget = useRef("");
  const [targetMessage, setTargetMessage] = useState("");

  useEffect(() => {
    if (!targetVendorId || loading) return;
    const target = (Array.isArray(vendors) ? vendors : [])
      .find((vendor) => String(vendor?._id || "") === targetVendorId);
    if (!target) {
      appliedTarget.current = "";
      setTargetMessage("The linked vendor is unavailable in this category and status.");
      return;
    }
    setTargetMessage("");
    setSelectedVendorId(target._id);
    if (setSelectedVendor) setSelectedVendor(target);
    if (appliedTarget.current === targetVendorId) return;
    appliedTarget.current = targetVendorId;
    const row = rowRefs.current.get(targetVendorId);
    if (row?.scrollIntoView) row.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [loading, setSelectedVendor, setSelectedVendorId, targetVendorId, vendors]);

  return {
    targetVendorId,
    targetMessage,
    registerVendorRow(vendorId, node) {
      const key = String(vendorId || "");
      if (!key) return;
      if (node) rowRefs.current.set(key, node);
      else rowRefs.current.delete(key);
    },
  };
}
