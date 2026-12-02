const mongoose = require("mongoose");
const InventoryProduct = require("../models/InventoryProduct");
const InventoryStockBalance = require("../models/InventoryStockBalance");

const REPORT_TYPES = new Set(["current-stock", "low-stock"]);
const PRODUCT_STATUSES = new Set(["ALL", "ACTIVE", "ARCHIVED"]);
const STOCK_STATUSES = new Set(["", "NEGATIVE", "OUT_OF_STOCK", "LOW_STOCK"]);

class InventoryReportError extends Error {
  constructor(message, code, statusCode = 400) {
    super(message);
    this.name = "InventoryReportError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

function escapeRegex(value) {
  return String(value || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function normalizeFilters(query = {}) {
  const status = String(query.status || "ALL").trim().toUpperCase();
  const stockStatus = String(query.stockStatus || "").trim().toUpperCase();
  if (!PRODUCT_STATUSES.has(status)) {
    throw new InventoryReportError("Product status is invalid", "invalid_product_status");
  }
  if (!STOCK_STATUSES.has(stockStatus)) {
    throw new InventoryReportError("Stock status is invalid", "invalid_stock_status");
  }
  return {
    search: InventoryProduct.normalizeName(query.search),
    category: String(query.category || "").trim().slice(0, 100),
    status,
    stockStatus,
  };
}

function getStockStatus(quantityBaseUnits, thresholdBaseUnits) {
  if (quantityBaseUnits < 0) return "NEGATIVE";
  if (quantityBaseUnits === 0) return "OUT_OF_STOCK";
  if (thresholdBaseUnits > 0 && quantityBaseUnits <= thresholdBaseUnits) return "LOW_STOCK";
  return "IN_STOCK";
}

function buildInventoryReportRow(product = {}, balance = null) {
  const quantityBaseUnits = Number(balance?.quantityBaseUnits || 0);
  const packageSizeBaseUnits = Number(product.packageSizeBaseUnits || 1);
  const thresholdBaseUnits = Number(product.lowStockThresholdBaseUnits || 0);
  const costState = balance?.costState || "EMPTY";
  const averageUnitCostMicropaise = costState === "KNOWN" && Number.isSafeInteger(balance?.averageUnitCostMicropaise)
    ? balance.averageUnitCostMicropaise
    : null;
  const weightedAverageUnitCostPaise = averageUnitCostMicropaise === null
    ? null
    : averageUnitCostMicropaise / 1_000_000;
  const totalInventoryValuePaise = quantityBaseUnits === 0
    ? 0
    : averageUnitCostMicropaise === null
      ? null
      : quantityBaseUnits * averageUnitCostMicropaise / 1_000_000;
  const stockStatus = getStockStatus(quantityBaseUnits, thresholdBaseUnits);
  const thresholdConfigured = thresholdBaseUnits > 0;
  return {
    productId: String(product._id),
    productName: product.name || "",
    category: product.category || "",
    baseUnit: product.baseUnit || "",
    productStatus: product.status || "ACTIVE",
    archived: product.status === "ARCHIVED",
    quantityBaseUnits,
    packageSizeBaseUnits,
    packageLabel: product.packageLabel || "package",
    packageEquivalent: packageSizeBaseUnits > 0 ? quantityBaseUnits / packageSizeBaseUnits : null,
    weightedAverageUnitCostPaise,
    costState,
    totalInventoryValuePaise,
    minimumStockThresholdBaseUnits: thresholdBaseUnits,
    thresholdConfigured,
    stockStatus,
    suggestedReplenishmentBaseUnits: thresholdConfigured
      ? Math.max(thresholdBaseUnits - quantityBaseUnits, 0)
      : null,
  };
}

async function loadInventoryReport({ vendorId, reportType, query = {}, dependencies = {} }) {
  if (!mongoose.Types.ObjectId.isValid(String(vendorId || ""))) {
    throw new InventoryReportError("Vendor is invalid", "invalid_vendor");
  }
  if (!REPORT_TYPES.has(reportType)) {
    throw new InventoryReportError("Inventory report is invalid", "invalid_inventory_report", 404);
  }
  const filters = normalizeFilters(query);
  const match = { vendorId: new mongoose.Types.ObjectId(String(vendorId)) };
  if (filters.status !== "ALL") match.status = filters.status;
  if (filters.search) match.normalizedName = { $regex: escapeRegex(filters.search) };
  if (filters.category) match.category = { $regex: `^${escapeRegex(filters.category)}$`, $options: "i" };
  const ProductModel = dependencies.ProductModel || InventoryProduct;
  const BalanceModel = dependencies.BalanceModel || InventoryStockBalance;
  const rows = await ProductModel.aggregate([
    { $match: match },
    {
      $lookup: {
        from: BalanceModel.collection.name,
        let: { productId: "$_id", productVendorId: "$vendorId" },
        pipeline: [{
          $match: {
            $expr: {
              $and: [
                { $eq: ["$productId", "$$productId"] },
                { $eq: ["$vendorId", "$$productVendorId"] },
              ],
            },
          },
        }],
        as: "balance",
      },
    },
    { $unwind: { path: "$balance", preserveNullAndEmptyArrays: true } },
    { $sort: { normalizedName: 1, _id: 1 } },
  ]);
  let reportRows = rows.map((row) => buildInventoryReportRow(row, row.balance));
  if (reportType === "low-stock") {
    reportRows = reportRows.filter((row) => row.stockStatus !== "IN_STOCK");
  }
  if (filters.stockStatus) {
    reportRows = reportRows.filter((row) => row.stockStatus === filters.stockStatus);
  }
  const knownValueRows = reportRows.filter((row) => row.totalInventoryValuePaise !== null);
  return {
    reportType,
    filters,
    rows: reportRows,
    summary: {
      productCount: reportRows.length,
      knownInventoryValuePaise: knownValueRows.reduce(
        (sum, row) => sum + Number(row.totalInventoryValuePaise || 0),
        0
      ),
      unknownCostProductCount: reportRows.filter(
        (row) => row.quantityBaseUnits !== 0 && row.totalInventoryValuePaise === null
      ).length,
    },
  };
}

function csvValue(value) {
  let text = value === null || value === undefined ? "" : String(value);
  if (/^[=+\-@]/.test(text)) text = `'${text}`;
  return `"${text.replaceAll('"', '""')}"`;
}

function inventoryReportToCsv(report) {
  const currentHeaders = [
    "Product", "Category", "Product Status", "Base Unit", "Current Quantity",
    "Package Equivalent", "Package Label", "WAC Per Base Unit (INR)",
    "Cost State", "Total Inventory Value (INR)", "Minimum Stock Threshold", "Stock Status",
  ];
  const lowHeaders = [
    "Product", "Category", "Product Status", "Current Quantity", "Base Unit",
    "Minimum Stock Threshold", "Stock Status", "Suggested Replenishment", "Replenishment Unit",
  ];
  const headers = report.reportType === "current-stock" ? currentHeaders : lowHeaders;
  const rows = report.rows.map((row) => report.reportType === "current-stock"
    ? [
        row.productName,
        row.category,
        row.productStatus,
        row.baseUnit,
        row.quantityBaseUnits,
        row.packageEquivalent,
        row.packageLabel,
        row.weightedAverageUnitCostPaise === null ? "Unknown" : row.weightedAverageUnitCostPaise / 100,
        row.costState,
        row.totalInventoryValuePaise === null ? "Unknown" : row.totalInventoryValuePaise / 100,
        row.thresholdConfigured ? row.minimumStockThresholdBaseUnits : "Not configured",
        row.stockStatus,
      ]
    : [
        row.productName,
        row.category,
        row.productStatus,
        row.quantityBaseUnits,
        row.baseUnit,
        row.thresholdConfigured ? row.minimumStockThresholdBaseUnits : "Not configured",
        row.stockStatus,
        row.suggestedReplenishmentBaseUnits ?? "Not available",
        row.baseUnit,
      ]);
  return `\uFEFF${[headers, ...rows].map((row) => row.map(csvValue).join(",")).join("\r\n")}`;
}

module.exports = {
  InventoryReportError,
  buildInventoryReportRow,
  getStockStatus,
  inventoryReportToCsv,
  loadInventoryReport,
  normalizeFilters,
};
