const crypto = require("crypto");
const CampaignOtpAttempt = require("../models/CampaignOtpAttempt");
const CustomerAcquisitionCampaign = require("../models/CustomerAcquisitionCampaign");
const VendorLoyaltyRule = require("../models/VendorLoyaltyRule");
const { consumeCounter } = require("./authenticationThrottleService");
const {
  campaignRegistrationDataDigest,
  normalizeCampaignRegistrationData,
  rejectUnexpectedFields,
} = require("./campaignRegistrationBindingService");
const { getCampaignSubscriptionEligibility } = require("./campaignSubscriptionEligibilityService");
const { sendCampaignOtp, verifyCampaignOtp } = require("./campaignOtpProviderService");
const { deductOTP, hasAvailableOTPBalance } = require("./vendorWalletService");
const { getIstDateKey } = require("../utils/campaignDate");

const OTP_TTL_MS = 10 * 60 * 1000;
const OTP_RESEND_COOLDOWN_MS = 60 * 1000;
const OTP_RESERVATION_MS = 30 * 1000;
const OTP_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_OTP_SENDS = 3;
const MAX_PROVIDER_SUBMISSIONS = 6;
const MAX_FAILED_VERIFICATIONS = 5;
const PURPOSE = "CUSTOMER_ACQUISITION_CAMPAIGN_REGISTRATION";
const REQUEST_FIELDS = new Set(["campaignPublicId", "registrationData", "requestContext"]);
const RESEND_FIELDS = new Set(["attemptId", "campaignPublicId", "registrationData", "requestContext"]);
const VERIFY_FIELDS = new Set(["attemptId", "campaignPublicId", "otp", "registrationData", "requestContext"]);
const REQUEST_CONTEXT_FIELDS = new Set(["ipAddress", "userAgent"]);
const LIMITS = Object.freeze({ MOBILE: 8, CAMPAIGN: 100, IP: 20, VERIFY_IP: 30 });

class CampaignOtpError extends Error {
  constructor(message, code, statusCode = 400, details = undefined) {
    super(message);
    this.name = "CampaignOtpError";
    this.code = code;
    this.statusCode = statusCode;
    this.details = details;
  }
}

function safeDate(value, fallback = new Date()) {
  const date = value instanceof Date ? new Date(value.getTime()) : new Date(value || fallback);
  if (Number.isNaN(date.getTime())) throw new CampaignOtpError("Timestamp is invalid", "campaign_otp_invalid");
  return date;
}

function opaqueId(value) {
  const id = String(value || "").trim();
  if (!/^[A-Za-z0-9_-]{24,64}$/.test(id)) {
    throw new CampaignOtpError("OTP attempt is invalid", "campaign_otp_attempt_invalid");
  }
  return id;
}

function auditHash(scope, value) {
  const text = String(value || "unknown").trim().toLowerCase();
  return crypto.createHash("sha256").update(`${scope}:${text}`).digest("hex");
}

function activeBindingKey({ campaign, normalizedMobile, digest }) {
  return crypto.createHash("sha256").update([
    PURPOSE,
    String(campaign.vendorId),
    String(campaign._id),
    String(campaign.configurationVersion),
    normalizedMobile,
    digest,
  ].join("|")).digest("hex");
}

function normalizedRequestContext(value = {}) {
  rejectUnexpectedFields(value, REQUEST_CONTEXT_FIELDS, "OTP request context");
  return {
    ipAddress: String(value.ipAddress || "unknown").trim().slice(0, 200),
    userAgent: String(value.userAgent || "").trim().slice(0, 500),
  };
}

async function resolveEligibleCampaign(publicId, now) {
  const campaign = await CustomerAcquisitionCampaign.findOne({ publicId: String(publicId || "").trim() });
  if (!campaign) throw new CampaignOtpError("Campaign not found", "campaign_not_found", 404);
  const today = getIstDateKey(now);
  if (today < campaign.registrationStartDate || today > campaign.registrationEndDate) {
    throw new CampaignOtpError("Campaign registration is not open", "campaign_registration_closed", 409);
  }
  if (campaign.isPaused) {
    throw new CampaignOtpError("Campaign registration is paused", "campaign_registration_paused", 409);
  }
  const subscription = await getCampaignSubscriptionEligibility(campaign.vendorId, { now });
  if (!subscription.eligible) {
    throw new CampaignOtpError(
      "Campaign registration requires an active subscription",
      subscription.reason,
      403
    );
  }
  if (campaign.rewardType === "LOYALTY_REWARD" &&
      !(await VendorLoyaltyRule.exists({ vendorId: campaign.vendorId, isEnabled: true }))) {
    throw new CampaignOtpError("Loyalty rewards are not enabled", "campaign_loyalty_disabled", 409);
  }
  return campaign;
}

async function consumeRequestLimits({ campaign, normalizedMobile, requestContext, now, dependencies }) {
  const consume = dependencies.consumeCounter || consumeCounter;
  const ThrottleModel = dependencies.ThrottleModel;
  await consume({
    scope: "campaign_otp_mobile",
    value: normalizedMobile,
    limit: LIMITS.MOBILE,
    now,
    ThrottleModel,
  });
  await consume({
    scope: "campaign_otp_campaign",
    value: campaign._id,
    limit: LIMITS.CAMPAIGN,
    now,
    ThrottleModel,
  });
  await consume({
    scope: "campaign_otp_ip",
    value: requestContext.ipAddress,
    limit: LIMITS.IP,
    now,
    ThrottleModel,
  });
}

async function consumeVerifyLimit({ attempt, requestContext, now, dependencies }) {
  const consume = dependencies.consumeCounter || consumeCounter;
  await consume({
    scope: "campaign_otp_verify_ip",
    value: requestContext.ipAddress,
    limit: LIMITS.VERIFY_IP,
    now,
    ThrottleModel: dependencies.ThrottleModel,
  });
  await consume({
    scope: "campaign_otp_verify_mobile",
    value: attempt.normalizedMobile,
    limit: LIMITS.VERIFY_IP,
    now,
    ThrottleModel: dependencies.ThrottleModel,
  });
}

async function expireAttempt(attempt, now) {
  await CampaignOtpAttempt.updateOne(
    { _id: attempt._id, status: { $in: ["PENDING", "VERIFIED"] }, expiresAt: { $lte: now } },
    { $set: { status: "EXPIRED" }, $unset: { activeBindingKey: 1 } }
  );
}

function assertPendingSend(attempt, now) {
  if (attempt.status !== "PENDING") {
    throw new CampaignOtpError("OTP attempt cannot be resent", "campaign_otp_not_pending", 409);
  }
  if (attempt.expiresAt <= now) {
    throw new CampaignOtpError("OTP attempt has expired", "campaign_otp_expired", 410);
  }
  if (attempt.sendCount >= MAX_OTP_SENDS) {
    throw new CampaignOtpError("OTP resend limit reached", "campaign_otp_resend_limit", 429);
  }
  if (attempt.providerSubmissionCount >= MAX_PROVIDER_SUBMISSIONS) {
    throw new CampaignOtpError("OTP provider submission limit reached", "campaign_otp_provider_limit", 429);
  }
  if (attempt.resendAvailableAt > now) {
    throw new CampaignOtpError("Please wait before requesting another OTP", "campaign_otp_resend_cooldown", 429);
  }
}

async function reserveSend(attempt, now) {
  const token = crypto.randomUUID();
  const reserved = await CampaignOtpAttempt.findOneAndUpdate(
    {
      _id: attempt._id,
      status: "PENDING",
      sendCount: attempt.sendCount,
      providerSubmissionCount: attempt.providerSubmissionCount,
      resendAvailableAt: { $lte: now },
      expiresAt: { $gt: now },
      $or: [
        { sendReservationToken: null },
        { sendReservationToken: { $exists: false } },
        { sendReservationExpiresAt: { $lte: now } },
      ],
    },
    {
      $set: {
        sendReservationToken: token,
        sendReservationExpiresAt: new Date(now.getTime() + OTP_RESERVATION_MS),
      },
      $inc: { providerSubmissionCount: 1 },
    },
    { new: true }
  ).select("+sendReservationToken +activeBindingKey +registrationDataDigest");
  if (!reserved) {
    throw new CampaignOtpError("OTP delivery request is already in progress", "campaign_otp_send_conflict", 409);
  }
  return { attempt: reserved, token };
}

async function deliverReservedAttempt({ attempt, token, now, dependencies, newAttempt }) {
  const send = dependencies.sendCampaignOtp || sendCampaignOtp;
  const outcome = await send({ normalizedMobile: attempt.normalizedMobile, attemptId: attempt.attemptId });
  if (outcome?.status === "ACCEPTED") {
    const finalized = await CampaignOtpAttempt.findOneAndUpdate(
      { _id: attempt._id, status: "PENDING", sendReservationToken: token },
      {
        $set: {
          providerReference: String(outcome.reference || "").slice(0, 200),
          lastSentAt: now,
          resendAvailableAt: new Date(now.getTime() + OTP_RESEND_COOLDOWN_MS),
          expiresAt: new Date(now.getTime() + OTP_TTL_MS),
          failedVerificationAttempts: 0,
        },
        $inc: { sendCount: 1, otpGeneration: 1 },
        $unset: { sendReservationToken: 1, sendReservationExpiresAt: 1 },
      },
      { new: true }
    );
    if (!finalized) {
      throw new CampaignOtpError("OTP delivery state changed", "campaign_otp_send_conflict", 409);
    }
    return serializeAttempt(finalized);
  }

  if (outcome?.status === "REJECTED") {
    if (newAttempt && attempt.sendCount === 0) {
      await CampaignOtpAttempt.deleteOne({ _id: attempt._id, status: "PENDING", sendReservationToken: token });
    } else {
      await CampaignOtpAttempt.updateOne(
        { _id: attempt._id, status: "PENDING", sendReservationToken: token },
        { $unset: { sendReservationToken: 1, sendReservationExpiresAt: 1 } }
      );
    }
    throw new CampaignOtpError("OTP provider rejected the request", "campaign_otp_delivery_failed", 502);
  }

  await CampaignOtpAttempt.updateOne(
    { _id: attempt._id, status: "PENDING", sendReservationToken: token },
    {
      $set: { resendAvailableAt: new Date(now.getTime() + OTP_RESEND_COOLDOWN_MS) },
      $unset: { sendReservationToken: 1, sendReservationExpiresAt: 1 },
    }
  );
  throw new CampaignOtpError(
    "OTP delivery could not be confirmed. Please retry later.",
    "campaign_otp_delivery_uncertain",
    503
  );
}

function serializeAttempt(attempt) {
  return {
    attemptId: attempt.attemptId,
    status: attempt.status,
    expiresAt: attempt.expiresAt,
    resendAvailableAt: attempt.resendAvailableAt,
    remainingSends: Math.max(MAX_OTP_SENDS - Number(attempt.sendCount || 0), 0),
    remainingVerificationAttempts: Math.max(
      MAX_FAILED_VERIFICATIONS - Number(attempt.failedVerificationAttempts || 0),
      0
    ),
  };
}

async function requestCampaignOtp(input = {}, dependencies = {}) {
  rejectUnexpectedFields(input, REQUEST_FIELDS, "Campaign OTP request");
  const now = safeDate(dependencies.now || new Date());
  const registrationData = normalizeCampaignRegistrationData(input.registrationData);
  const requestContext = normalizedRequestContext(input.requestContext);
  const campaign = await resolveEligibleCampaign(input.campaignPublicId, now);
  const digest = campaignRegistrationDataDigest(registrationData);
  const bindingKey = activeBindingKey({
    campaign,
    normalizedMobile: registrationData.normalizedMobile,
    digest,
  });
  await consumeRequestLimits({ campaign, normalizedMobile: registrationData.normalizedMobile, requestContext, now, dependencies });
  if (!(await (dependencies.hasAvailableOTPBalance || hasAvailableOTPBalance)(campaign.vendorId))) {
    throw new CampaignOtpError("Insufficient OTP balance", "campaign_otp_balance_unavailable", 409);
  }

  let attempt = await CampaignOtpAttempt.findOne({ activeBindingKey: bindingKey })
    .select("+activeBindingKey +registrationDataDigest +sendReservationToken");
  if (attempt?.expiresAt <= now) {
    await expireAttempt(attempt, now);
    attempt = null;
  }
  let newAttempt = false;
  if (!attempt) {
    const reservationToken = crypto.randomUUID();
    try {
      attempt = await CampaignOtpAttempt.create({
        purpose: PURPOSE,
        vendorId: campaign.vendorId,
        campaignId: campaign._id,
        campaignPublicId: campaign.publicId,
        campaignConfigurationVersion: campaign.configurationVersion,
        normalizedMobile: registrationData.normalizedMobile,
        registrationDataDigest: digest,
        activeBindingKey: bindingKey,
        status: "PENDING",
        expiresAt: new Date(now.getTime() + OTP_TTL_MS),
        purgeAt: new Date(now.getTime() + OTP_RETENTION_MS),
        resendAvailableAt: now,
        providerSubmissionCount: 1,
        sendReservationToken: reservationToken,
        sendReservationExpiresAt: new Date(now.getTime() + OTP_RESERVATION_MS),
        requestIpHash: auditHash("ip", requestContext.ipAddress),
        userAgentHash: auditHash("ua", requestContext.userAgent),
      });
      attempt = await CampaignOtpAttempt.findById(attempt._id)
        .select("+activeBindingKey +registrationDataDigest +sendReservationToken");
      newAttempt = true;
      return deliverReservedAttempt({ attempt, token: reservationToken, now, dependencies, newAttempt });
    } catch (error) {
      if (error?.code !== 11000) throw error;
      attempt = await CampaignOtpAttempt.findOne({ activeBindingKey: bindingKey })
        .select("+activeBindingKey +registrationDataDigest +sendReservationToken");
      if (!attempt) throw error;
    }
  }
  assertPendingSend(attempt, now);
  const reservation = await reserveSend(attempt, now);
  return deliverReservedAttempt({ ...reservation, now, dependencies, newAttempt });
}

async function loadBoundAttempt({ input, allowedFields, now, allowConsumedRecovery = false }) {
  rejectUnexpectedFields(input, allowedFields, "Campaign OTP operation");
  const attemptId = opaqueId(input.attemptId);
  const registrationData = normalizeCampaignRegistrationData(input.registrationData);
  const digest = campaignRegistrationDataDigest(registrationData);
  const attempt = await CampaignOtpAttempt.findOne({ attemptId })
    .select("+registrationDataDigest +activeBindingKey +verifyReservationToken");
  if (!attempt) throw new CampaignOtpError("OTP attempt not found", "campaign_otp_attempt_not_found", 404);
  if (attempt.purpose !== PURPOSE || attempt.registrationDataDigest !== digest ||
      attempt.normalizedMobile !== registrationData.normalizedMobile) {
    throw new CampaignOtpError("OTP attempt does not match this registration", "campaign_otp_binding_changed", 409);
  }
  if (input.campaignPublicId !== undefined &&
      String(input.campaignPublicId || "").trim() !== attempt.campaignPublicId) {
    throw new CampaignOtpError("OTP attempt does not match this campaign", "campaign_otp_binding_changed", 409);
  }
  if (allowConsumedRecovery && attempt.status === "CONSUMED") {
    return { attempt, campaign: null, registrationData };
  }
  const campaign = await CustomerAcquisitionCampaign.findOne({
    _id: attempt.campaignId,
    vendorId: attempt.vendorId,
    publicId: attempt.campaignPublicId,
  });
  if (!campaign) throw new CampaignOtpError("Campaign not found", "campaign_not_found", 404);
  if (Number(campaign.configurationVersion) !== Number(attempt.campaignConfigurationVersion)) {
    throw new CampaignOtpError("Campaign configuration changed", "campaign_configuration_changed", 409);
  }
  if (attempt.expiresAt <= now && attempt.status !== "CONSUMED") {
    await expireAttempt(attempt, now);
    throw new CampaignOtpError("OTP attempt has expired", "campaign_otp_expired", 410);
  }
  return { attempt, campaign, registrationData };
}

async function resendCampaignOtp(input = {}, dependencies = {}) {
  const now = safeDate(dependencies.now || new Date());
  const requestContext = normalizedRequestContext(input.requestContext);
  const { attempt, campaign } = await loadBoundAttempt({ input, allowedFields: RESEND_FIELDS, now });
  await resolveEligibleCampaign(campaign.publicId, now);
  await consumeRequestLimits({ campaign, normalizedMobile: attempt.normalizedMobile, requestContext, now, dependencies });
  if (!(await (dependencies.hasAvailableOTPBalance || hasAvailableOTPBalance)(campaign.vendorId))) {
    throw new CampaignOtpError("Insufficient OTP balance", "campaign_otp_balance_unavailable", 409);
  }
  assertPendingSend(attempt, now);
  const reservation = await reserveSend(attempt, now);
  return deliverReservedAttempt({ ...reservation, now, dependencies, newAttempt: false });
}

async function verifyCampaignOtpAttempt(input = {}, dependencies = {}) {
  const now = safeDate(dependencies.now || new Date());
  const requestContext = normalizedRequestContext(input.requestContext);
  const otp = String(input.otp || "").trim();
  if (!/^\d{6}$/.test(otp)) throw new CampaignOtpError("OTP is invalid", "campaign_otp_invalid");
  const { attempt } = await loadBoundAttempt({
    input,
    allowedFields: VERIFY_FIELDS,
    now,
    allowConsumedRecovery: true,
  });
  if (["VERIFIED", "CONSUMED"].includes(attempt.status)) return serializeAttempt(attempt);
  if (attempt.status !== "PENDING") {
    throw new CampaignOtpError("OTP attempt cannot be verified", "campaign_otp_not_pending", 409);
  }
  if (attempt.failedVerificationAttempts >= MAX_FAILED_VERIFICATIONS) {
    throw new CampaignOtpError("OTP attempt limit reached", "campaign_otp_attempt_limit", 429);
  }
  await consumeVerifyLimit({ attempt, requestContext, now, dependencies });

  const reservationToken = crypto.randomUUID();
  const reserved = await CampaignOtpAttempt.findOneAndUpdate(
    {
      _id: attempt._id,
      status: "PENDING",
      failedVerificationAttempts: attempt.failedVerificationAttempts,
      expiresAt: { $gt: now },
      $or: [
        { verifyReservationToken: null },
        { verifyReservationToken: { $exists: false } },
        { verifyReservationExpiresAt: { $lte: now } },
      ],
    },
    {
      $set: {
        verifyReservationToken: reservationToken,
        verifyReservationExpiresAt: new Date(now.getTime() + OTP_RESERVATION_MS),
      },
    },
    { new: true }
  ).select("+verifyReservationToken");
  if (!reserved) {
    throw new CampaignOtpError("OTP verification is already in progress", "campaign_otp_verify_conflict", 409);
  }

  const verify = dependencies.verifyCampaignOtp || verifyCampaignOtp;
  const outcome = await verify({
    normalizedMobile: attempt.normalizedMobile,
    otp,
    attemptId: attempt.attemptId,
  });
  if (outcome?.status === "UNKNOWN") {
    await CampaignOtpAttempt.updateOne(
      { _id: attempt._id, status: "PENDING", verifyReservationToken: reservationToken },
      { $unset: { verifyReservationToken: 1, verifyReservationExpiresAt: 1 } }
    );
    throw new CampaignOtpError("OTP verification is temporarily unavailable", "campaign_otp_verify_unavailable", 503);
  }
  if (outcome?.status !== "VERIFIED") {
    const failed = await CampaignOtpAttempt.findOneAndUpdate(
      { _id: attempt._id, status: "PENDING", verifyReservationToken: reservationToken },
      {
        $inc: { failedVerificationAttempts: 1 },
        $unset: { verifyReservationToken: 1, verifyReservationExpiresAt: 1 },
      },
      { new: true }
    );
    if (!failed) throw new CampaignOtpError("OTP verification state changed", "campaign_otp_verify_conflict", 409);
    if (failed.failedVerificationAttempts >= MAX_FAILED_VERIFICATIONS) {
      await CampaignOtpAttempt.updateOne(
        { _id: failed._id, status: "PENDING" },
        { $set: { status: "EXPIRED" }, $unset: { activeBindingKey: 1 } }
      );
      throw new CampaignOtpError("OTP attempt limit reached", "campaign_otp_attempt_limit", 429);
    }
    throw new CampaignOtpError("OTP is invalid", "campaign_otp_invalid", 400, {
      remainingVerificationAttempts: MAX_FAILED_VERIFICATIONS - failed.failedVerificationAttempts,
    });
  }

  await (dependencies.deductOTP || deductOTP)(
    attempt.vendorId,
    `campaign-registration-otp:${attempt.attemptId}`
  );
  const verified = await CampaignOtpAttempt.findOneAndUpdate(
    { _id: attempt._id, status: "PENDING", verifyReservationToken: reservationToken },
    {
      $set: {
        status: "VERIFIED",
        verifiedAt: now,
        providerVerificationReference: String(outcome.reference || "").slice(0, 200),
      },
      $unset: { verifyReservationToken: 1, verifyReservationExpiresAt: 1 },
    },
    { new: true }
  );
  if (!verified) throw new CampaignOtpError("OTP verification state changed", "campaign_otp_verify_conflict", 409);
  return serializeAttempt(verified);
}

module.exports = {
  CampaignOtpError,
  LIMITS,
  MAX_FAILED_VERIFICATIONS,
  MAX_OTP_SENDS,
  MAX_PROVIDER_SUBMISSIONS,
  OTP_RESEND_COOLDOWN_MS,
  OTP_TTL_MS,
  PURPOSE,
  requestCampaignOtp,
  resendCampaignOtp,
  serializeAttempt,
  verifyCampaignOtpAttempt,
};
