const mongoose = require("mongoose");

const ExpenseAuditEventSchema = new mongoose.Schema(
  {
    vendorId: { type: mongoose.Schema.Types.ObjectId, required: true, immutable: true, index: true },
    expenseId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "ExpenseRecord",
      required: true,
      immutable: true,
      index: true,
    },
    eventType: { type: String, enum: ["CREATED", "UPDATED", "DELETED"], required: true, immutable: true },
    actor: {
      type: { type: String, enum: ["VENDOR", "ADMIN", "SYSTEM"], required: true },
      id: { type: String, trim: true, maxlength: 80, default: "" },
    },
    before: { type: mongoose.Schema.Types.Mixed, default: null, immutable: true },
    after: { type: mongoose.Schema.Types.Mixed, default: null, immutable: true },
  },
  { timestamps: { createdAt: true, updatedAt: false }, minimize: false }
);

ExpenseAuditEventSchema.index(
  { vendorId: 1, expenseId: 1, createdAt: -1 },
  { name: "expense_audit_vendor_expense_history" }
);

module.exports = mongoose.model("ExpenseAuditEvent", ExpenseAuditEventSchema);

