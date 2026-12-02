const mongoose = require("mongoose");

const BASE_UNITS = Object.freeze(["ml", "g", "pcs"]);
const PRODUCT_STATUSES = Object.freeze(["ACTIVE", "ARCHIVED"]);
const MAX_STOCK_QUANTITY = 10_000_000;
const MAX_PACKAGE_SIZE = 1_000_000;
const MAX_PACKAGE_PRICE_PAISE = 100_000_000;

function normalizeInventoryProductName(value) {
  return String(value || "")
    .normalize("NFKC")
    .trim()
    .replace(/\s+/g, " ")
    .toLocaleLowerCase("en-IN");
}

function isSafeIntegerBetween(value, min, max) {
  return Number.isSafeInteger(value) && value >= min && value <= max;
}

const InventoryProductSchema = new mongoose.Schema(
  {
    vendorId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "DummyVendor",
      required: true,
      immutable: true,
      index: true,
    },
    name: { type: String, required: true, trim: true, maxlength: 160 },
    normalizedName: {
      type: String,
      required: true,
      immutable: false,
      maxlength: 160,
    },
    category: { type: String, trim: true, maxlength: 100, default: "" },
    baseUnit: { type: String, enum: BASE_UNITS, required: true },
    packageSizeBaseUnits: {
      type: Number,
      required: true,
      validate: {
        validator: (value) => isSafeIntegerBetween(value, 1, MAX_PACKAGE_SIZE),
        message: `packageSizeBaseUnits must be an integer from 1 to ${MAX_PACKAGE_SIZE}`,
      },
    },
    packageLabel: { type: String, trim: true, maxlength: 80, default: "" },
    lowStockThresholdBaseUnits: {
      type: Number,
      default: 0,
      validate: {
        validator: (value) => isSafeIntegerBetween(value, 0, MAX_STOCK_QUANTITY),
        message: `lowStockThresholdBaseUnits must be an integer from 0 to ${MAX_STOCK_QUANTITY}`,
      },
    },
    retailEnabled: { type: Boolean, default: false },
    retailPricePaise: {
      type: Number,
      default: null,
      validate: {
        validator: (value) =>
          value === null || isSafeIntegerBetween(value, 0, MAX_PACKAGE_PRICE_PAISE),
        message: `retailPricePaise must be integer paise from 0 to ${MAX_PACKAGE_PRICE_PAISE}`,
      },
    },
    gstRateBps: {
      type: Number,
      default: 0,
      validate: {
        validator: (value) => Number.isInteger(value) && value >= 0 && value <= 10000,
        message: "gstRateBps must be an integer from 0 to 10000",
      },
    },
    hsn: {
      type: String,
      trim: true,
      maxlength: 8,
      default: "",
      validate: {
        validator: (value) => value === "" || /^\d{4}(?:\d{2}){0,2}$/.test(value),
        message: "hsn must contain 4, 6, or 8 digits",
      },
    },
    status: {
      type: String,
      enum: PRODUCT_STATUSES,
      default: "ACTIVE",
      required: true,
      index: true,
    },
    archivedAt: { type: Date, default: null },
    audit: {
      createdByType: { type: String, enum: ["VENDOR", "ADMIN", "SYSTEM"], default: "SYSTEM" },
      createdById: { type: String, trim: true, maxlength: 80, default: "" },
      updatedByType: { type: String, enum: ["VENDOR", "ADMIN", "SYSTEM"], default: "SYSTEM" },
      updatedById: { type: String, trim: true, maxlength: 80, default: "" },
    },
  },
  { timestamps: true, minimize: false }
);

InventoryProductSchema.pre("validate", function normalizeAndValidateProduct(next) {
  this.normalizedName = normalizeInventoryProductName(this.name);
  if (!this.normalizedName) {
    this.invalidate("name", "Product name is required");
  }
  if (this.retailEnabled && this.retailPricePaise === null) {
    this.invalidate("retailPricePaise", "Retail price is required when retail is enabled");
  }
  if (this.status === "ARCHIVED" && !this.archivedAt) this.archivedAt = new Date();
  if (this.status === "ACTIVE") this.archivedAt = null;
  next();
});

InventoryProductSchema.index(
  { vendorId: 1, normalizedName: 1 },
  { unique: true, name: "inventory_product_vendor_name_unique" }
);
InventoryProductSchema.index(
  { vendorId: 1, status: 1, category: 1, name: 1 },
  { name: "inventory_product_vendor_catalog" }
);

InventoryProductSchema.statics.constants = {
  BASE_UNITS,
  PRODUCT_STATUSES,
  MAX_STOCK_QUANTITY,
  MAX_PACKAGE_SIZE,
  MAX_PACKAGE_PRICE_PAISE,
};
InventoryProductSchema.statics.normalizeName = normalizeInventoryProductName;

module.exports = mongoose.model("InventoryProduct", InventoryProductSchema);
module.exports.normalizeInventoryProductName = normalizeInventoryProductName;
module.exports.constants = InventoryProductSchema.statics.constants;
