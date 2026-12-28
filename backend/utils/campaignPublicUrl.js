const PUBLIC_ID_PATTERN = /^cmp_[a-f0-9]{24}$/;
const SUBDOMAIN_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

class CampaignPublicUrlError extends Error {
  constructor(message, code = "campaign_public_url_unavailable", statusCode = 503) {
    super(message);
    this.name = "CampaignPublicUrlError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

function configuredVendorPreviewRoot(env = process.env) {
  return String(
    env.VENDOR_PREVIEW_ROOT_URL ||
    env.NEXT_PUBLIC_VENDOR_PREVIEW_ROOT_URL ||
    env.REACT_APP_VENDOR_PREVIEW_ROOT_URL ||
    env.PUBLIC_VENDOR_SITE_ROOT_URL ||
    env.NEXT_PUBLIC_HARISH_PREVIEW_BASE_URL ||
    env.PREVIEW_BASE_URL ||
    env.REACT_APP_PREVIEW_BASE_URL ||
    env.NEXT_PUBLIC_PREVIEW_BASE_URL ||
    ""
  ).trim();
}

function normalizedRootUrl(env = process.env) {
  const configured = configuredVendorPreviewRoot(env);
  let root;
  try {
    root = new URL(configured);
  } catch {
    throw new CampaignPublicUrlError("Vendor website root URL is not configured");
  }
  const local = root.hostname === "localhost" || root.hostname === "127.0.0.1";
  if ((!local && root.protocol !== "https:") || (local && root.protocol !== "http:")) {
    throw new CampaignPublicUrlError("Vendor website root URL is invalid");
  }
  if (root.username || root.password || root.search || root.hash || !["", "/"].includes(root.pathname)) {
    throw new CampaignPublicUrlError("Vendor website root URL is invalid");
  }
  return root;
}

function normalizedSubdomain(value) {
  const subdomain = String(value || "").normalize("NFKC").trim().toLowerCase();
  if (!SUBDOMAIN_PATTERN.test(subdomain)) {
    throw new CampaignPublicUrlError("Business website is unavailable", "campaign_business_unavailable", 409);
  }
  return subdomain;
}

function normalizedPublicId(value) {
  const publicId = String(value || "").trim().toLowerCase();
  if (!PUBLIC_ID_PATTERN.test(publicId)) {
    throw new CampaignPublicUrlError("Campaign not found", "campaign_not_found", 404);
  }
  return publicId;
}

function buildCampaignPublicUrl({ subdomain, publicId, env = process.env }) {
  const root = normalizedRootUrl(env);
  const businessSubdomain = normalizedSubdomain(subdomain);
  const campaignPublicId = normalizedPublicId(publicId);
  root.hostname = `${businessSubdomain}.${root.hostname}`;
  root.pathname = `/campaign/${encodeURIComponent(campaignPublicId)}`;
  return root.toString().replace(/\/$/, "");
}

function campaignPublicOrigin(options) {
  return new URL(buildCampaignPublicUrl(options)).origin.toLowerCase();
}

function assertCampaignRequestOrigin(origin, options) {
  let normalizedOrigin;
  try {
    const parsed = new URL(String(origin || ""));
    if (parsed.pathname !== "/" || parsed.search || parsed.hash) throw new Error("invalid origin");
    normalizedOrigin = parsed.origin.toLowerCase();
  } catch {
    throw new CampaignPublicUrlError("Business website origin is required", "campaign_origin_required", 403);
  }
  if (normalizedOrigin !== campaignPublicOrigin(options)) {
    throw new CampaignPublicUrlError("Campaign is not available for this business", "campaign_origin_mismatch", 404);
  }
}

module.exports = {
  CampaignPublicUrlError,
  PUBLIC_ID_PATTERN,
  assertCampaignRequestOrigin,
  buildCampaignPublicUrl,
  campaignPublicOrigin,
  configuredVendorPreviewRoot,
  normalizedPublicId,
};
