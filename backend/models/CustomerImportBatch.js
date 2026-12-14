const mongoose = require("mongoose");

const ImportCountsSchema = new mongoose.Schema({
  totalRows: { type: Number, min: 0, default: 0 },
  newVendorCustomers: { type: Number, min: 0, default: 0 },
  enrichedProfiles: { type: Number, min: 0, default: 0 },
  unchangedRecords: { type: Number, min: 0, default: 0 },
  duplicateRows: { type: Number, min: 0, default: 0 },
  invalidRows: { type: Number, min: 0, default: 0 },
  failedRows: { type: Number, min: 0, default: 0 },
}, { _id: false });

const CustomerImportBatchSchema = new mongoose.Schema({
  vendorId: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
  previewId: { type: mongoose.Schema.Types.ObjectId, required: true, unique: true },
  originalFilename: { type: String, trim: true, maxlength: 240, required: true },
  adminActorId: { type: String, trim: true, maxlength: 120, required: true },
  adminActorName: { type: String, trim: true, maxlength: 160, default: "YNOT Admin" },
  adminSessionId: { type: String, trim: true, maxlength: 120, required: true },
  reason: { type: String, trim: true, maxlength: 500, default: "" },
  status: {
    type: String,
    enum: ["PROCESSING", "COMPLETED", "PARTIALLY_COMPLETED", "FAILED"],
    required: true,
    default: "PROCESSING",
    index: true,
  },
  counts: { type: ImportCountsSchema, default: () => ({}) },
  startedAt: { type: Date, default: Date.now },
  completedAt: { type: Date, default: null },
  lastError: { type: String, trim: true, maxlength: 1000, default: "" },
}, { timestamps: true });

CustomerImportBatchSchema.index({ vendorId: 1, completedAt: -1, _id: -1 });

module.exports = mongoose.model("CustomerImportBatch", CustomerImportBatchSchema);
