const mongoose = require("mongoose");
const InventoryProduct = require("../models/InventoryProduct");
const InventoryServiceMapping = require("../models/InventoryServiceMapping");
const InventorySettings = require("../models/InventorySettings");
const InventoryStockBalance = require("../models/InventoryStockBalance");
const InventoryStockLedger = require("../models/InventoryStockLedger");
const {
  InventoryStockError,
  postInventoryMovement,
} = require("../services/inventoryStockService");
const {
  InventoryMappingError,
  createMapping: createServiceMapping,
  listEligibleServices,
  listMappings: listServiceMappings,
  removeMapping: removeServiceMapping,
  setProductMappingLifecycle,
  updateMapping: updateServiceMapping,
} = require("../services/inventoryServiceMappingService");
const {
  applyPendingInventoryBillingDeduction,
  InventoryBillingConsumptionError,
  resolveInventoryBillingConsumption,
} = require("../services/inventoryBillingConsumptionService");
const {
  InventoryReportError,
  inventoryReportToCsv,
  loadInventoryReport,
} = require("../services/inventoryReportService");
const { istCalendarStartToUtc } = require("../services/revenueReportingTimezone");

const MAX_PAGE_SIZE = 100;
const PRODUCT_FIELDS = [
  "name",
  "category",
  "baseUnit",
  "packageSizeBaseUnits",
  "packageLabel",
  "lowStockThresholdBaseUnits",
  "retailEnabled",
  "retailPricePaise",
  "gstRateBps",
  "hsn",
];
const MOVEMENT_TYPES = InventoryStockLedger.schema.statics.constants.MOVEMENT_TYPES;

class InventoryApiError extends Error {
  constructor(message, code, statusCode = 400) {
    super(message);
    this.name = "InventoryApiError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

function authorizedVendorId(req) {
  const value = String(req.vendorWriteAuth?.vendorId || "").trim();
  if (!mongoose.Types.ObjectId.isValid(value)) {
    throw new InventoryApiError("Vendor is invalid", "invalid_vendor", 400);
  }
  return new mongoose.Types.ObjectId(value);
}

function objectId(value, field = "id") {
  const normalized = String(value || "").trim();
  if (!mongoose.Types.ObjectId.isValid(normalized)) {
    throw new InventoryApiError(`${field} is invalid`, `invalid_${field}`);
  }
  return new mongoose.Types.ObjectId(normalized);
}

function text(value, maxLength) {
  return String(value || "").trim().slice(0, maxLength);
}

function integer(value, field, { min, max }) {
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
    throw new InventoryApiError(
      `${field} must be a whole number from ${min} to ${max}`,
      `invalid_${field}`
    );
  }
  return parsed;
}

function boolean(value, field) {
  if (typeof value !== "boolean") {
    throw new InventoryApiError(`${field} must be true or false`, `invalid_${field}`);
  }
  return value;
}

function pagination(query) {
  return {
    page: integer(query.page === undefined ? 1 : query.page, "page", { min: 1, max: 1_000_000 }),
    limit: integer(query.limit === undefined ? 25 : query.limit, "limit", { min: 1, max: MAX_PAGE_SIZE }),
  };
}

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function actorFromRequest(req) {
  if (req.vendorWriteAuth?.authType === "admin") {
    return { type: "ADMIN", id: text(req.vendorWriteAuth.admin?.id, 80) };
  }
  return { type: "VENDOR", id: text(req.vendorWriteAuth?.customerId, 80) };
}

function dualUnit(quantityBaseUnits, packageSizeBaseUnits) {
  const packages = Math.trunc(quantityBaseUnits / packageSizeBaseUnits);
  return {
    packages,
    remainderBaseUnits: quantityBaseUnits - packages * packageSizeBaseUnits,
  };
}

function serializeProduct(product, balance = null) {
  const value = product?.toObject ? product.toObject() : product;
  const stock = balance?.toObject ? balance.toObject() : balance;
  const quantityBaseUnits = Number(stock?.quantityBaseUnits || 0);
  const packageSizeBaseUnits = Number(value.packageSizeBaseUnits);
  return {
    id: String(value._id),
    name: value.name,
    category: value.category || "",
    baseUnit: value.baseUnit,
    packageSizeBaseUnits,
    packageLabel: value.packageLabel || "",
    lowStockThresholdBaseUnits: Number(value.lowStockThresholdBaseUnits || 0),
    retailEnabled: value.retailEnabled === true,
    retailPricePaise: value.retailPricePaise ?? null,
    gstRateBps: Number(value.gstRateBps || 0),
    hsn: value.hsn || "",
    status: value.status,
    archivedAt: value.archivedAt || null,
    stock: {
      initialized: Boolean(stock?.lastMovementId),
      quantityBaseUnits,
      ...dualUnit(quantityBaseUnits, packageSizeBaseUnits),
      costState: stock?.costState || "EMPTY",
      averageUnitCostPaise:
        stock?.costState === "KNOWN" && Number.isSafeInteger(stock.averageUnitCostMicropaise)
          ? stock.averageUnitCostMicropaise / 1_000_000
          : null,
      version: Number(stock?.version || 0),
      lastMovementAt: stock?.lastMovementAt || null,
    },
    createdAt: value.createdAt,
    updatedAt: value.updatedAt,
  };
}

function serializeMovement(ledger, product) {
  const value = ledger?.toObject ? ledger.toObject() : ledger;
  const productValue = product?.toObject ? product.toObject() : product;
  return {
    id: String(value._id),
    product: {
      id: String(value.productId?._id || value.productId),
      name: productValue?.name || value.productId?.name || "",
      baseUnit: productValue?.baseUnit || value.productId?.baseUnit || "",
      packageSizeBaseUnits:
        Number(productValue?.packageSizeBaseUnits || value.productId?.packageSizeBaseUnits || 0) || null,
    },
    movementType: value.movementType,
    quantityDeltaBaseUnits: value.quantityDeltaBaseUnits,
    quantityBeforeBaseUnits: value.quantityBeforeBaseUnits,
    quantityAfterBaseUnits: value.quantityAfterBaseUnits,
    postedAt: value.postedAt,
    actualActivityAt: value.actualActivityAt,
    reason: value.reason || "",
    note: value.note || "",
    source: {
      type: value.source?.type || "",
      referenceId: value.source?.referenceId || "",
      supplierName: value.source?.supplierName || "",
      invoiceReference: value.source?.invoiceReference || "",
      billingSessionId: value.source?.billingSessionId ? String(value.source.billingSessionId) : "",
      transactionId: value.source?.transactionId ? String(value.source.transactionId) : "",
    },
    actor: value.actor || { type: "SYSTEM", id: "" },
    cost: {
      stateBefore: value.costStateBefore,
      stateAfter: value.costStateAfter,
      purchaseCostPerPackagePaise: value.purchaseCostPerPackagePaise ?? null,
      unitCostPaise:
        Number.isSafeInteger(value.unitCostSnapshotMicropaise)
          ? value.unitCostSnapshotMicropaise / 1_000_000
          : null,
      knownMovementCostPaise: value.knownMovementCostPaise ?? null,
    },
  };
}

function productPayload(body, { partial = false } = {}) {
  const payload = {};
  const has = (field) => Object.prototype.hasOwnProperty.call(body || {}, field);
  const required = (field) => !partial || has(field);
  const limits = InventoryProduct.constants;

  if (required("name")) {
    payload.name = text(body?.name, 160);
    if (!payload.name) throw new InventoryApiError("Product name is required", "product_name_required");
  }
  if (required("category")) payload.category = text(body?.category, 100);
  if (required("baseUnit")) {
    payload.baseUnit = text(body?.baseUnit, 10).toLowerCase();
    if (!limits.BASE_UNITS.includes(payload.baseUnit)) {
      throw new InventoryApiError("Base unit must be ml, g or pcs", "invalid_base_unit");
    }
  }
  if (required("packageSizeBaseUnits")) {
    payload.packageSizeBaseUnits = integer(body?.packageSizeBaseUnits, "packageSizeBaseUnits", {
      min: 1,
      max: limits.MAX_PACKAGE_SIZE,
    });
  }
  if (required("packageLabel")) payload.packageLabel = text(body?.packageLabel, 80);
  if (required("lowStockThresholdBaseUnits")) {
    payload.lowStockThresholdBaseUnits = integer(
      body?.lowStockThresholdBaseUnits === undefined ? 0 : body.lowStockThresholdBaseUnits,
      "lowStockThresholdBaseUnits",
      { min: 0, max: limits.MAX_STOCK_QUANTITY }
    );
  }
  if (required("retailEnabled")) {
    payload.retailEnabled = body?.retailEnabled === undefined ? false : boolean(body.retailEnabled, "retailEnabled");
  }
  if (required("retailPricePaise")) {
    payload.retailPricePaise =
      body?.retailPricePaise === null || body?.retailPricePaise === undefined || body?.retailPricePaise === ""
        ? null
        : integer(body.retailPricePaise, "retailPricePaise", {
            min: 0,
            max: limits.MAX_PACKAGE_PRICE_PAISE,
          });
  }
  if (required("gstRateBps")) {
    payload.gstRateBps = integer(body?.gstRateBps === undefined ? 0 : body.gstRateBps, "gstRateBps", {
      min: 0,
      max: 10_000,
    });
  }
  if (required("hsn")) payload.hsn = text(body?.hsn, 8);

  const retailEnabled = payload.retailEnabled ?? body?.retailEnabled;
  const retailPrice = payload.retailPricePaise ?? body?.retailPricePaise;
  if (!partial && retailEnabled === true && (retailPrice === null || retailPrice === undefined || retailPrice === "")) {
    throw new InventoryApiError(
      "Retail price is required when retail availability is enabled",
      "retail_price_required"
    );
  }
  return payload;
}

function idempotencyKey(req) {
  const value = text(req.get("Idempotency-Key") || req.body?.idempotencyKey, 180);
  if (!value) {
    throw new InventoryApiError("Idempotency-Key is required", "inventory_idempotency_key_required");
  }
  return value;
}

function requiredReason(body) {
  const value = text(body?.reason, 240);
  if (!value) throw new InventoryApiError("Reason is required", "inventory_reason_required");
  return value;
}

async function activeProduct(vendorId, productId) {
  const product = await InventoryProduct.findOne({ _id: objectId(productId, "productId"), vendorId, status: "ACTIVE" });
  if (!product) throw new InventoryApiError("Product not found", "inventory_product_not_found", 404);
  return product;
}

function handleError(res, error, context) {
  let status = Number(error?.statusCode) || 500;
  let code = error?.code || "inventory_request_failed";
  let message = error?.publicMessage || error?.message || "Inventory request failed";
  if (Number(error?.code) === 11000) {
    status = 409;
    const isMappingRequest = String(context || "").includes("service mapping");
    code = isMappingRequest ? "inventory_mapping_duplicate" : "inventory_product_name_conflict";
    message = isMappingRequest
      ? "This product is already mapped to the selected service"
      : "A product with this name already exists";
  } else if (error?.name === "ValidationError" || error?.name === "CastError") {
    status = 400;
    code = "inventory_validation_failed";
    message = error?.name === "ValidationError"
      ? Object.values(error.errors || {})[0]?.message || "Inventory data is invalid"
      : "Inventory data is invalid";
  } else if (
    !(error instanceof InventoryApiError) &&
    !(error instanceof InventoryStockError) &&
    !(error instanceof InventoryMappingError) &&
    !(error instanceof InventoryBillingConsumptionError) &&
    !(error instanceof InventoryReportError)
  ) {
    message = "Inventory request failed";
  }
  if (status >= 500) console.error(`[Inventory] ${context}`, { name: error?.name, code: error?.code });
  return res.status(status).json({ success: false, message, code });
}

async function getSettings(req, res) {
  try {
    const vendorId = authorizedVendorId(req);
    const settings = await InventorySettings.findOne({ vendorId }).lean();
    return res.json({
      success: true,
      data: settings || {
        vendorId: String(vendorId),
        status: "DISABLED",
        activatedAt: null,
        pausedAt: null,
        resumedAt: null,
        version: 0,
      },
    });
  } catch (error) {
    return handleError(res, error, "get settings");
  }
}

async function transitionSettings(req, res, action) {
  try {
    const vendorId = authorizedVendorId(req);
    const actor = actorFromRequest(req);
    const transitions = {
      activate: { from: "DISABLED", to: "ACTIVE", field: "activatedAt" },
      pause: { from: "ACTIVE", to: "PAUSED", field: "pausedAt" },
      resume: { from: "PAUSED", to: "ACTIVE", field: "resumedAt" },
    };
    const transition = transitions[action];
    for (let attempt = 0; attempt < 3; attempt += 1) {
      let current = await InventorySettings.findOne({ vendorId });
      if (!current && action === "activate") {
        try {
          current = await InventorySettings.create({
            vendorId,
            status: "ACTIVE",
            activatedAt: new Date(),
            audit: { updatedByType: actor.type, updatedById: actor.id },
          });
          return res.json({ success: true, data: current });
        } catch (error) {
          if (Number(error?.code) === 11000) continue;
          throw error;
        }
      }
      const currentStatus = current?.status || "DISABLED";
      if (currentStatus === transition.to) return res.json({ success: true, data: current });
      if (currentStatus !== transition.from) {
        throw new InventoryApiError(
          `Inventory cannot ${action} from ${currentStatus}`,
          "inventory_status_transition_invalid",
          409
        );
      }
      const now = new Date();
      const updated = await InventorySettings.findOneAndUpdate(
        { _id: current._id, version: current.version, status: transition.from },
        {
          $set: {
            status: transition.to,
            [transition.field]: now,
            audit: { updatedByType: actor.type, updatedById: actor.id },
          },
          $inc: { version: 1 },
        },
        { new: true, runValidators: true }
      );
      if (updated) return res.json({ success: true, data: updated });
    }
    throw new InventoryApiError("Inventory settings changed concurrently", "inventory_settings_conflict", 409);
  } catch (error) {
    return handleError(res, error, `${action} settings`);
  }
}

async function createProduct(req, res) {
  try {
    const vendorId = authorizedVendorId(req);
    const actor = actorFromRequest(req);
    const product = await InventoryProduct.create({
      vendorId,
      ...productPayload(req.body),
      audit: {
        createdByType: actor.type,
        createdById: actor.id,
        updatedByType: actor.type,
        updatedById: actor.id,
      },
    });
    return res.status(201).json({ success: true, data: serializeProduct(product) });
  } catch (error) {
    return handleError(res, error, "create product");
  }
}

async function listProducts(req, res) {
  try {
    const vendorId = authorizedVendorId(req);
    const { page, limit } = pagination(req.query);
    const match = { vendorId };
    const status = text(req.query.status || "ACTIVE", 20).toUpperCase();
    if (status !== "ALL") {
      if (!["ACTIVE", "ARCHIVED"].includes(status)) {
        throw new InventoryApiError("Product status is invalid", "invalid_product_status");
      }
      match.status = status;
    }
    const search = InventoryProduct.normalizeName(req.query.search);
    if (search) match.normalizedName = { $regex: escapeRegex(search) };
    const category = text(req.query.category, 100);
    if (category) match.category = { $regex: `^${escapeRegex(category)}$`, $options: "i" };

    const afterLookup = [];
    if (String(req.query.negativeStock || "").toLowerCase() === "true") {
      afterLookup.push({ $match: { "balance.quantityBaseUnits": { $lt: 0 } } });
    }
    if (String(req.query.lowStock || "").toLowerCase() === "true") {
      afterLookup.push({
        $match: {
          $expr: {
            $lte: [{ $ifNull: ["$balance.quantityBaseUnits", 0] }, "$lowStockThresholdBaseUnits"],
          },
        },
      });
    }
    const [result] = await InventoryProduct.aggregate([
      { $match: match },
      {
        $lookup: {
          from: InventoryStockBalance.collection.name,
          localField: "_id",
          foreignField: "productId",
          as: "balance",
        },
      },
      { $unwind: { path: "$balance", preserveNullAndEmptyArrays: true } },
      ...afterLookup,
      { $sort: { normalizedName: 1, _id: 1 } },
      {
        $facet: {
          rows: [{ $skip: (page - 1) * limit }, { $limit: limit }],
          count: [{ $count: "value" }],
        },
      },
    ]);
    const total = result?.count?.[0]?.value || 0;
    return res.json({
      success: true,
      data: (result?.rows || []).map((row) => serializeProduct(row, row.balance)),
      pagination: { page, limit, total, pages: Math.ceil(total / limit) },
    });
  } catch (error) {
    return handleError(res, error, "list products");
  }
}

async function listRetailBillingCatalog(req, res) {
  try {
    const vendorId = authorizedVendorId(req);
    const products = await InventoryProduct.find({
      vendorId,
      status: "ACTIVE",
      retailEnabled: true,
      retailPricePaise: { $ne: null },
    }).sort({ category: 1, normalizedName: 1, _id: 1 }).lean();
    const balances = await InventoryStockBalance.find({
      vendorId,
      productId: { $in: products.map((product) => product._id) },
    }).lean();
    const balanceByProduct = new Map(balances.map((balance) => [String(balance.productId), balance]));
    return res.json({
      success: true,
      data: products.map((product) => {
        const serialized = serializeProduct(product, balanceByProduct.get(String(product._id)));
        return {
          id: serialized.id,
          name: serialized.name,
          category: serialized.category,
          baseUnit: serialized.baseUnit,
          packageSizeBaseUnits: serialized.packageSizeBaseUnits,
          packageLabel: serialized.packageLabel,
          retailEnabled: serialized.retailEnabled,
          retailPricePaise: serialized.retailPricePaise,
          gstRateBps: serialized.gstRateBps,
          hsn: serialized.hsn,
          status: serialized.status,
          stock: { quantityBaseUnits: serialized.stock.quantityBaseUnits },
        };
      }),
    });
  } catch (error) {
    return handleError(res, error, "list retail billing catalog");
  }
}

async function retryBillingDeduction(req, res) {
  try {
    const vendorId = authorizedVendorId(req);
    const result = await applyPendingInventoryBillingDeduction({
      billingId: objectId(req.params.billingId, "billingId"),
      vendorId,
    });
    return res.json({ success: true, data: result });
  } catch (error) {
    return handleError(res, error, "retry billing inventory deduction");
  }
}

async function getProduct(req, res) {
  try {
    const vendorId = authorizedVendorId(req);
    const product = await InventoryProduct.findOne({ _id: objectId(req.params.productId, "productId"), vendorId });
    if (!product) throw new InventoryApiError("Product not found", "inventory_product_not_found", 404);
    const balance = await InventoryStockBalance.findOne({ vendorId, productId: product._id });
    return res.json({ success: true, data: serializeProduct(product, balance) });
  } catch (error) {
    return handleError(res, error, "get product");
  }
}

async function getSummary(req, res) {
  try {
    const vendorId = authorizedVendorId(req);
    const rows = await InventoryProduct.aggregate([
      { $match: { vendorId, status: "ACTIVE" } },
      {
        $lookup: {
          from: InventoryStockBalance.collection.name,
          localField: "_id",
          foreignField: "productId",
          as: "balance",
        },
      },
      { $unwind: { path: "$balance", preserveNullAndEmptyArrays: true } },
      {
        $group: {
          _id: null,
          activeProducts: { $sum: 1 },
          initializedProducts: {
            $sum: { $cond: [{ $ne: [{ $ifNull: ["$balance.lastMovementId", null] }, null] }, 1, 0] },
          },
          lowStockProducts: {
            $sum: {
              $cond: [
                {
                  $lte: [
                    { $ifNull: ["$balance.quantityBaseUnits", 0] },
                    "$lowStockThresholdBaseUnits",
                  ],
                },
                1,
                0,
              ],
            },
          },
          negativeStockProducts: {
            $sum: { $cond: [{ $lt: [{ $ifNull: ["$balance.quantityBaseUnits", 0] }, 0] }, 1, 0] },
          },
          unknownCostProducts: {
            $sum: {
              $cond: [
                {
                  $and: [
                    { $gt: [{ $ifNull: ["$balance.quantityBaseUnits", 0] }, 0] },
                    { $ne: ["$balance.costState", "KNOWN"] },
                  ],
                },
                1,
                0,
              ],
            },
          },
          knownValuationMicropaise: {
            $sum: {
              $cond: [
                { $eq: ["$balance.costState", "KNOWN"] },
                {
                  $multiply: [
                    { $ifNull: ["$balance.quantityBaseUnits", 0] },
                    { $ifNull: ["$balance.averageUnitCostMicropaise", 0] },
                  ],
                },
                0,
              ],
            },
          },
        },
      },
    ]);
    const summary = rows[0] || {};
    return res.json({
      success: true,
      data: {
        activeProducts: Number(summary.activeProducts || 0),
        initializedProducts: Number(summary.initializedProducts || 0),
        lowStockProducts: Number(summary.lowStockProducts || 0),
        negativeStockProducts: Number(summary.negativeStockProducts || 0),
        unknownCostProducts: Number(summary.unknownCostProducts || 0),
        knownStockValuationPaise: Math.round(Number(summary.knownValuationMicropaise || 0) / 1_000_000),
        valuationComplete: Number(summary.unknownCostProducts || 0) === 0,
      },
    });
  } catch (error) {
    return handleError(res, error, "inventory summary");
  }
}

async function getInventoryReport(req, res) {
  try {
    const report = await loadInventoryReport({
      vendorId: authorizedVendorId(req),
      reportType: String(req.params.reportType || "").trim().toLowerCase(),
      query: req.query,
    });
    return res.json({ success: true, data: report });
  } catch (error) {
    return handleError(res, error, "inventory report");
  }
}

async function exportInventoryReportCsv(req, res) {
  try {
    const report = await loadInventoryReport({
      vendorId: authorizedVendorId(req),
      reportType: String(req.params.reportType || "").trim().toLowerCase(),
      query: req.query,
    });
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="inventory-${report.reportType}.csv"`
    );
    return res.send(inventoryReportToCsv(report));
  } catch (error) {
    return handleError(res, error, "inventory report CSV");
  }
}

async function updateProduct(req, res) {
  try {
    const vendorId = authorizedVendorId(req);
    const product = await InventoryProduct.findOne({ _id: objectId(req.params.productId, "productId"), vendorId });
    if (!product) throw new InventoryApiError("Product not found", "inventory_product_not_found", 404);
    const payload = productPayload(req.body, { partial: true });
    if (Object.prototype.hasOwnProperty.call(payload, "baseUnit") && payload.baseUnit !== product.baseUnit) {
      const [hasHistory, hasMappings] = await Promise.all([
        InventoryStockLedger.exists({ vendorId, productId: product._id }),
        InventoryServiceMapping.exists({ vendorId, productId: product._id }),
      ]);
      if (hasHistory || hasMappings) {
        throw new InventoryApiError(
          hasHistory
            ? "Base unit cannot change after stock history exists"
            : "Base unit cannot change after the product is mapped to a service",
          "inventory_base_unit_locked",
          409
        );
      }
    }
    for (const field of PRODUCT_FIELDS) {
      if (Object.prototype.hasOwnProperty.call(payload, field)) product[field] = payload[field];
    }
    const effectiveRetailEnabled = product.retailEnabled === true;
    if (effectiveRetailEnabled && product.retailPricePaise === null) {
      throw new InventoryApiError("Retail price is required when retail is enabled", "retail_price_required");
    }
    const actor = actorFromRequest(req);
    product.audit.updatedByType = actor.type;
    product.audit.updatedById = actor.id;
    await product.save();
    const balance = await InventoryStockBalance.findOne({ vendorId, productId: product._id });
    return res.json({ success: true, data: serializeProduct(product, balance) });
  } catch (error) {
    return handleError(res, error, "update product");
  }
}

async function setProductStatus(req, res, status) {
  try {
    const vendorId = authorizedVendorId(req);
    const product = await InventoryProduct.findOne({ _id: objectId(req.params.productId, "productId"), vendorId });
    if (!product) throw new InventoryApiError("Product not found", "inventory_product_not_found", 404);
    if (product.status !== status) {
      product.status = status;
      const actor = actorFromRequest(req);
      product.audit.updatedByType = actor.type;
      product.audit.updatedById = actor.id;
      await product.save();
    }
    await setProductMappingLifecycle({
      vendorId,
      productIds: [product._id],
      state: status === "ACTIVE" ? "ACTIVE" : "ARCHIVED",
    });
    const balance = await InventoryStockBalance.findOne({ vendorId, productId: product._id });
    return res.json({ success: true, data: serializeProduct(product, balance) });
  } catch (error) {
    return handleError(res, error, `${status.toLowerCase()} product`);
  }
}

async function getEligibleServices(req, res) {
  try {
    const vendorId = authorizedVendorId(req);
    const { page, limit } = pagination(req.query);
    const result = await listEligibleServices({
      vendorId,
      search: text(req.query.search, 160),
      page,
      limit,
    });
    return res.json({
      success: true,
      data: result.rows,
      pagination: {
        page,
        limit,
        total: result.total,
        pages: Math.ceil(result.total / limit),
      },
    });
  } catch (error) {
    return handleError(res, error, "list eligible services");
  }
}

async function getMappings(req, res) {
  try {
    const vendorId = authorizedVendorId(req);
    const status = text(req.query.status || "ALL", 20).toUpperCase();
    if (!["ALL", "ACTIVE", "INACTIVE"].includes(status)) {
      throw new InventoryApiError("Mapping status is invalid", "invalid_mapping_status");
    }
    const mappings = await listServiceMappings({
      vendorId,
      serviceSource: text(req.query.serviceSource, 40),
      serviceId: text(req.query.serviceId, 80),
      status,
    });
    return res.json({ success: true, data: mappings });
  } catch (error) {
    return handleError(res, error, "list service mappings");
  }
}

async function previewServiceConsumption(req, res) {
  try {
    const vendorId = authorizedVendorId(req);
    if (!Array.isArray(req.body?.cartItems)) {
      throw new InventoryApiError("Billing cart is invalid", "invalid_billing_cart");
    }
    const snapshot = await resolveInventoryBillingConsumption({
      vendorId,
      cartItems: req.body.cartItems,
    });
    return res.json({ success: true, data: snapshot });
  } catch (error) {
    return handleError(res, error, "preview service consumption");
  }
}

async function createMapping(req, res) {
  try {
    const vendorId = authorizedVendorId(req);
    const mapping = await createServiceMapping({
      vendorId,
      serviceSource: req.body?.serviceSource,
      serviceId: req.body?.serviceId,
      productId: req.body?.productId,
      consumption: req.body?.defaultConsumptionBaseUnits,
      actor: actorFromRequest(req),
    });
    return res.status(201).json({ success: true, data: mapping });
  } catch (error) {
    return handleError(res, error, "create service mapping");
  }
}

async function updateMapping(req, res) {
  try {
    const vendorId = authorizedVendorId(req);
    const mapping = await updateServiceMapping({
      vendorId,
      mappingId: req.params.mappingId,
      consumption: req.body?.defaultConsumptionBaseUnits,
      actor: actorFromRequest(req),
    });
    return res.json({ success: true, data: mapping });
  } catch (error) {
    return handleError(res, error, "update service mapping");
  }
}

async function removeMapping(req, res) {
  try {
    const vendorId = authorizedVendorId(req);
    const mapping = await removeServiceMapping({
      vendorId,
      mappingId: req.params.mappingId,
      actor: actorFromRequest(req),
    });
    return res.json({ success: true, data: mapping });
  } catch (error) {
    return handleError(res, error, "remove service mapping");
  }
}

async function movementResponse(res, result, product, status = 200) {
  return res.status(status).json({
    success: true,
    idempotentReplay: result.idempotentReplay === true,
    data: {
      movement: serializeMovement(result.ledger, product),
      product: serializeProduct(product, result.balance),
    },
  });
}

async function openingStock(req, res) {
  try {
    const vendorId = authorizedVendorId(req);
    const product = await activeProduct(vendorId, req.params.productId);
    const quantityBaseUnits = integer(req.body?.quantityBaseUnits, "quantityBaseUnits", {
      min: 1,
      max: InventoryProduct.constants.MAX_STOCK_QUANTITY,
    });
    const purchaseCost =
      req.body?.purchaseCostPerPackagePaise === undefined || req.body?.purchaseCostPerPackagePaise === null || req.body?.purchaseCostPerPackagePaise === ""
        ? null
        : integer(req.body.purchaseCostPerPackagePaise, "purchaseCostPerPackagePaise", {
            min: 0,
            max: InventoryProduct.constants.MAX_PACKAGE_PRICE_PAISE,
          });
    const result = await postInventoryMovement({
      vendorId,
      productId: product._id,
      movementType: "OPENING_STOCK",
      quantityBaseUnits,
      purchaseCostPerPackagePaise: purchaseCost,
      idempotencyKey: idempotencyKey(req),
      source: { type: "MANUAL" },
      actor: actorFromRequest(req),
      reason: "Opening stock",
      note: text(req.body?.notes, 500),
    });
    return movementResponse(res, result, product, 201);
  } catch (error) {
    return handleError(res, error, "opening stock");
  }
}

async function addStock(req, res) {
  try {
    const vendorId = authorizedVendorId(req);
    const product = await activeProduct(vendorId, req.params.productId);
    const packageQuantity = integer(req.body?.packageQuantity, "packageQuantity", {
      min: 1,
      max: InventoryProduct.constants.MAX_STOCK_QUANTITY,
    });
    const quantityBaseUnits = packageQuantity * product.packageSizeBaseUnits;
    if (!Number.isSafeInteger(quantityBaseUnits) || quantityBaseUnits > InventoryProduct.constants.MAX_STOCK_QUANTITY) {
      throw new InventoryApiError("Received stock exceeds the supported quantity", "stock_receipt_quantity_too_large");
    }
    const purchaseCostPerPackagePaise = integer(
      req.body?.purchaseCostPerPackagePaise,
      "purchaseCostPerPackagePaise",
      { min: 0, max: InventoryProduct.constants.MAX_PACKAGE_PRICE_PAISE }
    );
    const result = await postInventoryMovement({
      vendorId,
      productId: product._id,
      movementType: "STOCK_RECEIPT",
      quantityBaseUnits,
      purchaseCostPerPackagePaise,
      actualActivityAt: req.body?.actualPurchaseDate,
      idempotencyKey: idempotencyKey(req),
      source: {
        type: "MANUAL",
        referenceId: text(req.body?.invoiceReference, 120),
        supplierName: text(req.body?.supplierName, 160),
        invoiceReference: text(req.body?.invoiceReference, 120),
      },
      actor: actorFromRequest(req),
      reason: "Stock receipt",
      note: text(req.body?.notes, 500),
    });
    return movementResponse(res, result, product, 201);
  } catch (error) {
    return handleError(res, error, "add stock");
  }
}

async function adjustStock(req, res) {
  try {
    const vendorId = authorizedVendorId(req);
    const product = await activeProduct(vendorId, req.params.productId);
    const direction = text(req.body?.direction, 10).toUpperCase();
    if (!["IN", "OUT"].includes(direction)) {
      throw new InventoryApiError("Adjustment direction must be IN or OUT", "invalid_adjustment_direction");
    }
    const quantity = integer(req.body?.quantityBaseUnits, "quantityBaseUnits", {
      min: 1,
      max: InventoryProduct.constants.MAX_STOCK_QUANTITY,
    });
    const result = await postInventoryMovement({
      vendorId,
      productId: product._id,
      movementType: "STOCK_ADJUSTMENT",
      quantityDeltaBaseUnits: direction === "IN" ? quantity : -quantity,
      actualActivityAt: req.body?.actualActivityDate,
      idempotencyKey: idempotencyKey(req),
      source: { type: "MANUAL" },
      actor: actorFromRequest(req),
      reason: requiredReason(req.body),
      note: text(req.body?.notes, 500),
    });
    return movementResponse(res, result, product, 201);
  } catch (error) {
    return handleError(res, error, "adjust stock");
  }
}

async function previewStockCheck(req, res) {
  try {
    const vendorId = authorizedVendorId(req);
    const product = await activeProduct(vendorId, req.params.productId);
    const physicalCount = integer(req.body?.physicalCountBaseUnits, "physicalCountBaseUnits", {
      min: 0,
      max: InventoryProduct.constants.MAX_STOCK_QUANTITY,
    });
    const balance = await InventoryStockBalance.findOne({ vendorId, productId: product._id }).lean();
    const current = Number(balance?.quantityBaseUnits || 0);
    return res.json({
      success: true,
      data: {
        productId: String(product._id),
        currentQuantityBaseUnits: current,
        physicalCountBaseUnits: physicalCount,
        differenceBaseUnits: physicalCount - current,
        expectedBalanceVersion: Number(balance?.version || 0),
        stockInitialized: Boolean(balance?.lastMovementId),
      },
    });
  } catch (error) {
    return handleError(res, error, "preview stock check");
  }
}

async function confirmStockCheck(req, res) {
  try {
    const vendorId = authorizedVendorId(req);
    const product = await activeProduct(vendorId, req.params.productId);
    const physicalCount = integer(req.body?.physicalCountBaseUnits, "physicalCountBaseUnits", {
      min: 0,
      max: InventoryProduct.constants.MAX_STOCK_QUANTITY,
    });
    const expectedBalanceVersion = integer(req.body?.expectedBalanceVersion, "expectedBalanceVersion", {
      min: 0,
      max: Number.MAX_SAFE_INTEGER,
    });
    const balance = await InventoryStockBalance.findOne({ vendorId, productId: product._id }).lean();
    const current = Number(balance?.quantityBaseUnits || 0);
    const movementType = physicalCount > current
      ? "STOCK_CHECK_IN"
      : physicalCount < current
        ? "STOCK_CHECK_OUT"
        : "STOCK_CHECK";
    const result = await postInventoryMovement({
      vendorId,
      productId: product._id,
      movementType,
      targetQuantityBaseUnits: physicalCount,
      expectedBalanceVersion,
      actualActivityAt: req.body?.actualCountDate,
      idempotencyKey: idempotencyKey(req),
      source: { type: "MANUAL" },
      actor: actorFromRequest(req),
      reason: requiredReason(req.body),
      note: text(req.body?.notes, 500),
    });
    return movementResponse(res, result, product, 201);
  } catch (error) {
    return handleError(res, error, "confirm stock check");
  }
}

async function recordUsage(req, res) {
  try {
    const vendorId = authorizedVendorId(req);
    const product = await activeProduct(vendorId, req.params.productId);
    const quantityBaseUnits = integer(req.body?.quantityBaseUnits, "quantityBaseUnits", {
      min: 1,
      max: InventoryProduct.constants.MAX_STOCK_QUANTITY,
    });
    const result = await postInventoryMovement({
      vendorId,
      productId: product._id,
      movementType: "MANUAL_USAGE",
      quantityBaseUnits,
      actualActivityAt: req.body?.actualUsageDate,
      idempotencyKey: idempotencyKey(req),
      source: { type: "MANUAL" },
      actor: actorFromRequest(req),
      reason: requiredReason(req.body),
      note: text(req.body?.notes, 500),
    });
    return movementResponse(res, result, product, 201);
  } catch (error) {
    return handleError(res, error, "record usage");
  }
}

function parseHistoryCalendarDate(value, field) {
  const textValue = String(value || "").trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(textValue);
  if (!match) {
    throw new InventoryApiError(`${field} date must use YYYY-MM-DD`, `invalid_${field}_date`);
  }
  const year = Number(match[1]);
  const month = Number(match[2]) - 1;
  const day = Number(match[3]);
  const calendarDate = new Date(Date.UTC(year, month, day));
  if (
    calendarDate.getUTCFullYear() !== year ||
    calendarDate.getUTCMonth() !== month ||
    calendarDate.getUTCDate() !== day
  ) {
    throw new InventoryApiError(`${field} date is invalid`, `invalid_${field}_date`);
  }
  return { year, month, day, calendarTime: calendarDate.getTime() };
}

function dateFilter(query) {
  const filter = {};
  let fromParts = null;
  let toParts = null;
  if (query.from) {
    fromParts = parseHistoryCalendarDate(query.from, "from");
    filter.$gte = istCalendarStartToUtc(fromParts);
  }
  if (query.to) {
    toParts = parseHistoryCalendarDate(query.to, "to");
    filter.$lt = istCalendarStartToUtc({ ...toParts, day: toParts.day + 1 });
  }
  if (fromParts && toParts && fromParts.calendarTime > toParts.calendarTime) {
    throw new InventoryApiError("from date must be before to date", "invalid_date_range");
  }
  return Object.keys(filter).length ? filter : null;
}

async function history(req, res, productScoped = false) {
  try {
    const vendorId = authorizedVendorId(req);
    const { page, limit } = pagination(req.query);
    const filter = { vendorId };
    const requestedProductId = productScoped ? req.params.productId : req.query.productId;
    if (requestedProductId) {
      const productId = objectId(requestedProductId, "productId");
      if (productScoped && !(await InventoryProduct.exists({ _id: productId, vendorId }))) {
        throw new InventoryApiError("Product not found", "inventory_product_not_found", 404);
      }
      filter.productId = productId;
    }
    const movementType = text(req.query.movementType, 40).toUpperCase();
    if (movementType) {
      if (!MOVEMENT_TYPES.includes(movementType)) {
        throw new InventoryApiError("Movement type is invalid", "invalid_movement_type");
      }
      filter.movementType = movementType;
    }
    const dates = dateFilter(req.query);
    if (dates) filter.postedAt = dates;
    const [rows, total] = await Promise.all([
      InventoryStockLedger.find(filter)
        .sort({ postedAt: -1, _id: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .populate("productId", "name baseUnit packageSizeBaseUnits")
        .lean(),
      InventoryStockLedger.countDocuments(filter),
    ]);
    return res.json({
      success: true,
      data: rows.map((row) => serializeMovement(row, row.productId)),
      pagination: { page, limit, total, pages: Math.ceil(total / limit) },
    });
  } catch (error) {
    return handleError(res, error, "stock history");
  }
}

module.exports = {
  activateSettings: (req, res) => transitionSettings(req, res, "activate"),
  addStock,
  adjustStock,
  archiveProduct: (req, res) => setProductStatus(req, res, "ARCHIVED"),
  confirmStockCheck,
  createProduct,
  createMapping,
  getEligibleServices,
  getInventoryReport,
  getMappings,
  getProduct,
  getSummary,
  listRetailBillingCatalog,
  getProductHistory: (req, res) => history(req, res, true),
  getSettings,
  getVendorHistory: (req, res) => history(req, res, false),
  exportInventoryReportCsv,
  listProducts,
  openingStock,
  pauseSettings: (req, res) => transitionSettings(req, res, "pause"),
  previewServiceConsumption,
  previewStockCheck,
  recordUsage,
  retryBillingDeduction,
  removeMapping,
  restoreProduct: (req, res) => setProductStatus(req, res, "ACTIVE"),
  resumeSettings: (req, res) => transitionSettings(req, res, "resume"),
  updateProduct,
  updateMapping,
  _private: {
    dateFilter,
    dualUnit,
    parseHistoryCalendarDate,
    productPayload,
    serializeMovement,
    serializeProduct,
  },
};
