const mongoose = require("mongoose");
const InventoryProduct = require("../models/InventoryProduct");
const VendorResource = require("../models/VendorResource");
const { normalizeCartStylistAllocations } = require("./billingStylistAllocationService");

const RETAIL_ITEM_SOURCE = "inventory_product";

class InventoryRetailBillingError extends Error {
  constructor(message, code, statusCode = 400) {
    super(message);
    this.name = "InventoryRetailBillingError";
    this.code = code;
    this.statusCode = statusCode;
    this.publicMessage = message;
  }
}

function withSession(query, session) {
  return session ? query.session(session) : query;
}

function normalizeId(value) {
  const id = String(value || "").trim();
  return mongoose.Types.ObjectId.isValid(id) ? id : "";
}

function isRetailLine(item) {
  return String(item?.itemSource || "").trim().toLowerCase() === RETAIL_ITEM_SOURCE ||
    String(item?.itemType || "").trim().toUpperCase() === "PRODUCT";
}

function withLegacyRetailStaffAllocation(item = {}) {
  if (Array.isArray(item.stylistAllocations) && item.stylistAllocations.length) return item;
  const legacyStaffId = String(item.retailStaffId || "").trim();
  return legacyStaffId
    ? { ...item, stylistAllocations: [{ resourceId: legacyStaffId, allocationBps: 10000 }] }
    : item;
}

async function normalizeRetailBillingItems({ vendorId, cartItems = [], session = null, dependencies = {} }) {
  const items = Array.isArray(cartItems) ? cartItems : [];
  const retailRows = items
    .map((item, index) => ({ item, index }))
    .filter(({ item }) => isRetailLine(item));
  if (!retailRows.length) return items;

  const ids = retailRows.map(({ item }) => {
    const source = String(item?.itemSource || "").trim().toLowerCase();
    const type = String(item?.itemType || "").trim().toUpperCase();
    const id = normalizeId(item?.itemId);
    if (source !== RETAIL_ITEM_SOURCE || type !== "PRODUCT" || !id) {
      throw new InventoryRetailBillingError(
        "Retail product identity is invalid",
        "invalid_retail_product_identity"
      );
    }
    return id;
  });

  const ProductModel = dependencies.ProductModel || InventoryProduct;
  const ResourceModel = dependencies.ResourceModel || VendorResource;
  const normalizedRetailRows = await normalizeCartStylistAllocations({
    cartItems: retailRows.map(({ item }) => withLegacyRetailStaffAllocation(item)),
    vendorId,
    VendorResourceModel: ResourceModel,
    session,
  });
  const normalizedRetailByIndex = new Map(
    retailRows.map(({ index }, rowIndex) => [index, normalizedRetailRows[rowIndex]])
  );
  const query = ProductModel.find({
    _id: { $in: ids },
    vendorId,
    status: "ACTIVE",
    retailEnabled: true,
  }).select("name category baseUnit packageSizeBaseUnits packageLabel retailPricePaise gstRateBps hsn status retailEnabled").lean();
  const products = await withSession(query, session);
  const byId = new Map(products.map((product) => [String(product._id), product]));

  return items.map((item, index) => {
    if (!isRetailLine(item)) return item;
    const product = byId.get(String(item.itemId));
    if (!product || !Number.isSafeInteger(product.retailPricePaise)) {
      throw new InventoryRetailBillingError(
        "Retail product is archived, disabled, or unavailable",
        "retail_product_unavailable",
        409
      );
    }
    const normalizedRetailItem = normalizedRetailByIndex.get(index) || {};
    const staffAllocations = normalizedRetailItem.stylistAllocations || [];
    const singleStaff = staffAllocations.length === 1 ? staffAllocations[0] : null;
    return {
      ...item,
      itemId: product._id,
      itemSource: RETAIL_ITEM_SOURCE,
      itemType: "PRODUCT",
      name: product.name,
      price: product.retailPricePaise / 100,
      total: (product.retailPricePaise / 100) * Number(item.qty || 0),
      retailUnitLabel: product.packageLabel || "package",
      retailPackageSizeBaseUnits: product.packageSizeBaseUnits,
      retailBaseUnit: product.baseUnit,
      retailGstRateBps: product.gstRateBps,
      retailHsn: product.hsn || "",
      retailStaffId: singleStaff?.resourceId || null,
      retailStaffNameSnapshot: singleStaff?.resourceName || "",
      categoryId: undefined,
      parentCategoryId: undefined,
      rootCategoryId: undefined,
      nodePath: ["Retail Products", product.category || "Other", product.name],
      categoryPathIds: [],
      resourceId: singleStaff?.resourceId || null,
      resourceName: staffAllocations.map(({ resourceName }) => resourceName).filter(Boolean).join(", "),
      stylistAllocations: staffAllocations.length ? staffAllocations : undefined,
      inventoryConsumptionOverrides: [],
    };
  });
}

module.exports = {
  InventoryRetailBillingError,
  RETAIL_ITEM_SOURCE,
  isRetailLine,
  normalizeRetailBillingItems,
  withLegacyRetailStaffAllocation,
};
