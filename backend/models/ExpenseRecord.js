const mongoose = require("mongoose");

const EXPENSE_STATUSES = Object.freeze(["ACTIVE", "DELETED"]);
const MAX_EXPENSE_AMOUNT_PAISE = 100_000_000_000;

const ExpenseRecordSchema = new mongoose.Schema(
  {
    vendorId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "DummyVendor",
      required: true,
      immutable: true,
      index: true,
    },
    expenseDate: { type: Date, required: true },
    expenseDateKey: {
      type: String,
      required: true,
      match: /^\d{4}-(0[1-9]|1[0-2])-([0-2]\d|3[01])$/,
    },
    categoryId: { type: String, required: true, trim: true, maxlength: 80 },
    customCategoryId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "ExpenseCategory",
      default: null,
    },
    categoryNameSnapshot: { type: String, required: true, trim: true, maxlength: 100 },
    amountPaise: {
      type: Number,
      required: true,
      validate: {
        validator: (value) =>
          Number.isSafeInteger(value) && value > 0 && value <= MAX_EXPENSE_AMOUNT_PAISE,
        message: `Amount must be positive integer paise up to ${MAX_EXPENSE_AMOUNT_PAISE}`,
      },
    },
    notes: { type: String, trim: true, maxlength: 500, default: "" },
    status: { type: String, enum: EXPENSE_STATUSES, required: true, default: "ACTIVE" },
    deletedAt: { type: Date, default: null },
    deletedByType: { type: String, enum: ["VENDOR", "ADMIN", "SYSTEM"], default: undefined },
    deletedById: { type: String, trim: true, maxlength: 80, default: "" },
    audit: {
      createdByType: { type: String, enum: ["VENDOR", "ADMIN", "SYSTEM"], default: "SYSTEM" },
      createdById: { type: String, trim: true, maxlength: 80, default: "" },
      updatedByType: { type: String, enum: ["VENDOR", "ADMIN", "SYSTEM"], default: "SYSTEM" },
      updatedById: { type: String, trim: true, maxlength: 80, default: "" },
    },
  },
  { timestamps: true, minimize: false }
);

ExpenseRecordSchema.index(
  { vendorId: 1, status: 1, expenseDate: -1, _id: -1 },
  { name: "expense_record_vendor_month_list" }
);
ExpenseRecordSchema.index(
  { vendorId: 1, status: 1, categoryId: 1, expenseDate: -1 },
  { name: "expense_record_vendor_category_list" }
);

ExpenseRecordSchema.statics.constants = { EXPENSE_STATUSES, MAX_EXPENSE_AMOUNT_PAISE };

module.exports = mongoose.model("ExpenseRecord", ExpenseRecordSchema);

