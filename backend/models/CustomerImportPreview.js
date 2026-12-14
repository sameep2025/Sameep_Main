const mongoose = require("mongoose");

const PreviewRowSchema = new mongoose.Schema({
  rowNumber: { type: Number, required: true },
  name: { type: String, required: true, maxlength: 100 },
  mobile: { type: String, required: true, maxlength: 10 },
  fullNumber: { type: String, required: true, maxlength: 12 },
  birthdayMonthDay: { type: String, default: "", maxlength: 5 },
  anniversaryMonthDay: { type: String, default: "", maxlength: 5 },
  classification: {
    type: String,
    enum: ["NEW_VENDOR_CUSTOMER", "ENRICH_PROFILE", "UNCHANGED"],
    required: true,
  },
}, { _id: false });

const PreviewErrorSchema = new mongoose.Schema({
  rowNumber: { type: Number, required: true },
  name: { type: String, default: "", maxlength: 160 },
  mobile: { type: String, default: "", maxlength: 80 },
  message: { type: String, required: true, maxlength: 500 },
}, { _id: false });

const CustomerImportPreviewSchema = new mongoose.Schema({
  vendorId: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
  adminActorId: { type: String, required: true, maxlength: 120 },
  adminActorName: { type: String, default: "YNOT Admin", maxlength: 160 },
  adminSessionId: { type: String, required: true, maxlength: 120 },
  confirmationTokenHash: { type: String, required: true, select: false },
  originalFilename: { type: String, required: true, maxlength: 240 },
  totalRows: { type: Number, min: 0, required: true },
  duplicateRows: { type: Number, min: 0, default: 0 },
  rows: { type: [PreviewRowSchema], default: [] },
  rowErrors: { type: [PreviewErrorSchema], default: [] },
  expiresAt: { type: Date, required: true },
}, { timestamps: true });

CustomerImportPreviewSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
CustomerImportPreviewSchema.index({ vendorId: 1, adminSessionId: 1, createdAt: -1 });

module.exports = mongoose.model("CustomerImportPreview", CustomerImportPreviewSchema);
