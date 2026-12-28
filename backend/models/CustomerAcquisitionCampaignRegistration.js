const mongoose = require("mongoose");
const { isValidCustomerMonthDay } = require("../utils/customerOccasionDate");

const rewardSnapshotSchema = new mongoose.Schema(
  {
    campaignPublicId: { type: String, required: true },
    campaignName: { type: String, trim: true, maxlength: 160, required: true },
    registrationStartDate: { type: String, required: true },
    registrationEndDate: { type: String, required: true },
    rewardType: { type: String, enum: ["LOYALTY_REWARD", "PERCENTAGE_DISCOUNT"], required: true },
    loyaltyPoints: { type: Number, default: null },
    discountPercent: { type: Number, default: null },
    rewardValidFromDate: { type: String, required: true },
    rewardValidUntilDate: { type: String, required: true },
    configurationVersion: { type: Number, min: 1, required: true },
  },
  { _id: false }
);

const consentEvidenceSchema = new mongoose.Schema(
  {
    ipHash: { type: String, trim: true, maxlength: 128, default: "" },
    userAgent: { type: String, trim: true, maxlength: 500, default: "" },
    consentTextHash: { type: String, trim: true, maxlength: 128, required: true },
  },
  { _id: false }
);

const registrationSchema = new mongoose.Schema(
  {
    vendorId: { type: mongoose.Schema.Types.ObjectId, ref: "DummyVendor", required: true, immutable: true },
    campaignId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "CustomerAcquisitionCampaign",
      required: true,
      immutable: true,
    },
    customerId: { type: mongoose.Schema.Types.ObjectId, ref: "Customer", required: true, immutable: true },
    normalizedMobile: {
      type: String,
      required: true,
      immutable: true,
      match: /^[1-9]\d{7,14}$/,
    },
    customerNameSnapshot: { type: String, trim: true, maxlength: 100, default: "", immutable: true },
    birthdayMonthDay: {
      type: String,
      trim: true,
      default: "",
      immutable: true,
      validate: { validator: isValidCustomerMonthDay, message: "Birthday must use a valid MM/DD date" },
    },
    anniversaryMonthDay: {
      type: String,
      trim: true,
      default: "",
      immutable: true,
      validate: { validator: isValidCustomerMonthDay, message: "Anniversary must use a valid MM/DD date" },
    },
    customerClassification: {
      type: String,
      enum: ["NEW_BUSINESS_CUSTOMER", "EXISTING_BUSINESS_CUSTOMER"],
      required: true,
      immutable: true,
    },
    otpVerifiedAt: { type: Date, required: true, immutable: true },
    consentVersion: { type: String, trim: true, maxlength: 40, required: true, immutable: true },
    consentedAt: { type: Date, required: true, immutable: true },
    consentEvidence: { type: consentEvidenceSchema, required: true, immutable: true },
    campaignSnapshot: { type: rewardSnapshotSchema, required: true, immutable: true },
    loyaltyLedgerId: { type: mongoose.Schema.Types.ObjectId, ref: "LoyaltyLedger", default: null },
    registeredAt: { type: Date, required: true, default: Date.now, immutable: true },
  },
  { timestamps: true, minimize: false }
);

registrationSchema.index(
  { vendorId: 1, campaignId: 1, normalizedMobile: 1 },
  { unique: true, name: "customer_acquisition_registration_vendor_campaign_mobile_unique" }
);
registrationSchema.index(
  { vendorId: 1, campaignId: 1, registeredAt: -1, _id: -1 },
  { name: "customer_acquisition_registration_vendor_campaign_listing" }
);
registrationSchema.index(
  { loyaltyLedgerId: 1 },
  {
    unique: true,
    name: "customer_acquisition_registration_loyalty_ledger_unique",
    partialFilterExpression: { loyaltyLedgerId: { $type: "objectId" } },
  }
);

module.exports = mongoose.model("CustomerAcquisitionCampaignRegistration", registrationSchema);
