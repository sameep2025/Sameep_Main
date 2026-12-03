const mongoose = require("mongoose");
const InventoryProduct = require("../models/InventoryProduct");
const InventoryStockBalance = require("../models/InventoryStockBalance");
const InventoryStockLedger = require("../models/InventoryStockLedger");
const BillingSession = require("../models/BillingSession");
const {
  StylistRevenueAllocationError,
  reconcileStylistBillRevenue,
} = require("./stylistRevenueAllocationService");
const {
  REPORTING_TIMEZONE,
  getIstDateParts,
  getIstDayBounds,
  getIstMonthStart,
  istCalendarStartToUtc,
} = require("./revenueReportingTimezone");

const REPORT_TYPES = new Set([
  "current-stock",
  "low-stock",
  "product-consumption",
  "service-consumption",
  "retail-sales",
]);
const PRODUCT_STATUSES = new Set(["ALL", "ACTIVE", "ARCHIVED"]);
const STOCK_STATUSES = new Set(["", "NEGATIVE", "OUT_OF_STOCK", "LOW_STOCK"]);
const CONSUMPTION_PERIODS = new Set(["today", "this_month", "last_month", "custom"]);
const MAX_CONSUMPTION_RANGE_DAYS = 366;
const DAY_MS = 24 * 60 * 60 * 1000;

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

function toYmd({ year, month, day }) {
  return `${year}-${String(month + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function parseYmd(value, field) {
  const text = String(value || "").trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (!match) throw new InventoryReportError(`${field} must use YYYY-MM-DD`, `invalid_${field}`);
  const year = Number(match[1]);
  const month = Number(match[2]) - 1;
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month ||
    date.getUTCDate() !== day
  ) {
    throw new InventoryReportError(`${field} is not a valid date`, `invalid_${field}`);
  }
  return { text, year, month, day, utcMs: date.getTime() };
}

function resolveConsumptionFilters(query = {}, now = new Date()) {
  const period = String(query.period || "this_month").trim().toLowerCase();
  if (!CONSUMPTION_PERIODS.has(period)) {
    throw new InventoryReportError("Consumption period is invalid", "invalid_consumption_period");
  }
  const productId = String(query.productId || "").trim();
  if (productId && !mongoose.Types.ObjectId.isValid(productId)) {
    throw new InventoryReportError("Product is invalid", "invalid_product");
  }
  const category = String(query.category || "").trim();
  if (category.length > 100) {
    throw new InventoryReportError("Category is too long", "invalid_category");
  }
  const service = String(query.service || "").trim();
  if (service.length > 160) {
    throw new InventoryReportError("Service filter is too long", "invalid_service");
  }
  const serviceCategory = String(query.serviceCategory || "").trim();
  if (serviceCategory.length > 240) {
    throw new InventoryReportError("Service category filter is too long", "invalid_service_category");
  }
  let start;
  let endExclusive;
  let from;
  let to;

  if (period === "today") {
    ({ start, endExclusive } = getIstDayBounds(now));
    const parts = getIstDateParts(now);
    from = to = toYmd(parts);
  } else if (period === "this_month") {
    start = getIstMonthStart(now);
    const parts = getIstDateParts(now);
    endExclusive = istCalendarStartToUtc({ ...parts, day: parts.day + 1 });
    from = toYmd({ year: parts.year, month: parts.month, day: 1 });
    to = toYmd(parts);
  } else if (period === "last_month") {
    const parts = getIstDateParts(now);
    const previousMonth = new Date(Date.UTC(parts.year, parts.month - 1, 1));
    const year = previousMonth.getUTCFullYear();
    const month = previousMonth.getUTCMonth();
    const finalDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
    start = istCalendarStartToUtc({ year, month, day: 1 });
    endExclusive = istCalendarStartToUtc({ year, month: month + 1, day: 1 });
    from = toYmd({ year, month, day: 1 });
    to = toYmd({ year, month, day: finalDay });
  } else {
    const parsedFrom = parseYmd(query.from, "from");
    const parsedTo = parseYmd(query.to, "to");
    if (parsedTo.utcMs < parsedFrom.utcMs) {
      throw new InventoryReportError("To date must not be before from date", "invalid_date_range");
    }
    const rangeDays = Math.round((parsedTo.utcMs - parsedFrom.utcMs) / DAY_MS) + 1;
    if (rangeDays > MAX_CONSUMPTION_RANGE_DAYS) {
      throw new InventoryReportError(
        `Date range cannot exceed ${MAX_CONSUMPTION_RANGE_DAYS} days`,
        "date_range_too_large"
      );
    }
    start = istCalendarStartToUtc(parsedFrom);
    endExclusive = istCalendarStartToUtc({ ...parsedTo, day: parsedTo.day + 1 });
    from = parsedFrom.text;
    to = parsedTo.text;
  }

  return {
    period,
    productId,
    category,
    service,
    serviceCategory,
    from,
    to,
    start,
    endExclusive,
    timezone: REPORTING_TIMEZONE,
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

function buildConsumptionRow(row = {}) {
  const quantityBaseUnits = Number(row.quantityBaseUnits || 0);
  const knownCostQuantityBaseUnits = Number(row.knownCostQuantityBaseUnits || 0);
  const unknownCostQuantityBaseUnits = Number(row.unknownCostQuantityBaseUnits || 0);
  const missingRecordedCostCount = Number(row.missingRecordedCostCount || 0);
  const knownRecordedConsumptionCostPaise = Number(row.knownRecordedConsumptionCostPaise || 0);
  const hasUnknownCost = unknownCostQuantityBaseUnits > 0 || missingRecordedCostCount > 0;
  const costState = hasUnknownCost
    ? knownCostQuantityBaseUnits > 0 ? "PARTIAL" : "UNKNOWN"
    : "KNOWN";
  return {
    productId: String(row._id),
    productName: row.historicalProductName || row.currentProductName || "Historical product",
    category: row.category || "",
    baseUnit: row.historicalBaseUnit || row.currentBaseUnit || "",
    productStatus: row.productStatus || "HISTORICAL",
    archived: row.productStatus === "ARCHIVED",
    quantityBaseUnits,
    distinctBillCount: Number(row.distinctBillCount || 0),
    movementCount: Number(row.movementCount || 0),
    knownCostQuantityBaseUnits,
    unknownCostQuantityBaseUnits,
    knownRecordedConsumptionCostPaise,
    recordedConsumptionCostPaise: hasUnknownCost ? null : knownRecordedConsumptionCostPaise,
    costState,
  };
}

async function loadProductConsumptionReport({ vendorId, query = {}, dependencies = {} }) {
  const filters = resolveConsumptionFilters(query, dependencies.now || new Date());
  const LedgerModel = dependencies.LedgerModel || InventoryStockLedger;
  const ProductModel = dependencies.ProductModel || InventoryProduct;
  const BillingModel = dependencies.BillingModel || BillingSession;
  const match = {
    vendorId: new mongoose.Types.ObjectId(String(vendorId)),
    movementType: "SERVICE_CONSUMPTION",
    actualActivityAt: { $gte: filters.start, $lt: filters.endExclusive },
  };
  if (filters.productId) match.productId = new mongoose.Types.ObjectId(filters.productId);
  const pipeline = [
    { $match: match },
    {
      $lookup: {
        from: ProductModel.collection.name,
        let: { productId: "$productId", movementVendorId: "$vendorId" },
        pipeline: [{
          $match: {
            $expr: {
              $and: [
                { $eq: ["$_id", "$$productId"] },
                { $eq: ["$vendorId", "$$movementVendorId"] },
              ],
            },
          },
        }],
        as: "product",
      },
    },
    { $unwind: { path: "$product", preserveNullAndEmptyArrays: true } },
  ];
  if (filters.category) {
    pipeline.push({
      $match: { "product.category": { $regex: `^${escapeRegex(filters.category)}$`, $options: "i" } },
    });
  }
  pipeline.push(
    {
      $lookup: {
        from: BillingModel.collection.name,
        let: { billingId: "$source.billingSessionId", movementVendorId: "$vendorId" },
        pipeline: [
          {
            $match: {
              $expr: {
                $and: [
                  { $eq: ["$_id", "$$billingId"] },
                  { $eq: ["$vendorId", "$$movementVendorId"] },
                ],
              },
            },
          },
          { $project: { "inventoryConsumptionSnapshot.aggregatedProducts": 1 } },
        ],
        as: "billing",
      },
    },
    { $unwind: { path: "$billing", preserveNullAndEmptyArrays: true } },
    {
      $set: {
        historicalProduct: {
          $arrayElemAt: [{
            $filter: {
              input: { $ifNull: ["$billing.inventoryConsumptionSnapshot.aggregatedProducts", []] },
              as: "snapshotProduct",
              cond: { $eq: ["$$snapshotProduct.productId", "$productId"] },
            },
          }, 0],
        },
      },
    },
    { $sort: { actualActivityAt: -1, _id: -1 } },
    {
      $group: {
        _id: "$productId",
        historicalProductName: { $first: "$historicalProduct.productName" },
        historicalBaseUnit: { $first: "$historicalProduct.baseUnit" },
        currentProductName: { $first: "$product.name" },
        currentBaseUnit: { $first: "$product.baseUnit" },
        category: { $first: "$product.category" },
        productStatus: { $first: "$product.status" },
        quantityBaseUnits: { $sum: { $abs: "$quantityDeltaBaseUnits" } },
        billIds: { $addToSet: "$source.billingSessionId" },
        movementCount: { $sum: 1 },
        knownCostQuantityBaseUnits: { $sum: "$knownCostQuantityBaseUnits" },
        unknownCostQuantityBaseUnits: { $sum: "$unknownCostQuantityBaseUnits" },
        knownRecordedConsumptionCostPaise: { $sum: { $ifNull: ["$knownMovementCostPaise", 0] } },
        missingRecordedCostCount: {
          $sum: {
            $cond: [{
              $and: [
                { $gt: ["$knownCostQuantityBaseUnits", 0] },
                { $eq: ["$knownMovementCostPaise", null] },
              ],
            }, 1, 0],
          },
        },
      },
    },
    {
      $set: {
        distinctBillCount: {
          $size: {
            $filter: { input: "$billIds", as: "billId", cond: { $ne: ["$$billId", null] } },
          },
        },
      },
    }
  );
  const aggregated = await LedgerModel.aggregate(pipeline);
  const rows = aggregated.map(buildConsumptionRow).sort((left, right) =>
    left.productName.localeCompare(right.productName, "en", { sensitivity: "base" })
  );
  const quantityTotalsByUnit = { ml: 0, g: 0, pcs: 0 };
  for (const row of rows) {
    if (Object.prototype.hasOwnProperty.call(quantityTotalsByUnit, row.baseUnit)) {
      quantityTotalsByUnit[row.baseUnit] += row.quantityBaseUnits;
    }
  }
  const hasUnknownCosts = rows.some((row) => row.recordedConsumptionCostPaise === null);
  return {
    reportType: "product-consumption",
    filters: {
      period: filters.period,
      productId: filters.productId,
      category: filters.category,
      from: filters.from,
      to: filters.to,
      timezone: filters.timezone,
    },
    rows,
    summary: {
      productCount: rows.length,
      distinctBillCount: new Set(
        aggregated.flatMap((row) => (row.billIds || []).filter(Boolean).map(String))
      ).size,
      quantityTotalsByUnit,
      knownRecordedConsumptionCostPaise: rows.reduce(
        (sum, row) => sum + row.knownRecordedConsumptionCostPaise,
        0
      ),
      recordedConsumptionCostPaise: hasUnknownCosts
        ? null
        : rows.reduce((sum, row) => sum + Number(row.recordedConsumptionCostPaise || 0), 0),
      unknownCostProductCount: rows.filter((row) => row.recordedConsumptionCostPaise === null).length,
    },
  };
}

function distributeCostPaise(totalCostPaise, rows) {
  const totalQuantity = rows.reduce((sum, row) => sum + row.quantityBaseUnits, 0);
  if (!Number.isSafeInteger(totalCostPaise) || totalCostPaise < 0 || totalQuantity <= 0) {
    return rows.map(() => null);
  }
  const denominator = BigInt(totalQuantity);
  const allocations = rows.map((row, index) => {
    const numerator = BigInt(totalCostPaise) * BigInt(row.quantityBaseUnits);
    return {
      index,
      value: Number(numerator / denominator),
      remainder: numerator % denominator,
    };
  });
  let remaining = totalCostPaise - allocations.reduce((sum, row) => sum + row.value, 0);
  allocations
    .slice()
    .sort((left, right) => {
      if (left.remainder === right.remainder) return left.index - right.index;
      return left.remainder > right.remainder ? -1 : 1;
    })
    .slice(0, remaining)
    .forEach((row) => { allocations[row.index].value += 1; });
  return allocations.map((row) => row.value);
}

function serviceIdentity(line = {}) {
  const source = String(line.serviceSource || "").trim().toLowerCase();
  const id = String(line.serviceId || "").trim();
  return source && mongoose.Types.ObjectId.isValid(id) ? `${source}:${id}` : "";
}

function servicePathForLine(billing, line) {
  const cartItem = (billing?.cartItems || []).find((item, index) => {
    if (index !== Number(line.lineIndex)) return false;
    return String(item?.itemId || "") === String(line.serviceId || "") &&
      String(item?.itemSource || "").toLowerCase() === String(line.serviceSource || "").toLowerCase();
  });
  return Array.isArray(cartItem?.nodePath)
    ? cartItem.nodePath.map((part) => String(part || "").trim()).filter(Boolean)
    : [];
}

function movementProductSnapshot(movement = {}) {
  const productId = String(movement.productId || "");
  const snapshot = (movement.billing?.inventoryConsumptionSnapshot?.aggregatedProducts || [])
    .find((row) => String(row.productId || "") === productId);
  return {
    productId,
    productName: snapshot?.productName || movement.product?.name || "Historical product",
    baseUnit: snapshot?.baseUnit || movement.product?.baseUnit || "",
    productStatus: movement.product?.status || "HISTORICAL",
  };
}

function movementCostDetails(movement = {}) {
  const quantityBaseUnits = Math.abs(Number(movement.quantityDeltaBaseUnits || 0));
  const knownCostQuantityBaseUnits = Number(movement.knownCostQuantityBaseUnits || 0);
  const unknownCostQuantityBaseUnits = Number(movement.unknownCostQuantityBaseUnits || 0);
  const knownCost = movement.knownMovementCostPaise;
  const fullyKnown = unknownCostQuantityBaseUnits === 0 &&
    knownCostQuantityBaseUnits === quantityBaseUnits &&
    Number.isSafeInteger(knownCost) && knownCost >= 0;
  return {
    quantityBaseUnits,
    knownCostQuantityBaseUnits,
    unknownCostQuantityBaseUnits,
    knownRecordedConsumptionCostPaise: Number.isSafeInteger(knownCost) && knownCost >= 0 ? knownCost : 0,
    hasKnownCostSnapshot: Number.isSafeInteger(knownCost) && knownCost >= 0,
    fullyKnown,
  };
}

function extractServiceMovementAttributions(movement = {}) {
  const product = movementProductSnapshot(movement);
  const cost = movementCostDetails(movement);
  const billing = movement.billing || null;
  const lines = billing?.inventoryConsumptionSnapshot?.lines || [];
  const attributions = [];
  for (const line of lines) {
    const identity = serviceIdentity(line);
    if (!identity) continue;
    for (const consumption of line.consumptions || []) {
      if (
        String(consumption.productId || "") !== product.productId ||
        !Number.isSafeInteger(Number(consumption.finalConsumptionBaseUnits)) ||
        Number(consumption.finalConsumptionBaseUnits) <= 0
      ) continue;
      const path = servicePathForLine(billing, line);
      attributions.push({
        serviceKey: identity,
        serviceSource: String(line.serviceSource || ""),
        serviceId: String(line.serviceId || ""),
        serviceName: String(line.serviceName || "").trim() || "Historical service",
        servicePath: path,
        serviceQuantity: Number(line.serviceQuantity || 0),
        occurrenceKey: `${movement.source?.billingSessionId || movement._id}:${line.lineIndex}:${line.lineKey || ""}`,
        productId: product.productId,
        productName: String(consumption.productName || "").trim() || product.productName,
        baseUnit: String(consumption.baseUnit || "").trim() || product.baseUnit,
        productStatus: product.productStatus,
        quantityBaseUnits: Number(consumption.finalConsumptionBaseUnits),
      });
    }
  }
  const attributedQuantity = attributions.reduce((sum, row) => sum + row.quantityBaseUnits, 0);
  if (!attributions.length || attributedQuantity !== cost.quantityBaseUnits) {
    return [{
      serviceKey: "__unallocated__",
      serviceSource: "",
      serviceId: "",
      serviceName: "Unallocated historical consumption",
      servicePath: [],
      serviceQuantity: null,
      occurrenceKey: `unallocated:${movement._id}`,
      productId: product.productId,
      productName: product.productName,
      baseUnit: product.baseUnit,
      productStatus: product.productStatus,
      quantityBaseUnits: cost.quantityBaseUnits,
      recordedConsumptionCostPaise: cost.fullyKnown
        ? cost.knownRecordedConsumptionCostPaise
        : null,
      knownRecordedConsumptionCostPaise: cost.knownRecordedConsumptionCostPaise,
      knownCostQuantityBaseUnits: cost.knownCostQuantityBaseUnits,
      unknownCostQuantityBaseUnits: cost.unknownCostQuantityBaseUnits,
      attributionAvailable: false,
      attributionIssue: !billing
        ? "Completed bill snapshot is unavailable"
        : "Historical snapshot does not reconcile with the applied ledger movement",
    }];
  }
  const allocatedKnownCosts = cost.hasKnownCostSnapshot
    ? distributeCostPaise(cost.knownRecordedConsumptionCostPaise, attributions)
    : attributions.map(() => null);
  const allocatedKnownQuantities = distributeCostPaise(cost.knownCostQuantityBaseUnits, attributions);
  const allocatedUnknownQuantities = distributeCostPaise(cost.unknownCostQuantityBaseUnits, attributions);
  return attributions.map((row, index) => ({
    ...row,
    recordedConsumptionCostPaise: cost.fullyKnown ? allocatedKnownCosts[index] : null,
    knownRecordedConsumptionCostPaise: allocatedKnownCosts[index] ?? 0,
    knownCostQuantityBaseUnits: allocatedKnownQuantities[index] ?? 0,
    unknownCostQuantityBaseUnits: allocatedUnknownQuantities[index] ?? 0,
    attributionAvailable: true,
    attributionIssue: "",
  }));
}

function buildServiceConsumptionRows(movements = [], filters = {}) {
  const services = new Map();
  for (const movement of movements) {
    for (const attribution of extractServiceMovementAttributions(movement)) {
      if (filters.service) {
        const value = `${attribution.serviceName} ${attribution.servicePath.join(" ")}`.toLowerCase();
        if (!value.includes(filters.service.toLowerCase())) continue;
      }
      if (filters.serviceCategory) {
        const path = attribution.servicePath.join(" / ").toLowerCase();
        if (!path.includes(filters.serviceCategory.toLowerCase())) continue;
      }
      if (!services.has(attribution.serviceKey)) {
        services.set(attribution.serviceKey, {
          serviceKey: attribution.serviceKey,
          serviceSource: attribution.serviceSource,
          serviceId: attribution.serviceId,
          serviceName: attribution.serviceName,
          servicePath: attribution.servicePath,
          attributionAvailable: attribution.attributionAvailable,
          attributionIssues: new Set(),
          occurrences: new Map(),
          unallocatedOccurrences: new Set(),
          products: new Map(),
        });
      }
      const service = services.get(attribution.serviceKey);
      if (attribution.attributionIssue) service.attributionIssues.add(attribution.attributionIssue);
      if (!attribution.attributionAvailable) {
        service.unallocatedOccurrences.add(attribution.occurrenceKey);
      }
      if (attribution.serviceQuantity !== null && !service.occurrences.has(attribution.occurrenceKey)) {
        service.occurrences.set(attribution.occurrenceKey, attribution.serviceQuantity);
      }
      if (!service.products.has(attribution.productId)) {
        service.products.set(attribution.productId, {
          productId: attribution.productId,
          productName: attribution.productName,
          baseUnit: attribution.baseUnit,
          productStatus: attribution.productStatus,
          quantityBaseUnits: 0,
          knownRecordedConsumptionCostPaise: 0,
          knownCostQuantityBaseUnits: 0,
          unknownCostQuantityBaseUnits: 0,
          costComplete: true,
        });
      }
      const product = service.products.get(attribution.productId);
      product.quantityBaseUnits += attribution.quantityBaseUnits;
      product.knownRecordedConsumptionCostPaise += attribution.knownRecordedConsumptionCostPaise;
      product.knownCostQuantityBaseUnits += attribution.knownCostQuantityBaseUnits;
      product.unknownCostQuantityBaseUnits += attribution.unknownCostQuantityBaseUnits;
      if (attribution.recordedConsumptionCostPaise === null) product.costComplete = false;
    }
  }
  return Array.from(services.values()).map((service) => {
    const products = Array.from(service.products.values()).map((product) => ({
      ...product,
      archived: product.productStatus === "ARCHIVED",
      costState: product.costComplete
        ? "KNOWN"
        : product.knownCostQuantityBaseUnits > 0 ? "PARTIAL" : "UNKNOWN",
      recordedConsumptionCostPaise: product.costComplete
        ? product.knownRecordedConsumptionCostPaise
        : null,
    })).sort((left, right) => left.productName.localeCompare(right.productName, "en", { sensitivity: "base" }));
    const costComplete = products.every((product) => product.recordedConsumptionCostPaise !== null);
    return {
      serviceKey: service.serviceKey,
      serviceSource: service.serviceSource,
      serviceId: service.serviceId,
      serviceName: service.serviceName,
      servicePath: service.servicePath,
      servicePathLabel: service.servicePath.join(" / "),
      serviceUnitsPerformed: service.attributionAvailable
        ? Array.from(service.occurrences.values()).reduce((sum, quantity) => sum + quantity, 0)
        : null,
      attributionAvailable: service.attributionAvailable,
      attributionIssues: Array.from(service.attributionIssues),
      unallocatedMovementCount: service.unallocatedOccurrences.size,
      knownRecordedConsumptionCostPaise: products.reduce(
        (sum, product) => sum + product.knownRecordedConsumptionCostPaise,
        0
      ),
      recordedConsumptionCostPaise: costComplete
        ? products.reduce((sum, product) => sum + product.recordedConsumptionCostPaise, 0)
        : null,
      costState: costComplete
        ? "KNOWN"
        : products.some((product) => product.knownCostQuantityBaseUnits > 0) ? "PARTIAL" : "UNKNOWN",
      products,
    };
  }).sort((left, right) => {
    if (left.attributionAvailable !== right.attributionAvailable) return left.attributionAvailable ? -1 : 1;
    return left.serviceName.localeCompare(right.serviceName, "en", { sensitivity: "base" });
  });
}

async function loadServiceConsumptionReport({ vendorId, query = {}, dependencies = {} }) {
  const filters = resolveConsumptionFilters(query, dependencies.now || new Date());
  const LedgerModel = dependencies.LedgerModel || InventoryStockLedger;
  const ProductModel = dependencies.ProductModel || InventoryProduct;
  const BillingModel = dependencies.BillingModel || BillingSession;
  const match = {
    vendorId: new mongoose.Types.ObjectId(String(vendorId)),
    movementType: "SERVICE_CONSUMPTION",
    actualActivityAt: { $gte: filters.start, $lt: filters.endExclusive },
  };
  if (filters.productId) match.productId = new mongoose.Types.ObjectId(filters.productId);
  const movements = await LedgerModel.aggregate([
    { $match: match },
    {
      $lookup: {
        from: ProductModel.collection.name,
        let: { productId: "$productId", movementVendorId: "$vendorId" },
        pipeline: [{
          $match: {
            $expr: { $and: [
              { $eq: ["$_id", "$$productId"] },
              { $eq: ["$vendorId", "$$movementVendorId"] },
            ] },
          },
        }, { $project: { name: 1, baseUnit: 1, status: 1 } }],
        as: "product",
      },
    },
    { $unwind: { path: "$product", preserveNullAndEmptyArrays: true } },
    {
      $lookup: {
        from: BillingModel.collection.name,
        let: { billingId: "$source.billingSessionId", movementVendorId: "$vendorId" },
        pipeline: [{
          $match: {
            $expr: { $and: [
              { $eq: ["$_id", "$$billingId"] },
              { $eq: ["$vendorId", "$$movementVendorId"] },
            ] },
          },
        }, { $project: { cartItems: 1, inventoryConsumptionSnapshot: 1 } }],
        as: "billing",
      },
    },
    { $unwind: { path: "$billing", preserveNullAndEmptyArrays: true } },
    { $sort: { actualActivityAt: -1, _id: -1 } },
  ]);
  const rows = buildServiceConsumptionRows(movements, filters);
  const quantityTotalsByUnit = { ml: 0, g: 0, pcs: 0 };
  let knownRecordedConsumptionCostPaise = 0;
  let hasUnknownCost = false;
  let unallocatedMovementCount = 0;
  for (const row of rows) {
    if (!row.attributionAvailable) unallocatedMovementCount += row.unallocatedMovementCount;
    knownRecordedConsumptionCostPaise += row.knownRecordedConsumptionCostPaise;
    if (row.recordedConsumptionCostPaise === null) hasUnknownCost = true;
    for (const product of row.products) {
      if (Object.prototype.hasOwnProperty.call(quantityTotalsByUnit, product.baseUnit)) {
        quantityTotalsByUnit[product.baseUnit] += product.quantityBaseUnits;
      }
    }
  }
  return {
    reportType: "service-consumption",
    filters: {
      period: filters.period,
      productId: filters.productId,
      service: filters.service,
      serviceCategory: filters.serviceCategory,
      from: filters.from,
      to: filters.to,
      timezone: filters.timezone,
    },
    rows,
    summary: {
      serviceCount: rows.filter((row) => row.attributionAvailable).length,
      serviceUnitsPerformed: rows.reduce(
        (sum, row) => sum + Number(row.serviceUnitsPerformed || 0),
        0
      ),
      quantityTotalsByUnit,
      knownRecordedConsumptionCostPaise,
      recordedConsumptionCostPaise: hasUnknownCost ? null : knownRecordedConsumptionCostPaise,
      unknownCostServiceCount: rows.filter((row) => row.recordedConsumptionCostPaise === null).length,
      unallocatedMovementCount,
    },
  };
}

function moneyToPaise(value) {
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0) return null;
  const paise = Math.round(number * 100);
  return Number.isSafeInteger(paise) ? paise : null;
}

function hasStoredMoney(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function buildRetailBillLineFinancials(bill = {}) {
  const cartItems = Array.isArray(bill.cartItems) ? bill.cartItems : [];
  const hasPersistedLineAmounts = cartItems.some((item) =>
    hasStoredMoney(item?.finalLineAmount) ||
    hasStoredMoney(item?.membershipDiscountAmount) ||
    hasStoredMoney(item?.manualDiscountAmount)
  );
  let lineBreakdown;
  if (hasPersistedLineAmounts) {
    lineBreakdown = cartItems.map((item, lineIndex) => {
      const hasExplicitDiscount = hasStoredMoney(item?.membershipDiscountAmount) ||
        hasStoredMoney(item?.manualDiscountAmount);
      const existingDiscountAmount = hasExplicitDiscount
        ? Number(item?.membershipDiscountAmount || 0) + Number(item?.manualDiscountAmount || 0)
        : undefined;
      return {
        item: { ...item, __lineIndex: lineIndex },
        existingDiscountAmount,
        finalLineAmount: hasStoredMoney(item?.finalLineAmount)
          ? item.finalLineAmount
          : hasExplicitDiscount
            ? Math.max(Number(item?.total || 0) - existingDiscountAmount, 0)
            : undefined,
        manualDiscountEligible: item?.manualDiscountEligible,
      };
    });
  } else {
    const gstLines = Array.isArray(bill.gstInvoiceSnapshot?.items)
      ? bill.gstInvoiceSnapshot.items
      : [];
    const usableGstLines = gstLines.length === cartItems.length &&
      gstLines.every((line) => Number.isSafeInteger(line?.totalDiscountPaise) && line.totalDiscountPaise >= 0);
    lineBreakdown = cartItems.map((item, lineIndex) => ({
      item: { ...item, __lineIndex: lineIndex },
      ...(usableGstLines ? {
        existingDiscountAmount: gstLines[lineIndex].totalDiscountPaise / 100,
        finalLineAmount: Math.max(
          Number(item?.total || 0) - gstLines[lineIndex].totalDiscountPaise / 100,
          0
        ),
      } : {}),
      manualDiscountEligible: item?.manualDiscountEligible,
    }));
  }
  try {
    const allocation = reconcileStylistBillRevenue({
      bill,
      lineBreakdown,
      membershipAllocationUnavailable:
        Number(bill.membershipDiscountAmount || 0) > 0 && !hasPersistedLineAmounts,
    });
    return {
      complete: true,
      issueCode: "",
      byLineIndex: new Map(allocation.lines.map((line) => [Number(line.item.__lineIndex), {
        grossSalesPaise: moneyToPaise(line.grossRevenue),
        allocatedDiscountsPaise: moneyToPaise(line.allocatedDiscounts),
        netSalesPaise: moneyToPaise(line.netRevenue),
      }])),
    };
  } catch (error) {
    if (!(error instanceof StylistRevenueAllocationError)) throw error;
    return {
      complete: false,
      issueCode: error.code || "retail_financial_allocation_unavailable",
      byLineIndex: new Map(),
    };
  }
}

function retailLedgerCostDetails(ledgers = [], expectedQuantityBaseUnits) {
  const quantityBaseUnits = ledgers.reduce(
    (sum, ledger) => sum + Math.abs(Number(ledger.quantityDeltaBaseUnits || 0)),
    0
  );
  const knownCostQuantityBaseUnits = ledgers.reduce(
    (sum, ledger) => sum + Number(ledger.knownCostQuantityBaseUnits || 0),
    0
  );
  const explicitlyUnknownCostQuantityBaseUnits = ledgers.reduce(
    (sum, ledger) => sum + Number(ledger.unknownCostQuantityBaseUnits || 0),
    0
  );
  const unknownCostQuantityBaseUnits = Math.max(
    explicitlyUnknownCostQuantityBaseUnits,
    quantityBaseUnits - knownCostQuantityBaseUnits
  );
  const knownInventoryCostPaise = ledgers.reduce((sum, ledger) => {
    const value = ledger.knownMovementCostPaise;
    return sum + (Number.isSafeInteger(value) && value >= 0 ? value : 0);
  }, 0);
  const costComplete = ledgers.length > 0 &&
    quantityBaseUnits === expectedQuantityBaseUnits &&
    knownCostQuantityBaseUnits === expectedQuantityBaseUnits &&
    unknownCostQuantityBaseUnits === 0 &&
    ledgers.every((ledger) => Number.isSafeInteger(ledger.knownMovementCostPaise));
  return {
    quantityBaseUnits,
    knownCostQuantityBaseUnits,
    unknownCostQuantityBaseUnits,
    knownInventoryCostPaise,
    recordedInventoryCostPaise: costComplete ? knownInventoryCostPaise : null,
    costComplete,
  };
}

function buildRetailSalesRows({ bills = [], ledgers = [], products = [], filters = {} }) {
  const productById = new Map(products.map((product) => [String(product._id), product]));
  const ledgersByBillProduct = new Map();
  for (const ledger of ledgers) {
    const key = `${ledger.source?.billingSessionId || ""}:${ledger.productId || ""}`;
    if (!ledgersByBillProduct.has(key)) ledgersByBillProduct.set(key, []);
    ledgersByBillProduct.get(key).push(ledger);
  }
  const grouped = new Map();
  const issues = [];
  for (const bill of bills) {
    const financials = buildRetailBillLineFinancials(bill);
    if (!financials.complete) {
      issues.push({ billingSessionId: String(bill._id || ""), code: financials.issueCode });
    }
    const retailLines = Array.isArray(bill.inventoryConsumptionSnapshot?.retailLines)
      ? bill.inventoryConsumptionSnapshot.retailLines
      : [];
    const linesByProduct = new Map();
    for (const line of retailLines) {
      const productId = String(line.productId || "");
      if (!productId || (filters.productId && productId !== filters.productId)) continue;
      if (!linesByProduct.has(productId)) linesByProduct.set(productId, []);
      linesByProduct.get(productId).push(line);
    }
    for (const [productId, productLines] of linesByProduct) {
      const currentProduct = productById.get(productId) || null;
      const category = String(currentProduct?.category || "").trim();
      if (filters.category && category.toLowerCase() !== filters.category.toLowerCase()) continue;
      const productName = String(productLines[0]?.productName || currentProduct?.name || "Historical product").trim();
      const baseUnit = String(productLines[0]?.baseUnit || currentProduct?.baseUnit || "").trim();
      const quantityPackages = productLines.reduce((sum, line) => sum + Number(line.quantityPackages || 0), 0);
      const quantityBaseUnits = productLines.reduce(
        (sum, line) => sum + Number(line.deductionQuantityBaseUnits || 0),
        0
      );
      const grossSnapshotPaise = productLines.reduce((sum, line) => sum + Number(line.totalPricePaise || 0), 0);
      let grossSalesPaise = 0;
      let allocatedDiscountsPaise = 0;
      let netSalesPaise = 0;
      let financialComplete = financials.complete;
      for (const line of productLines) {
        const lineFinancials = financials.byLineIndex.get(Number(line.lineIndex));
        if (!lineFinancials || lineFinancials.grossSalesPaise !== Number(line.totalPricePaise)) {
          financialComplete = false;
          continue;
        }
        grossSalesPaise += lineFinancials.grossSalesPaise;
        allocatedDiscountsPaise += lineFinancials.allocatedDiscountsPaise;
        netSalesPaise += lineFinancials.netSalesPaise;
      }
      if (!financialComplete) grossSalesPaise = grossSnapshotPaise;
      const ledgerRows = ledgersByBillProduct.get(`${bill._id}:${productId}`) || [];
      const cost = retailLedgerCostDetails(ledgerRows, quantityBaseUnits);
      const deductionStatus = String(bill.inventoryConsumptionSnapshot?.deductionStatus || "SKIPPED");
      const costComplete = deductionStatus === "APPLIED" && cost.costComplete;
      if (!grouped.has(productId)) {
        grouped.set(productId, {
          productId,
          productName,
          category,
          baseUnit,
          productStatus: currentProduct?.status || "HISTORICAL",
          archived: currentProduct?.status === "ARCHIVED",
          quantityPackages: 0,
          quantityBaseUnits: 0,
          packageDescriptions: new Set(),
          grossSalesPaise: 0,
          knownAllocatedDiscountsPaise: 0,
          knownNetSalesPaise: 0,
          financialComplete: true,
          knownInventoryCostPaise: 0,
          costComplete: true,
          knownCostQuantityBaseUnits: 0,
          unknownCostQuantityBaseUnits: 0,
          billIds: new Set(),
        });
      }
      const row = grouped.get(productId);
      row.quantityPackages += quantityPackages;
      row.quantityBaseUnits += quantityBaseUnits;
      row.grossSalesPaise += grossSalesPaise;
      row.knownAllocatedDiscountsPaise += allocatedDiscountsPaise;
      row.knownNetSalesPaise += netSalesPaise;
      if (!financialComplete) row.financialComplete = false;
      row.knownInventoryCostPaise += cost.knownInventoryCostPaise;
      row.knownCostQuantityBaseUnits += cost.knownCostQuantityBaseUnits;
      row.unknownCostQuantityBaseUnits += cost.unknownCostQuantityBaseUnits;
      if (!costComplete) row.costComplete = false;
      if (bill._id) row.billIds.add(String(bill._id));
      productLines.forEach((line) => row.packageDescriptions.add(
        `${Number(line.packageSizeBaseUnits || 0).toLocaleString("en-IN")} ${line.baseUnit} / ${line.packageLabel || "package"}`
      ));
    }
  }
  const rows = Array.from(grouped.values()).map((row) => {
    const allocatedDiscountsPaise = row.financialComplete ? row.knownAllocatedDiscountsPaise : null;
    const netSalesPaise = row.financialComplete ? row.knownNetSalesPaise : null;
    const recordedInventoryCostPaise = row.costComplete ? row.knownInventoryCostPaise : null;
    return {
      ...row,
      packageDescriptions: Array.from(row.packageDescriptions),
      sellingPackage: row.packageDescriptions.size === 1
        ? Array.from(row.packageDescriptions)[0]
        : "Historical package sizes vary",
      distinctBillCount: row.billIds.size,
      allocatedDiscountsPaise,
      netSalesPaise,
      recordedInventoryCostPaise,
      grossProfitPaise: netSalesPaise !== null && recordedInventoryCostPaise !== null
        ? netSalesPaise - recordedInventoryCostPaise
        : null,
      financialState: row.financialComplete ? "COMPLETE" : "INCOMPLETE",
      costState: row.costComplete
        ? "KNOWN"
        : row.knownCostQuantityBaseUnits > 0 ? "PARTIAL" : "UNKNOWN",
      billIds: undefined,
    };
  }).sort((left, right) => left.productName.localeCompare(right.productName, "en", { sensitivity: "base" }));
  return { rows, issues };
}

async function loadRetailSalesReport({ vendorId, query = {}, dependencies = {} }) {
  const filters = resolveConsumptionFilters(query, dependencies.now || new Date());
  const normalizedVendorId = new mongoose.Types.ObjectId(String(vendorId));
  const BillingModel = dependencies.BillingModel || BillingSession;
  const LedgerModel = dependencies.LedgerModel || InventoryStockLedger;
  const ProductModel = dependencies.ProductModel || InventoryProduct;
  const loadBills = dependencies.loadBills || (async () => BillingModel.find({
    vendorId: normalizedVendorId,
    status: "COMPLETED",
    createdAt: { $gte: filters.start, $lt: filters.endExclusive },
    "inventoryConsumptionSnapshot.retailLines.0": { $exists: true },
  }).select(
    "cartItems discountAmount membershipDiscountAmount gstInvoiceSnapshot " +
    "inventoryConsumptionSnapshot createdAt completedAt"
  ).lean());
  const bills = await loadBills();
  const billIds = bills.map((bill) => bill._id).filter(Boolean);
  const loadLedgers = dependencies.loadLedgers || (async () => billIds.length
    ? LedgerModel.find({
        vendorId: normalizedVendorId,
        movementType: "RETAIL_SALE",
        "source.billingSessionId": { $in: billIds },
      }).lean()
    : []);
  const productIds = Array.from(new Set(bills.flatMap((bill) =>
    (bill.inventoryConsumptionSnapshot?.retailLines || []).map((line) => String(line.productId || ""))
  ).filter(Boolean)));
  const loadProducts = dependencies.loadProducts || (async () => productIds.length
    ? ProductModel.find({ vendorId: normalizedVendorId, _id: { $in: productIds } })
        .select("name category baseUnit status")
        .lean()
    : []);
  const [ledgers, products] = await Promise.all([loadLedgers(), loadProducts()]);
  const result = buildRetailSalesRows({ bills, ledgers, products, filters });
  const quantityTotalsByUnit = { ml: 0, g: 0, pcs: 0 };
  result.rows.forEach((row) => {
    if (Object.prototype.hasOwnProperty.call(quantityTotalsByUnit, row.baseUnit)) {
      quantityTotalsByUnit[row.baseUnit] += row.quantityBaseUnits;
    }
  });
  const financialComplete = result.rows.every((row) => row.financialComplete);
  const costComplete = result.rows.every((row) => row.costComplete);
  const grossSalesPaise = result.rows.reduce((sum, row) => sum + row.grossSalesPaise, 0);
  const knownInventoryCostPaise = result.rows.reduce((sum, row) => sum + row.knownInventoryCostPaise, 0);
  const allocatedDiscountsPaise = financialComplete
    ? result.rows.reduce((sum, row) => sum + row.allocatedDiscountsPaise, 0)
    : null;
  const netSalesPaise = financialComplete
    ? result.rows.reduce((sum, row) => sum + row.netSalesPaise, 0)
    : null;
  return {
    reportType: "retail-sales",
    filters: {
      period: filters.period,
      productId: filters.productId,
      category: filters.category,
      from: filters.from,
      to: filters.to,
      timezone: filters.timezone,
    },
    gstTreatment: "Matches Revenue Dashboard: inclusive prices include embedded GST; exclusive GST added to invoices is excluded.",
    rows: result.rows,
    summary: {
      productCount: result.rows.length,
      quantityTotalsByUnit,
      grossSalesPaise,
      allocatedDiscountsPaise,
      netSalesPaise,
      knownInventoryCostPaise,
      recordedInventoryCostPaise: costComplete ? knownInventoryCostPaise : null,
      grossProfitPaise: financialComplete && costComplete
        ? netSalesPaise - knownInventoryCostPaise
        : null,
      financialComplete,
      costComplete,
      financialIncompleteProductCount: result.rows.filter((row) => !row.financialComplete).length,
      costIncompleteProductCount: result.rows.filter((row) => !row.costComplete).length,
    },
    reconciliation: {
      complete: result.issues.length === 0,
      issueCount: result.issues.length,
      issues: result.issues,
    },
  };
}

async function loadInventoryReport({ vendorId, reportType, query = {}, dependencies = {} }) {
  if (!mongoose.Types.ObjectId.isValid(String(vendorId || ""))) {
    throw new InventoryReportError("Vendor is invalid", "invalid_vendor");
  }
  if (!REPORT_TYPES.has(reportType)) {
    throw new InventoryReportError("Inventory report is invalid", "invalid_inventory_report", 404);
  }
  if (reportType === "product-consumption") {
    return loadProductConsumptionReport({ vendorId, query, dependencies });
  }
  if (reportType === "service-consumption") {
    return loadServiceConsumptionReport({ vendorId, query, dependencies });
  }
  if (reportType === "retail-sales") {
    return loadRetailSalesReport({ vendorId, query, dependencies });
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
  const consumptionHeaders = [
    "Product", "Category", "Product Status", "Base Unit", "Total Quantity Consumed",
    "Distinct Bills", "Recorded Consumption Cost (INR)", "Cost State",
    "Known Cost Quantity", "Unknown Cost Quantity", "From", "To", "Timezone",
  ];
  const serviceConsumptionHeaders = [
    "Service", "Service Source", "Service ID", "Service Category / Path",
    "Service Units Performed", "Attribution Status", "Product", "Product Status",
    "Base Unit", "Quantity Consumed", "Recorded Consumption Cost (INR)", "Cost State",
    "Known Cost Quantity", "Unknown Cost Quantity", "From", "To", "Timezone",
  ];
  const retailSalesHeaders = [
    "Product", "Category", "Product Status", "Base Unit", "Selling Package",
    "Quantity Sold (Packages)", "Quantity Sold (Base Units)", "Distinct Bills",
    "Gross Sales (INR)", "Allocated Discounts (INR)", "Net Sales (INR)",
    "Known Inventory Cost (INR)", "Recorded Inventory Cost (INR)", "Gross Profit (INR)", "Financial State",
    "Cost State", "Known Cost Quantity", "Unknown Cost Quantity", "From", "To", "Timezone",
  ];
  const headers = report.reportType === "current-stock"
    ? currentHeaders
    : report.reportType === "product-consumption"
      ? consumptionHeaders
      : report.reportType === "service-consumption"
        ? serviceConsumptionHeaders
        : report.reportType === "retail-sales" ? retailSalesHeaders : lowHeaders;
  if (report.reportType === "service-consumption") {
    const rows = report.rows.flatMap((service) => service.products.map((product) => [
      service.serviceName,
      service.serviceSource,
      service.serviceId,
      service.servicePathLabel,
      service.serviceUnitsPerformed ?? "Unavailable",
      service.attributionAvailable ? "Attributed" : "Unallocated",
      product.productName,
      product.productStatus,
      product.baseUnit,
      product.quantityBaseUnits,
      product.recordedConsumptionCostPaise === null
        ? "Unknown"
        : product.recordedConsumptionCostPaise / 100,
      product.costState,
      product.knownCostQuantityBaseUnits,
      product.unknownCostQuantityBaseUnits,
      report.filters.from,
      report.filters.to,
      report.filters.timezone,
    ]));
    return `\uFEFF${[headers, ...rows].map((row) => row.map(csvValue).join(",")).join("\r\n")}`;
  }
  if (report.reportType === "retail-sales") {
    const rows = report.rows.map((row) => [
      row.productName,
      row.category,
      row.productStatus,
      row.baseUnit,
      row.sellingPackage,
      row.quantityPackages,
      row.quantityBaseUnits,
      row.distinctBillCount,
      row.grossSalesPaise / 100,
      row.allocatedDiscountsPaise === null ? "Unavailable" : row.allocatedDiscountsPaise / 100,
      row.netSalesPaise === null ? "Unavailable" : row.netSalesPaise / 100,
      row.knownInventoryCostPaise / 100,
      row.recordedInventoryCostPaise === null ? "Unknown" : row.recordedInventoryCostPaise / 100,
      row.grossProfitPaise === null ? "Unavailable" : row.grossProfitPaise / 100,
      row.financialState,
      row.costState,
      row.knownCostQuantityBaseUnits,
      row.unknownCostQuantityBaseUnits,
      report.filters.from,
      report.filters.to,
      report.filters.timezone,
    ]);
    return `\uFEFF${[headers, ...rows].map((row) => row.map(csvValue).join(",")).join("\r\n")}`;
  }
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
    : report.reportType === "product-consumption"
      ? [
          row.productName,
          row.category,
          row.productStatus,
          row.baseUnit,
          row.quantityBaseUnits,
          row.distinctBillCount,
          row.recordedConsumptionCostPaise === null ? "Unknown" : row.recordedConsumptionCostPaise / 100,
          row.costState,
          row.knownCostQuantityBaseUnits,
          row.unknownCostQuantityBaseUnits,
          report.filters.from,
          report.filters.to,
          report.filters.timezone,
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
  loadProductConsumptionReport,
  loadRetailSalesReport,
  loadServiceConsumptionReport,
  normalizeFilters,
  resolveConsumptionFilters,
  retailLedgerCostDetails,
};
