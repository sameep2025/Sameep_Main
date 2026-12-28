const crypto = require("crypto");
const CustomerAcquisitionCampaign = require("../models/CustomerAcquisitionCampaign");
const DummyVendor = require("../models/DummyVendor");
const VendorLoyaltyRule = require("../models/VendorLoyaltyRule");
const { getCampaignSubscriptionEligibility } = require("./campaignSubscriptionEligibilityService");
const { deriveCampaignStatus } = require("./customerAcquisitionCampaignService");
const { normalizedPublicId } = require("../utils/campaignPublicUrl");

const CAMPAIGN_CONSENT_VERSION = "campaign-consent-v1";
const CAMPAIGN_CONSENT_TEXT = "I consent to this business using my details for this campaign registration.";
const CAMPAIGN_CONSENT_TEXT_HASH = crypto
  .createHash("sha256")
  .update(CAMPAIGN_CONSENT_TEXT)
  .digest("hex");

class PublicCampaignError extends Error {
  constructor(message, code, statusCode = 400) {
    super(message);
    this.name = "PublicCampaignError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

async function resolvePublicCampaign(publicId, { now = new Date() } = {}) {
  const campaign = await CustomerAcquisitionCampaign.findOne({ publicId: normalizedPublicId(publicId) }).lean();
  if (!campaign) throw new PublicCampaignError("Campaign not found", "campaign_not_found", 404);
  const vendor = await DummyVendor.findById(campaign.vendorId)
    .select("businessName logoUrl subdomain status")
    .lean();
  if (!vendor?.subdomain || ["Inactive", "Rejected"].includes(vendor.status)) {
    throw new PublicCampaignError("Campaign not found", "campaign_not_found", 404);
  }

  const status = deriveCampaignStatus(campaign, { now });
  let registrationAvailable = status === "ACTIVE";
  let availability = status;
  if (registrationAvailable) {
    const subscription = await getCampaignSubscriptionEligibility(campaign.vendorId, { now });
    if (!subscription.eligible) {
      registrationAvailable = false;
      availability = "UNAVAILABLE";
    } else if (campaign.rewardType === "LOYALTY_REWARD") {
      const loyaltyEnabled = await VendorLoyaltyRule.exists({ vendorId: campaign.vendorId, isEnabled: true });
      if (!loyaltyEnabled) {
        registrationAvailable = false;
        availability = "UNAVAILABLE";
      }
    }
  }
  return { campaign, vendor, status, registrationAvailable, availability };
}

function publicCampaignData(resolved) {
  const { campaign, vendor, status, registrationAvailable, availability } = resolved;
  const loyaltyPoints = campaign.rewardType === "LOYALTY_REWARD"
    ? Number(campaign.loyaltyPoints)
    : null;
  return {
    publicId: campaign.publicId,
    name: campaign.name,
    description: campaign.description || "",
    business: {
      name: vendor.businessName,
      logoUrl: vendor.logoUrl || "",
    },
    status,
    registrationAvailable,
    availability,
    registrationStartDate: campaign.registrationStartDate,
    registrationEndDate: campaign.registrationEndDate,
    reward: {
      type: campaign.rewardType,
      loyaltyPoints,
      discountPercent: campaign.rewardType === "PERCENTAGE_DISCOUNT"
        ? Number(campaign.discountPercent)
        : null,
      equivalentMonetaryValue: loyaltyPoints,
      validFromDate: campaign.rewardValidFromDate,
      validUntilDate: campaign.rewardValidUntilDate,
    },
    consent: {
      required: true,
      version: CAMPAIGN_CONSENT_VERSION,
      text: CAMPAIGN_CONSENT_TEXT,
      textHash: CAMPAIGN_CONSENT_TEXT_HASH,
    },
    whatsappConfirmationAvailable: campaign.whatsappConfirmationEnabled === true,
  };
}

module.exports = {
  CAMPAIGN_CONSENT_TEXT,
  CAMPAIGN_CONSENT_TEXT_HASH,
  CAMPAIGN_CONSENT_VERSION,
  PublicCampaignError,
  publicCampaignData,
  resolvePublicCampaign,
};
