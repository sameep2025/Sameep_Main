const mongoose = require("mongoose");
const CampaignOtpAttempt = require("../models/CampaignOtpAttempt");
const Customer = require("../models/Customer");
const CustomerAcquisitionCampaign = require("../models/CustomerAcquisitionCampaign");
const CustomerAcquisitionCampaignRegistration = require("../models/CustomerAcquisitionCampaignRegistration");
const VendorCustomerProfile = require("../models/VendorCustomerProfile");
const VendorLoyaltyRule = require("../models/VendorLoyaltyRule");
const { allocateCampaignLoyaltyCredit } = require("./campaignLoyaltyAllocationService");
const {
  campaignRegistrationDataDigest,
  normalizeCampaignRegistrationData,
  rejectUnexpectedFields,
} = require("./campaignRegistrationBindingService");
const { getCampaignSubscriptionEligibility } = require("./campaignSubscriptionEligibilityService");
const { getIstDateKey } = require("../utils/campaignDate");

const OTP_PURPOSE = "CUSTOMER_ACQUISITION_CAMPAIGN_REGISTRATION";
const FINALIZE_FIELDS = new Set(["attemptId", "registrationData"]);

class CampaignRegistrationError extends Error {
  constructor(message, code, statusCode = 400, details = undefined) {
    super(message);
    this.name = "CampaignRegistrationError";
    this.code = code;
    this.statusCode = statusCode;
    this.details = details;
  }
}

function validDate(value, label) {
  const date = value instanceof Date ? new Date(value.getTime()) : new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new CampaignRegistrationError(`${label} is invalid`, "campaign_registration_invalid");
  }
  return date;
}

function opaqueAttemptId(value) {
  const attemptId = String(value || "").trim();
  if (!/^[A-Za-z0-9_-]{24,64}$/.test(attemptId)) {
    throw new CampaignRegistrationError("OTP attempt is invalid", "campaign_verification_required", 403);
  }
  return attemptId;
}

function campaignSnapshot(campaign) {
  return {
    campaignPublicId: campaign.publicId,
    campaignName: campaign.name,
    registrationStartDate: campaign.registrationStartDate,
    registrationEndDate: campaign.registrationEndDate,
    rewardType: campaign.rewardType,
    loyaltyPoints: campaign.loyaltyPoints ?? null,
    discountPercent: campaign.discountPercent ?? null,
    rewardValidFromDate: campaign.rewardValidFromDate,
    rewardValidUntilDate: campaign.rewardValidUntilDate,
    configurationVersion: campaign.configurationVersion,
  };
}

function registrationResponse(registration, outcome) {
  const row = registration?.toObject ? registration.toObject() : registration;
  const snapshot = row.campaignSnapshot || {};
  const loyaltyPoints = snapshot.rewardType === "LOYALTY_REWARD" ? Number(snapshot.loyaltyPoints) : null;
  return {
    registrationId: String(row._id),
    outcome,
    campaignName: snapshot.campaignName,
    customerName: row.customerNameSnapshot || "Customer",
    rewardType: snapshot.rewardType,
    loyaltyPoints,
    discountPercent: snapshot.rewardType === "PERCENTAGE_DISCOUNT"
      ? Number(snapshot.discountPercent)
      : null,
    equivalentMonetaryRewardValue: loyaltyPoints,
    rewardValidFromDate: snapshot.rewardValidFromDate,
    rewardValidUntilDate: snapshot.rewardValidUntilDate,
    registeredAt: row.registeredAt,
  };
}

async function assertCampaignCanRegister({ campaign, attempt, now, session }) {
  if (Number(campaign.configurationVersion) !== Number(attempt.campaignConfigurationVersion)) {
    throw new CampaignRegistrationError(
      "Campaign configuration changed during registration",
      "campaign_configuration_changed",
      409
    );
  }
  const today = getIstDateKey(now);
  if (today < campaign.registrationStartDate || today > campaign.registrationEndDate) {
    throw new CampaignRegistrationError("Campaign registration is not open", "campaign_registration_closed", 409);
  }
  if (campaign.isPaused === true) {
    throw new CampaignRegistrationError("Campaign registration is paused", "campaign_registration_paused", 409);
  }
  const subscription = await getCampaignSubscriptionEligibility(campaign.vendorId, { now, session });
  if (!subscription.eligible) {
    throw new CampaignRegistrationError(
      "Campaign registration requires an active subscription",
      subscription.reason,
      403
    );
  }
  if (campaign.rewardType === "LOYALTY_REWARD") {
    const loyaltyEnabled = await VendorLoyaltyRule.exists({
      vendorId: campaign.vendorId,
      isEnabled: true,
    }).session(session);
    if (!loyaltyEnabled) {
      throw new CampaignRegistrationError("Loyalty rewards are not enabled", "campaign_loyalty_disabled", 409);
    }
  }
}

async function resolveCustomer({ fullNumber, customerName, session }) {
  let customer = await Customer.findOne({ fullNumber }).session(session);
  if (customer) return customer;
  [customer] = await Customer.create([{
    countryCode: "91",
    phone: fullNumber.slice(2),
    fullNumber,
    displayName: customerName,
  }], { session });
  return customer;
}

async function resolveVendorProfile({ vendorId, customerId, input, session }) {
  let profile = await VendorCustomerProfile.findOne({ vendorId, customerId }).session(session);
  const existed = Boolean(profile);
  if (!profile) {
    [profile] = await VendorCustomerProfile.create([{
      vendorId,
      customerId,
      displayName: input.customerName,
      birthdayMonthDay: input.birthdayMonthDay,
      anniversaryMonthDay: input.anniversaryMonthDay,
      associationSource: "CAMPAIGN",
    }], { session });
    return { profile, existed };
  }

  let changed = false;
  for (const field of ["displayName", "birthdayMonthDay", "anniversaryMonthDay"]) {
    const submitted = field === "displayName" ? input.customerName : input[field];
    if (!profile[field] && submitted) {
      profile[field] = submitted;
      changed = true;
    }
  }
  if (changed) await profile.save({ session });
  return { profile, existed };
}

function isTransactionalConflict(error) {
  return error?.code === 11000 ||
    error?.code === 112 ||
    error?.codeName === "WriteConflict" ||
    error?.hasErrorLabel?.("TransientTransactionError") === true ||
    error?.hasErrorLabel?.("UnknownTransactionCommitResult") === true;
}

async function consumeAttempt({ attempt, registrationId, now, session }) {
  const consumed = await CampaignOtpAttempt.updateOne(
    {
      _id: attempt._id,
      status: "VERIFIED",
      registrationId: null,
      expiresAt: { $gt: now },
    },
    {
      $set: { status: "CONSUMED", consumedAt: now, registrationId },
      $unset: { activeBindingKey: 1 },
    },
    { session }
  );
  if (consumed.modifiedCount !== 1) {
    throw new CampaignRegistrationError(
      "OTP verification was already consumed or changed",
      "campaign_verification_conflict",
      409
    );
  }
}

async function resolveConsumedRegistration(attempt, session) {
  if (!attempt.registrationId) {
    throw new CampaignRegistrationError("OTP verification is invalid", "campaign_verification_invalid", 403);
  }
  const registration = await CustomerAcquisitionCampaignRegistration.findOne({
    _id: attempt.registrationId,
    vendorId: attempt.vendorId,
    campaignId: attempt.campaignId,
    normalizedMobile: attempt.normalizedMobile,
  }).session(session);
  if (!registration) {
    throw new CampaignRegistrationError("OTP registration evidence is invalid", "campaign_verification_invalid", 403);
  }
  return registrationResponse(registration, "ALREADY_REGISTERED");
}

async function runRegistrationTransaction({ attemptId, input, digest, now, dependencies }) {
  const session = await (dependencies.startSession || (() => mongoose.startSession()))();
  let result;
  try {
    await session.withTransaction(async () => {
      const attempt = await CampaignOtpAttempt.findOne({ attemptId })
        .select("+registrationDataDigest")
        .session(session);
      if (!attempt || attempt.purpose !== OTP_PURPOSE) {
        throw new CampaignRegistrationError("Verified OTP attempt is required", "campaign_verification_required", 403);
      }
      if (attempt.registrationDataDigest !== digest || attempt.normalizedMobile !== input.normalizedMobile) {
        throw new CampaignRegistrationError(
          "OTP attempt does not match this registration",
          "campaign_verification_binding_changed",
          409
        );
      }
      if (attempt.status === "CONSUMED") {
        result = await resolveConsumedRegistration(attempt, session);
        return;
      }
      if (attempt.status !== "VERIFIED") {
        throw new CampaignRegistrationError("OTP has not been verified", "campaign_verification_required", 403);
      }
      if (attempt.expiresAt <= now) {
        throw new CampaignRegistrationError("OTP verification has expired", "campaign_verification_expired", 410);
      }

      const campaign = await CustomerAcquisitionCampaign.findOne({
        _id: attempt.campaignId,
        vendorId: attempt.vendorId,
        publicId: attempt.campaignPublicId,
      }).session(session);
      if (!campaign) throw new CampaignRegistrationError("Campaign not found", "campaign_not_found", 404);
      await assertCampaignCanRegister({ campaign, attempt, now, session });

      const duplicate = await CustomerAcquisitionCampaignRegistration.findOne({
        vendorId: campaign.vendorId,
        campaignId: campaign._id,
        normalizedMobile: attempt.normalizedMobile,
      }).session(session);
      if (duplicate) {
        await consumeAttempt({ attempt, registrationId: duplicate._id, now, session });
        result = registrationResponse(duplicate, "ALREADY_REGISTERED");
        return;
      }

      const customer = await resolveCustomer({
        fullNumber: attempt.normalizedMobile,
        customerName: input.customerName,
        session,
      });
      const { existed: existingBusinessCustomer } = await resolveVendorProfile({
        vendorId: campaign.vendorId,
        customerId: customer._id,
        input,
        session,
      });

      const registrationId = new mongoose.Types.ObjectId();
      const [registration] = await CustomerAcquisitionCampaignRegistration.create([{
        _id: registrationId,
        vendorId: campaign.vendorId,
        campaignId: campaign._id,
        customerId: customer._id,
        normalizedMobile: attempt.normalizedMobile,
        customerNameSnapshot: input.customerName,
        birthdayMonthDay: input.birthdayMonthDay,
        anniversaryMonthDay: input.anniversaryMonthDay,
        customerClassification: existingBusinessCustomer
          ? "EXISTING_BUSINESS_CUSTOMER"
          : "NEW_BUSINESS_CUSTOMER",
        otpVerifiedAt: attempt.verifiedAt,
        consentVersion: input.consent.version,
        consentedAt: new Date(input.consent.consentedAt),
        consentEvidence: input.consent.evidence,
        campaignSnapshot: campaignSnapshot(campaign),
        registeredAt: now,
      }], { session });

      if (campaign.rewardType === "LOYALTY_REWARD") {
        const allocation = await (dependencies.allocateCampaignLoyaltyCredit || allocateCampaignLoyaltyCredit)({
          vendorId: campaign.vendorId,
          customerId: customer._id,
          campaignRegistrationId: registration._id,
          points: campaign.loyaltyPoints,
          validFrom: campaign.rewardValidFromDate,
          expiryDate: campaign.rewardValidUntilDate,
          session,
        });
        registration.loyaltyLedgerId = allocation.credit._id;
        await registration.save({ session });
      }

      const locked = await CustomerAcquisitionCampaign.updateOne(
        {
          _id: campaign._id,
          vendorId: campaign.vendorId,
          configurationVersion: attempt.campaignConfigurationVersion,
          registrationStartDate: { $lte: getIstDateKey(now) },
          registrationEndDate: { $gte: getIstDateKey(now) },
          isPaused: false,
        },
        { $inc: { successfulRegistrationCount: 1 } },
        { session }
      );
      if (locked.modifiedCount !== 1) {
        throw new CampaignRegistrationError(
          "Campaign changed while registration was being completed",
          "campaign_registration_conflict",
          409
        );
      }
      await consumeAttempt({ attempt, registrationId: registration._id, now, session });
      result = registrationResponse(registration, "NEWLY_REGISTERED");
    }, {
      readConcern: { level: "snapshot" },
      writeConcern: { w: "majority" },
    });
    return result;
  } finally {
    await session.endSession();
  }
}

async function finalizeCampaignRegistration(request = {}, dependencies = {}) {
  rejectUnexpectedFields(request, FINALIZE_FIELDS, "Campaign registration completion");
  const now = validDate(dependencies.now || new Date(), "Registration timestamp");
  const attemptId = opaqueAttemptId(request.attemptId);
  const input = normalizeCampaignRegistrationData(request.registrationData);
  const digest = campaignRegistrationDataDigest(input);

  for (let retry = 0; retry < 2; retry += 1) {
    try {
      return await runRegistrationTransaction({ attemptId, input, digest, now, dependencies });
    } catch (error) {
      if (retry === 0 && isTransactionalConflict(error)) continue;
      throw error;
    }
  }
  throw new CampaignRegistrationError("Campaign registration conflict", "campaign_registration_conflict", 409);
}

module.exports = {
  CampaignRegistrationError,
  finalizeCampaignRegistration,
  registrationResponse,
};
