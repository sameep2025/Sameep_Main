const mongoose = require("mongoose");
const CustomerAcquisitionCampaign = require("../models/CustomerAcquisitionCampaign");
const VendorLoyaltyRule = require("../models/VendorLoyaltyRule");
const { getIstDateKey, isValidDateKey } = require("../utils/campaignDate");

const CAMPAIGN_STATUSES = Object.freeze(["SCHEDULED", "ACTIVE", "PAUSED", "EXPIRED"]);
const EDITABLE_FIELDS = Object.freeze([
  "name",
  "description",
  "registrationStartDate",
  "registrationEndDate",
  "rewardType",
  "loyaltyPoints",
  "discountPercent",
  "rewardValidFromDate",
  "rewardValidUntilDate",
  "whatsappConfirmationEnabled",
]);
const LOCKED_AFTER_REGISTRATION = new Set([
  "registrationStartDate",
  "rewardType",
  "loyaltyPoints",
  "discountPercent",
  "rewardValidFromDate",
  "rewardValidUntilDate",
]);
const SERVER_CONTROLLED_FIELDS = new Set([
  "vendorId",
  "publicId",
  "successfulRegistrationCount",
  "isPaused",
  "createdBy",
  "updatedBy",
  "createdAt",
  "updatedAt",
  "configurationVersion",
  "_id",
  "__v",
]);

class CustomerAcquisitionCampaignError extends Error {
  constructor(message, code, statusCode = 400, details = undefined) {
    super(message);
    this.name = "CustomerAcquisitionCampaignError";
    this.code = code;
    this.statusCode = statusCode;
    this.details = details;
  }
}

function cleanText(value, maxLength, field, { optional = false } = {}) {
  const text = String(value ?? "").normalize("NFKC").trim();
  if (!optional && !text) {
    throw new CustomerAcquisitionCampaignError(`${field} is required`, "campaign_field_required");
  }
  if (text.length > maxLength) {
    throw new CustomerAcquisitionCampaignError(
      `${field} cannot exceed ${maxLength} characters`,
      "campaign_field_too_long"
    );
  }
  return text;
}

function requireDateKey(value, field) {
  const normalized = String(value || "").trim();
  if (!isValidDateKey(normalized)) {
    throw new CustomerAcquisitionCampaignError(`${field} must be a valid YYYY-MM-DD date`, "invalid_campaign_date");
  }
  return normalized;
}

function requireObjectId(value, label = "Campaign") {
  if (!mongoose.Types.ObjectId.isValid(value)) {
    throw new CustomerAcquisitionCampaignError(`${label} is invalid`, "invalid_campaign_id");
  }
  return new mongoose.Types.ObjectId(value);
}

function requireConfigurationVersion(value) {
  const version = typeof value === "number" ? value : Number(value);
  if (!Number.isSafeInteger(version) || version < 1) {
    throw new CustomerAcquisitionCampaignError(
      "Current configurationVersion is required",
      "campaign_version_required"
    );
  }
  return version;
}

function rejectServerControlledInput(input = {}) {
  const forbidden = Object.keys(input).filter((field) => SERVER_CONTROLLED_FIELDS.has(field));
  if (forbidden.length) {
    throw new CustomerAcquisitionCampaignError(
      "Campaign request contains server-controlled fields",
      "campaign_server_fields_forbidden",
      400,
      { fields: forbidden }
    );
  }
}

function normalizeCampaignInput(input = {}, { partial = false } = {}) {
  rejectServerControlledInput(input);
  const has = (field) => Object.prototype.hasOwnProperty.call(input, field);
  const result = {};

  if (!partial || has("name")) result.name = cleanText(input.name, 160, "Campaign name");
  if (!partial || has("description")) {
    result.description = cleanText(input.description, 2000, "Campaign description", { optional: true });
  }
  for (const field of [
    "registrationStartDate",
    "registrationEndDate",
    "rewardValidFromDate",
    "rewardValidUntilDate",
  ]) {
    if (!partial || has(field)) result[field] = requireDateKey(input[field], field);
  }
  if (!partial || has("rewardType")) result.rewardType = String(input.rewardType || "").trim().toUpperCase();
  if (!partial || has("loyaltyPoints")) result.loyaltyPoints = input.loyaltyPoints ?? null;
  if (!partial || has("discountPercent")) result.discountPercent = input.discountPercent ?? null;
  if (!partial || has("whatsappConfirmationEnabled")) {
    if (input.whatsappConfirmationEnabled !== undefined &&
        typeof input.whatsappConfirmationEnabled !== "boolean") {
      throw new CustomerAcquisitionCampaignError(
        "whatsappConfirmationEnabled must be boolean",
        "invalid_campaign_whatsapp_setting"
      );
    }
    result.whatsappConfirmationEnabled = input.whatsappConfirmationEnabled ?? false;
  }

  if (partial && !Object.keys(result).length) {
    throw new CustomerAcquisitionCampaignError("No editable campaign fields were provided", "campaign_update_empty");
  }
  return result;
}

function deriveCampaignStatus(campaign, { now = new Date() } = {}) {
  const today = getIstDateKey(now);
  if (today < campaign.registrationStartDate) return "SCHEDULED";
  if (today > campaign.registrationEndDate) return "EXPIRED";
  if (campaign.isPaused === true) return "PAUSED";
  return "ACTIVE";
}

function statusFilter(status, today = getIstDateKey()) {
  switch (status) {
    case "SCHEDULED":
      return { registrationStartDate: { $gt: today } };
    case "EXPIRED":
      return { registrationEndDate: { $lt: today } };
    case "PAUSED":
      return {
        registrationStartDate: { $lte: today },
        registrationEndDate: { $gte: today },
        isPaused: true,
      };
    case "ACTIVE":
      return {
        registrationStartDate: { $lte: today },
        registrationEndDate: { $gte: today },
        isPaused: false,
      };
    default:
      return {};
  }
}

function serializeCampaign(campaign, options = {}) {
  const row = campaign?.toObject ? campaign.toObject() : campaign;
  return {
    id: String(row._id),
    publicId: row.publicId,
    name: row.name,
    description: row.description || "",
    registrationStartDate: row.registrationStartDate,
    registrationEndDate: row.registrationEndDate,
    rewardType: row.rewardType,
    loyaltyPoints: row.loyaltyPoints ?? null,
    discountPercent: row.discountPercent ?? null,
    rewardValidFromDate: row.rewardValidFromDate,
    rewardValidUntilDate: row.rewardValidUntilDate,
    isPaused: row.isPaused === true,
    status: deriveCampaignStatus(row, options),
    registrationEligible: deriveCampaignStatus(row, options) === "ACTIVE",
    whatsappConfirmationEnabled: row.whatsappConfirmationEnabled === true,
    successfulRegistrationCount: Number(row.successfulRegistrationCount || 0),
    configurationVersion: Number(row.configurationVersion || 1),
    createdBy: row.createdBy,
    updatedBy: row.updatedBy,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

async function assertLoyaltyEnabled(vendorId, session = null) {
  const query = VendorLoyaltyRule.exists({ vendorId, isEnabled: true });
  if (session && typeof query.session === "function") query.session(session);
  if (!(await query)) {
    throw new CustomerAcquisitionCampaignError(
      "Loyalty must be enabled before creating a Loyalty Reward campaign",
      "campaign_loyalty_disabled",
      409
    );
  }
}

async function validateCandidate(values) {
  const candidate = new CustomerAcquisitionCampaign(values);
  try {
    await candidate.validate();
  } catch (error) {
    if (error?.name !== "ValidationError") throw error;
    throw new CustomerAcquisitionCampaignError(
      Object.values(error.errors || {})[0]?.message || "Campaign configuration is invalid",
      "campaign_validation_failed"
    );
  }
}

async function createCampaign({ vendorId, input, actor }) {
  const normalized = normalizeCampaignInput(input);
  if (normalized.rewardType === "LOYALTY_REWARD") await assertLoyaltyEnabled(vendorId);
  await validateCandidate({ vendorId, ...normalized, createdBy: actor, updatedBy: actor });
  return CustomerAcquisitionCampaign.create({ vendorId, ...normalized, createdBy: actor, updatedBy: actor });
}

async function findVendorCampaign(vendorId, campaignId) {
  const campaign = await CustomerAcquisitionCampaign.findOne({
    _id: requireObjectId(campaignId),
    vendorId,
  }).lean();
  if (!campaign) {
    throw new CustomerAcquisitionCampaignError("Campaign not found", "campaign_not_found", 404);
  }
  return campaign;
}

async function classifyConditionalFailure(vendorId, campaignId, expectedVersion, { locked = false } = {}) {
  const current = await CustomerAcquisitionCampaign.findOne({ _id: campaignId, vendorId })
    .select("configurationVersion successfulRegistrationCount")
    .lean();
  if (!current) throw new CustomerAcquisitionCampaignError("Campaign not found", "campaign_not_found", 404);
  if (Number(current.configurationVersion) !== expectedVersion) {
    throw new CustomerAcquisitionCampaignError(
      "Campaign was changed by another request",
      "campaign_version_conflict",
      409,
      { currentVersion: Number(current.configurationVersion) }
    );
  }
  if (locked && Number(current.successfulRegistrationCount) > 0) {
    throw new CustomerAcquisitionCampaignError(
      "Reward configuration is locked after the first successful registration",
      "campaign_configuration_locked",
      409
    );
  }
  throw new CustomerAcquisitionCampaignError("Campaign update conflict", "campaign_update_conflict", 409);
}

async function updateCampaign({ vendorId, campaignId, input, actor }) {
  const id = requireObjectId(campaignId);
  const expectedVersion = requireConfigurationVersion(input?.configurationVersion);
  const editableInput = { ...(input || {}) };
  delete editableInput.configurationVersion;
  const changes = normalizeCampaignInput(editableInput, { partial: true });
  const current = await findVendorCampaign(vendorId, id);
  if (Number(current.configurationVersion) !== expectedVersion) {
    return classifyConditionalFailure(vendorId, id, expectedVersion);
  }

  const lockedFields = Object.keys(changes).filter((field) => LOCKED_AFTER_REGISTRATION.has(field));
  if (Number(current.successfulRegistrationCount) > 0 && lockedFields.length) {
    throw new CustomerAcquisitionCampaignError(
      "Reward configuration is locked after the first successful registration",
      "campaign_configuration_locked",
      409,
      { fields: lockedFields }
    );
  }
  const candidate = { ...current, ...changes, updatedBy: actor };
  if (candidate.rewardType === "LOYALTY_REWARD" &&
      lockedFields.some((field) => ["rewardType", "loyaltyPoints"].includes(field))) {
    await assertLoyaltyEnabled(vendorId);
  }
  await validateCandidate(candidate);

  const filter = { _id: id, vendorId, configurationVersion: expectedVersion };
  if (lockedFields.length) filter.successfulRegistrationCount = 0;
  const campaign = await CustomerAcquisitionCampaign.findOneAndUpdate(
    filter,
    { $set: { ...changes, updatedBy: actor }, $inc: { configurationVersion: 1 } },
    { new: true, runValidators: true }
  );
  if (!campaign) {
    return classifyConditionalFailure(vendorId, id, expectedVersion, { locked: lockedFields.length > 0 });
  }
  return campaign;
}

async function setCampaignPaused({ vendorId, campaignId, isPaused, configurationVersion, actor }) {
  const id = requireObjectId(campaignId);
  const expectedVersion = requireConfigurationVersion(configurationVersion);
  const campaign = await CustomerAcquisitionCampaign.findOneAndUpdate(
    { _id: id, vendorId, configurationVersion: expectedVersion },
    { $set: { isPaused, updatedBy: actor }, $inc: { configurationVersion: 1 } },
    { new: true, runValidators: true }
  );
  if (!campaign) return classifyConditionalFailure(vendorId, id, expectedVersion);
  return campaign;
}

async function deleteCampaign({ vendorId, campaignId, configurationVersion }) {
  const id = requireObjectId(campaignId);
  const expectedVersion = requireConfigurationVersion(configurationVersion);
  const campaign = await CustomerAcquisitionCampaign.findOneAndDelete({
    _id: id,
    vendorId,
    configurationVersion: expectedVersion,
    successfulRegistrationCount: 0,
  });
  if (campaign) return campaign;

  const current = await CustomerAcquisitionCampaign.findOne({ _id: id, vendorId })
    .select("configurationVersion successfulRegistrationCount")
    .lean();
  if (!current) throw new CustomerAcquisitionCampaignError("Campaign not found", "campaign_not_found", 404);
  if (Number(current.configurationVersion) !== expectedVersion) {
    throw new CustomerAcquisitionCampaignError("Campaign was changed by another request", "campaign_version_conflict", 409);
  }
  throw new CustomerAcquisitionCampaignError(
    "Campaigns with successful registrations cannot be deleted",
    "campaign_delete_locked",
    409
  );
}

async function listCampaigns({ vendorId, search = "", status = "", page = 1, limit = 25, now = new Date() }) {
  const normalizedStatus = String(status || "").trim().toUpperCase();
  if (normalizedStatus && !CAMPAIGN_STATUSES.includes(normalizedStatus)) {
    throw new CustomerAcquisitionCampaignError("Campaign status filter is invalid", "invalid_campaign_status");
  }
  const normalizedSearch = cleanText(search, 100, "Search", { optional: true });
  const escapedSearch = normalizedSearch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const filter = {
    vendorId,
    ...(normalizedSearch ? { name: { $regex: escapedSearch, $options: "i" } } : {}),
    ...(normalizedStatus ? statusFilter(normalizedStatus, getIstDateKey(now)) : {}),
  };
  const [campaigns, total] = await Promise.all([
    CustomerAcquisitionCampaign.find(filter)
      .sort({ createdAt: -1, _id: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    CustomerAcquisitionCampaign.countDocuments(filter),
  ]);
  return {
    campaigns: campaigns.map((campaign) => serializeCampaign(campaign, { now })),
    pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
  };
}

module.exports = {
  CAMPAIGN_STATUSES,
  CustomerAcquisitionCampaignError,
  createCampaign,
  deleteCampaign,
  deriveCampaignStatus,
  findVendorCampaign,
  listCampaigns,
  normalizeCampaignInput,
  serializeCampaign,
  setCampaignPaused,
  statusFilter,
  updateCampaign,
};
