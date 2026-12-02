const assert = require("node:assert/strict");
const { test } = require("node:test");
const mongoose = require("mongoose");

const InventoryProduct = require("../models/InventoryProduct");
const InventoryServiceMapping = require("../models/InventoryServiceMapping");
const InventorySettings = require("../models/InventorySettings");
const InventoryStockBalance = require("../models/InventoryStockBalance");
const InventoryStockLedger = require("../models/InventoryStockLedger");
const BillingSession = require("../models/BillingSession");
const {
  COST_SCALE,
  InventoryStockError,
  _private,
} = require("../services/inventoryStockService");
const { normalizeConsumption } = require("../services/inventoryServiceMappingService");

function oid() {
  return new mongoose.Types.ObjectId();
}

test("product names normalize case, Unicode and repeated whitespace", async () => {
  assert.equal(InventoryProduct.normalizeName("  Hair   Serum  "), "hair serum");
  assert.equal(InventoryProduct.normalizeName("ＳＰＡ  Kit"), "spa kit");
  const product = new InventoryProduct({
    vendorId: oid(),
    name: "  Hair   Serum  ",
    baseUnit: "ml",
    packageSizeBaseUnits: 500,
  });
  await product.validate();
  assert.equal(product.normalizedName, "hair serum");
  assert.equal(product.retailEnabled, false);
});

test("product quantity, retail price and GST bounds are enforced", async () => {
  const invalid = new InventoryProduct({
    vendorId: oid(),
    name: "Oversized",
    baseUnit: "litre",
    packageSizeBaseUnits: 1_000_001,
    retailEnabled: true,
    retailPricePaise: 100_000_001,
    gstRateBps: 10001,
    hsn: "12",
  });
  const error = await invalid.validate().then(() => null, (validationError) => validationError);
  assert.ok(error.errors.baseUnit);
  assert.ok(error.errors.packageSizeBaseUnits);
  assert.ok(error.errors.retailPricePaise);
  assert.ok(error.errors.gstRateBps);
  assert.ok(error.errors.hsn);

  const missingRetailPrice = new InventoryProduct({
    vendorId: oid(),
    name: "Retail Product",
    baseUnit: "pcs",
    packageSizeBaseUnits: 1,
    retailEnabled: true,
  });
  const missingPriceError = await missingRetailPrice.validate().then(
    () => null,
    (validationError) => validationError
  );
  assert.ok(missingPriceError.errors.retailPricePaise);
});

test("balance cost state reconciles with quantity and known cost", async () => {
  const empty = new InventoryStockBalance({ vendorId: oid(), productId: oid() });
  await empty.validate();

  const known = new InventoryStockBalance({
    vendorId: oid(),
    productId: oid(),
    quantityBaseUnits: 10,
    averageUnitCostMicropaise: 0,
    costState: "KNOWN",
  });
  await known.validate();

  const invalid = new InventoryStockBalance({
    vendorId: oid(),
    productId: oid(),
    quantityBaseUnits: -1,
    averageUnitCostMicropaise: 100,
    costState: "KNOWN",
  });
  const invalidError = await invalid.validate().then(() => null, (validationError) => validationError);
  assert.ok(invalidError.errors.averageUnitCostMicropaise);
});

test("service mappings require source IDs and positive consumption", () => {
  const mapping = new InventoryServiceMapping({
    vendorId: oid(),
    serviceSource: "vendor_menu_node",
    serviceId: oid(),
    productId: oid(),
    defaultConsumptionBaseUnits: -1,
    serviceSnapshot: { name: "Hair Wash", pathNames: ["Hair", "Hair Wash"] },
  });
  assert.ok(mapping.validateSync().errors.defaultConsumptionBaseUnits);
  mapping.defaultConsumptionBaseUnits = 1.5;
  assert.ok(mapping.validateSync().errors.defaultConsumptionBaseUnits);
  mapping.defaultConsumptionBaseUnits = 20;
  assert.equal(mapping.validateSync(), undefined);
});

test("billing cart override schema allows zero but rejects fractional consumption", () => {
  const bill = new BillingSession({
    vendorId: oid(),
    cartItems: [{
      itemId: oid(),
      itemSource: "vendor_menu_node",
      itemType: "SERVICE",
      qty: 1,
      inventoryConsumptionOverrides: [{
        mappingId: oid(),
        totalConsumptionBaseUnits: 1.5,
      }],
    }],
  });
  assert.ok(bill.validateSync().errors["cartItems.0.inventoryConsumptionOverrides.0.totalConsumptionBaseUnits"]);
  bill.cartItems[0].inventoryConsumptionOverrides[0].totalConsumptionBaseUnits = 0;
  assert.equal(bill.validateSync(), undefined);
});

test("mapping consumption requires positive whole numbers for every base unit", () => {
  assert.equal(normalizeConsumption(1, "ml"), 1);
  assert.equal(normalizeConsumption("2", "g"), 2);
  assert.equal(normalizeConsumption(3, "pcs"), 3);
  for (const unit of ["ml", "g", "pcs"]) {
    assert.throws(
      () => normalizeConsumption(1.5, unit),
      (error) => error.code === "mapping_consumption_whole_number_required"
    );
  }
});

test("missing inventory settings resolve to DISABLED by contract", () => {
  assert.deepEqual(InventorySettings.schema.statics.constants.INVENTORY_STATUSES, [
    "DISABLED",
    "ACTIVE",
    "PAUSED",
  ]);
  assert.equal(new InventorySettings({ vendorId: oid() }).status, "DISABLED");
});

test("package costs convert to fixed-point base-unit costs using half-up rounding", () => {
  assert.equal(_private.packageCostToUnitMicropaise(50_000, 500), 100 * COST_SCALE);
  assert.equal(_private.packageCostToUnitMicropaise(100, 3), 33_333_333);
  assert.equal(_private.movementCostPaise(33_333_333, 3), 100);
  assert.throws(
    () => _private.packageCostToUnitMicropaise(100_000_001, 1),
    (error) => error instanceof InventoryStockError && error.code === "invalid_purchaseCostPerPackagePaise"
  );
});

test("weighted average costing is deterministic and preserves unknown cost", () => {
  const known = _private.calculateStockTransition({
    balance: {
      quantityBaseUnits: 1000,
      averageUnitCostMicropaise: 100 * COST_SCALE,
      costState: "KNOWN",
    },
    quantityDeltaBaseUnits: 500,
    receiptUnitCostMicropaise: 200 * COST_SCALE,
  });
  assert.equal(known.quantityAfterBaseUnits, 1500);
  assert.equal(known.averageCostAfterMicropaise, 133_333_333);
  assert.equal(known.costStateAfter, "KNOWN");

  const unknown = _private.calculateStockTransition({
    balance: {
      quantityBaseUnits: 1000,
      averageUnitCostMicropaise: 100 * COST_SCALE,
      costState: "KNOWN",
    },
    quantityDeltaBaseUnits: 1,
  });
  assert.equal(unknown.costStateAfter, "UNKNOWN");
  assert.equal(unknown.averageCostAfterMicropaise, null);
  assert.equal(unknown.unknownCostQuantityBaseUnits, 1);
});

test("outbound movements split known stock from negative unknown stock", () => {
  const transition = _private.calculateStockTransition({
    balance: {
      quantityBaseUnits: 10,
      averageUnitCostMicropaise: 250 * COST_SCALE,
      costState: "KNOWN",
    },
    quantityDeltaBaseUnits: -15,
  });
  assert.equal(transition.quantityAfterBaseUnits, -5);
  assert.equal(transition.knownCostQuantityBaseUnits, 10);
  assert.equal(transition.unknownCostQuantityBaseUnits, 5);
  assert.equal(transition.knownMovementCostPaise, 2500);
  assert.equal(transition.costStateAfter, "UNKNOWN");
  assert.equal(transition.averageCostAfterMicropaise, null);
});

test("receipts offset negative stock before establishing a new known average", () => {
  const transition = _private.calculateStockTransition({
    balance: {
      quantityBaseUnits: -5,
      averageUnitCostMicropaise: null,
      costState: "UNKNOWN",
    },
    quantityDeltaBaseUnits: 10,
    receiptUnitCostMicropaise: 300 * COST_SCALE,
  });
  assert.equal(transition.quantityAfterBaseUnits, 5);
  assert.equal(transition.costStateAfter, "KNOWN");
  assert.equal(transition.averageCostAfterMicropaise, 300 * COST_SCALE);
});

test("movement quantity and activity-date rules are fail closed", () => {
  assert.deepEqual(
    _private.resolveMovementQuantity(
      { movementType: "MANUAL_USAGE", quantityBaseUnits: 4 },
      10
    ),
    { movementType: "MANUAL_USAGE", delta: -4, quantityBaseUnits: 4 }
  );
  assert.equal(
    _private.resolveMovementQuantity(
      { movementType: "STOCK_CHECK", targetQuantityBaseUnits: -2 },
      5
    ).delta,
    -7
  );
  assert.throws(
    () => _private.resolveMovementQuantity(
      { movementType: "STOCK_ADJUSTMENT", quantityDeltaBaseUnits: 0 },
      0
    ),
    /cannot be zero/
  );

  const now = new Date("2026-11-30T12:00:00.000Z");
  assert.equal(
    _private.normalizeActivityDate("2026-11-01T12:00:00.000Z", now, "STOCK_RECEIPT").toISOString(),
    "2026-11-01T12:00:00.000Z"
  );
  assert.throws(
    () => _private.normalizeActivityDate("2026-10-01T12:00:00.000Z", now, "STOCK_RECEIPT"),
    /previous 30 days/
  );
  assert.throws(
    () => _private.normalizeActivityDate("2026-11-29T12:00:00.000Z", now, "OPENING_STOCK"),
    /cannot be backdated/
  );
});

test("ledger schema rejects unreconciled and directionally invalid movements", async () => {
  const ledger = new InventoryStockLedger({
    vendorId: oid(),
    productId: oid(),
    stockBalanceId: oid(),
    movementType: "MANUAL_USAGE",
    quantityDeltaBaseUnits: 2,
    quantityBeforeBaseUnits: 5,
    quantityAfterBaseUnits: 7,
    costStateBefore: "KNOWN",
    costStateAfter: "KNOWN",
    knownCostQuantityBaseUnits: 2,
    unknownCostQuantityBaseUnits: 0,
    postedAt: new Date(),
    actualActivityAt: new Date(),
    source: { type: "MANUAL" },
    actor: { type: "VENDOR" },
    idempotencyKey: "unit-ledger",
    operationHash: "a".repeat(64),
  });
  const error = await ledger.validate().then(() => null, (validationError) => validationError);
  assert.ok(error.errors.quantityDeltaBaseUnits);
});
