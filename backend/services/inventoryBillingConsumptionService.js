const mongoose = require("mongoose");
const InventoryProduct = require("../models/InventoryProduct");
const InventoryServiceMapping = require("../models/InventoryServiceMapping");
const InventorySettings = require("../models/InventorySettings");
const InventoryStockBalance = require("../models/InventoryStockBalance");
const BillingSession = require("../models/BillingSession");
const Transaction = require("../models/Transaction");
const { resolveCanonicalMembershipMenuItems } = require("./canonicalMembershipMenuItem");
const { postInventoryMovement } = require("./inventoryStockService");
const { RETAIL_ITEM_SOURCE } = require("./inventoryRetailBillingService");

const SERVICE_SOURCES = new Set(["vendor_price_node", "vendor_menu_node", "custom_package"]);
const MAX_CONSUMPTION = 10_000_000;

class InventoryBillingConsumptionError extends Error {
  constructor(message, code, statusCode = 400) {
    super(message);
    this.name = "InventoryBillingConsumptionError";
    this.code = code;
    this.statusCode = statusCode;
    this.publicMessage = message;
  }
}

function withSession(query, session) {
  return session ? query.session(session) : query;
}

function normalizeSource(value) {
  const source = String(value || "").trim().toLowerCase();
  return SERVICE_SOURCES.has(source) ? source : "";
}

function normalizeId(value) {
  const id = String(value || "").trim();
  return mongoose.Types.ObjectId.isValid(id) ? id : "";
}

function serviceKey(source, id) {
  return `${source}:${id}`;
}

function normalizeOverrideQuantity(value, baseUnit) {
  const quantity = typeof value === "number" ? value : Number(value);
  if (!Number.isSafeInteger(quantity) || quantity < 0 || quantity > MAX_CONSUMPTION) {
    throw new InventoryBillingConsumptionError(
      `Inventory consumption override must be a whole number from 0 to ${MAX_CONSUMPTION.toLocaleString("en-IN")} ${baseUnit}`,
      "inventory_consumption_whole_number_required"
    );
  }
  return quantity;
}

function normalizeMappedConsumption(value, baseUnit) {
  const quantity = Number(value);
  if (!Number.isSafeInteger(quantity) || quantity <= 0 || quantity > MAX_CONSUMPTION) {
    throw new InventoryBillingConsumptionError(
      `Mapped service consumption must be a positive whole number no greater than ${MAX_CONSUMPTION.toLocaleString("en-IN")} ${baseUnit}`,
      "inventory_mapping_consumption_whole_number_required",
      409
    );
  }
  return quantity;
}

function parseOverrides(item) {
  const rows = item?.inventoryConsumptionOverrides;
  if (rows === undefined || rows === null) return [];
  if (!Array.isArray(rows)) {
    throw new InventoryBillingConsumptionError(
      "Inventory consumption overrides are invalid",
      "invalid_inventory_consumption_overrides"
    );
  }
  const seen = new Set();
  return rows.map((row) => {
    const mappingId = normalizeId(row?.mappingId);
    if (!mappingId || seen.has(mappingId)) {
      throw new InventoryBillingConsumptionError(
        "Inventory consumption override mapping is invalid or duplicated",
        "invalid_inventory_consumption_mapping"
      );
    }
    seen.add(mappingId);
    return { mappingId, value: row?.totalConsumptionBaseUnits };
  });
}

async function resolveInventoryBillingConsumption({ vendorId, cartItems = [], session = null, includeBalances = true }) {
  const items = Array.isArray(cartItems) ? cartItems : [];
  const normalizedVendorId = normalizeId(vendorId);
  if (!normalizedVendorId) {
    throw new InventoryBillingConsumptionError("Vendor is invalid", "invalid_vendorId");
  }

  const lineInputs = items.map((item, index) => {
    const source = normalizeSource(item?.itemSource);
    const itemId = normalizeId(item?.itemId);
    return {
      index,
      lineKey: String(item?.lineKey || item?.cartKey || index),
      source,
      itemId,
      key: source && itemId ? serviceKey(source, itemId) : "",
      qty: Number(item?.qty || 0),
      name: String(item?.name || "").trim(),
      itemType: String(item?.itemType || "").trim().toUpperCase(),
      isRetail: String(item?.itemSource || "").trim().toLowerCase() === RETAIL_ITEM_SOURCE,
      overrides: parseOverrides(item),
    };
  });
  const candidates = Array.from(
    new Map(lineInputs.filter((line) => line.key && !line.isRetail).map((line) => [line.key, {
      itemSource: line.source,
      itemId: line.itemId,
    }])).values()
  );
  const canonical = candidates.length
    ? await resolveCanonicalMembershipMenuItems({ vendorId: normalizedVendorId, candidates, session })
    : { items: [] };
  const activeServiceByKey = new Map(
    canonical.items
      .filter((item) => item.itemKind === "SERVICE")
      .map((item) => [serviceKey(item.itemSource, item.itemId), item])
  );
  const activeServices = new Set(activeServiceByKey.keys());
  const eligibleLines = lineInputs.filter((line) => !line.isRetail && activeServices.has(line.key));
  const pairFilters = eligibleLines.map((line) => ({ serviceSource: line.source, serviceId: line.itemId }));
  const mappingQuery = InventoryServiceMapping.find({
    vendorId: normalizedVendorId,
    status: "ACTIVE",
    serviceLifecycleState: "ACTIVE",
    productLifecycleState: "ACTIVE",
    ...(pairFilters.length ? { $or: pairFilters } : { _id: null }),
  }).lean();
  const mappings = await withSession(mappingQuery, session);
  const retailProductIds = lineInputs.filter((line) => line.isRetail).map((line) => line.itemId);
  const productIds = Array.from(new Set([
    ...mappings.map((mapping) => String(mapping.productId)),
    ...retailProductIds,
  ]));
  const productQuery = InventoryProduct.find({
    vendorId: normalizedVendorId,
    _id: { $in: productIds },
    status: "ACTIVE",
  }).select("name baseUnit packageSizeBaseUnits packageLabel retailEnabled retailPricePaise status").lean();
  const products = await withSession(productQuery, session);
  const productsById = new Map(products.map((product) => [String(product._id), product]));
  const eligibleMappings = mappings.filter((mapping) => productsById.has(String(mapping.productId)));
  const mappingsByService = new Map();
  eligibleMappings.forEach((mapping) => {
    const key = serviceKey(mapping.serviceSource, String(mapping.serviceId));
    if (!mappingsByService.has(key)) mappingsByService.set(key, []);
    mappingsByService.get(key).push(mapping);
  });

  const balanceByProductId = new Map();
  if (includeBalances && productIds.length) {
    const balanceQuery = InventoryStockBalance.find({
      vendorId: normalizedVendorId,
      productId: { $in: productIds },
    }).select("productId quantityBaseUnits").lean();
    const balances = await withSession(balanceQuery, session);
    balances.forEach((balance) => balanceByProductId.set(String(balance.productId), balance.quantityBaseUnits));
  }

  const aggregate = new Map();
  const lines = lineInputs.map((line) => {
    const lineMappings = mappingsByService.get(line.key) || [];
    if (line.overrides.length && !activeServices.has(line.key)) {
      throw new InventoryBillingConsumptionError(
        "Inventory overrides require an active vendor-owned service",
        "inventory_override_service_ineligible",
        409
      );
    }
    const mappingById = new Map(lineMappings.map((mapping) => [String(mapping._id), mapping]));
    const overrides = new Map();
    line.overrides.forEach((override) => {
      const mapping = mappingById.get(override.mappingId);
      const product = mapping ? productsById.get(String(mapping.productId)) : null;
      if (!mapping || !product) {
        throw new InventoryBillingConsumptionError(
          "Inventory consumption override does not belong to an eligible mapping for this service",
          "inventory_override_mapping_ineligible",
          409
        );
      }
      overrides.set(override.mappingId, normalizeOverrideQuantity(override.value, product.baseUnit));
    });

    const consumptions = lineMappings.map((mapping) => {
      const mappingId = String(mapping._id);
      const product = productsById.get(String(mapping.productId));
      const defaultPerService = normalizeMappedConsumption(
        mapping.defaultConsumptionBaseUnits,
        product.baseUnit
      );
      const defaultTotal = defaultPerService * line.qty;
      if (!Number.isSafeInteger(defaultTotal) || defaultTotal < 0) {
        throw new InventoryBillingConsumptionError(
          `Service quantity must produce a whole-number inventory consumption in ${product.baseUnit}`,
          "inventory_consumption_result_whole_number_required",
          409
        );
      }
      const hasOverride = overrides.has(mappingId);
      const finalTotal = hasOverride ? overrides.get(mappingId) : defaultTotal;
      const productId = String(product._id);
      if (finalTotal > 0) {
        if (!aggregate.has(productId)) {
          aggregate.set(productId, {
            productId,
            productName: product.name,
            baseUnit: product.baseUnit,
            finalConsumptionBaseUnits: 0,
            serviceDeductionQuantityBaseUnits: 0,
            retailDeductionQuantityBaseUnits: 0,
            mappingIds: new Set(),
          });
        }
        const row = aggregate.get(productId);
        row.finalConsumptionBaseUnits += finalTotal;
        row.serviceDeductionQuantityBaseUnits += finalTotal;
        row.mappingIds.add(mappingId);
      }
      return {
        mappingId,
        productId,
        productName: product.name,
        baseUnit: product.baseUnit,
        defaultConsumptionPerService: defaultPerService,
        defaultTotalConsumptionBaseUnits: defaultTotal,
        overrideTotalConsumptionBaseUnits: hasOverride ? finalTotal : null,
        finalConsumptionBaseUnits: finalTotal,
        availableStockBaseUnits: balanceByProductId.get(productId) ?? 0,
      };
    });
    return {
      lineIndex: line.index,
      lineKey: line.lineKey,
      serviceSource: line.source || null,
      serviceId: line.itemId || null,
      serviceName: activeServiceByKey.get(line.key)?.name || line.name,
      serviceQuantity: line.qty,
      consumptions,
    };
  }).filter((line) => !lineInputs[line.lineIndex]?.isRetail);

  const retailLines = lineInputs.filter((line) => line.isRetail).map((line) => {
    if (line.itemType !== "PRODUCT" || !Number.isSafeInteger(line.qty) || line.qty <= 0) {
      throw new InventoryBillingConsumptionError(
        "Retail product quantity must be a positive whole number",
        "invalid_retail_quantity"
      );
    }
    const product = productsById.get(line.itemId);
    if (!product || product.retailEnabled !== true || !Number.isSafeInteger(product.retailPricePaise)) {
      throw new InventoryBillingConsumptionError(
        "Retail product is archived, disabled, or unavailable",
        "retail_product_unavailable",
        409
      );
    }
    const deductionQuantityBaseUnits = line.qty * Number(product.packageSizeBaseUnits);
    if (!Number.isSafeInteger(deductionQuantityBaseUnits) || deductionQuantityBaseUnits <= 0) {
      throw new InventoryBillingConsumptionError(
        "Retail stock quantity is invalid",
        "invalid_retail_stock_quantity",
        409
      );
    }
    const productId = String(product._id);
    if (!aggregate.has(productId)) {
      aggregate.set(productId, {
        productId,
        productName: product.name,
        baseUnit: product.baseUnit,
        finalConsumptionBaseUnits: 0,
        serviceDeductionQuantityBaseUnits: 0,
        retailDeductionQuantityBaseUnits: 0,
        mappingIds: new Set(),
      });
    }
    const row = aggregate.get(productId);
    row.finalConsumptionBaseUnits += deductionQuantityBaseUnits;
    row.retailDeductionQuantityBaseUnits += deductionQuantityBaseUnits;
    return {
      lineIndex: line.index,
      lineKey: line.lineKey,
      productId,
      productName: product.name,
      quantityPackages: line.qty,
      packageSizeBaseUnits: product.packageSizeBaseUnits,
      packageLabel: product.packageLabel || "package",
      baseUnit: product.baseUnit,
      unitPricePaise: product.retailPricePaise,
      totalPricePaise: product.retailPricePaise * line.qty,
      deductionQuantityBaseUnits,
      staffAllocations: (items[line.index]?.stylistAllocations || []).map((allocation) => ({
        resourceId: allocation.resourceId,
        resourceName: String(allocation.resourceName || "").trim(),
        allocationBps: allocation.allocationBps,
      })),
      retailStaffId: items[line.index]?.retailStaffId || null,
      retailStaffNameSnapshot: String(items[line.index]?.retailStaffNameSnapshot || "").trim(),
    };
  });

  const settingsQuery = InventorySettings.findOne({ vendorId: normalizedVendorId }).select("status").lean();
  const settings = await withSession(settingsQuery, session);
  const settingsStatus = settings?.status || "DISABLED";
  const aggregatedProducts = Array.from(aggregate.values()).map((row) => {
    const deductionQuantityBaseUnits = row.finalConsumptionBaseUnits;
    const availableStockBaseUnits = balanceByProductId.get(row.productId) ?? 0;
    return {
      ...row,
      mappingIds: Array.from(row.mappingIds),
      deductionQuantityBaseUnits,
      availableStockBaseUnits,
      insufficientStock: row.finalConsumptionBaseUnits > availableStockBaseUnits,
    };
  });
  const aggregateByProductId = new Map(aggregatedProducts.map((row) => [row.productId, row]));
  lines.forEach((line) => {
    line.consumptions.forEach((consumption) => {
      const summary = aggregateByProductId.get(consumption.productId);
      consumption.aggregateFinalConsumptionBaseUnits = summary?.finalConsumptionBaseUnits || 0;
      consumption.insufficientStock = summary?.insufficientStock === true;
    });
  });

  return {
    version: "INVENTORY_BILLING_V3_RETAIL",
    settingsStatus,
    deductionApplied: settingsStatus === "ACTIVE" && aggregatedProducts.length > 0,
    deductionStatus: settingsStatus === "ACTIVE" && aggregatedProducts.length > 0 ? "PENDING" : "SKIPPED",
    deductionAttempts: 0,
    deductionLastAttemptAt: null,
    deductionAppliedAt: null,
    deductionFailureCode: "",
    deductionFailureMessage: "",
    roundingPolicy: "NONE_INTEGER_EXACT",
    lines,
    retailLines,
    aggregatedProducts,
  };
}

function sanitizedOverridesFromSnapshot(snapshot) {
  return new Map(snapshot.lines.map((line) => [line.lineIndex, line.consumptions
    .filter((row) => row.overrideTotalConsumptionBaseUnits !== null)
    .map((row) => ({
      mappingId: row.mappingId,
      totalConsumptionBaseUnits: row.overrideTotalConsumptionBaseUnits,
    }))]));
}

async function persistInitialInventoryConsumptionSnapshot({
  BillingSessionModel,
  billingId,
  snapshot,
  session,
}) {
  if (!session || !BillingSessionModel?.collection || !mongoose.isValidObjectId(billingId) || !snapshot) {
    throw new InventoryBillingConsumptionError(
      "Inventory consumption snapshot requires a valid billing transaction",
      "inventory_snapshot_transaction_required",
      500
    );
  }
  const holder = new BillingSessionModel({ inventoryConsumptionSnapshot: snapshot });
  const snapshotDocument = holder.inventoryConsumptionSnapshot;
  const validationError = snapshotDocument?.validateSync?.();
  if (!snapshotDocument || validationError) {
    throw new InventoryBillingConsumptionError(
      "Inventory consumption snapshot is invalid",
      "invalid_inventory_consumption_snapshot",
      500
    );
  }
  const persistedSnapshot = snapshotDocument.toObject({ depopulate: true, versionKey: false });
  const result = await BillingSessionModel.collection.updateOne(
    {
      _id: new mongoose.Types.ObjectId(String(billingId)),
      status: "COMPLETED",
      inventoryConsumptionSnapshot: { $exists: false },
    },
    { $set: { inventoryConsumptionSnapshot: persistedSnapshot } },
    { session }
  );
  if (result.modifiedCount !== 1) {
    throw new InventoryBillingConsumptionError(
      "Inventory consumption snapshot could not be persisted safely",
      "inventory_consumption_snapshot_conflict",
      409
    );
  }
  return persistedSnapshot;
}

function sanitizeDeductionError(error) {
  return {
    code: String(error?.code || "inventory_billing_deduction_failed").trim().slice(0, 100),
    message: String(error?.publicMessage || error?.message || "Inventory deduction failed")
      .replace(/[\r\n\t\0]/g, " ")
      .trim()
      .slice(0, 240),
  };
}

async function applyPendingInventoryBillingDeduction({
  billingId,
  vendorId = null,
  now = new Date(),
  dependencies = {},
}) {
  const BillingModel = dependencies.BillingSessionModel || BillingSession;
  const TransactionModel = dependencies.TransactionModel || Transaction;
  const postMovement = dependencies.postInventoryMovement || postInventoryMovement;
  const filter = { _id: billingId, status: "COMPLETED" };
  if (vendorId) filter.vendorId = vendorId;
  const billing = await BillingModel.findOne(filter).lean();
  if (!billing) {
    throw new InventoryBillingConsumptionError("Completed bill was not found", "completed_bill_not_found", 404);
  }
  const snapshot = billing.inventoryConsumptionSnapshot;
  if (!snapshot || snapshot.deductionApplied !== true || snapshot.deductionStatus === "SKIPPED") {
    return { status: "SKIPPED", idempotentReplay: true };
  }
  if (snapshot.deductionStatus === "APPLIED") {
    return { status: "APPLIED", idempotentReplay: true };
  }

  const attemptAt = new Date(now);
  try {
    const transaction = await TransactionModel.findOne({ billingSessionId: billing._id, status: "COMPLETED" })
      .select("_id")
      .lean();
    if (!transaction) {
      throw new InventoryBillingConsumptionError(
        "Completed bill transaction is unavailable for inventory reconciliation",
        "inventory_transaction_snapshot_missing",
        409
      );
    }

    for (const product of snapshot.aggregatedProducts || []) {
      const commonSource = {
        type: "BILL",
        referenceId: String(billing._id),
        billingSessionId: billing._id,
        transactionId: transaction._id,
      };
      if (Number(product.serviceDeductionQuantityBaseUnits || 0) > 0) {
        await postMovement({
          vendorId: billing.vendorId,
          productId: product.productId,
          movementType: "SERVICE_CONSUMPTION",
          quantityBaseUnits: product.serviceDeductionQuantityBaseUnits,
          source: { ...commonSource, mappingIds: product.mappingIds || [] },
          actor: { type: "SYSTEM", id: "billing-reconciliation" },
          reason: "Automatic mapped service consumption",
          idempotencyKey: `bill:${billing._id}:service-consumption:${product.productId}`,
        }, { now: attemptAt });
      }
      if (Number(product.retailDeductionQuantityBaseUnits || 0) > 0) {
        await postMovement({
          vendorId: billing.vendorId,
          productId: product.productId,
          movementType: "RETAIL_SALE",
          quantityBaseUnits: product.retailDeductionQuantityBaseUnits,
          source: commonSource,
          actor: { type: "SYSTEM", id: "billing-reconciliation" },
          reason: "Automatic retail product sale",
          idempotencyKey: `bill:${billing._id}:retail-sale:${product.productId}`,
        }, { now: attemptAt });
      }
    }
    await BillingModel.updateOne(
      { _id: billing._id, "inventoryConsumptionSnapshot.deductionStatus": { $ne: "APPLIED" } },
      {
        $set: {
          "inventoryConsumptionSnapshot.deductionStatus": "APPLIED",
          "inventoryConsumptionSnapshot.deductionLastAttemptAt": attemptAt,
          "inventoryConsumptionSnapshot.deductionAppliedAt": attemptAt,
          "inventoryConsumptionSnapshot.deductionFailureCode": "",
          "inventoryConsumptionSnapshot.deductionFailureMessage": "",
        },
        $inc: { "inventoryConsumptionSnapshot.deductionAttempts": 1 },
      }
    );
    return { status: "APPLIED", idempotentReplay: false };
  } catch (error) {
    const failure = sanitizeDeductionError(error);
    await BillingModel.updateOne(
      { _id: billing._id, "inventoryConsumptionSnapshot.deductionStatus": { $ne: "APPLIED" } },
      {
        $set: {
          "inventoryConsumptionSnapshot.deductionStatus": "FAILED",
          "inventoryConsumptionSnapshot.deductionLastAttemptAt": attemptAt,
          "inventoryConsumptionSnapshot.deductionFailureCode": failure.code,
          "inventoryConsumptionSnapshot.deductionFailureMessage": failure.message,
        },
        $inc: { "inventoryConsumptionSnapshot.deductionAttempts": 1 },
      }
    );
    error.inventoryDeductionFailure = failure;
    throw error;
  }
}

module.exports = {
  InventoryBillingConsumptionError,
  applyPendingInventoryBillingDeduction,
  normalizeOverrideQuantity,
  persistInitialInventoryConsumptionSnapshot,
  resolveInventoryBillingConsumption,
  sanitizedOverridesFromSnapshot,
};
