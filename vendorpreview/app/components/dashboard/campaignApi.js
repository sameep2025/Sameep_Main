import { API_BASE_URL } from "../../../config";
import { getVendorAuthHeaders } from "../../utils/vendorAuth";

export class CampaignRequestError extends Error {
  constructor(message, { status = 0, code = "campaign_request_failed", details } = {}) {
    super(message);
    this.name = "CampaignRequestError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function campaignQuery(values = {}) {
  const query = new URLSearchParams();
  Object.entries(values).forEach(([key, value]) => {
    if (value !== undefined && value !== null && value !== "") query.set(key, String(value));
  });
  const serialized = query.toString();
  return serialized ? `?${serialized}` : "";
}

function campaignHeaders(vendorId, body) {
  return {
    ...getVendorAuthHeaders(vendorId),
    "x-vendor-id": vendorId,
    ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
  };
}

export async function campaignRequest(vendorId, path = "", { method = "GET", body, signal } = {}) {
  const response = await fetch(`${API_BASE_URL}/api/vendor/campaigns${path}`, {
    method,
    signal,
    cache: "no-store",
    headers: campaignHeaders(vendorId, body),
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new CampaignRequestError(payload?.message || "Campaign request failed", {
      status: response.status,
      code: payload?.code,
      details: payload?.details,
    });
  }
  return payload;
}

async function download(vendorId, path, fallbackName) {
  const response = await fetch(`${API_BASE_URL}${path}`, {
    cache: "no-store",
    headers: campaignHeaders(vendorId),
  });
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    throw new CampaignRequestError(payload?.message || "Campaign download failed", {
      status: response.status,
      code: payload?.code,
    });
  }
  const disposition = response.headers.get("Content-Disposition") || "";
  const fileName = disposition.match(/filename="?([^";]+)"?/i)?.[1] || fallbackName;
  const url = URL.createObjectURL(await response.blob());
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = fileName;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

export function downloadCampaignQr(vendorId, campaign) {
  const path = String(campaign?.qrDownloadPath || "");
  if (!/^\/api\/vendor\/campaigns\/[a-f0-9]{24}\/qr\.png$/i.test(path)) {
    throw new CampaignRequestError("Campaign QR download is unavailable");
  }
  return download(vendorId, path, "campaign-qr.png");
}

export function downloadCampaignRegistrations(vendorId, campaignId, search = "") {
  const path = `/api/vendor/campaigns/${encodeURIComponent(campaignId)}/registrations.csv${campaignQuery({ search })}`;
  return download(vendorId, path, "campaign-registrations.csv");
}
