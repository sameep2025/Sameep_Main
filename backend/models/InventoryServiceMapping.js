const mongoose = require("mongoose");

const SERVICE_SOURCES = Object.freeze([
  "vendor_price_node",
  "vendor_menu_node",
  "custom_package",
]);
const MAPPING_STATUSES = Object.freeze(["ACTIVE", "INACTIVE"]);
const SERVICE_LIFECYCLE_STATES = Object.freeze(["ACTIVE", "ARCHIVED", "DELETED"]);

const InventoryServiceMappingSchema = new mongoose.Schema(
  {
    vendorId: { type: mongoose.Schema.Types.ObjectId, required: true, immutable: true, index: true },
    serviceSource: { type: String, enum: SERVICE_SOURCES, required: true, immutable: true },
    serviceId: { type: mongoose.Schema.Types.ObjectId, required: true, immutable: true },
    productId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "InventoryProduct",
      required: true,
      immutable: true,
      index: true,
    },
    defaultConsumptionBaseUnits: {
      type: Number,
      required: true,
      validate: {
        validator: (value) => Number.isSafeInteger(value) && value > 0 && value <= 10_000_000,
        message: "defaultConsumptionBaseUnits must be a positive whole number",
      },
    },
    status: { type: String, enum: MAPPING_STATUSES, default: "ACTIVE", required: true },
    serviceLifecycleState: {
      type: String,
      enum: SERVICE_LIFECYCLE_STATES,
      default: "ACTIVE",
      required: true,
    },
    productLifecycleState: {
      type: String,
      enum: ["ACTIVE", "ARCHIVED"],
      default: "ACTIVE",
      required: true,
    },
    serviceSnapshot: {
      name: { type: String, required: true, trim: true, maxlength: 300 },
      pathNames: { type: [String], default: [] },
    },
    lifecycleChangedAt: { type: Date, default: null },
    audit: {
      createdByType: { type: String, enum: ["VENDOR", "ADMIN", "SYSTEM"], default: "SYSTEM" },
      createdById: { type: String, trim: true, maxlength: 80, default: "" },
      updatedByType: { type: String, enum: ["VENDOR", "ADMIN", "SYSTEM"], default: "SYSTEM" },
      updatedById: { type: String, trim: true, maxlength: 80, default: "" },
    },
  },
  { timestamps: true, minimize: false }
);

InventoryServiceMappingSchema.index(
  { vendorId: 1, serviceSource: 1, serviceId: 1, productId: 1 },
  { unique: true, name: "inventory_service_mapping_unique" }
);
InventoryServiceMappingSchema.index(
  { vendorId: 1, serviceSource: 1, serviceId: 1, status: 1, serviceLifecycleState: 1 },
  { name: "inventory_service_mapping_service_lookup" }
);
InventoryServiceMappingSchema.index(
  { vendorId: 1, productId: 1, status: 1, productLifecycleState: 1 },
  { name: "inventory_service_mapping_product_lookup" }
);

InventoryServiceMappingSchema.statics.constants = {
  SERVICE_SOURCES,
  MAPPING_STATUSES,
  SERVICE_LIFECYCLE_STATES,
};

module.exports = mongoose.model("InventoryServiceMapping", InventoryServiceMappingSchema);
