const crypto = require("crypto");
const mongoose = require("mongoose");
const { isValidDateKey } = require("../utils/campaignDate");

const REWARD_TYPES = Object.freeze(["LOYALTY_REWARD", "PERCENTAGE_DISCOUNT"]);

const actorSchema = new mongoose.Schema(
  {
    actorType: { type: String, enum: ["OWNER", "ADMIN", "STAFF"], required: true },
    actorId: { type: String, trim: true, maxlength: 80, required: true },
    actorName: { type: String, trim: true, maxlength: 160, required: true },
    designation: { type: String, trim: true, maxlength: 100, default: "" },
    authMethod: { type: String, trim: true, maxlength: 40, required: true },
  },
  { _id: false }
);

function dateKeyField(label) {
  return {
    type: String,
    required: true,
    validate: {
      validator: isValidDateKey,
      message: `${label} must be a valid YYYY-MM-DD date`,
    },
  };
}

const campaignSchema = new mongoose.Schema(
  {
    vendorId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "DummyVendor",
      required: true,
      immutable: true,
    },
    publicId: {
      type: String,
      required: true,
      immutable: true,
      default: () => `cmp_${crypto.randomBytes(12).toString("hex")}`,
      match: /^cmp_[a-f0-9]{24}$/,
    },
    name: { type: String, trim: true, maxlength: 160, required: true },
    description: { type: String, trim: true, maxlength: 2000, default: "" },
    registrationStartDate: dateKeyField("Registration start date"),
    registrationEndDate: dateKeyField("Registration end date"),
    rewardType: { type: String, enum: REWARD_TYPES, required: true },
    loyaltyPoints: { type: Number, default: null },
    discountPercent: { type: Number, default: null },
    rewardValidFromDate: dateKeyField("Reward valid-from date"),
    rewardValidUntilDate: dateKeyField("Reward valid-until date"),
    isPaused: { type: Boolean, default: false, required: true },
    whatsappConfirmationEnabled: { type: Boolean, default: false, required: true },
    successfulRegistrationCount: { type: Number, min: 0, default: 0, required: true },
    configurationVersion: { type: Number, min: 1, default: 1, required: true },
    createdBy: { type: actorSchema, required: true, immutable: true },
    updatedBy: { type: actorSchema, required: true },
  },
  { timestamps: true, minimize: false }
);

campaignSchema.pre("validate", function validateCampaignConfiguration(next) {
  if (this.registrationStartDate && this.registrationEndDate &&
      this.registrationEndDate < this.registrationStartDate) {
    this.invalidate("registrationEndDate", "Registration end date cannot be before its start date");
  }
  if (this.rewardValidFromDate && this.rewardValidUntilDate &&
      this.rewardValidUntilDate < this.rewardValidFromDate) {
    this.invalidate("rewardValidUntilDate", "Reward valid-until date cannot be before its valid-from date");
  }

  if (this.rewardType === "LOYALTY_REWARD") {
    if (!Number.isSafeInteger(this.loyaltyPoints) || this.loyaltyPoints <= 0) {
      this.invalidate("loyaltyPoints", "Loyalty reward points must be a positive integer");
    }
    if (this.discountPercent !== null && this.discountPercent !== undefined) {
      this.invalidate("discountPercent", "Loyalty Reward campaigns cannot define a discount percentage");
    }
  } else if (this.rewardType === "PERCENTAGE_DISCOUNT") {
    const percent = Number(this.discountPercent);
    if (!Number.isFinite(percent) || percent <= 0 || percent > 100 ||
        Math.round(percent * 100) !== percent * 100) {
      this.invalidate("discountPercent", "Discount percentage must be greater than zero and at most 100 with up to two decimals");
    }
    if (this.loyaltyPoints !== null && this.loyaltyPoints !== undefined) {
      this.invalidate("loyaltyPoints", "Percentage Discount campaigns cannot define loyalty points");
    }
  }

  if (!Number.isSafeInteger(this.successfulRegistrationCount) || this.successfulRegistrationCount < 0) {
    this.invalidate("successfulRegistrationCount", "Successful registration count is invalid");
  }
  if (!Number.isSafeInteger(this.configurationVersion) || this.configurationVersion < 1) {
    this.invalidate("configurationVersion", "Configuration version is invalid");
  }
  next();
});

campaignSchema.index({ publicId: 1 }, { unique: true, name: "customer_acquisition_campaign_public_id_unique" });
campaignSchema.index(
  { vendorId: 1, createdAt: -1, _id: -1 },
  { name: "customer_acquisition_campaign_vendor_listing" }
);
campaignSchema.index(
  { vendorId: 1, registrationStartDate: 1, registrationEndDate: 1, isPaused: 1 },
  { name: "customer_acquisition_campaign_vendor_lifecycle" }
);

campaignSchema.statics.constants = { REWARD_TYPES };

module.exports = mongoose.model("CustomerAcquisitionCampaign", campaignSchema);
