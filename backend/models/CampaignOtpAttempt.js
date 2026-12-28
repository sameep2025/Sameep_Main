const crypto = require("crypto");
const mongoose = require("mongoose");

const PURPOSE = "CUSTOMER_ACQUISITION_CAMPAIGN_REGISTRATION";
const STATUSES = ["PENDING", "VERIFIED", "CONSUMED", "EXPIRED"];

const CampaignOtpAttemptSchema = new mongoose.Schema(
  {
    attemptId: {
      type: String,
      required: true,
      immutable: true,
      default: () => crypto.randomBytes(24).toString("base64url"),
      minlength: 24,
      maxlength: 64,
    },
    purpose: { type: String, enum: [PURPOSE], required: true, immutable: true, default: PURPOSE },
    vendorId: { type: mongoose.Schema.Types.ObjectId, ref: "DummyVendor", required: true, immutable: true },
    campaignId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "CustomerAcquisitionCampaign",
      required: true,
      immutable: true,
    },
    campaignPublicId: { type: String, required: true, immutable: true, maxlength: 40 },
    campaignConfigurationVersion: { type: Number, required: true, min: 1, immutable: true },
    normalizedMobile: { type: String, required: true, immutable: true, match: /^91[6-9]\d{9}$/ },
    registrationDataDigest: {
      type: String,
      required: true,
      immutable: true,
      select: false,
      match: /^[a-f0-9]{64}$/,
    },
    activeBindingKey: {
      type: String,
      select: false,
      maxlength: 64,
      match: /^[a-f0-9]{64}$/,
    },
    status: { type: String, enum: STATUSES, default: "PENDING", required: true },
    expiresAt: { type: Date, required: true },
    purgeAt: { type: Date, required: true },
    sendCount: { type: Number, min: 0, default: 0 },
    providerSubmissionCount: { type: Number, min: 0, default: 0 },
    failedVerificationAttempts: { type: Number, min: 0, default: 0 },
    otpGeneration: { type: Number, min: 0, default: 0 },
    lastSentAt: { type: Date, default: null },
    resendAvailableAt: { type: Date, required: true },
    verifiedAt: { type: Date, default: null },
    consumedAt: { type: Date, default: null },
    registrationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "CustomerAcquisitionCampaignRegistration",
      default: null,
    },
    provider: { type: String, enum: ["MSG91"], default: "MSG91", required: true, immutable: true },
    providerReference: { type: String, trim: true, maxlength: 200, default: "" },
    providerVerificationReference: { type: String, trim: true, maxlength: 200, default: "" },
    sendReservationToken: { type: String, select: false, maxlength: 128, default: null },
    sendReservationExpiresAt: { type: Date, default: null },
    verifyReservationToken: { type: String, select: false, maxlength: 128, default: null },
    verifyReservationExpiresAt: { type: Date, default: null },
    requestIpHash: { type: String, trim: true, maxlength: 128, default: "", immutable: true },
    userAgentHash: { type: String, trim: true, maxlength: 128, default: "", immutable: true },
  },
  { timestamps: true, minimize: false }
);

CampaignOtpAttemptSchema.pre("validate", function validateState(next) {
  if (["PENDING", "VERIFIED"].includes(this.status) && !this.activeBindingKey) {
    this.invalidate("activeBindingKey", "Active OTP attempts require a binding key");
  }
  if (["VERIFIED", "CONSUMED"].includes(this.status) && !this.verifiedAt) {
    this.invalidate("verifiedAt", "Verified attempts require a verification timestamp");
  }
  if (this.verifiedAt && !["VERIFIED", "CONSUMED"].includes(this.status)) {
    this.invalidate("verifiedAt", "Verified timestamp requires a verified attempt");
  }
  if (this.status === "CONSUMED" && (!this.verifiedAt || !this.consumedAt || !this.registrationId)) {
    this.invalidate("status", "Consumed attempt requires verification and registration evidence");
  }
  next();
});

CampaignOtpAttemptSchema.index(
  { attemptId: 1 },
  { unique: true, name: "campaign_otp_attempt_id_unique" }
);
CampaignOtpAttemptSchema.index(
  { activeBindingKey: 1 },
  {
    unique: true,
    name: "campaign_otp_active_binding_unique",
    partialFilterExpression: { activeBindingKey: { $type: "string" } },
  }
);
CampaignOtpAttemptSchema.index(
  { vendorId: 1, campaignId: 1, normalizedMobile: 1, status: 1, createdAt: -1 },
  { name: "campaign_otp_vendor_campaign_mobile_status" }
);
CampaignOtpAttemptSchema.index(
  { purgeAt: 1 },
  { expireAfterSeconds: 0, name: "campaign_otp_attempt_ttl" }
);

CampaignOtpAttemptSchema.statics.constants = { PURPOSE, STATUSES };

module.exports = mongoose.model("CampaignOtpAttempt", CampaignOtpAttemptSchema);
