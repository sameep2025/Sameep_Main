const mongoose = require("mongoose");
const DummyVendor = require("../models/DummyVendor");
const InventoryProduct = require("../models/InventoryProduct");
const InventoryServiceMapping = require("../models/InventoryServiceMapping");
const VendorCustomPackage = require("../models/VendorCustomPackage");
const VendorMenuNode = require("../models/VendorMenuNode");
const VendorPriceNode = require("../models/VendorPriceNode");
const {
  CanonicalMembershipMenuItemError,
  resolveCanonicalMembershipMenuItem,
  resolveCanonicalMembershipMenuItems,
} = require("./canonicalMembershipMenuItem");

const SERVICE_SOURCES = InventoryServiceMapping.schema.statics.constants.SERVICE_SOURCES;
const MAX_CONSUMPTION = 10_000_000;

class InventoryMappingError extends Error {
  constructor(message, code, statusCode = 400) {
    super(message);
    this.name = "InventoryMappingError";
    this.code = code;
    this.statusCode = statusCode;
    this.publicMessage = message;
  }
}

function objectId(value, field) {
  const normalized = String(value || "").trim();
  if (!mongoose.Types.ObjectId.isValid(normalized)) {
    throw new InventoryMappingError(`${field} is invalid`, `invalid_${field}`);
  }
  return new mongoose.Types.ObjectId(normalized);
}

function normalizeSource(value) {
  const source = String(value || "").trim().toLowerCase();
  if (!SERVICE_SOURCES.includes(source)) {
    throw new InventoryMappingError("Service source is invalid", "invalid_service_source");
  }
  return source;
}

function normalizeConsumption(value, baseUnit) {
  const quantity = typeof value === "number" ? value : Number(value);
  if (!Number.isSafeInteger(quantity) || quantity <= 0 || quantity > MAX_CONSUMPTION) {
    throw new InventoryMappingError(
      `Consumption must be a positive whole number no greater than ${MAX_CONSUMPTION.toLocaleString("en-IN")} ${baseUnit}`,
      "mapping_consumption_whole_number_required"
    );
  }
  return quantity;
}

function mappingIsEffective(mapping, product) {
  return Boolean(
    mapping.status === "ACTIVE" &&
    mapping.serviceLifecycleState === "ACTIVE" &&
    mapping.productLifecycleState === "ACTIVE" &&
    product?.status === "ACTIVE"
  );
}

function serializeMapping(mapping, product) {
  const value = mapping?.toObject ? mapping.toObject() : mapping;
  const productValue = product?.toObject ? product.toObject() : product;
  return {
    id: String(value._id),
    service: {
      id: String(value.serviceId),
      source: value.serviceSource,
      name: value.serviceSnapshot?.name || "",
      pathNames: value.serviceSnapshot?.pathNames || [],
      lifecycleState: value.serviceLifecycleState,
    },
    product: {
      id: String(value.productId?._id || value.productId),
      name: productValue?.name || value.productId?.name || "",
      baseUnit: productValue?.baseUnit || value.productId?.baseUnit || "",
      status: productValue?.status || value.productLifecycleState,
    },
    defaultConsumptionBaseUnits: value.defaultConsumptionBaseUnits,
    status: value.status,
    productLifecycleState: value.productLifecycleState,
    effective: mappingIsEffective(value, productValue || value.productId),
    lifecycleChangedAt: value.lifecycleChangedAt || null,
    createdAt: value.createdAt,
    updatedAt: value.updatedAt,
  };
}

async function resolveEligibleService({ vendorId, serviceSource, serviceId, session = null }) {
  try {
    const service = await resolveCanonicalMembershipMenuItem({
      vendorId: String(vendorId),
      itemSource: normalizeSource(serviceSource),
      itemId: String(objectId(serviceId, "serviceId")),
      session,
    });
    if (service.itemKind !== "SERVICE") {
      throw new InventoryMappingError(
        "Only active Menu & Pricing services can be mapped",
        "inventory_mapping_service_required"
      );
    }
    return service;
  } catch (error) {
    if (error instanceof InventoryMappingError) throw error;
    if (error instanceof CanonicalMembershipMenuItemError) {
      throw new InventoryMappingError(
        "The selected service is not an active billable service",
        error.code || "inventory_service_ineligible",
        error.statusCode || 409
      );
    }
    throw error;
  }
}

async function getActiveProduct(vendorId, productId, session = null) {
  const query = InventoryProduct.findOne({
    _id: objectId(productId, "productId"),
    vendorId,
    status: "ACTIVE",
  });
  if (session) query.session(session);
  const product = await query;
  if (!product) {
    throw new InventoryMappingError(
      "The selected inventory product is unavailable",
      "inventory_mapping_product_unavailable",
      404
    );
  }
  return product;
}

async function listEligibleServices({ vendorId, search = "", page = 1, limit = 100 }) {
  const vendor = await DummyVendor.findById(vendorId).select("pricingSource").lean();
  if (!vendor) throw new InventoryMappingError("Vendor not found", "vendor_not_found", 404);
  const source = vendor.pricingSource === "self_managed" ? "vendor_menu_node" : "vendor_price_node";
  const primaryRows = source === "vendor_menu_node"
    ? await VendorMenuNode.find({
        vendorId,
        datasetStatus: "active",
        isLeaf: true,
        pricingStatus: "Active",
        customType: { $in: ["", "service_item"] },
      }).select("_id").lean()
    : await VendorPriceNode.find({
        vendorId,
        isLeaf: true,
        pricingStatus: "Active",
      }).select("_id").lean();
  const customRows = await VendorCustomPackage.find({
    vendorId,
    isDeleted: false,
    isLeaf: true,
    pricingStatus: "Active",
    customType: "service_item",
  }).select("_id").lean();
  const candidates = [
    ...primaryRows.map((row) => ({ itemId: String(row._id), itemSource: source })),
    ...customRows.map((row) => ({ itemId: String(row._id), itemSource: "custom_package" })),
  ];
  const resolved = await resolveCanonicalMembershipMenuItems({ vendorId: String(vendorId), candidates });
  const needle = String(search || "").trim().toLocaleLowerCase("en-IN");
  const filtered = resolved.items
    .filter((item) => item.itemKind === "SERVICE")
    .filter((item) => !needle || `${item.name} ${item.categoryPath.join(" ")}`.toLocaleLowerCase("en-IN").includes(needle))
    .sort((left, right) => left.categoryPath.join(" / ").localeCompare(right.categoryPath.join(" / "), "en-IN"));
  const start = (page - 1) * limit;
  return {
    rows: filtered.slice(start, start + limit).map((item) => ({
      id: item.itemId,
      source: item.itemSource,
      name: item.name,
      pathNames: item.categoryPath,
      price: item.price,
    })),
    total: filtered.length,
  };
}

async function listMappings({ vendorId, serviceSource = "", serviceId = "", status = "ALL" }) {
  const filter = { vendorId };
  if (serviceSource) filter.serviceSource = normalizeSource(serviceSource);
  if (serviceId) filter.serviceId = objectId(serviceId, "serviceId");
  if (status !== "ALL") filter.status = status;
  const mappings = await InventoryServiceMapping.find(filter)
    .sort({ "serviceSnapshot.name": 1, createdAt: 1 })
    .populate("productId", "name baseUnit status")
    .lean();
  return mappings.map((mapping) => serializeMapping(mapping, mapping.productId));
}

async function createMapping({ vendorId, serviceSource, serviceId, productId, consumption, actor }) {
  const [service, product] = await Promise.all([
    resolveEligibleService({ vendorId, serviceSource, serviceId }),
    getActiveProduct(vendorId, productId),
  ]);
  const quantity = normalizeConsumption(consumption, product.baseUnit);
  const identity = {
    vendorId,
    serviceSource: service.itemSource,
    serviceId: objectId(service.itemId, "serviceId"),
    productId: product._id,
  };
  const existing = await InventoryServiceMapping.findOne(identity);
  if (existing?.status === "ACTIVE") {
    throw new InventoryMappingError(
      "This product is already mapped to the selected service",
      "inventory_mapping_duplicate",
      409
    );
  }
  const mappingState = {
    defaultConsumptionBaseUnits: quantity,
    status: "ACTIVE",
    serviceLifecycleState: "ACTIVE",
    productLifecycleState: "ACTIVE",
    serviceSnapshot: { name: service.name, pathNames: service.categoryPath },
    lifecycleChangedAt: existing ? new Date() : null,
  };
  const mapping = existing
    ? await InventoryServiceMapping.findOneAndUpdate(
        { _id: existing._id, status: "INACTIVE" },
        { $set: {
          ...mappingState,
          "audit.updatedByType": actor.type,
          "audit.updatedById": actor.id,
        } },
        { new: true, runValidators: true }
      )
    : await InventoryServiceMapping.create({
        ...identity,
        ...mappingState,
        audit: {
          createdByType: actor.type,
          createdById: actor.id,
          updatedByType: actor.type,
          updatedById: actor.id,
        },
      });
  return serializeMapping(mapping, product);
}

async function updateMapping({ vendorId, mappingId, consumption, actor }) {
  const mapping = await InventoryServiceMapping.findOne({ _id: objectId(mappingId, "mappingId"), vendorId });
  if (!mapping) throw new InventoryMappingError("Mapping not found", "inventory_mapping_not_found", 404);
  if (mapping.status !== "ACTIVE") {
    throw new InventoryMappingError("Removed mappings cannot be edited", "inventory_mapping_inactive", 409);
  }
  const [service, product] = await Promise.all([
    resolveEligibleService({ vendorId, serviceSource: mapping.serviceSource, serviceId: mapping.serviceId }),
    getActiveProduct(vendorId, mapping.productId),
  ]);
  mapping.defaultConsumptionBaseUnits = normalizeConsumption(consumption, product.baseUnit);
  mapping.serviceLifecycleState = "ACTIVE";
  mapping.productLifecycleState = "ACTIVE";
  mapping.serviceSnapshot = { name: service.name, pathNames: service.categoryPath };
  mapping.audit.updatedByType = actor.type;
  mapping.audit.updatedById = actor.id;
  await mapping.save();
  return serializeMapping(mapping, product);
}

async function removeMapping({ vendorId, mappingId, actor }) {
  const mapping = await InventoryServiceMapping.findOneAndUpdate(
    { _id: objectId(mappingId, "mappingId"), vendorId, status: "ACTIVE" },
    {
      $set: {
        status: "INACTIVE",
        lifecycleChangedAt: new Date(),
        "audit.updatedByType": actor.type,
        "audit.updatedById": actor.id,
      },
    },
    { new: true, runValidators: true }
  );
  if (!mapping) throw new InventoryMappingError("Active mapping not found", "inventory_mapping_not_found", 404);
  const product = await InventoryProduct.findOne({ _id: mapping.productId, vendorId }).lean();
  return serializeMapping(mapping, product);
}

async function setServiceMappingLifecycle({ vendorId, serviceSource, serviceIds, state }) {
  const ids = (serviceIds || []).filter((id) => mongoose.Types.ObjectId.isValid(String(id)));
  if (!ids.length) return { modifiedCount: 0 };
  return InventoryServiceMapping.updateMany(
    { vendorId, serviceSource: normalizeSource(serviceSource), serviceId: { $in: ids } },
    { $set: { serviceLifecycleState: state, lifecycleChangedAt: new Date() } }
  );
}

async function refreshServiceMappingLifecycle({ vendorId, serviceSource, serviceIds }) {
  const ids = (serviceIds || []).filter((id) => mongoose.Types.ObjectId.isValid(String(id)));
  if (!ids.length) return;
  const candidates = ids.map((id) => ({ itemId: String(id), itemSource: normalizeSource(serviceSource) }));
  const resolved = await resolveCanonicalMembershipMenuItems({ vendorId: String(vendorId), candidates });
  const active = new Set(resolved.items.filter((item) => item.itemKind === "SERVICE").map((item) => item.itemId));
  const activeIds = ids.filter((id) => active.has(String(id)));
  const inactiveIds = ids.filter((id) => !active.has(String(id)));
  await Promise.all([
    activeIds.length ? setServiceMappingLifecycle({ vendorId, serviceSource, serviceIds: activeIds, state: "ACTIVE" }) : null,
    inactiveIds.length ? setServiceMappingLifecycle({ vendorId, serviceSource, serviceIds: inactiveIds, state: "ARCHIVED" }) : null,
  ]);
}

async function setProductMappingLifecycle({ vendorId, productIds, state }) {
  const ids = (productIds || []).filter((id) => mongoose.Types.ObjectId.isValid(String(id)));
  if (!ids.length) return { modifiedCount: 0 };
  return InventoryServiceMapping.updateMany(
    { vendorId, productId: { $in: ids } },
    { $set: { productLifecycleState: state, lifecycleChangedAt: new Date() } }
  );
}

module.exports = {
  InventoryMappingError,
  createMapping,
  listEligibleServices,
  listMappings,
  normalizeConsumption,
  refreshServiceMappingLifecycle,
  removeMapping,
  setProductMappingLifecycle,
  setServiceMappingLifecycle,
  updateMapping,
  _private: { mappingIsEffective, serializeMapping },
};
