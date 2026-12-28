const {
  requestCampaignOtp,
  resendCampaignOtp,
  verifyCampaignOtpAttempt,
} = require("../services/campaignOtpService");
const { finalizeCampaignRegistration } = require("../services/campaignRegistrationService");
const {
  CAMPAIGN_CONSENT_TEXT_HASH,
  CAMPAIGN_CONSENT_VERSION,
  publicCampaignData,
  resolvePublicCampaign,
} = require("../services/publicCampaignService");
const { assertCampaignRequestOrigin } = require("../utils/campaignPublicUrl");

const PUBLIC_REGISTRATION_FIELDS = new Set([
  "customerName",
  "mobile",
  "birthdayMonthDay",
  "anniversaryMonthDay",
  "consent",
  "whatsappConfirmationConsent",
]);
const PUBLIC_CONSENT_FIELDS = new Set(["accepted", "consentedAt"]);
const RESEND_FIELDS = new Set(["attemptId", "registrationData"]);
const VERIFY_FIELDS = new Set(["attemptId", "otp", "registrationData"]);

function rejectUnexpected(value, allowed, label) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    const error = new Error(`${label} must be an object`);
    error.code = "campaign_registration_invalid";
    error.statusCode = 400;
    throw error;
  }
  const unexpected = Object.keys(value).filter((key) => !allowed.has(key));
  if (unexpected.length) {
    const error = new Error(`${label} contains unsupported fields`);
    error.code = "campaign_registration_fields_forbidden";
    error.statusCode = 400;
    error.details = { fields: unexpected };
    throw error;
  }
}

function publicRegistrationData(input) {
  rejectUnexpected(input, PUBLIC_REGISTRATION_FIELDS, "Campaign registration");
  rejectUnexpected(input.consent, PUBLIC_CONSENT_FIELDS, "Campaign consent");
  return {
    customerName: input.customerName,
    mobile: input.mobile,
    birthdayMonthDay: input.birthdayMonthDay,
    anniversaryMonthDay: input.anniversaryMonthDay,
    consent: {
      accepted: input.consent.accepted,
      version: CAMPAIGN_CONSENT_VERSION,
      consentedAt: input.consent.consentedAt,
      evidence: {
        consentTextHash: CAMPAIGN_CONSENT_TEXT_HASH,
        ipHash: "",
        userAgent: "",
      },
    },
    whatsappConfirmationConsent: input.whatsappConfirmationConsent === true,
  };
}

function requestContext(req) {
  return {
    ipAddress: req.ip || req.socket?.remoteAddress || "unknown",
    userAgent: String(req.get("user-agent") || "").slice(0, 500),
  };
}

function noStore(res) {
  res.set("Cache-Control", "no-store, max-age=0");
  res.set("Pragma", "no-cache");
}

async function resolveRequestCampaign(req) {
  const resolved = await resolvePublicCampaign(req.params.publicId, {
    now: req.app.locals.campaignNow || new Date(),
  });
  assertCampaignRequestOrigin(req.get("origin"), {
    subdomain: resolved.vendor.subdomain,
    publicId: resolved.campaign.publicId,
    env: req.app.locals.campaignPublicUrlEnv || process.env,
  });
  return resolved;
}

function publicRegistrationResponse(result, vendor) {
  return {
    outcome: result.outcome,
    customerName: result.customerName,
    businessName: vendor.businessName,
    campaignName: result.campaignName,
    reward: {
      type: result.rewardType,
      loyaltyPoints: result.loyaltyPoints,
      discountPercent: result.discountPercent,
      equivalentMonetaryValue: result.equivalentMonetaryRewardValue,
      validFromDate: result.rewardValidFromDate,
      validUntilDate: result.rewardValidUntilDate,
    },
    registeredAt: result.registeredAt,
  };
}

function safeError(error) {
  const hiddenCodes = new Set([
    "campaign_otp_balance_unavailable",
    "campaign_subscription_inactive",
    "campaign_subscription_expired",
    "campaign_loyalty_disabled",
  ]);
  if (hiddenCodes.has(error?.code)) {
    return { status: 409, code: "campaign_registration_unavailable", message: "Campaign registration is unavailable" };
  }
  const status = Math.min(Math.max(Number(error?.statusCode) || 500, 400), 599);
  if (status >= 500 && !String(error?.code || "").startsWith("campaign_otp_")) {
    return { status: 500, code: "campaign_request_failed", message: "Campaign request failed" };
  }
  return {
    status,
    code: error?.code || "campaign_request_failed",
    message: status >= 500 ? "Campaign service is temporarily unavailable" : error.message,
    details: status < 500 ? error?.details : undefined,
    retryAfterSeconds: error?.retryAfterSeconds,
  };
}

function handleError(res, error) {
  noStore(res);
  const safe = safeError(error);
  if (safe.retryAfterSeconds) res.set("Retry-After", String(safe.retryAfterSeconds));
  return res.status(safe.status).json({
    success: false,
    code: safe.code,
    message: safe.message,
    ...(safe.details ? { details: safe.details } : {}),
  });
}

async function details(req, res) {
  try {
    noStore(res);
    return res.json({ success: true, data: { campaign: publicCampaignData(await resolveRequestCampaign(req)) } });
  } catch (error) {
    return handleError(res, error);
  }
}

async function requestOtp(req, res) {
  try {
    noStore(res);
    const resolved = await resolveRequestCampaign(req);
    if (!resolved.registrationAvailable) {
      return res.status(409).json({
        success: false,
        code: "campaign_registration_unavailable",
        message: "Campaign registration is unavailable",
      });
    }
    const registrationData = publicRegistrationData(req.body);
    const attempt = await requestCampaignOtp({
      campaignPublicId: resolved.campaign.publicId,
      registrationData,
      requestContext: requestContext(req),
    }, req.app.locals.campaignOtpDependencies || {});
    return res.status(201).json({ success: true, data: { attempt } });
  } catch (error) {
    return handleError(res, error);
  }
}

async function resendOtp(req, res) {
  try {
    noStore(res);
    const resolved = await resolveRequestCampaign(req);
    rejectUnexpected(req.body, RESEND_FIELDS, "Campaign OTP resend");
    const attempt = await resendCampaignOtp({
      attemptId: req.body.attemptId,
      campaignPublicId: resolved.campaign.publicId,
      registrationData: publicRegistrationData(req.body.registrationData),
      requestContext: requestContext(req),
    }, req.app.locals.campaignOtpDependencies || {});
    return res.json({ success: true, data: { attempt } });
  } catch (error) {
    return handleError(res, error);
  }
}

async function verifyAndRegister(req, res) {
  try {
    noStore(res);
    const resolved = await resolveRequestCampaign(req);
    rejectUnexpected(req.body, VERIFY_FIELDS, "Campaign OTP verification");
    const registrationData = publicRegistrationData(req.body.registrationData);
    await verifyCampaignOtpAttempt({
      attemptId: req.body.attemptId,
      campaignPublicId: resolved.campaign.publicId,
      otp: req.body.otp,
      registrationData,
      requestContext: requestContext(req),
    }, req.app.locals.campaignOtpDependencies || {});
    const result = await finalizeCampaignRegistration({
      attemptId: req.body.attemptId,
      registrationData,
    }, req.app.locals.campaignRegistrationDependencies || {});
    return res.json({
      success: true,
      data: { registration: publicRegistrationResponse(result, resolved.vendor) },
    });
  } catch (error) {
    return handleError(res, error);
  }
}

module.exports = {
  details,
  publicRegistrationData,
  requestOtp,
  resendOtp,
  verifyAndRegister,
};
