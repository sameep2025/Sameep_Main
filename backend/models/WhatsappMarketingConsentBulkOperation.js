const mongoose = require("mongoose");

const bulkConsentCountsSchema = new mongoose.Schema({
  selected: { type: Number, min: 0, default: 0 },
  alreadyOptedIn: { type: Number, min: 0, default: 0 },
  consentRecorded: { type: Number, min: 0, default: 0 },
  optedOut: { type: Number, min: 0, default: 0 },
  invalid: { type: Number, min: 0, default: 0 },
  failed: { type: Number, min: 0, default: 0 },
  finalEligible: { type: Number, min: 0, default: 0 },
}, { _id: false });

const whatsappMarketingConsentBulkOperationSchema = new mongoose.Schema({
  vendorId: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
  operationKey: { type: String, required: true, trim: true, maxlength: 100 },
  actorType: { type: String, enum: ["OWNER", "ADMIN"], required: true },
  actorId: { type: String, required: true, trim: true, maxlength: 120 },
  actorName: { type: String, trim: true, maxlength: 160, default: "" },
  authMethod: { type: String, trim: true, maxlength: 40, default: "" },
  status: {
    type: String,
    enum: ["PROCESSING", "COMPLETED", "PARTIALLY_COMPLETED", "FAILED"],
    default: "PROCESSING",
    required: true,
  },
  selectionSummary: {
    mode: { type: String, enum: ["EXPLICIT", "ALL_MATCHING"], required: true },
    search: { type: String, trim: true, maxlength: 100, default: "" },
  },
  counts: { type: bulkConsentCountsSchema, default: () => ({}) },
  startedAt: { type: Date, default: Date.now },
  completedAt: { type: Date, default: null },
  lastError: { type: String, trim: true, maxlength: 500, default: "" },
}, { timestamps: true });

whatsappMarketingConsentBulkOperationSchema.index(
  { vendorId: 1, operationKey: 1 },
  { unique: true, name: "whatsapp_marketing_bulk_consent_vendor_operation_unique" }
);
whatsappMarketingConsentBulkOperationSchema.index({ vendorId: 1, createdAt: -1 });

module.exports = mongoose.model(
  "WhatsappMarketingConsentBulkOperation",
  whatsappMarketingConsentBulkOperationSchema
);
