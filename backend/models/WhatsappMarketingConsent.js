const mongoose = require("mongoose");

const consentHistorySchema = new mongoose.Schema(
  {
    status: { type: String, enum: ["OPTED_IN", "OPTED_OUT"], required: true },
    source: {
      type: String,
      enum: ["CUSTOMER_PORTAL", "VENDOR_RECORDED", "BULK_VENDOR_RECORDED", "IMPORT", "META_OPT_OUT"],
      required: true,
    },
    actorType: { type: String, enum: ["OWNER", "ADMIN", "CUSTOMER", "SYSTEM"], default: "SYSTEM" },
    actorId: { type: String, trim: true, maxlength: 120, default: "" },
    actorName: { type: String, trim: true, maxlength: 160, default: "" },
    recordedAt: { type: Date, required: true },
    note: { type: String, trim: true, maxlength: 240, default: "" },
  },
  { _id: false }
);

const whatsappMarketingConsentSchema = new mongoose.Schema(
  {
    vendorId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "DummyVendor",
      required: true,
      index: true,
    },
    customerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Customer",
      required: true,
      index: true,
    },
    status: {
      type: String,
      enum: ["UNKNOWN", "OPTED_IN", "OPTED_OUT"],
      default: "UNKNOWN",
      required: true,
    },
    source: {
      type: String,
      enum: ["UNKNOWN", "CUSTOMER_PORTAL", "VENDOR_RECORDED", "BULK_VENDOR_RECORDED", "IMPORT", "META_OPT_OUT"],
      default: "UNKNOWN",
      required: true,
    },
    capturedAt: { type: Date, default: null },
    note: { type: String, default: "", trim: true, maxlength: 240 },
    history: { type: [consentHistorySchema], default: [] },
    lastBulkOperationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "WhatsappMarketingConsentBulkOperation",
      default: null,
    },
  },
  { timestamps: true }
);

whatsappMarketingConsentSchema.index(
  { vendorId: 1, customerId: 1 },
  { unique: true, name: "whatsapp_marketing_consent_vendor_customer_unique" }
);

module.exports = mongoose.model("WhatsappMarketingConsent", whatsappMarketingConsentSchema);

