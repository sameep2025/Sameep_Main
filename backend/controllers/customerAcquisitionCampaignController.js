const mongoose = require("mongoose");
const DummyVendor = require("../models/DummyVendor");
const {
  CustomerAcquisitionCampaignError,
  createCampaign,
  deleteCampaign,
  findVendorCampaign,
  listCampaigns,
  serializeCampaign,
  setCampaignPaused,
  updateCampaign,
} = require("../services/customerAcquisitionCampaignService");
const { campaignQrFilename, generateCampaignQrPng } = require("../services/campaignQrService");
const {
  campaignMetricsMap,
  campaignRegistrationCsvFilename,
  exportCampaignRegistrationsCsv,
  listCampaignRegistrations,
} = require("../services/campaignRegistrationReportingService");
const { buildCampaignPublicUrl } = require("../utils/campaignPublicUrl");

function authorizedVendorId(req) {
  const value = String(req.vendorWriteAuth?.vendorId || "").trim();
  if (!mongoose.Types.ObjectId.isValid(value)) {
    throw new CustomerAcquisitionCampaignError("Vendor is invalid", "invalid_campaign_vendor");
  }
  return new mongoose.Types.ObjectId(value);
}

function cleanActorText(value, maxLength) {
  return String(value || "").normalize("NFKC").trim().slice(0, maxLength);
}

function actorFromRequest(req) {
  if (req.vendorWriteAuth?.authType === "admin") {
    const actorId = cleanActorText(req.vendorWriteAuth.admin?.id || req.vendorWriteAuth.admin?._id, 80);
    if (!actorId) {
      throw new CustomerAcquisitionCampaignError("Authenticated actor is unavailable", "campaign_actor_unavailable", 403);
    }
    return {
      actorType: "ADMIN",
      actorId,
      actorName: cleanActorText(req.vendorWriteAuth.admin?.email, 160) || "YNOT Admin",
      designation: "",
      authMethod: "ADMIN_IMPERSONATION",
    };
  }

  const sessionAuth = req.vendorSessionAuth || {};
  const session = sessionAuth.session || {};
  const actorType = String(session.principalType || session.actorType || "OWNER").trim().toUpperCase();
  const actorId = cleanActorText(
    session.principalId || session.actorId || sessionAuth.principalId || sessionAuth.customerId,
    80
  );
  if (!actorId || !["OWNER", "ADMIN", "STAFF"].includes(actorType)) {
    throw new CustomerAcquisitionCampaignError("Authenticated actor is unavailable", "campaign_actor_unavailable", 403);
  }
  return {
    actorType,
    actorId,
    actorName: cleanActorText(session.actorName, 160) ||
      (actorType === "ADMIN" ? "YNOT Admin" : actorType === "OWNER" ? "Owner" : "Staff"),
    designation: cleanActorText(session.actorDesignation, 100),
    authMethod: cleanActorText(session.authMethod || sessionAuth.authMethod, 40) || "UNKNOWN",
  };
}

function positiveInteger(value, fallback, maximum) {
  const parsed = value === undefined ? fallback : Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0 || parsed > maximum) {
    throw new CustomerAcquisitionCampaignError("Pagination is invalid", "invalid_campaign_pagination");
  }
  return parsed;
}

function handleError(res, error, context) {
  let status = Number(error?.statusCode) || 500;
  let code = error?.code || "campaign_request_failed";
  let message = error?.message || "Campaign request failed";
  let details = error?.details;
  if (error?.code === 11000) {
    status = 409;
    code = "campaign_unique_conflict";
    message = "Campaign identifier already exists";
  } else if (error?.name === "ValidationError" || error?.name === "CastError") {
    status = 400;
    code = "campaign_validation_failed";
    message = error?.name === "ValidationError"
      ? Object.values(error.errors || {})[0]?.message || "Campaign configuration is invalid"
      : "Campaign identifier is invalid";
  } else if (!(error instanceof CustomerAcquisitionCampaignError)) {
    message = "Campaign request failed";
    details = undefined;
  }
  if (status >= 500) console.error(`[Campaigns] ${context}`, { name: error?.name, code: error?.code });
  return res.status(status).json({ success: false, code, message, ...(details ? { details } : {}) });
}

async function vendorCampaignLinks(vendorId, campaign, env = process.env) {
  const vendor = await DummyVendor.findById(vendorId).select("subdomain").lean();
  const publicUrl = buildCampaignPublicUrl({
    subdomain: vendor?.subdomain,
    publicId: campaign.publicId,
    env,
  });
  return {
    publicUrl,
    qrDownloadPath: `/api/vendor/campaigns/${encodeURIComponent(String(campaign._id || campaign.id))}/qr.png`,
  };
}

async function serializeManagedCampaign(req, vendorId, campaign) {
  return {
    ...serializeCampaign(campaign),
    ...(await vendorCampaignLinks(
      vendorId,
      campaign,
      req.app.locals.campaignPublicUrlEnv || process.env
    )),
  };
}

function serializeRegistrationReportCampaign(campaign) {
  const serialized = serializeCampaign(campaign);
  return {
    id: serialized.id,
    name: serialized.name,
    status: serialized.status,
    rewardType: serialized.rewardType,
    loyaltyPoints: serialized.loyaltyPoints,
    discountPercent: serialized.discountPercent,
    rewardValidFromDate: serialized.rewardValidFromDate,
    rewardValidUntilDate: serialized.rewardValidUntilDate,
    successfulRegistrationCount: serialized.successfulRegistrationCount,
  };
}

async function create(req, res) {
  try {
    const campaign = await createCampaign({
      vendorId: authorizedVendorId(req),
      input: req.body || {},
      actor: actorFromRequest(req),
    });
    const vendorId = authorizedVendorId(req);
    return res.status(201).json({
      success: true,
      data: { campaign: await serializeManagedCampaign(req, vendorId, campaign) },
    });
  } catch (error) {
    return handleError(res, error, "create");
  }
}

async function list(req, res) {
  try {
    const data = await listCampaigns({
      vendorId: authorizedVendorId(req),
      search: req.query?.search,
      status: req.query?.status,
      page: positiveInteger(req.query?.page, 1, 1_000_000),
      limit: positiveInteger(req.query?.limit, 25, 100),
    });
    const vendorId = authorizedVendorId(req);
    const vendor = await DummyVendor.findById(vendorId).select("subdomain").lean();
    data.campaigns = data.campaigns.map((campaign) => ({
      ...campaign,
      publicUrl: buildCampaignPublicUrl({
        subdomain: vendor?.subdomain,
        publicId: campaign.publicId,
        env: req.app.locals.campaignPublicUrlEnv || process.env,
      }),
      qrDownloadPath: `/api/vendor/campaigns/${encodeURIComponent(campaign.id)}/qr.png`,
    }));
    const metrics = await campaignMetricsMap({ vendorId, campaigns: data.campaigns });
    data.campaigns = data.campaigns.map((campaign) => ({
      ...campaign,
      metrics: metrics.get(campaign.id),
    }));
    return res.json({ success: true, data });
  } catch (error) {
    return handleError(res, error, "list");
  }
}

async function get(req, res) {
  try {
    const vendorId = authorizedVendorId(req);
    const campaign = await findVendorCampaign(vendorId, req.params.campaignId);
    return res.json({
      success: true,
      data: { campaign: await serializeManagedCampaign(req, vendorId, campaign) },
    });
  } catch (error) {
    return handleError(res, error, "get");
  }
}

async function update(req, res) {
  try {
    const vendorId = authorizedVendorId(req);
    const campaign = await updateCampaign({
      vendorId,
      campaignId: req.params.campaignId,
      input: req.body || {},
      actor: actorFromRequest(req),
    });
    return res.json({
      success: true,
      data: { campaign: await serializeManagedCampaign(req, vendorId, campaign) },
    });
  } catch (error) {
    return handleError(res, error, "update");
  }
}

async function setPaused(req, res, isPaused) {
  try {
    const vendorId = authorizedVendorId(req);
    const campaign = await setCampaignPaused({
      vendorId,
      campaignId: req.params.campaignId,
      isPaused,
      configurationVersion: req.body?.configurationVersion,
      actor: actorFromRequest(req),
    });
    return res.json({
      success: true,
      data: { campaign: await serializeManagedCampaign(req, vendorId, campaign) },
    });
  } catch (error) {
    return handleError(res, error, isPaused ? "pause" : "resume");
  }
}

async function qr(req, res) {
  try {
    const vendorId = authorizedVendorId(req);
    const campaign = await findVendorCampaign(vendorId, req.params.campaignId);
    const vendor = await DummyVendor.findById(vendorId).select("subdomain").lean();
    const generated = await generateCampaignQrPng({
      campaign,
      vendor,
      env: req.app.locals.campaignPublicUrlEnv || process.env,
      toBuffer: req.app.locals.campaignQrToBuffer,
    });
    res.set("Content-Type", "image/png");
    res.set("Content-Disposition", `attachment; filename="${campaignQrFilename(campaign)}"`);
    res.set("Cache-Control", "private, no-store, max-age=0");
    res.set("X-Campaign-Public-Url", generated.publicUrl);
    return res.send(generated.png);
  } catch (error) {
    return handleError(res, error, "qr");
  }
}

async function registrations(req, res) {
  try {
    const vendorId = authorizedVendorId(req);
    const campaign = await findVendorCampaign(vendorId, req.params.campaignId);
    const report = await listCampaignRegistrations({
      vendorId,
      campaign,
      search: req.query?.search,
      page: positiveInteger(req.query?.page, 1, 1_000_000),
      limit: positiveInteger(req.query?.limit, 25, 100),
    });
    res.set("Cache-Control", "private, no-store, max-age=0");
    return res.json({
      success: true,
      data: {
        campaign: serializeRegistrationReportCampaign(campaign),
        ...report,
      },
    });
  } catch (error) {
    return handleError(res, error, "registrations");
  }
}

async function registrationsCsv(req, res) {
  try {
    const vendorId = authorizedVendorId(req);
    const campaign = await findVendorCampaign(vendorId, req.params.campaignId);
    const csv = await exportCampaignRegistrationsCsv({
      vendorId,
      campaign,
      search: req.query?.search,
    });
    res.set("Content-Type", "text/csv; charset=utf-8");
    res.set("Content-Disposition", `attachment; filename="${campaignRegistrationCsvFilename(campaign)}"`);
    res.set("Cache-Control", "private, no-store, max-age=0");
    return res.send(csv);
  } catch (error) {
    return handleError(res, error, "registrations-csv");
  }
}

async function remove(req, res) {
  try {
    const campaign = await deleteCampaign({
      vendorId: authorizedVendorId(req),
      campaignId: req.params.campaignId,
      configurationVersion: req.query?.configurationVersion ?? req.body?.configurationVersion,
    });
    return res.json({
      success: true,
      data: { deletedCampaignId: String(campaign._id), publicId: campaign.publicId },
    });
  } catch (error) {
    return handleError(res, error, "delete");
  }
}

module.exports = {
  actorFromRequest,
  create,
  get,
  list,
  pause: (req, res) => setPaused(req, res, true),
  qr,
  registrations,
  registrationsCsv,
  serializeRegistrationReportCampaign,
  remove,
  resume: (req, res) => setPaused(req, res, false),
  update,
};
