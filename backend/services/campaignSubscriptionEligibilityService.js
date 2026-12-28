const VendorSubscription = require("../models/VendorSubscription");

async function getCampaignSubscriptionEligibility(vendorId, { now = new Date(), session = null } = {}) {
  const query = VendorSubscription.findOne({ vendorId }).populate("planId");
  if (session) query.session(session);
  const subscription = await query;
  const plan = subscription?.planId;
  if (!subscription || !plan) return { eligible: false, reason: "subscription_missing" };
  if (subscription.active !== true || plan.active === false) {
    return { eligible: false, reason: "subscription_inactive" };
  }
  if (subscription.expiryDate && new Date(subscription.expiryDate) < now) {
    return { eligible: false, reason: "subscription_expired" };
  }
  return { eligible: true, reason: "eligible" };
}

function requireCampaignSubscriptionEligibility() {
  return async (req, res, next) => {
    try {
      const eligibility = await getCampaignSubscriptionEligibility(req.vendorWriteAuth?.vendorId);
      req.campaignSubscriptionEligibility = eligibility;
      if (!eligibility.eligible) {
        return res.status(403).json({
          success: false,
          code: eligibility.reason,
          message: "Customer Acquisition Campaigns require an active subscription",
        });
      }
      return next();
    } catch (error) {
      console.error("Campaign subscription eligibility failed", { code: error?.code || "unknown" });
      return res.status(500).json({
        success: false,
        code: "campaign_subscription_check_failed",
        message: "Unable to verify campaign access",
      });
    }
  };
}

module.exports = {
  getCampaignSubscriptionEligibility,
  requireCampaignSubscriptionEligibility,
};
