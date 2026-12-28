const mongoose = require("mongoose");
const LoyaltyLedger = require("../models/LoyaltyLedger");
const VendorLoyaltyRule = require("../models/VendorLoyaltyRule");

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

class CampaignLoyaltyAllocationError extends Error {
  constructor(message, code, statusCode = 400) {
    super(message);
    this.name = "CampaignLoyaltyAllocationError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

function requireObjectId(value, label) {
  if (!mongoose.Types.ObjectId.isValid(value)) {
    throw new CampaignLoyaltyAllocationError(`${label} is invalid`, "invalid_campaign_loyalty_identity");
  }
  return new mongoose.Types.ObjectId(value);
}

function parseIstDateBoundary(value, label, { endOfDay = false } = {}) {
  if (value == null || value === "") return null;

  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) {
      throw new CampaignLoyaltyAllocationError(`${label} is invalid`, "invalid_campaign_loyalty_date");
    }
    return new Date(value.getTime());
  }

  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value).trim());
  if (!match) {
    throw new CampaignLoyaltyAllocationError(
      `${label} must be a YYYY-MM-DD date or Date instance`,
      "invalid_campaign_loyalty_date"
    );
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const utcDate = new Date(Date.UTC(year, month - 1, day));
  if (
    utcDate.getUTCFullYear() !== year ||
    utcDate.getUTCMonth() !== month - 1 ||
    utcDate.getUTCDate() !== day
  ) {
    throw new CampaignLoyaltyAllocationError(`${label} is invalid`, "invalid_campaign_loyalty_date");
  }

  const start = Date.UTC(year, month - 1, day) - IST_OFFSET_MS;
  return new Date(endOfDay ? start + 24 * 60 * 60 * 1000 - 1 : start);
}

function sameOptionalDate(left, right) {
  if (!left && !right) return true;
  if (!left || !right) return false;
  return new Date(left).getTime() === new Date(right).getTime();
}

function isSameCredit(existing, requested) {
  return (
    String(existing.vendorId) === String(requested.vendorId) &&
    String(existing.customerId) === String(requested.customerId) &&
    String(existing.campaignRegistrationId) === String(requested.campaignRegistrationId) &&
    existing.sourceType === "CAMPAIGN" &&
    existing.type === "EARN" &&
    Number(existing.points) === requested.points &&
    sameOptionalDate(existing.validFrom, requested.validFrom) &&
    sameOptionalDate(existing.expiryDate, requested.expiryDate)
  );
}

function conflictingCreditError() {
  return new CampaignLoyaltyAllocationError(
    "Campaign registration already has a different loyalty credit",
    "campaign_loyalty_credit_conflict",
    409
  );
}

async function findExistingCredit(campaignRegistrationId, session) {
  const query = LoyaltyLedger.findOne({
    sourceType: "CAMPAIGN",
    type: "EARN",
    campaignRegistrationId,
  });
  if (session) query.session(session);
  return query;
}

async function allocateCampaignLoyaltyCredit({
  vendorId,
  customerId,
  campaignRegistrationId,
  points,
  validFrom = null,
  expiryDate = null,
  session = null,
} = {}) {
  const normalized = {
    vendorId: requireObjectId(vendorId, "Vendor"),
    customerId: requireObjectId(customerId, "Customer"),
    campaignRegistrationId: requireObjectId(campaignRegistrationId, "Campaign registration"),
    points,
    validFrom: parseIstDateBoundary(validFrom, "Valid-from date"),
    expiryDate: parseIstDateBoundary(expiryDate, "Expiry date", { endOfDay: true }),
  };

  if (!Number.isSafeInteger(points) || points <= 0) {
    throw new CampaignLoyaltyAllocationError(
      "Campaign loyalty points must be a positive integer",
      "invalid_campaign_loyalty_points"
    );
  }
  if (normalized.validFrom && normalized.expiryDate && normalized.expiryDate < normalized.validFrom) {
    throw new CampaignLoyaltyAllocationError(
      "Campaign loyalty cannot expire before it becomes valid",
      "invalid_campaign_loyalty_period"
    );
  }

  const ruleQuery = VendorLoyaltyRule.findOne({ vendorId: normalized.vendorId, isEnabled: true });
  if (session) ruleQuery.session(session);
  const rule = await ruleQuery.lean();
  if (!rule) {
    throw new CampaignLoyaltyAllocationError(
      "Loyalty rewards are not enabled for this vendor",
      "campaign_loyalty_disabled",
      409
    );
  }

  const existing = await findExistingCredit(normalized.campaignRegistrationId, session);
  if (existing) {
    if (!isSameCredit(existing, normalized)) throw conflictingCreditError();
    return { credit: existing, created: false };
  }

  const payload = {
    ...normalized,
    sourceType: "CAMPAIGN",
    type: "EARN",
    remainingPoints: points,
  };

  try {
    const credit = session
      ? (await LoyaltyLedger.create([payload], { session }))[0]
      : await LoyaltyLedger.create(payload);
    return { credit, created: true };
  } catch (error) {
    if (error?.code !== 11000 || session) throw error;

    const duplicate = await findExistingCredit(normalized.campaignRegistrationId, null);
    if (!duplicate || !isSameCredit(duplicate, normalized)) throw conflictingCreditError();
    return { credit: duplicate, created: false };
  }
}

module.exports = {
  CampaignLoyaltyAllocationError,
  allocateCampaignLoyaltyCredit,
  parseIstDateBoundary,
};
