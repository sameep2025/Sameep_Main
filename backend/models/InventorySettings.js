const mongoose = require("mongoose");

const INVENTORY_STATUSES = Object.freeze(["DISABLED", "ACTIVE", "PAUSED"]);

const InventorySettingsSchema = new mongoose.Schema(
  {
    vendorId: { type: mongoose.Schema.Types.ObjectId, required: true, immutable: true },
    status: { type: String, enum: INVENTORY_STATUSES, default: "DISABLED", required: true },
    activatedAt: { type: Date, default: null },
    pausedAt: { type: Date, default: null },
    resumedAt: { type: Date, default: null },
    version: {
      type: Number,
      default: 0,
      min: 0,
      validate: { validator: Number.isSafeInteger, message: "version must be a safe integer" },
    },
    audit: {
      updatedByType: { type: String, enum: ["VENDOR", "ADMIN", "SYSTEM"], default: "SYSTEM" },
      updatedById: { type: String, trim: true, maxlength: 80, default: "" },
    },
  },
  { timestamps: true, minimize: false }
);

InventorySettingsSchema.index(
  { vendorId: 1 },
  { unique: true, name: "inventory_settings_vendor_unique" }
);

InventorySettingsSchema.statics.getStatusForVendor = async function getStatusForVendor(
  vendorId,
  { session = null } = {}
) {
  const query = this.findOne({ vendorId }).select("status").lean();
  if (session) query.session(session);
  const settings = await query;
  return settings?.status || "DISABLED";
};
InventorySettingsSchema.statics.constants = { INVENTORY_STATUSES };

module.exports = mongoose.model("InventorySettings", InventorySettingsSchema);
