const assert = require("node:assert/strict");
const test = require("node:test");
const mongoose = require("mongoose");
const {
  buildInventoryReportRow,
  getStockStatus,
  inventoryReportToCsv,
  loadInventoryReport,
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
