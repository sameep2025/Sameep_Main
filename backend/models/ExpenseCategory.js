const mongoose = require("mongoose");

const CATEGORY_STATUSES = Object.freeze(["ACTIVE", "ARCHIVED"]);

function normalizeExpenseCategoryName(value) {
  return String(value || "")
    .normalize("NFKC")
    .trim()
    .replace(/\s+/g, " ")
    .toLocaleLowerCase("en-IN");
}

const ExpenseCategorySchema = new mongoose.Schema(
  {
    vendorId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "DummyVendor",
      required: true,
      immutable: true,
      index: true,
    },
    name: { type: String, required: true, trim: true, maxlength: 100 },
    normalizedName: { type: String, required: true, maxlength: 100 },
    status: {
      type: String,
      enum: CATEGORY_STATUSES,
      required: true,
      default: "ACTIVE",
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

ExpenseCategorySchema.pre("validate", function normalizeCategory(next) {
  this.normalizedName = normalizeExpenseCategoryName(this.name);
  if (!this.normalizedName) this.invalidate("name", "Category name is required");
  if (this.status === "ARCHIVED" && !this.archivedAt) this.archivedAt = new Date();
  if (this.status === "ACTIVE") this.archivedAt = null;
  next();
});

ExpenseCategorySchema.index(
  { vendorId: 1, normalizedName: 1 },
  {
    unique: true,
    partialFilterExpression: { status: "ACTIVE" },
    name: "expense_category_vendor_active_name_unique",
  }
);
ExpenseCategorySchema.index(
  { vendorId: 1, status: 1, name: 1 },
  { name: "expense_category_vendor_list" }
);

ExpenseCategorySchema.statics.constants = { CATEGORY_STATUSES };
ExpenseCategorySchema.statics.normalizeName = normalizeExpenseCategoryName;

module.exports = mongoose.model("ExpenseCategory", ExpenseCategorySchema);
module.exports.normalizeExpenseCategoryName = normalizeExpenseCategoryName;

