import { API_BASE_URL } from "../../../config";
import { getVendorAuthHeaders } from "../../utils/vendorAuth";

export class StaffAttendanceRequestError extends Error {
  constructor(message, { status = 0, code = "staff_attendance_request_failed", details } = {}) {
    super(message);
    this.name = "StaffAttendanceRequestError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export async function staffAttendanceRequest(
  vendorId,
  path,
  { method = "GET", body, signal } = {}
) {
  const response = await fetch(
    `${API_BASE_URL}/api/vendor/attendance/${encodeURIComponent(vendorId)}${path}`,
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
    throw new StaffAttendanceRequestError(payload?.message || "Staff attendance request failed", {
      status: response.status,
      code: payload?.code,
      details: payload?.details,
    });
  }
  return payload;
}

export async function downloadStaffAttendanceCsv(vendorId, month) {
  const response = await fetch(
    `${API_BASE_URL}/api/vendor/attendance/${encodeURIComponent(vendorId)}/monthly.csv?month=${encodeURIComponent(month)}`,
    { headers: getVendorAuthHeaders(vendorId) }
  );
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    throw new StaffAttendanceRequestError(payload?.message || "Attendance CSV download failed", {
      status: response.status,
      code: payload?.code,
      details: payload?.details,
    });
  }
  const disposition = response.headers.get("content-disposition") || "";
  const fileName = disposition.match(/filename="?([^";]+)"?/i)?.[1] || `staff-attendance-${month}.csv`;
  return { blob: await response.blob(), fileName };
}
