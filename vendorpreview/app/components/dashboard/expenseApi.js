import { API_BASE_URL } from "../../../config";
import { getVendorAuthHeaders } from "../../utils/vendorAuth";

export class ExpenseRequestError extends Error {
  constructor(message, { status = 0, code = "expense_request_failed" } = {}) {
    super(message);
    this.name = "ExpenseRequestError";
    this.status = status;
    this.code = code;
  }
}

export function expenseQuery(params = {}) {
  const query = new URLSearchParams();
  Object.entries(params).forEach(([key, value]) => {
    if (value !== undefined && value !== null && value !== "") query.set(key, String(value));
  });
  const value = query.toString();
  return value ? `?${value}` : "";
}

export async function expenseRequest(vendorId, path = "", { method = "GET", body, signal } = {}) {
  const response = await fetch(
    `${API_BASE_URL}/api/vendor/expenses/${encodeURIComponent(vendorId)}${path}`,
    {
      method,
      signal,
      headers: {
        ...getVendorAuthHeaders(vendorId),
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    }
  );
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new ExpenseRequestError(payload?.message || "Expense request failed", {
      status: response.status,
      code: payload?.code,
    });
  }
  return payload;
}

export async function downloadExpenseCsv(vendorId, filters = {}) {
  const response = await fetch(
    `${API_BASE_URL}/api/vendor/expenses/${encodeURIComponent(vendorId)}/csv${expenseQuery(filters)}`,
    { headers: getVendorAuthHeaders(vendorId) }
  );
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    throw new ExpenseRequestError(payload?.message || "Unable to export expenses", {
      status: response.status,
      code: payload?.code,
    });
  }
  const blob = await response.blob();
  const disposition = response.headers.get("Content-Disposition") || "";
  const fileName = disposition.match(/filename="([^"]+)"/)?.[1] || "expenses.csv";
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = fileName;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

