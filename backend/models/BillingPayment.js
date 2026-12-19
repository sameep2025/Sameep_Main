const mongoose = require("mongoose");

const CollectedBySnapshotSchema = new mongoose.Schema(
  {
    actorType: { type: String, enum: ["OWNER", "ADMIN", "STAFF"], required: true },
    actorId: { type: String, trim: true, required: true },
    actorName: { type: String, trim: true, maxlength: 160, required: true },
    designation: { type: String, trim: true, maxlength: 100, default: "" },
    authMethod: {
      type: String,
      enum: ["OTP", "PASSCODE", "ADMIN_IMPERSONATION", "STAFF_PASSCODE"],
      required: true,
    },
  },
  { _id: false }
);

const BillingPaymentSchema = new mongoose.Schema(
  {
    vendorId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Vendor",
      required: true,
      immutable: true,
    },
    billingSessionId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "BillingSession",
      required: true,
      immutable: true,
    },
    amountPaise: {
      type: Number,
      required: true,
      min: 1,
      immutable: true,
      validate: { validator: Number.isSafeInteger, message: "Payment amount must be integer paise" },
    },
    paymentMode: {
      type: String,
      enum: ["ONLINE", "CASH", "CARD", "SPLIT"],
      required: true,
      immutable: true,
    },
    paymentBreakdown: {
      cashAmountPaise: {
        type: Number,
        min: 0,
        required: true,
        immutable: true,
        validate: { validator: Number.isSafeInteger, message: "Cash amount must be integer paise" },
      },
      onlineAmountPaise: {
        type: Number,
        min: 0,
        required: true,
        immutable: true,
        validate: { validator: Number.isSafeInteger, message: "Online amount must be integer paise" },
      },
      cardAmountPaise: {
        type: Number,
        min: 0,
        required: true,
        immutable: true,
        validate: { validator: Number.isSafeInteger, message: "Card amount must be integer paise" },
      },
    },
    collectedAt: { type: Date, required: true, default: Date.now, immutable: true },
    collectedBy: { type: CollectedBySnapshotSchema, required: true, immutable: true },
    idempotencyKey: {
      type: String,
      trim: true,
      minlength: 1,
      maxlength: 180,
      required: true,
      immutable: true,
    },
    operationHash: { type: String, trim: true, required: true, immutable: true, select: false },
  },
  { timestamps: true }
);

BillingPaymentSchema.index(
  { billingSessionId: 1, idempotencyKey: 1 },
  { unique: true, name: "billing_payment_bill_idempotency_unique" }
);
BillingPaymentSchema.index(
  { vendorId: 1, collectedAt: -1 },
  { name: "billing_payment_vendor_collection_date" }
);
BillingPaymentSchema.index(
  { billingSessionId: 1, collectedAt: 1, _id: 1 },
  { name: "billing_payment_bill_history" }
);

function rejectMutation(next) {
  const error = new Error("Billing payment ledger entries are immutable");
  error.code = "billing_payment_immutable";
  next(error);
}

BillingPaymentSchema.pre("save", function rejectExistingSave(next) {
  if (this.isNew) return next();
  return rejectMutation(next);
});
[
  "updateOne",
  "updateMany",
  "findOneAndUpdate",
  "replaceOne",
  "deleteOne",
  "deleteMany",
  "findOneAndDelete",
  "findOneAndReplace",
].forEach((operation) => BillingPaymentSchema.pre(operation, rejectMutation));

module.exports = mongoose.model("BillingPayment", BillingPaymentSchema);
