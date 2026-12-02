const mongoose = require("mongoose");
const { constants } = require("./InventoryProduct");
const InventoryStockBalance = require("./InventoryStockBalance");

const MOVEMENT_TYPES = Object.freeze([
  "OPENING_STOCK",
  "STOCK_RECEIPT",
  "STOCK_ADJUSTMENT",
  "STOCK_CHECK",
  "STOCK_CHECK_IN",
  "STOCK_CHECK_OUT",
  "MANUAL_USAGE",
  "SERVICE_CONSUMPTION",
  "RETAIL_SALE",
]);
const SOURCE_TYPES = Object.freeze(["MANUAL", "BILL", "CSV_IMPORT", "SYSTEM"]);
const ACTOR_TYPES = Object.freeze(["VENDOR", "ADMIN", "SYSTEM"]);

const InventoryStockLedgerSchema = new mongoose.Schema(
  {
    vendorId: { type: mongoose.Schema.Types.ObjectId, required: true, immutable: true, index: true },
    productId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "InventoryProduct",
      required: true,
      immutable: true,
      index: true,
    },
    stockBalanceId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "InventoryStockBalance",
      required: true,
      immutable: true,
    },
    movementType: { type: String, enum: MOVEMENT_TYPES, required: true, immutable: true },
    quantityDeltaBaseUnits: {
      type: Number,
      required: true,
      immutable: true,
      validate: { validator: (value) => Number.isSafeInteger(value), message: "quantity delta must be an integer" },
    },
    quantityBeforeBaseUnits: {
      type: Number,
      required: true,
      immutable: true,
      validate: { validator: (value) => Number.isSafeInteger(value), message: "quantity before must be an integer" },
    },
    quantityAfterBaseUnits: {
      type: Number,
      required: true,
      immutable: true,
      validate: { validator: (value) => Number.isSafeInteger(value), message: "quantity after must be an integer" },
    },
    purchaseCostPerPackagePaise: {
      type: Number,
      default: null,
      immutable: true,
      validate: {
        validator: (value) => value === null || (
          Number.isSafeInteger(value) && value >= 0 && value <= constants.MAX_PACKAGE_PRICE_PAISE
        ),
        message: "purchase package cost is outside the supported range",
      },
    },
    unitCostSnapshotMicropaise: {
      type: Number,
      default: null,
      immutable: true,
      validate: {
        validator: (value) => value === null || (
          Number.isSafeInteger(value) && value >= 0 &&
          value <= InventoryStockBalance.schema.statics.constants.MAX_UNIT_COST_MICROPAISE
        ),
        message: "unit cost snapshot is outside the supported range",
      },
    },
    averageCostBeforeMicropaise: {
      type: Number,
      default: null,
      immutable: true,
      validate: {
        validator: (value) => value === null || (
          Number.isSafeInteger(value) && value >= 0 &&
          value <= InventoryStockBalance.schema.statics.constants.MAX_UNIT_COST_MICROPAISE
        ),
        message: "average cost before is outside the supported range",
      },
    },
    averageCostAfterMicropaise: {
      type: Number,
      default: null,
      immutable: true,
      validate: {
        validator: (value) => value === null || (
          Number.isSafeInteger(value) && value >= 0 &&
          value <= InventoryStockBalance.schema.statics.constants.MAX_UNIT_COST_MICROPAISE
        ),
        message: "average cost after is outside the supported range",
      },
    },
    costStateBefore: {
      type: String,
      enum: InventoryStockBalance.schema.statics.constants.COST_STATES,
      required: true,
      immutable: true,
    },
    costStateAfter: {
      type: String,
      enum: InventoryStockBalance.schema.statics.constants.COST_STATES,
      required: true,
      immutable: true,
    },
    knownCostQuantityBaseUnits: {
      type: Number,
      min: 0,
      default: 0,
      immutable: true,
      validate: { validator: Number.isSafeInteger, message: "known cost quantity must be an integer" },
    },
    unknownCostQuantityBaseUnits: {
      type: Number,
      min: 0,
      default: 0,
      immutable: true,
      validate: { validator: Number.isSafeInteger, message: "unknown cost quantity must be an integer" },
    },
    knownMovementCostPaise: {
      type: Number,
      min: 0,
      default: null,
      immutable: true,
      validate: {
        validator: (value) => value === null || (Number.isSafeInteger(value) && value >= 0),
        message: "known movement cost must be integer paise",
      },
    },
    postedAt: { type: Date, required: true, immutable: true },
    actualActivityAt: { type: Date, required: true, immutable: true },
    source: {
      type: { type: String, enum: SOURCE_TYPES, required: true, immutable: true },
      referenceId: { type: String, trim: true, maxlength: 120, default: "", immutable: true },
      supplierName: { type: String, trim: true, maxlength: 160, default: "", immutable: true },
      invoiceReference: { type: String, trim: true, maxlength: 120, default: "", immutable: true },
      billingSessionId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "BillingSession",
        default: null,
        immutable: true,
      },
      transactionId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "Transaction",
        default: null,
        immutable: true,
      },
      mappingIds: {
        type: [{ type: mongoose.Schema.Types.ObjectId, ref: "InventoryServiceMapping" }],
        default: undefined,
        immutable: true,
      },
    },
    actor: {
      type: { type: String, enum: ACTOR_TYPES, default: "SYSTEM", immutable: true },
      id: { type: String, trim: true, maxlength: 80, default: "", immutable: true },
    },
    reason: { type: String, trim: true, maxlength: 240, default: "", immutable: true },
    note: { type: String, trim: true, maxlength: 500, default: "", immutable: true },
    idempotencyKey: { type: String, required: true, trim: true, maxlength: 180, immutable: true },
    operationHash: { type: String, required: true, match: /^[a-f0-9]{64}$/, immutable: true },
  },
  { timestamps: { createdAt: true, updatedAt: false }, minimize: false }
);

function isBoundedQuantity(value) {
  return Number.isSafeInteger(value) && Math.abs(value) <= constants.MAX_STOCK_QUANTITY;
}

InventoryStockLedgerSchema.pre("validate", function validateMovement(next) {
  const delta = this.quantityDeltaBaseUnits;
  const absoluteDelta = Math.abs(delta);
  if (![delta, this.quantityBeforeBaseUnits, this.quantityAfterBaseUnits].every(isBoundedQuantity)) {
    this.invalidate("quantityDeltaBaseUnits", "Ledger quantities must be bounded safe integers");
  }
  if (this.quantityBeforeBaseUnits + delta !== this.quantityAfterBaseUnits) {
    this.invalidate("quantityAfterBaseUnits", "Ledger quantities do not reconcile");
  }
  if (delta === 0 && this.movementType !== "STOCK_CHECK") {
    this.invalidate("quantityDeltaBaseUnits", "Only a stock check may record a zero movement");
  }
  if (["OPENING_STOCK", "STOCK_RECEIPT"].includes(this.movementType) && delta <= 0) {
    this.invalidate("quantityDeltaBaseUnits", `${this.movementType} must increase stock`);
  }
  if (["MANUAL_USAGE", "SERVICE_CONSUMPTION", "RETAIL_SALE"].includes(this.movementType) && delta >= 0) {
    this.invalidate("quantityDeltaBaseUnits", `${this.movementType} must reduce stock`);
  }
  if (this.movementType === "STOCK_CHECK_IN" && delta <= 0) {
    this.invalidate("quantityDeltaBaseUnits", "STOCK_CHECK_IN must increase stock");
  }
  if (this.movementType === "STOCK_CHECK_OUT" && delta >= 0) {
    this.invalidate("quantityDeltaBaseUnits", "STOCK_CHECK_OUT must reduce stock");
  }
  if (this.knownCostQuantityBaseUnits + this.unknownCostQuantityBaseUnits !== absoluteDelta) {
    this.invalidate("knownCostQuantityBaseUnits", "Known and unknown cost quantities must equal the movement");
  }
  if (this.actualActivityAt > this.postedAt) {
    this.invalidate("actualActivityAt", "Actual activity cannot be after the posting date");
  }
  if (this.postedAt - this.actualActivityAt > 30 * 24 * 60 * 60 * 1000) {
    this.invalidate("actualActivityAt", "Actual activity cannot be more than 30 days before posting");
  }
  if (this.movementType === "OPENING_STOCK" && this.actualActivityAt.getTime() !== this.postedAt.getTime()) {
    this.invalidate("actualActivityAt", "Opening stock cannot be backdated");
  }
  next();
});

InventoryStockLedgerSchema.index(
  { vendorId: 1, idempotencyKey: 1 },
  { unique: true, name: "inventory_stock_ledger_idempotency_unique" }
);
InventoryStockLedgerSchema.index(
  { vendorId: 1, productId: 1, postedAt: -1 },
  { name: "inventory_stock_ledger_product_history" }
);
InventoryStockLedgerSchema.index(
  { vendorId: 1, actualActivityAt: -1 },
  { name: "inventory_stock_ledger_activity_history" }
);
InventoryStockLedgerSchema.index(
  { "source.billingSessionId": 1, productId: 1 },
  {
    name: "inventory_stock_ledger_bill_product",
    partialFilterExpression: { "source.billingSessionId": { $type: "objectId" } },
  }
);

function rejectMutation(next) {
  const error = new Error("Inventory stock ledger entries are immutable");
  error.code = "inventory_stock_ledger_immutable";
  next(error);
}

InventoryStockLedgerSchema.pre("save", function rejectExistingSave(next) {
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
].forEach((operation) => InventoryStockLedgerSchema.pre(operation, rejectMutation));

InventoryStockLedgerSchema.statics.constants = { MOVEMENT_TYPES, SOURCE_TYPES, ACTOR_TYPES };

module.exports = mongoose.model("InventoryStockLedger", InventoryStockLedgerSchema);
