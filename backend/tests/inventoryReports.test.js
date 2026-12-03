const assert = require("node:assert/strict");
const test = require("node:test");
const mongoose = require("mongoose");
const {
  buildConsumptionRow,
  buildInventoryReportRow,
  buildRetailBillLineFinancials,
  buildRetailSalesRows,
  buildServiceConsumptionRows,
  distributeCostPaise,
  extractServiceMovementAttributions,
  getStockStatus,
  inventoryReportToCsv,
  loadInventoryReport,
  retailLedgerCostDetails,
  resolveConsumptionFilters,
} = require("../services/inventoryReportService");

function product(overrides = {}) {
  return {
    _id: new mongoose.Types.ObjectId(),
    vendorId: new mongoose.Types.ObjectId(),
    name: "Shampoo",
    normalizedName: "shampoo",
    category: "Hair Care",
    baseUnit: "ml",
    packageSizeBaseUnits: 500,
    packageLabel: "bottle",
    lowStockThresholdBaseUnits: 100,
    status: "ACTIVE",
    ...overrides,
  };
}

test("current stock calculations preserve WAC precision, zero cost and archived state", () => {
  const row = buildInventoryReportRow(product({ status: "ARCHIVED" }), {
    quantityBaseUnits: 750,
    costState: "KNOWN",
    averageUnitCostMicropaise: 1_250_000,
  });
  assert.equal(row.packageEquivalent, 1.5);
  assert.equal(row.weightedAverageUnitCostPaise, 1.25);
  assert.equal(row.totalInventoryValuePaise, 937.5);
  assert.equal(row.archived, true);
  assert.equal(row.stockStatus, "IN_STOCK");

  const freeStock = buildInventoryReportRow(product(), {
    quantityBaseUnits: 5,
    costState: "KNOWN",
    averageUnitCostMicropaise: 0,
  });
  assert.equal(freeStock.weightedAverageUnitCostPaise, 0);
  assert.equal(freeStock.totalInventoryValuePaise, 0);
});

test("unknown costs and negative stock remain explicit without clamping", () => {
  const row = buildInventoryReportRow(product({ lowStockThresholdBaseUnits: 0 }), {
    quantityBaseUnits: -12,
    costState: "UNKNOWN",
    averageUnitCostMicropaise: null,
  });
  assert.equal(row.quantityBaseUnits, -12);
  assert.equal(row.weightedAverageUnitCostPaise, null);
  assert.equal(row.totalInventoryValuePaise, null);
  assert.equal(row.stockStatus, "NEGATIVE");
  assert.equal(row.suggestedReplenishmentBaseUnits, null);
});

test("low stock statuses and replenishment require a configured threshold", () => {
  assert.equal(getStockStatus(-1, 10), "NEGATIVE");
  assert.equal(getStockStatus(0, 10), "OUT_OF_STOCK");
  assert.equal(getStockStatus(5, 10), "LOW_STOCK");
  assert.equal(getStockStatus(11, 10), "IN_STOCK");
  const configured = buildInventoryReportRow(product({ lowStockThresholdBaseUnits: 10 }), {
    quantityBaseUnits: -2,
    costState: "UNKNOWN",
  });
  const unconfigured = buildInventoryReportRow(product({ lowStockThresholdBaseUnits: 0 }), {
    quantityBaseUnits: 0,
    costState: "EMPTY",
  });
  assert.equal(configured.suggestedReplenishmentBaseUnits, 12);
  assert.equal(unconfigured.suggestedReplenishmentBaseUnits, null);
});

test("JSON and CSV reports reuse identical filtered rows", async () => {
  const vendorId = new mongoose.Types.ObjectId();
  const rows = [
    { ...product({ vendorId, name: "Known", normalizedName: "known" }), balance: { quantityBaseUnits: 5, costState: "KNOWN", averageUnitCostMicropaise: 2_000_000 } },
    { ...product({ vendorId, name: "Unknown", normalizedName: "unknown", status: "ARCHIVED" }), balance: { quantityBaseUnits: -1, costState: "UNKNOWN", averageUnitCostMicropaise: null } },
  ];
  let pipeline;
  const report = await loadInventoryReport({
    vendorId,
    reportType: "current-stock",
    query: { status: "ALL", category: "Hair Care" },
    dependencies: {
      ProductModel: { aggregate: async (value) => { pipeline = value; return rows; } },
      BalanceModel: { collection: { name: "inventorystockbalances" } },
    },
  });
  const csv = inventoryReportToCsv(report);
  assert.equal(report.rows.length, 2);
  assert.match(csv, /"Known"/);
  assert.match(csv, /"Unknown"/);
  assert.match(csv, /"ARCHIVED"/);
  assert.match(csv, /"Unknown"/);
  assert.equal(String(pipeline[0].$match.vendorId), String(vendorId));
  assert.equal(pipeline[1].$lookup.pipeline[0].$match.$expr.$and.length, 2);
});

test("consumption periods use inclusive Asia/Kolkata calendar boundaries", () => {
  const now = new Date("2026-12-02T20:00:00.000Z");
  const today = resolveConsumptionFilters({ period: "today" }, now);
  assert.equal(today.from, "2026-12-03");
  assert.equal(today.to, "2026-12-03");
  assert.equal(today.start.toISOString(), "2026-12-02T18:30:00.000Z");
  assert.equal(today.endExclusive.toISOString(), "2026-12-03T18:30:00.000Z");
  assert.equal(today.timezone, "Asia/Kolkata");

  const custom = resolveConsumptionFilters({
    period: "custom",
    from: "2026-11-01",
    to: "2026-11-30",
  }, now);
  assert.equal(custom.start.toISOString(), "2026-10-31T18:30:00.000Z");
  assert.equal(custom.endExclusive.toISOString(), "2026-11-30T18:30:00.000Z");
  assert.throws(
    () => resolveConsumptionFilters({ period: "custom", from: "2026-12-02", to: "2026-12-01" }, now),
    (error) => error.code === "invalid_date_range"
  );
  assert.throws(
    () => resolveConsumptionFilters({ category: "x".repeat(101) }, now),
    (error) => error.code === "invalid_category"
  );
});

test("consumption rows distinguish historical zero, partial and unknown costs", () => {
  const zeroCost = buildConsumptionRow({
    _id: new mongoose.Types.ObjectId(),
    currentProductName: "Complimentary Product",
    currentBaseUnit: "pcs",
    productStatus: "ACTIVE",
    quantityBaseUnits: 2,
    knownCostQuantityBaseUnits: 2,
    knownRecordedConsumptionCostPaise: 0,
    distinctBillCount: 1,
  });
  assert.equal(zeroCost.recordedConsumptionCostPaise, 0);
  assert.equal(zeroCost.costState, "KNOWN");

  const partial = buildConsumptionRow({
    _id: new mongoose.Types.ObjectId(),
    historicalProductName: "Archived Shampoo",
    historicalBaseUnit: "ml",
    quantityBaseUnits: 50,
    knownCostQuantityBaseUnits: 20,
    unknownCostQuantityBaseUnits: 30,
    knownRecordedConsumptionCostPaise: 150,
  });
  assert.equal(partial.productName, "Archived Shampoo");
  assert.equal(partial.recordedConsumptionCostPaise, null);
  assert.equal(partial.knownRecordedConsumptionCostPaise, 150);
  assert.equal(partial.costState, "PARTIAL");

  const unknown = buildConsumptionRow({
    _id: new mongoose.Types.ObjectId(),
    quantityBaseUnits: 5,
    unknownCostQuantityBaseUnits: 5,
  });
  assert.equal(unknown.recordedConsumptionCostPaise, null);
  assert.equal(unknown.costState, "UNKNOWN");
});

test("product consumption report uses service ledger movements and identical CSV rows", async () => {
  const vendorId = new mongoose.Types.ObjectId();
  const productId = new mongoose.Types.ObjectId();
  const billA = new mongoose.Types.ObjectId();
  const billB = new mongoose.Types.ObjectId();
  let pipeline;
  const report = await loadInventoryReport({
    vendorId,
    reportType: "product-consumption",
    query: {
      period: "custom",
      from: "2026-11-01",
      to: "2026-11-30",
      productId: String(productId),
      category: "Hair Care",
    },
    dependencies: {
      now: new Date("2026-12-02T00:00:00.000Z"),
      LedgerModel: {
        aggregate: async (value) => {
          pipeline = value;
          return [{
            _id: productId,
            historicalProductName: "Shampoo Snapshot",
            historicalBaseUnit: "ml",
            category: "Hair Care",
            productStatus: "ARCHIVED",
            quantityBaseUnits: 75,
            billIds: [billA, billB, billA],
            distinctBillCount: 2,
            movementCount: 3,
            knownCostQuantityBaseUnits: 75,
            unknownCostQuantityBaseUnits: 0,
            knownRecordedConsumptionCostPaise: 450,
            missingRecordedCostCount: 0,
          }];
        },
      },
      ProductModel: { collection: { name: "inventoryproducts" } },
      BillingModel: { collection: { name: "billingsessions" } },
    },
  });
  assert.equal(pipeline[0].$match.movementType, "SERVICE_CONSUMPTION");
  assert.equal(String(pipeline[0].$match.vendorId), String(vendorId));
  assert.equal(String(pipeline[0].$match.productId), String(productId));
  assert.equal(pipeline[1].$lookup.pipeline[0].$match.$expr.$and.length, 2);
  assert.equal(report.rows[0].quantityBaseUnits, 75);
  assert.equal(report.rows[0].distinctBillCount, 2);
  assert.equal(report.rows[0].recordedConsumptionCostPaise, 450);
  assert.equal(report.rows[0].archived, true);
  assert.deepEqual(report.summary.quantityTotalsByUnit, { ml: 75, g: 0, pcs: 0 });
  assert.equal(report.summary.distinctBillCount, 2);
  const csv = inventoryReportToCsv(report);
  assert.match(csv, /"Shampoo Snapshot"/);
  assert.match(csv, /"75"/);
  assert.match(csv, /"4.5"/);
  assert.match(csv, /"Asia\/Kolkata"/);
});

function serviceMovement({
  productId = new mongoose.Types.ObjectId(),
  billId = new mongoose.Types.ObjectId(),
  quantity = 30,
  knownQuantity = quantity,
  unknownQuantity = 0,
  costPaise = 301,
  lines,
  cartItems,
  productName = "Colour Cream",
  baseUnit = "ml",
  productStatus = "ACTIVE",
} = {}) {
  return {
    _id: new mongoose.Types.ObjectId(),
    productId,
    quantityDeltaBaseUnits: -quantity,
    knownCostQuantityBaseUnits: knownQuantity,
    unknownCostQuantityBaseUnits: unknownQuantity,
    knownMovementCostPaise: costPaise,
    source: { billingSessionId: billId },
    product: { name: productName, baseUnit, status: productStatus },
    billing: {
      cartItems: cartItems || [],
      inventoryConsumptionSnapshot: {
        aggregatedProducts: [{ productId, productName, baseUnit }],
        lines: lines || [],
      },
    },
  };
}

function snapshotLine({ serviceId, lineIndex, name, quantity, productId, productName, amount }) {
  return {
    lineIndex,
    lineKey: `line-${lineIndex}`,
    serviceSource: "vendor_menu_node",
    serviceId,
    serviceName: name,
    serviceQuantity: quantity,
    consumptions: [{
      productId,
      productName,
      baseUnit: "ml",
      finalConsumptionBaseUnits: amount,
    }],
  };
}

test("service consumption attributes shared products, repeated lines and deterministic costs", () => {
  const productId = new mongoose.Types.ObjectId();
  const serviceA = new mongoose.Types.ObjectId();
  const serviceB = new mongoose.Types.ObjectId();
  const billId = new mongoose.Types.ObjectId();
  const lines = [
    snapshotLine({ serviceId: serviceA, lineIndex: 0, name: "Hair Colour", quantity: 2, productId, productName: "Colour Cream", amount: 20 }),
    snapshotLine({ serviceId: serviceA, lineIndex: 1, name: "Hair Colour", quantity: 1, productId, productName: "Colour Cream", amount: 5 }),
    snapshotLine({ serviceId: serviceB, lineIndex: 2, name: "Root Touch Up", quantity: 1, productId, productName: "Colour Cream", amount: 5 }),
  ];
  const cartItems = lines.map((line) => ({
    itemId: line.serviceId,
    itemSource: line.serviceSource,
    nodePath: ["Hair", "Colour", line.serviceName],
  }));
  const movement = serviceMovement({ productId, billId, quantity: 30, costPaise: 301, lines, cartItems });
  const attributions = extractServiceMovementAttributions(movement);
  assert.deepEqual(attributions.map((row) => row.quantityBaseUnits), [20, 5, 5]);
  assert.equal(attributions.reduce((sum, row) => sum + row.knownRecordedConsumptionCostPaise, 0), 301);
  assert.deepEqual(distributeCostPaise(301, attributions), [201, 50, 50]);

  const rows = buildServiceConsumptionRows([movement], {});
  const colour = rows.find((row) => row.serviceId === String(serviceA));
  const roots = rows.find((row) => row.serviceId === String(serviceB));
  assert.equal(colour.serviceUnitsPerformed, 3);
  assert.equal(colour.products[0].quantityBaseUnits, 25);
  assert.equal(colour.recordedConsumptionCostPaise, 251);
  assert.equal(colour.servicePathLabel, "Hair / Colour / Hair Colour");
  assert.equal(roots.serviceUnitsPerformed, 1);
  assert.equal(roots.products[0].quantityBaseUnits, 5);
  assert.equal(roots.recordedConsumptionCostPaise, 50);
});

test("service units are counted once when one line consumes multiple products", () => {
  const serviceId = new mongoose.Types.ObjectId();
  const billId = new mongoose.Types.ObjectId();
  const firstProductId = new mongoose.Types.ObjectId();
  const secondProductId = new mongoose.Types.ObjectId();
  const firstLine = snapshotLine({
    serviceId,
    lineIndex: 0,
    name: "Hair Spa",
    quantity: 2,
    productId: firstProductId,
    productName: "Spa Cream",
    amount: 20,
  });
  const secondLine = snapshotLine({
    serviceId,
    lineIndex: 0,
    name: "Hair Spa",
    quantity: 2,
    productId: secondProductId,
    productName: "Serum",
    amount: 4,
  });
  const cartItems = [{ itemId: serviceId, itemSource: "vendor_menu_node", nodePath: ["Hair", "Hair Spa"] }];
  const rows = buildServiceConsumptionRows([
    serviceMovement({ productId: firstProductId, billId, quantity: 20, costPaise: 200, lines: [firstLine], cartItems }),
    serviceMovement({ productId: secondProductId, billId, quantity: 4, costPaise: 80, lines: [secondLine], cartItems, productName: "Serum" }),
  ], {});
  assert.equal(rows.length, 1);
  assert.equal(rows[0].serviceUnitsPerformed, 2);
  assert.equal(rows[0].products.length, 2);
  assert.equal(rows[0].recordedConsumptionCostPaise, 280);
});

test("partial costs remain unknown while known portions reconcile", () => {
  const productId = new mongoose.Types.ObjectId();
  const serviceId = new mongoose.Types.ObjectId();
  const line = snapshotLine({
    serviceId,
    lineIndex: 0,
    name: "Treatment",
    quantity: 1,
    productId,
    productName: "Treatment Cream",
    amount: 10,
  });
  const rows = buildServiceConsumptionRows([serviceMovement({
    productId,
    quantity: 10,
    knownQuantity: 6,
    unknownQuantity: 4,
    costPaise: 90,
    lines: [line],
    cartItems: [{ itemId: serviceId, itemSource: "vendor_menu_node", nodePath: ["Treatments", "Treatment"] }],
  })], {});
  assert.equal(rows[0].recordedConsumptionCostPaise, null);
  assert.equal(rows[0].knownRecordedConsumptionCostPaise, 90);
  assert.equal(rows[0].costState, "PARTIAL");
  assert.equal(rows[0].products[0].knownCostQuantityBaseUnits, 6);
  assert.equal(rows[0].products[0].unknownCostQuantityBaseUnits, 4);

  const zeroCostRows = buildServiceConsumptionRows([serviceMovement({
    productId,
    quantity: 10,
    knownQuantity: 10,
    unknownQuantity: 0,
    costPaise: 0,
    lines: [line],
    cartItems: [{ itemId: serviceId, itemSource: "vendor_menu_node" }],
  })], {});
  assert.equal(zeroCostRows[0].recordedConsumptionCostPaise, 0);
  assert.equal(zeroCostRows[0].costState, "KNOWN");
});

test("missing or mismatched historical snapshots are explicitly unallocated", () => {
  const missing = serviceMovement({ quantity: 12, costPaise: 120 });
  delete missing.billing;
  const mismatched = serviceMovement({
    quantity: 10,
    lines: [snapshotLine({
      serviceId: new mongoose.Types.ObjectId(),
      lineIndex: 0,
      name: "Legacy Service",
      quantity: 1,
      productId: missing.productId,
      productName: "Colour Cream",
      amount: 5,
    })],
  });
  mismatched.productId = missing.productId;
  const rows = buildServiceConsumptionRows([missing, mismatched], {});
  assert.equal(rows.length, 1);
  assert.equal(rows[0].attributionAvailable, false);
  assert.equal(rows[0].serviceUnitsPerformed, null);
  assert.equal(rows[0].products[0].quantityBaseUnits, 22);
  assert.equal(rows[0].unallocatedMovementCount, 2);
  assert.equal(rows[0].attributionIssues.length, 2);
});

test("service report applies date, product, service and path filters with CSV parity", async () => {
  const vendorId = new mongoose.Types.ObjectId();
  const productId = new mongoose.Types.ObjectId();
  const serviceId = new mongoose.Types.ObjectId();
  const line = snapshotLine({
    serviceId,
    lineIndex: 0,
    name: "Balayage",
    quantity: 2,
    productId,
    productName: "Lightener",
    amount: 40,
  });
  let pipeline;
  const report = await loadInventoryReport({
    vendorId,
    reportType: "service-consumption",
    query: {
      period: "custom",
      from: "2026-11-01",
      to: "2026-11-30",
      productId: String(productId),
      service: "balay",
      serviceCategory: "advanced colour",
    },
    dependencies: {
      LedgerModel: {
        aggregate: async (value) => {
          pipeline = value;
          return [serviceMovement({
            productId,
            quantity: 40,
            costPaise: 800,
            lines: [line],
            cartItems: [{
              itemId: serviceId,
              itemSource: "vendor_menu_node",
              nodePath: ["Hair", "Advanced Colour", "Balayage"],
            }],
            productName: "Lightener",
            productStatus: "ARCHIVED",
          })];
        },
      },
      ProductModel: { collection: { name: "inventoryproducts" } },
      BillingModel: { collection: { name: "billingsessions" } },
    },
  });
  assert.equal(pipeline[0].$match.movementType, "SERVICE_CONSUMPTION");
  assert.equal(String(pipeline[0].$match.vendorId), String(vendorId));
  assert.equal(String(pipeline[0].$match.productId), String(productId));
  assert.equal(report.rows.length, 1);
  assert.equal(report.rows[0].serviceName, "Balayage");
  assert.equal(report.rows[0].serviceUnitsPerformed, 2);
  assert.equal(report.rows[0].products[0].archived, true);
  assert.equal(report.summary.quantityTotalsByUnit.ml, 40);
  assert.equal(report.summary.knownRecordedConsumptionCostPaise, 800);
  assert.equal(report.summary.unallocatedMovementCount, 0);
  const csv = inventoryReportToCsv(report);
  assert.match(csv, /"Balayage"/);
  assert.match(csv, /"Hair \/ Advanced Colour \/ Balayage"/);
  assert.match(csv, /"Lightener"/);
  assert.match(csv, /"8"/);

  const filteredOut = buildServiceConsumptionRows([
    serviceMovement({ productId, quantity: 40, costPaise: 800, lines: [line] }),
  ], { service: "facial", serviceCategory: "" });
  assert.equal(filteredOut.length, 0);
});

function retailBill({
  billId = new mongoose.Types.ObjectId(),
  productId = new mongoose.Types.ObjectId(),
  productName = "Retail Shampoo",
  quantityPackages = 2,
  packageSizeBaseUnits = 100,
  unitPrice = 200,
  deductionStatus = "APPLIED",
  discountAmount = 100,
} = {}) {
  const retailTotal = quantityPackages * unitPrice;
  return {
    _id: billId,
    status: "COMPLETED",
    discountAmount,
    cartItems: [
      { itemId: productId, itemSource: "inventory_product", itemType: "PRODUCT", total: retailTotal },
      { itemId: new mongoose.Types.ObjectId(), itemSource: "vendor_menu_node", itemType: "SERVICE", total: 600 },
    ],
    inventoryConsumptionSnapshot: {
      deductionStatus,
      retailLines: [{
        lineIndex: 0,
        lineKey: `${productId}:retail`,
        productId,
        productName,
        quantityPackages,
        packageSizeBaseUnits,
        packageLabel: "bottle",
        baseUnit: "ml",
        unitPricePaise: unitPrice * 100,
        totalPricePaise: retailTotal * 100,
        deductionQuantityBaseUnits: quantityPackages * packageSizeBaseUnits,
      }],
    },
  };
}

function retailLedger({ bill, productId, quantity = 200, knownQuantity = quantity, costPaise = 15_000 } = {}) {
  return {
    productId,
    movementType: "RETAIL_SALE",
    quantityDeltaBaseUnits: -quantity,
    knownCostQuantityBaseUnits: knownQuantity,
    unknownCostQuantityBaseUnits: quantity - knownQuantity,
    knownMovementCostPaise: knownQuantity > 0 ? costPaise : null,
    source: { billingSessionId: bill._id },
  };
}

test("retail sales uses immutable bill prices and Revenue Dashboard discount allocation", () => {
  const productId = new mongoose.Types.ObjectId();
  const bill = retailBill({ productId });
  const financials = buildRetailBillLineFinancials(bill);
  assert.equal(financials.complete, true);
  assert.deepEqual(financials.byLineIndex.get(0), {
    grossSalesPaise: 40_000,
    allocatedDiscountsPaise: 4_000,
    netSalesPaise: 36_000,
  });

  const result = buildRetailSalesRows({
    bills: [bill],
    ledgers: [retailLedger({ bill, productId })],
    products: [{
      _id: productId,
      name: "Current name",
      category: "Retail Care",
      baseUnit: "ml",
      status: "ARCHIVED",
    }],
  });
  assert.equal(result.rows.length, 1);
  assert.equal(result.rows[0].productName, "Retail Shampoo");
  assert.equal(result.rows[0].quantityPackages, 2);
  assert.equal(result.rows[0].quantityBaseUnits, 200);
  assert.equal(result.rows[0].grossSalesPaise, 40_000);
  assert.equal(result.rows[0].allocatedDiscountsPaise, 4_000);
  assert.equal(result.rows[0].netSalesPaise, 36_000);
  assert.equal(result.rows[0].recordedInventoryCostPaise, 15_000);
  assert.equal(result.rows[0].grossProfitPaise, 21_000);
  assert.equal(result.rows[0].archived, true);
});

test("retail sales aggregates repeated product lines without duplicating ledger cost", () => {
  const productId = new mongoose.Types.ObjectId();
  const billId = new mongoose.Types.ObjectId();
  const bill = retailBill({ billId, productId, quantityPackages: 1, discountAmount: 0 });
  bill.cartItems.splice(1, 0, {
    itemId: productId,
    itemSource: "inventory_product",
    itemType: "PRODUCT",
    total: 200,
  });
  bill.inventoryConsumptionSnapshot.retailLines.push({
    ...bill.inventoryConsumptionSnapshot.retailLines[0],
    lineIndex: 1,
    lineKey: `${productId}:retail:second`,
  });
  const result = buildRetailSalesRows({
    bills: [bill],
    ledgers: [retailLedger({ bill, productId, quantity: 200, knownQuantity: 200, costPaise: 12_000 })],
    products: [{ _id: productId, name: "Retail Shampoo", category: "Retail Care", baseUnit: "ml", status: "ACTIVE" }],
  });
  assert.equal(result.rows[0].quantityPackages, 2);
  assert.equal(result.rows[0].quantityBaseUnits, 200);
  assert.equal(result.rows[0].grossSalesPaise, 40_000);
  assert.equal(result.rows[0].recordedInventoryCostPaise, 12_000);
  assert.equal(result.rows[0].distinctBillCount, 1);
});

test("retail sales supports multiple products and persisted percentage discounts across GST modes", () => {
  const firstProductId = new mongoose.Types.ObjectId();
  const secondProductId = new mongoose.Types.ObjectId();
  const bill = {
    _id: new mongoose.Types.ObjectId(),
    status: "COMPLETED",
    discountAmount: 100,
    gstInvoiceSnapshot: { pricingMode: "INCLUSIVE", items: [] },
    cartItems: [
      { itemId: firstProductId, itemType: "PRODUCT", total: 300, manualDiscountAmount: 30, membershipDiscountAmount: 0, finalLineAmount: 270 },
      { itemId: secondProductId, itemType: "PRODUCT", total: 200, manualDiscountAmount: 20, membershipDiscountAmount: 0, finalLineAmount: 180 },
      { itemId: new mongoose.Types.ObjectId(), itemType: "SERVICE", total: 500, manualDiscountAmount: 50, membershipDiscountAmount: 0, finalLineAmount: 450 },
    ],
    inventoryConsumptionSnapshot: {
      deductionStatus: "APPLIED",
      retailLines: [
        { lineIndex: 0, productId: firstProductId, productName: "Shampoo", quantityPackages: 1, packageSizeBaseUnits: 1, packageLabel: "bottle", baseUnit: "pcs", totalPricePaise: 30_000, deductionQuantityBaseUnits: 1 },
        { lineIndex: 1, productId: secondProductId, productName: "Serum", quantityPackages: 1, packageSizeBaseUnits: 1, packageLabel: "bottle", baseUnit: "pcs", totalPricePaise: 20_000, deductionQuantityBaseUnits: 1 },
      ],
    },
  };
  const ledgers = [firstProductId, secondProductId].map((productId, index) => ({
    productId,
    quantityDeltaBaseUnits: -1,
    knownCostQuantityBaseUnits: 1,
    unknownCostQuantityBaseUnits: 0,
    knownMovementCostPaise: index === 0 ? 15_000 : 10_000,
    source: { billingSessionId: bill._id },
  }));
  const products = [
    { _id: firstProductId, name: "Shampoo", category: "Care", baseUnit: "pcs", status: "ACTIVE" },
    { _id: secondProductId, name: "Serum", category: "Care", baseUnit: "pcs", status: "ACTIVE" },
  ];
  const inclusive = buildRetailSalesRows({ bills: [bill], ledgers, products });
  assert.equal(inclusive.rows.length, 2);
  assert.equal(inclusive.rows.reduce((sum, row) => sum + row.grossSalesPaise, 0), 50_000);
  assert.equal(inclusive.rows.reduce((sum, row) => sum + row.allocatedDiscountsPaise, 0), 5_000);
  assert.equal(inclusive.rows.reduce((sum, row) => sum + row.netSalesPaise, 0), 45_000);
  assert.equal(inclusive.rows.reduce((sum, row) => sum + row.recordedInventoryCostPaise, 0), 25_000);

  bill.gstInvoiceSnapshot.pricingMode = "EXCLUSIVE";
  const exclusive = buildRetailSalesRows({ bills: [bill], ledgers, products });
  assert.deepEqual(
    exclusive.rows.map((row) => [row.productId, row.grossSalesPaise, row.allocatedDiscountsPaise, row.netSalesPaise]),
    inclusive.rows.map((row) => [row.productId, row.grossSalesPaise, row.allocatedDiscountsPaise, row.netSalesPaise])
  );
});

test("retail sales preserves revenue when recorded historical cost is unknown or deduction skipped", () => {
  const productId = new mongoose.Types.ObjectId();
  const bill = retailBill({ productId, quantityPackages: 1, discountAmount: 0 });
  const unknownCost = retailLedgerCostDetails([
    retailLedger({ bill, productId, quantity: 100, knownQuantity: 0 }),
  ], 100);
  assert.equal(unknownCost.recordedInventoryCostPaise, null);
  assert.equal(unknownCost.unknownCostQuantityBaseUnits, 100);

  const result = buildRetailSalesRows({
    bills: [bill],
    ledgers: [retailLedger({ bill, productId, quantity: 100, knownQuantity: 0 })],
    products: [{ _id: productId, name: "Retail Shampoo", category: "Retail Care", baseUnit: "ml", status: "ACTIVE" }],
  });
  assert.equal(result.rows[0].grossSalesPaise, 20_000);
  assert.equal(result.rows[0].netSalesPaise, 20_000);
  assert.equal(result.rows[0].recordedInventoryCostPaise, null);
  assert.equal(result.rows[0].grossProfitPaise, null);
  assert.equal(result.rows[0].costState, "UNKNOWN");

  bill.inventoryConsumptionSnapshot.deductionStatus = "SKIPPED";
  const skipped = buildRetailSalesRows({ bills: [bill], ledgers: [], products: [] });
  assert.equal(skipped.rows[0].grossSalesPaise, 20_000);
  assert.equal(skipped.rows[0].recordedInventoryCostPaise, null);
});

test("retail report applies period and product filters with JSON and CSV parity", async () => {
  const vendorId = new mongoose.Types.ObjectId();
  const productId = new mongoose.Types.ObjectId();
  const bill = retailBill({ productId, discountAmount: 0 });
  const report = await loadInventoryReport({
    vendorId,
    reportType: "retail-sales",
    query: {
      period: "custom",
      from: "2026-11-01",
      to: "2026-11-30",
      productId: String(productId),
      category: "Retail Care",
    },
    dependencies: {
      now: new Date("2026-12-02T00:00:00.000Z"),
      loadBills: async () => [bill],
      loadLedgers: async () => [retailLedger({ bill, productId })],
      loadProducts: async () => [{
        _id: productId,
        name: "Retail Shampoo",
        category: "Retail Care",
        baseUnit: "ml",
        status: "ACTIVE",
      }],
    },
  });
  assert.equal(report.rows.length, 1);
  assert.equal(report.filters.timezone, "Asia/Kolkata");
  assert.deepEqual(report.summary.quantityTotalsByUnit, { ml: 200, g: 0, pcs: 0 });
  assert.equal(report.summary.grossSalesPaise, 40_000);
  assert.equal(report.summary.recordedInventoryCostPaise, 15_000);
  assert.equal(report.summary.grossProfitPaise, 25_000);
  const csv = inventoryReportToCsv(report);
  assert.match(csv, /"Retail Shampoo"/);
  assert.match(csv, /"400"/);
  assert.match(csv, /"150"/);
  assert.match(csv, /"250"/);
  assert.match(csv, /"Asia\/Kolkata"/);

  const filtered = buildRetailSalesRows({
    bills: [bill],
    ledgers: [],
    products: [{ _id: productId, category: "Retail Care" }],
    filters: { category: "Other" },
  });
  assert.equal(filtered.rows.length, 0);

  const empty = await loadInventoryReport({
    vendorId,
    reportType: "retail-sales",
    query: { period: "today" },
    dependencies: {
      now: new Date("2026-12-02T00:00:00.000Z"),
      loadBills: async () => [],
      loadLedgers: async () => [],
      loadProducts: async () => [],
    },
  });
  assert.deepEqual(empty.rows, []);
  assert.equal(empty.summary.productCount, 0);
  assert.equal(empty.summary.grossProfitPaise, 0);
});
