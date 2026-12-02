const crypto = require("crypto");
const mongoose = require("mongoose");
const InventoryProduct = require("../models/InventoryProduct");
const InventoryStockBalance = require("../models/InventoryStockBalance");
const InventoryStockLedger = require("../models/InventoryStockLedger");

const COST_SCALE = 1_000_000;
const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_TRANSACTION_ATTEMPTS = 3;
const {
  MAX_STOCK_QUANTITY,
  MAX_PACKAGE_PRICE_PAISE,
} = InventoryProduct.constants;
const MOVEMENT_TYPES = new Set(InventoryStockLedger.schema.statics.constants.MOVEMENT_TYPES);
const OUTBOUND_TYPES = new Set(["MANUAL_USAGE", "SERVICE_CONSUMPTION", "RETAIL_SALE"]);
const INBOUND_ONLY_TYPES = new Set(["OPENING_STOCK", "STOCK_RECEIPT"]);
const STOCK_CHECK_TYPES = new Set(["STOCK_CHECK", "STOCK_CHECK_IN", "STOCK_CHECK_OUT"]);

class InventoryStockError extends Error {
  constructor(message, code, statusCode = 400) {
    super(message);
    this.name = "InventoryStockError";
    this.code = code;
    this.statusCode = statusCode;
    this.publicMessage = message;
  }
}

function requireObjectId(value, field) {
  if (!mongoose.Types.ObjectId.isValid(String(value || ""))) {
    throw new InventoryStockError(`${field} is invalid`, `invalid_${field}`);
  }
  return new mongoose.Types.ObjectId(String(value));
}

function requireBoundedInteger(value, field, { min = -MAX_STOCK_QUANTITY, max = MAX_STOCK_QUANTITY } = {}) {
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new InventoryStockError(
      `${field} must be a whole number from ${min} to ${max}`,
      `invalid_${field}`
    );
  }
  return value;
}

function divideRoundHalfUp(numerator, denominator) {
  if (denominator <= 0n || numerator < 0n) {
    throw new InventoryStockError("Inventory cost calculation is invalid", "invalid_cost_calculation", 500);
  }
  return (numerator + denominator / 2n) / denominator;
}

function safeBigIntToNumber(value, field) {
  if (value < 0n || value > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new InventoryStockError(`${field} exceeds the supported range`, "inventory_cost_overflow", 422);
  }
  return Number(value);
}

function packageCostToUnitMicropaise(purchaseCostPerPackagePaise, packageSizeBaseUnits) {
  requireBoundedInteger(purchaseCostPerPackagePaise, "purchaseCostPerPackagePaise", {
    min: 0,
    max: MAX_PACKAGE_PRICE_PAISE,
  });
  requireBoundedInteger(packageSizeBaseUnits, "packageSizeBaseUnits", {
    min: 1,
    max: InventoryProduct.constants.MAX_PACKAGE_SIZE,
  });
  return safeBigIntToNumber(
    divideRoundHalfUp(
      BigInt(purchaseCostPerPackagePaise) * BigInt(COST_SCALE),
      BigInt(packageSizeBaseUnits)
    ),
    "Unit cost"
  );
}

function movementCostPaise(unitCostMicropaise, quantityBaseUnits) {
  return safeBigIntToNumber(
    divideRoundHalfUp(
      BigInt(unitCostMicropaise) * BigInt(quantityBaseUnits),
      BigInt(COST_SCALE)
    ),
    "Movement cost"
  );
}

function weightedAverageMicropaise(oldQuantity, oldAverage, receiptQuantity, receiptUnitCost) {
  const totalCost =
    BigInt(oldQuantity) * BigInt(oldAverage) +
    BigInt(receiptQuantity) * BigInt(receiptUnitCost);
  return safeBigIntToNumber(
    divideRoundHalfUp(totalCost, BigInt(oldQuantity + receiptQuantity)),
    "Weighted average cost"
  );
}

function calculateStockTransition({ balance, quantityDeltaBaseUnits, receiptUnitCostMicropaise = null }) {
  const beforeQuantity = requireBoundedInteger(balance.quantityBaseUnits, "quantityBeforeBaseUnits");
  const delta = requireBoundedInteger(quantityDeltaBaseUnits, "quantityDeltaBaseUnits");
  const afterQuantity = requireBoundedInteger(
    beforeQuantity + delta,
    "quantityAfterBaseUnits"
  );
  const beforeCostState = String(balance.costState || "EMPTY");
  const beforeAverage = Number.isSafeInteger(balance.averageUnitCostMicropaise)
    ? balance.averageUnitCostMicropaise
    : null;
  const incomingCostKnown = delta > 0 && Number.isSafeInteger(receiptUnitCostMicropaise);

  let afterCostState;
  let afterAverage = null;
  let knownCostQuantity = 0;
  let unknownCostQuantity = 0;
  let unitCostSnapshot = null;
  let knownMovementCost = null;

  if (delta > 0) {
    if (incomingCostKnown) {
      knownCostQuantity = delta;
      unitCostSnapshot = receiptUnitCostMicropaise;
      knownMovementCost = movementCostPaise(receiptUnitCostMicropaise, delta);
    } else {
      unknownCostQuantity = delta;
    }

    if (afterQuantity === 0) {
      afterCostState = "EMPTY";
    } else if (afterQuantity < 0) {
      afterCostState = "UNKNOWN";
    } else if (!incomingCostKnown) {
      afterCostState = "UNKNOWN";
    } else if (beforeQuantity <= 0) {
      afterCostState = "KNOWN";
      afterAverage = receiptUnitCostMicropaise;
    } else if (beforeCostState === "KNOWN" && beforeAverage !== null) {
      afterCostState = "KNOWN";
      afterAverage = weightedAverageMicropaise(
        beforeQuantity,
        beforeAverage,
        delta,
        receiptUnitCostMicropaise
      );
    } else {
      afterCostState = "UNKNOWN";
    }
  } else if (delta < 0) {
    const outboundQuantity = Math.abs(delta);
    knownCostQuantity =
      beforeQuantity > 0 && beforeCostState === "KNOWN" && beforeAverage !== null
        ? Math.min(outboundQuantity, beforeQuantity)
        : 0;
    unknownCostQuantity = outboundQuantity - knownCostQuantity;
    if (knownCostQuantity > 0) {
      unitCostSnapshot = beforeAverage;
      knownMovementCost = movementCostPaise(beforeAverage, knownCostQuantity);
    }

    if (afterQuantity === 0) {
      afterCostState = "EMPTY";
    } else if (afterQuantity < 0) {
      afterCostState = "UNKNOWN";
    } else if (beforeCostState === "KNOWN" && beforeAverage !== null) {
      afterCostState = "KNOWN";
      afterAverage = beforeAverage;
    } else {
      afterCostState = "UNKNOWN";
    }
  } else {
    afterCostState = beforeCostState;
    afterAverage = beforeAverage;
  }

  return {
    quantityBeforeBaseUnits: beforeQuantity,
    quantityAfterBaseUnits: afterQuantity,
    quantityDeltaBaseUnits: delta,
    costStateBefore: beforeCostState,
    costStateAfter: afterCostState,
    averageCostBeforeMicropaise: beforeAverage,
    averageCostAfterMicropaise: afterAverage,
    unitCostSnapshotMicropaise: unitCostSnapshot,
    knownCostQuantityBaseUnits: knownCostQuantity,
    unknownCostQuantityBaseUnits: unknownCostQuantity,
    knownMovementCostPaise: knownMovementCost,
  };
}

function normalizeSource(source = {}) {
  const type = String(source.type || "MANUAL").trim().toUpperCase();
  if (!InventoryStockLedger.schema.statics.constants.SOURCE_TYPES.includes(type)) {
    throw new InventoryStockError("Inventory movement source is invalid", "invalid_inventory_source");
  }
  const normalized = {
    type,
    referenceId: String(source.referenceId || "").trim().slice(0, 120),
    supplierName: String(source.supplierName || "").trim().slice(0, 160),
    invoiceReference: String(source.invoiceReference || "").trim().slice(0, 120),
  };
  if (source.billingSessionId) {
    normalized.billingSessionId = requireObjectId(source.billingSessionId, "billingSessionId");
  }
  if (source.transactionId) {
    normalized.transactionId = requireObjectId(source.transactionId, "transactionId");
  }
  if (Array.isArray(source.mappingIds) && source.mappingIds.length) {
    normalized.mappingIds = source.mappingIds.map((id) => requireObjectId(id, "mappingId"));
  }
  return normalized;
}

function normalizeActor(actor = {}) {
  const type = String(actor.type || "SYSTEM").trim().toUpperCase();
  if (!InventoryStockLedger.schema.statics.constants.ACTOR_TYPES.includes(type)) {
    throw new InventoryStockError("Inventory movement actor is invalid", "invalid_inventory_actor");
  }
  return { type, id: String(actor.id || "").trim().slice(0, 80) };
}

function resolveMovementQuantity(input, beforeQuantity) {
  const movementType = String(input.movementType || "").trim().toUpperCase();
  if (!MOVEMENT_TYPES.has(movementType)) {
    throw new InventoryStockError("Inventory movement type is invalid", "invalid_movement_type");
  }
  if (STOCK_CHECK_TYPES.has(movementType)) {
    const target = requireBoundedInteger(input.targetQuantityBaseUnits, "targetQuantityBaseUnits");
    const delta = target - beforeQuantity;
    if (movementType === "STOCK_CHECK_IN" && delta <= 0) {
      throw new InventoryStockError("Physical count no longer increases stock", "stale_stock_check", 409);
    }
    if (movementType === "STOCK_CHECK_OUT" && delta >= 0) {
      throw new InventoryStockError("Physical count no longer reduces stock", "stale_stock_check", 409);
    }
    return { movementType, delta, targetQuantityBaseUnits: target };
  }
  if (movementType === "STOCK_ADJUSTMENT") {
    const delta = requireBoundedInteger(input.quantityDeltaBaseUnits, "quantityDeltaBaseUnits");
    if (delta === 0) {
      throw new InventoryStockError("Stock adjustment cannot be zero", "zero_stock_adjustment");
    }
    return { movementType, delta };
  }
  const quantity = requireBoundedInteger(input.quantityBaseUnits, "quantityBaseUnits", {
    min: 1,
    max: MAX_STOCK_QUANTITY,
  });
  return {
    movementType,
    delta: OUTBOUND_TYPES.has(movementType) ? -quantity : quantity,
    quantityBaseUnits: quantity,
  };
}

function normalizeActivityDate(value, postedAt, movementType) {
  if (movementType === "OPENING_STOCK" && value !== undefined && value !== null && value !== "") {
    throw new InventoryStockError("Opening stock cannot be backdated", "opening_stock_backdate_forbidden");
  }
  if (value === undefined || value === null || value === "") return postedAt;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new InventoryStockError("Actual activity date is invalid", "invalid_actual_activity_date");
  }
  if (date > postedAt || postedAt - date > THIRTY_DAYS_MS) {
    throw new InventoryStockError(
      "Actual activity date must be within the previous 30 days",
      "actual_activity_date_out_of_range"
    );
  }
  return date;
}

function stableValue(value) {
  if (Array.isArray(value)) return value.map(stableValue);
  if (value && typeof value === "object" && !(value instanceof Date) && !(value instanceof mongoose.Types.ObjectId)) {
    return Object.fromEntries(
      Object.keys(value).sort().map((key) => [key, stableValue(value[key])])
    );
  }
  if (value instanceof Date) return value.toISOString();
  if (value instanceof mongoose.Types.ObjectId) return String(value);
  return value;
}

function hashOperation(value) {
  return crypto.createHash("sha256").update(JSON.stringify(stableValue(value))).digest("hex");
}

function isRetryableTransactionError(error) {
  return Boolean(
    error?.code === "inventory_stock_version_conflict" ||
    Number(error?.code) === 11000 ||
    Number(error?.code) === 112 ||
    Number(error?.code) === 251 ||
    error?.hasErrorLabel?.("TransientTransactionError") ||
    error?.hasErrorLabel?.("UnknownTransactionCommitResult")
  );
}

async function findIdempotentResult({ vendorId, idempotencyKey, operationHash, session = null }) {
  const query = InventoryStockLedger.findOne({ vendorId, idempotencyKey });
  if (session) query.session(session);
  const ledger = await query;
  if (!ledger) return null;
  if (ledger.operationHash !== operationHash) {
    throw new InventoryStockError(
      "The idempotency key was already used for a different inventory operation",
      "inventory_idempotency_conflict",
      409
    );
  }
  const balanceQuery = InventoryStockBalance.findOne({ vendorId, productId: ledger.productId });
  if (session) balanceQuery.session(session);
  return { ledger, balance: await balanceQuery, idempotentReplay: true };
}

async function executeMovement(input, { session, dependencies = {}, now = new Date() }) {
  if (!session) {
    throw new InventoryStockError(
      "Inventory stock movement requires a MongoDB transaction",
      "inventory_transaction_required",
      503
    );
  }
  const ProductModel = dependencies.ProductModel || InventoryProduct;
  const BalanceModel = dependencies.BalanceModel || InventoryStockBalance;
  const LedgerModel = dependencies.LedgerModel || InventoryStockLedger;
  const vendorId = requireObjectId(input.vendorId, "vendorId");
  const productId = requireObjectId(input.productId, "productId");
  const idempotencyKey = String(input.idempotencyKey || "").trim();
  if (!idempotencyKey || idempotencyKey.length > 180) {
    throw new InventoryStockError("A valid idempotency key is required", "inventory_idempotency_key_required");
  }
  const movementType = String(input.movementType || "").trim().toUpperCase();
  const source = normalizeSource(input.source);
  const actor = normalizeActor(input.actor);
  const requestedActualActivityAt =
    input.actualActivityAt === undefined || input.actualActivityAt === null || input.actualActivityAt === ""
      ? null
      : new Date(input.actualActivityAt);
  if (requestedActualActivityAt && Number.isNaN(requestedActualActivityAt.getTime())) {
    throw new InventoryStockError("Actual activity date is invalid", "invalid_actual_activity_date");
  }
  const operationHash = hashOperation({
    vendorId,
    productId,
    movementType,
    quantityBaseUnits: input.quantityBaseUnits ?? null,
    quantityDeltaBaseUnits: input.quantityDeltaBaseUnits ?? null,
    targetQuantityBaseUnits: input.targetQuantityBaseUnits ?? null,
    purchaseCostPerPackagePaise: input.purchaseCostPerPackagePaise ?? null,
    expectedBalanceVersion: input.expectedBalanceVersion ?? null,
    actualActivityAt: requestedActualActivityAt,
    source,
    actor,
    reason: String(input.reason || "").trim(),
    note: String(input.note || "").trim(),
  });

  const replay = await findIdempotentResult({ vendorId, idempotencyKey, operationHash, session });
  if (replay) return replay;

  const product = await ProductModel.findOne({ _id: productId, vendorId, status: "ACTIVE" }).session(session);
  if (!product) {
    throw new InventoryStockError("Inventory product is unavailable", "inventory_product_unavailable", 404);
  }

  let balance = await BalanceModel.findOne({ vendorId, productId }).session(session);
  if (!balance) {
    balance = new BalanceModel({
      vendorId,
      productId,
      quantityBaseUnits: 0,
      averageUnitCostMicropaise: null,
      costState: "EMPTY",
      version: 0,
    });
    balance.$locals.inventoryEngine = true;
    await balance.save({ session });
  }

  if (input.expectedBalanceVersion !== undefined && input.expectedBalanceVersion !== null) {
    const expectedVersion = requireBoundedInteger(input.expectedBalanceVersion, "expectedBalanceVersion", {
      min: 0,
      max: Number.MAX_SAFE_INTEGER,
    });
    if (balance.version !== expectedVersion) {
      throw new InventoryStockError(
        "Stock changed after the preview; refresh the physical stock check",
        "stale_stock_check",
        409
      );
    }
  }

  const quantity = resolveMovementQuantity(input, balance.quantityBaseUnits);
  if (INBOUND_ONLY_TYPES.has(quantity.movementType) && quantity.delta <= 0) {
    throw new InventoryStockError("Inventory receipt quantity must be positive", "invalid_receipt_quantity");
  }
  if (
    quantity.movementType === "OPENING_STOCK" &&
    (balance.quantityBaseUnits !== 0 || balance.lastMovementId)
  ) {
    throw new InventoryStockError(
      "Opening stock can only be recorded before the first stock movement",
      "opening_stock_already_recorded",
      409
    );
  }

  const hasPurchaseCost =
    input.purchaseCostPerPackagePaise !== undefined &&
    input.purchaseCostPerPackagePaise !== null &&
    input.purchaseCostPerPackagePaise !== "";
  if (hasPurchaseCost && quantity.delta <= 0) {
    throw new InventoryStockError(
      "Purchase cost can only be supplied for stock entering inventory",
      "purchase_cost_not_allowed"
    );
  }
  const purchaseCostPerPackagePaise = hasPurchaseCost
    ? requireBoundedInteger(input.purchaseCostPerPackagePaise, "purchaseCostPerPackagePaise", {
        min: 0,
        max: MAX_PACKAGE_PRICE_PAISE,
      })
    : null;
  const receiptUnitCostMicropaise = hasPurchaseCost
    ? packageCostToUnitMicropaise(purchaseCostPerPackagePaise, product.packageSizeBaseUnits)
    : null;
  const postedAt = new Date(now);
  if (Number.isNaN(postedAt.getTime())) {
    throw new InventoryStockError("Posting date is invalid", "invalid_posting_date", 500);
  }
  const actualActivityAt = normalizeActivityDate(input.actualActivityAt, postedAt, quantity.movementType);
  const transition = calculateStockTransition({
    balance,
    quantityDeltaBaseUnits: quantity.delta,
    receiptUnitCostMicropaise,
  });
  const ledgerId = new mongoose.Types.ObjectId();
  const updatedBalance = await BalanceModel.findOneAndUpdate(
    { _id: balance._id, vendorId, productId, version: balance.version },
    {
      $set: {
        quantityBaseUnits: transition.quantityAfterBaseUnits,
        averageUnitCostMicropaise: transition.averageCostAfterMicropaise,
        costState: transition.costStateAfter,
        lastMovementId: ledgerId,
        lastMovementAt: postedAt,
      },
      $inc: { version: 1 },
    },
    { new: true, runValidators: true, session, inventoryEngine: true }
  );
  if (!updatedBalance) {
    throw new InventoryStockError(
      "Inventory stock changed concurrently; retry the operation",
      "inventory_stock_version_conflict",
      409
    );
  }

  const [ledger] = await LedgerModel.create([{
    _id: ledgerId,
    vendorId,
    productId,
    stockBalanceId: balance._id,
    movementType: quantity.movementType,
    ...transition,
    purchaseCostPerPackagePaise,
    postedAt,
    actualActivityAt,
    source,
    actor,
    reason: String(input.reason || "").trim(),
    note: String(input.note || "").trim(),
    idempotencyKey,
    operationHash,
  }], { session });

  return { ledger, balance: updatedBalance, idempotentReplay: false };
}

async function resolveDuplicateAfterAbort(input, operationHash) {
  const vendorId = requireObjectId(input.vendorId, "vendorId");
  const idempotencyKey = String(input.idempotencyKey || "").trim();
  return findIdempotentResult({ vendorId, idempotencyKey, operationHash });
}

function operationHashForInput(input) {
  const vendorId = requireObjectId(input.vendorId, "vendorId");
  const productId = requireObjectId(input.productId, "productId");
  const requestedActualActivityAt =
    input.actualActivityAt === undefined || input.actualActivityAt === null || input.actualActivityAt === ""
      ? null
      : new Date(input.actualActivityAt);
  if (requestedActualActivityAt && Number.isNaN(requestedActualActivityAt.getTime())) {
    throw new InventoryStockError("Actual activity date is invalid", "invalid_actual_activity_date");
  }
  return hashOperation({
    vendorId,
    productId,
    movementType: String(input.movementType || "").trim().toUpperCase(),
    quantityBaseUnits: input.quantityBaseUnits ?? null,
    quantityDeltaBaseUnits: input.quantityDeltaBaseUnits ?? null,
    targetQuantityBaseUnits: input.targetQuantityBaseUnits ?? null,
    purchaseCostPerPackagePaise: input.purchaseCostPerPackagePaise ?? null,
    expectedBalanceVersion: input.expectedBalanceVersion ?? null,
    actualActivityAt: requestedActualActivityAt,
    source: normalizeSource(input.source),
    actor: normalizeActor(input.actor),
    reason: String(input.reason || "").trim(),
    note: String(input.note || "").trim(),
  });
}

async function postInventoryMovement(input, options = {}) {
  if (options.session) {
    return executeMovement(input, {
      session: options.session,
      dependencies: options.dependencies,
      now: options.now || new Date(),
    });
  }
  if (mongoose.connection.readyState !== 1) {
    throw new InventoryStockError(
      "Inventory stock movement requires an active database transaction",
      "inventory_database_unavailable",
      503
    );
  }

  const operationHash = operationHashForInput(input);
  let lastError;
  for (let attempt = 1; attempt <= MAX_TRANSACTION_ATTEMPTS; attempt += 1) {
    const session = await mongoose.startSession();
    try {
      let result;
      await session.withTransaction(async () => {
        result = await executeMovement(input, {
          session,
          dependencies: options.dependencies,
          now: options.now || new Date(),
        });
      });
      return result;
    } catch (error) {
      lastError = error;
      if (Number(error?.code) === 11000) {
        const replay = await resolveDuplicateAfterAbort(input, operationHash);
        if (replay) return replay;
      }
      if (!isRetryableTransactionError(error) || attempt === MAX_TRANSACTION_ATTEMPTS) throw error;
    } finally {
      await session.endSession();
    }
  }
  throw lastError;
}

module.exports = {
  COST_SCALE,
  InventoryStockError,
  postInventoryMovement,
  _private: {
    calculateStockTransition,
    divideRoundHalfUp,
    hashOperation,
    isRetryableTransactionError,
    movementCostPaise,
    normalizeActivityDate,
    operationHashForInput,
    packageCostToUnitMicropaise,
    resolveMovementQuantity,
    weightedAverageMicropaise,
  },
};
