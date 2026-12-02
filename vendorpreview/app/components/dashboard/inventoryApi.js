import { API_BASE_URL } from "../../../config";
import { getVendorAuthHeaders } from "../../utils/vendorAuth";

export class InventoryRequestError extends Error {
  constructor(message, { status = 0, code = "inventory_request_failed" } = {}) {
    super(message);
    this.name = "InventoryRequestError";
    this.status = status;
    this.code = code;
  }
}

export async function inventoryRequest(
  vendorId,
  path,
  { method = "GET", body, idempotencyKey, signal } = {}
) {
  const response = await fetch(
    `${API_BASE_URL}/api/vendor/inventory/${encodeURIComponent(vendorId)}${path}`,
    {
      method,
      signal,
      headers: {
        ...getVendorAuthHeaders(vendorId),
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    }
  );
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new InventoryRequestError(payload?.message || "Inventory request failed", {
      status: response.status,
      code: payload?.code,
    });
  }
  return payload;
}

export function inventoryQuery(params = {}) {
  const query = new URLSearchParams();
  Object.entries(params).forEach(([key, value]) => {
    if (value !== undefined && value !== null && value !== "") query.set(key, String(value));
  });
  const value = query.toString();
  return value ? `?${value}` : "";
}

export async function getInventoryReport(vendorId, reportType, filters = {}, { signal } = {}) {
  const payload = await inventoryRequest(
    vendorId,
    `/reports/${encodeURIComponent(reportType)}${inventoryQuery(filters)}`,
    { signal }
  );
  return payload.data;
}

export async function downloadInventoryReportCsv(vendorId, reportType, filters = {}) {
  const response = await fetch(
    `${API_BASE_URL}/api/vendor/inventory/${encodeURIComponent(vendorId)}/reports/${encodeURIComponent(reportType)}/csv${inventoryQuery(filters)}`,
    { headers: getVendorAuthHeaders(vendorId) }
  );
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    throw new InventoryRequestError(payload?.message || "Unable to export inventory report", {
      status: response.status,
      code: payload?.code || "inventory_report_export_failed",
    });
  }
  const blob = await response.blob();
  const disposition = response.headers.get("Content-Disposition") || "";
  const fileName = disposition.match(/filename="([^"]+)"/)?.[1] || `inventory-${reportType}.csv`;
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = fileName;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

export async function getInventoryBillDetail(vendorId, billingSessionId, { signal } = {}) {
  const response = await fetch(
    `${API_BASE_URL}/api/billing/${encodeURIComponent(billingSessionId)}/vendor-detail?includeInventoryMovements=true`,
    { cache: "no-store", signal, headers: getVendorAuthHeaders(vendorId) }
  );
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || !payload?.success) {
    throw new InventoryRequestError(payload?.message || "Unable to load the originating bill", {
      status: response.status,
      code: payload?.code || "inventory_bill_unavailable",
    });
  }
  return payload.data;
}
