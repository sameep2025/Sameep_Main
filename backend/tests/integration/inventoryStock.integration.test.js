const assert = require("node:assert/strict");
const { after, afterEach, before, test } = require("node:test");
const mongoose = require("mongoose");

const InventoryProduct = require("../../models/InventoryProduct");
const InventoryServiceMapping = require("../../models/InventoryServiceMapping");
const InventorySettings = require("../../models/InventorySettings");
const InventoryStockBalance = require("../../models/InventoryStockBalance");
const InventoryStockLedger = require("../../models/InventoryStockLedger");
const {
  COST_SCALE,
  postInventoryMovement,
} = require("../../services/inventoryStockService");
const { PrepaidMongoIntegrationHarness } = require("./mongoReplSetHarness");

const harness = new PrepaidMongoIntegrationHarness();
const indexedModels = [
  InventoryProduct,
  InventoryStockBalance,
  InventoryStockLedger,
  InventoryServiceMapping,
  InventorySettings,
];

function oid() {
  return new mongoose.Types.ObjectId();
}

async function product(vendorId, overrides = {}) {
  return InventoryProduct.create({
    vendorId,
    name: `Shampoo ${oid()}`,
    baseUnit: "ml",
    packageSizeBaseUnits: 10,
    ...overrides,
  });
}

function movement(productDoc, overrides = {}) {
  return {
    vendorId: productDoc.vendorId,
    productId: productDoc._id,
    movementType: "STOCK_RECEIPT",
    quantityBaseUnits: 10,
    idempotencyKey: `inventory-${oid()}`,
    source: { type: "MANUAL" },
    actor: { type: "VENDOR", id: String(oid()) },
    ...overrides,
  };
}

before(async () => {
  await harness.start();
  await harness.createSchemaIndexes(indexedModels);
});

afterEach(async () => {
  await harness.clearData();
});

after(async () => {
  await harness.stop();
});

test("normalized product names are unique per vendor even when archived", async () => {
  const vendorA = oid();
  const vendorB = oid();
  await InventoryProduct.create({
    vendorId: vendorA,
    name: " Hair   Serum ",
    baseUnit: "ml",
    packageSizeBaseUnits: 100,
    status: "ARCHIVED",
  });
  await assert.rejects(
    InventoryProduct.create({
      vendorId: vendorA,
      name: "hair serum",
      baseUnit: "ml",
      packageSizeBaseUnits: 100,
    }),
    (error) => Number(error?.code) === 11000
  );
  await InventoryProduct.create({
    vendorId: vendorB,
    name: "HAIR SERUM",
    baseUnit: "ml",
    packageSizeBaseUnits: 100,
  });
});

test("opening stock and receipts maintain weighted-average package cost", async () => {
  const item = await product(oid(), { packageSizeBaseUnits: 500 });
  const opening = await postInventoryMovement(movement(item, {
    movementType: "OPENING_STOCK",
    quantityBaseUnits: 1000,
    purchaseCostPerPackagePaise: 50_000,
    idempotencyKey: "opening",
  }));
  assert.equal(opening.balance.quantityBaseUnits, 1000);
  assert.equal(opening.balance.averageUnitCostMicropaise, 100 * COST_SCALE);
  assert.equal(opening.balance.costState, "KNOWN");

  const receipt = await postInventoryMovement(movement(item, {
    quantityBaseUnits: 500,
    purchaseCostPerPackagePaise: 100_000,
    idempotencyKey: "receipt",
  }));
  assert.equal(receipt.balance.quantityBaseUnits, 1500);
  assert.equal(receipt.balance.averageUnitCostMicropaise, 133_333_333);
  assert.equal(receipt.ledger.knownMovementCostPaise, 100_000);
});

test("unknown-cost stock remains unknown when mixed with known receipts", async () => {
  const item = await product(oid());
  await postInventoryMovement(movement(item, {
    movementType: "OPENING_STOCK",
    quantityBaseUnits: 10,
    idempotencyKey: "opening-unknown",
  }));
  const receipt = await postInventoryMovement(movement(item, {
    quantityBaseUnits: 10,
    purchaseCostPerPackagePaise: 1000,
    idempotencyKey: "known-receipt",
  }));
  assert.equal(receipt.balance.quantityBaseUnits, 20);
  assert.equal(receipt.balance.costState, "UNKNOWN");
  assert.equal(receipt.balance.averageUnitCostMicropaise, null);

  const usage = await postInventoryMovement(movement(item, {
    movementType: "MANUAL_USAGE",
    quantityBaseUnits: 5,
    idempotencyKey: "unknown-usage",
  }));
  assert.equal(usage.ledger.knownCostQuantityBaseUnits, 0);
  assert.equal(usage.ledger.unknownCostQuantityBaseUnits, 5);
  assert.equal(usage.ledger.knownMovementCostPaise, null);
});

test("negative stock records known and unknown outbound portions without blocking", async () => {
  const item = await product(oid());
  await postInventoryMovement(movement(item, {
    movementType: "OPENING_STOCK",
    quantityBaseUnits: 10,
    purchaseCostPerPackagePaise: 1000,
    idempotencyKey: "opening-known",
  }));
  const usage = await postInventoryMovement(movement(item, {
    movementType: "MANUAL_USAGE",
    quantityBaseUnits: 15,
    idempotencyKey: "negative-usage",
  }));
  assert.equal(usage.balance.quantityBaseUnits, -5);
  assert.equal(usage.balance.costState, "UNKNOWN");
  assert.equal(usage.ledger.knownCostQuantityBaseUnits, 10);
  assert.equal(usage.ledger.unknownCostQuantityBaseUnits, 5);

  const receipt = await postInventoryMovement(movement(item, {
    quantityBaseUnits: 10,
    purchaseCostPerPackagePaise: 2000,
    idempotencyKey: "negative-offset",
  }));
  assert.equal(receipt.balance.quantityBaseUnits, 5);
  assert.equal(receipt.balance.costState, "KNOWN");
  assert.equal(receipt.balance.averageUnitCostMicropaise, 200 * COST_SCALE);
});

test("adjustments, stock checks, manual usage and future bill movement types post correctly", async () => {
  const item = await product(oid());
  await postInventoryMovement(movement(item, {
    movementType: "STOCK_ADJUSTMENT",
    quantityDeltaBaseUnits: 20,
    idempotencyKey: "adjust-in",
  }));
  await postInventoryMovement(movement(item, {
    movementType: "STOCK_ADJUSTMENT",
    quantityDeltaBaseUnits: -5,
    idempotencyKey: "adjust-out",
  }));
  const check = await postInventoryMovement(movement(item, {
    movementType: "STOCK_CHECK",
    targetQuantityBaseUnits: 12,
    idempotencyKey: "stock-check",
  }));
  assert.equal(check.ledger.quantityDeltaBaseUnits, -3);
  await postInventoryMovement(movement(item, {
    movementType: "SERVICE_CONSUMPTION",
    quantityBaseUnits: 2,
    idempotencyKey: "service-use",
    source: { type: "BILL", billingSessionId: oid() },
  }));
  const sale = await postInventoryMovement(movement(item, {
    movementType: "RETAIL_SALE",
    quantityBaseUnits: 10,
    idempotencyKey: "retail-sale",
    source: { type: "BILL", billingSessionId: oid() },
  }));
  assert.equal(sale.balance.quantityBaseUnits, 0);
  assert.equal(sale.balance.costState, "EMPTY");
  assert.equal(await InventoryStockLedger.countDocuments(), 5);
});

test("idempotency replays matching operations and rejects changed payloads", async () => {
  const item = await product(oid());
  const input = movement(item, { idempotencyKey: "same-operation" });
  const first = await postInventoryMovement(input);
  const replay = await postInventoryMovement(input);
  assert.equal(replay.idempotentReplay, true);
  assert.equal(String(replay.ledger._id), String(first.ledger._id));
  assert.equal(await InventoryStockLedger.countDocuments(), 1);
  assert.equal(replay.balance.quantityBaseUnits, 10);

  await assert.rejects(
    postInventoryMovement({ ...input, quantityBaseUnits: 11 }),
    (error) => error.code === "inventory_idempotency_conflict" && error.statusCode === 409
  );
});

test("product ownership is enforced by the vendor-scoped product query", async () => {
  const item = await product(oid());
  await assert.rejects(
    postInventoryMovement({ ...movement(item), vendorId: oid() }),
    (error) => error.code === "inventory_product_unavailable"
  );
  assert.equal(await InventoryStockBalance.countDocuments(), 0);
  assert.equal(await InventoryStockLedger.countDocuments(), 0);
});

test("concurrent movement requests preserve every deduction", async () => {
  const item = await product(oid());
  await postInventoryMovement(movement(item, {
    movementType: "OPENING_STOCK",
    quantityBaseUnits: 100,
    purchaseCostPerPackagePaise: 1000,
    idempotencyKey: "concurrent-opening",
  }));
  await Promise.all(Array.from({ length: 6 }, (_, index) =>
    postInventoryMovement(movement(item, {
      movementType: "MANUAL_USAGE",
      quantityBaseUnits: 1,
      idempotencyKey: `concurrent-${index}`,
    }))
  ));
  const balance = await InventoryStockBalance.findOne({ productId: item._id }).lean();
  assert.equal(balance.quantityBaseUnits, 94);
  assert.equal(balance.version, 7);
  assert.equal(await InventoryStockLedger.countDocuments(), 7);
});

test("concurrent first movements safely converge on one stock balance", async () => {
  const item = await product(oid());
  await Promise.all(Array.from({ length: 4 }, (_, index) =>
    postInventoryMovement(movement(item, {
      quantityBaseUnits: 2,
      idempotencyKey: `concurrent-first-${index}`,
    }))
  ));

  const balance = await InventoryStockBalance.findOne({ productId: item._id }).lean();
  assert.equal(balance.quantityBaseUnits, 8);
  assert.equal(balance.version, 4);
  assert.equal(await InventoryStockBalance.countDocuments({ productId: item._id }), 1);
  assert.equal(await InventoryStockLedger.countDocuments({ productId: item._id }), 4);
});

test("caller-owned transaction rollback removes both balance and ledger writes", async () => {
  const item = await product(oid());
  const session = await mongoose.startSession();
  await assert.rejects(session.withTransaction(async () => {
    await postInventoryMovement(movement(item, {
      idempotencyKey: "rollback",
    }), { session });
    throw new Error("force rollback");
  }), /force rollback/);
  await session.endSession();

  assert.equal(await InventoryStockBalance.countDocuments(), 0);
  assert.equal(await InventoryStockLedger.countDocuments(), 0);
});

test("ledger entries reject document, query update and delete mutations", async () => {
  const item = await product(oid());
  const result = await postInventoryMovement(movement(item, { idempotencyKey: "immutable" }));
  result.ledger.note = "changed";
  await assert.rejects(result.ledger.save(), (error) => error.code === "inventory_stock_ledger_immutable");
  await assert.rejects(
    InventoryStockLedger.updateOne({ _id: result.ledger._id }, { $set: { note: "changed" } }),
    (error) => error.code === "inventory_stock_ledger_immutable"
  );
  await assert.rejects(
    InventoryStockLedger.deleteOne({ _id: result.ledger._id }),
    (error) => error.code === "inventory_stock_ledger_immutable"
  );
  assert.equal(await InventoryStockLedger.countDocuments(), 1);
});

test("stock balances reject writes outside the stock engine", async () => {
  const item = await product(oid());
  await assert.rejects(
    InventoryStockBalance.create({
      vendorId: item.vendorId,
      productId: item._id,
      quantityBaseUnits: 10,
      averageUnitCostMicropaise: null,
      costState: "UNKNOWN",
    }),
    (error) => error.code === "inventory_stock_engine_required"
  );
  const result = await postInventoryMovement(movement(item, { idempotencyKey: "engine-only" }));
  await assert.rejects(
    InventoryStockBalance.updateOne(
      { _id: result.balance._id },
      { $set: { quantityBaseUnits: 999 } }
    ),
    (error) => error.code === "inventory_stock_engine_required"
  );
  assert.equal((await InventoryStockBalance.findById(result.balance._id)).quantityBaseUnits, 10);
});

test("stock, monetary and activity-date bounds are enforced", async () => {
  const item = await product(oid());
  await assert.rejects(
    postInventoryMovement(movement(item, {
      quantityBaseUnits: 10_000_001,
      idempotencyKey: "quantity-overflow",
    })),
    (error) => error.code === "invalid_quantityBaseUnits"
  );
  await assert.rejects(
    postInventoryMovement(movement(item, {
      purchaseCostPerPackagePaise: 100_000_001,
      idempotencyKey: "cost-overflow",
    })),
    (error) => error.code === "invalid_purchaseCostPerPackagePaise"
  );
  await assert.rejects(
    postInventoryMovement(movement(item, {
      actualActivityAt: new Date(Date.now() - 31 * 24 * 60 * 60 * 1000),
      idempotencyKey: "old-activity",
    })),
    (error) => error.code === "actual_activity_date_out_of_range"
  );
});

test("missing settings are disabled and each vendor has one settings record", async () => {
  const vendorId = oid();
  assert.equal(await InventorySettings.getStatusForVendor(vendorId), "DISABLED");
  await InventorySettings.create({ vendorId, status: "ACTIVE", activatedAt: new Date() });
  assert.equal(await InventorySettings.getStatusForVendor(vendorId), "ACTIVE");
  await assert.rejects(
    InventorySettings.create({ vendorId, status: "PAUSED" }),
    (error) => Number(error?.code) === 11000
  );
});
