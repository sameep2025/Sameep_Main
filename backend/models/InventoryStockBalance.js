const mongoose = require("mongoose");
const { constants } = require("./InventoryProduct");

const COST_STATES = Object.freeze(["KNOWN", "UNKNOWN", "EMPTY"]);
const MAX_UNIT_COST_MICROPAISE = constants.MAX_PACKAGE_PRICE_PAISE * 1_000_000;

function boundedStockQuantity(value) {
  return Number.isSafeInteger(value) && Math.abs(value) <= constants.MAX_STOCK_QUANTITY;
}

const InventoryStockBalanceSchema = new mongoose.Schema(
  {
    vendorId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "DummyVendor",
      required: true,
      immutable: true,
      index: true,
    },
    productId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "InventoryProduct",
      required: true,
      immutable: true,
    },
    quantityBaseUnits: {
      type: Number,
      required: true,
      default: 0,
      validate: {
        validator: boundedStockQuantity,
        message: `quantityBaseUnits must be an integer between -${constants.MAX_STOCK_QUANTITY} and ${constants.MAX_STOCK_QUANTITY}`,
      },
    },
    averageUnitCostMicropaise: {
      type: Number,
      default: null,
      validate: {
        validator: (value) =>
          value === null ||
          (Number.isSafeInteger(value) && value >= 0 && value <= MAX_UNIT_COST_MICROPAISE),
        message: "averageUnitCostMicropaise is outside the supported range",
      },
    },
    costState: { type: String, enum: COST_STATES, default: "EMPTY", required: true },
    version: {
      type: Number,
      default: 0,
      min: 0,
      validate: { validator: Number.isSafeInteger, message: "version must be a safe integer" },
    },
    lastMovementId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "InventoryStockLedger",
      default: null,
    },
    lastMovementAt: { type: Date, default: null },
  },
  { timestamps: true, minimize: false }
);

InventoryStockBalanceSchema.pre("validate", function validateCostState(next) {
  if (this.quantityBaseUnits === 0) {
    if (this.costState !== "EMPTY" || this.averageUnitCostMicropaise !== null) {
      this.invalidate("costState", "Zero stock must have EMPTY cost state and no average cost");
    }
  } else if (this.costState === "KNOWN") {
    if (this.quantityBaseUnits < 1 || !Number.isSafeInteger(this.averageUnitCostMicropaise)) {
      this.invalidate("averageUnitCostMicropaise", "KNOWN cost requires positive stock and an average cost");
    }
  } else if (this.costState !== "UNKNOWN" || this.averageUnitCostMicropaise !== null) {
    this.invalidate("costState", "Non-zero stock without a known average cost must be UNKNOWN");
  }
  next();
});

InventoryStockBalanceSchema.index(
  { vendorId: 1, productId: 1 },
  { unique: true, name: "inventory_stock_balance_product_unique" }
);
InventoryStockBalanceSchema.index(
  { vendorId: 1, quantityBaseUnits: 1 },
  { name: "inventory_stock_balance_quantity" }
);

function rejectDirectBalanceMutation(next) {
  const error = new Error("Inventory stock balances may only be changed by the stock engine");
  error.code = "inventory_stock_engine_required";
  next(error);
}

InventoryStockBalanceSchema.pre("save", function requireEngineForSave(next) {
  if (this.$locals?.inventoryEngine === true) return next();
  return rejectDirectBalanceMutation(next);
});
[
  "updateOne",
  "updateMany",
  "findOneAndUpdate",
  "replaceOne",
  "findOneAndReplace",
].forEach((operation) => {
  InventoryStockBalanceSchema.pre(operation, function requireEngineForUpdate(next) {
    if (this.getOptions()?.inventoryEngine === true) return next();
    return rejectDirectBalanceMutation(next);
  });
});
["deleteOne", "deleteMany", "findOneAndDelete"].forEach((operation) => {
  InventoryStockBalanceSchema.pre(operation, rejectDirectBalanceMutation);
});

InventoryStockBalanceSchema.statics.constants = { COST_STATES, MAX_UNIT_COST_MICROPAISE };

module.exports = mongoose.model("InventoryStockBalance", InventoryStockBalanceSchema);
