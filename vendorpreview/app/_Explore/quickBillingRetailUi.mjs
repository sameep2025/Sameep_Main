const RETAIL_ROOT_KEY = "retail-products";

function categoryKey(value) {
  return `retail:${String(value || "other").trim().toLowerCase().replace(/[^a-z0-9]+/g, "-") || "other"}`;
}

export function buildQuickBillingRetailCatalog(products = []) {
  const activeProducts = (Array.isArray(products) ? products : []).filter(
    (product) => product?.status === "ACTIVE" && product?.retailEnabled === true &&
      Number.isSafeInteger(product?.retailPricePaise)
  );
  const categories = new Map();
  const items = activeProducts.map((product) => {
    const category = String(product.category || "Other").trim() || "Other";
    const childKey = categoryKey(category);
    categories.set(childKey, category);
    const node = {
      _id: product.id,
      id: product.id,
      cartKey: `inventory_product:${product.id}`,
      itemSource: "inventory_product",
      sourceType: "inventory_product",
      itemType: "PRODUCT",
      itemKind: "PRODUCT",
      name: product.name,
      displayName: product.name,
      price: product.retailPricePaise / 100,
      unitLabel: product.packageLabel || "package",
      packageSizeBaseUnits: product.packageSizeBaseUnits,
      baseUnit: product.baseUnit,
      availableStockBaseUnits: product.stock?.quantityBaseUnits ?? 0,
    };
    return {
      node,
      nodePath: ["Retail Products", category, product.name],
      categoryPathIds: [],
      serviceName: product.name,
      categoryPath: `Retail Products / ${category}`,
      categoryKey: childKey,
      categoryName: category,
      categoryKeys: [RETAIL_ROOT_KEY, childKey],
      searchText: `${product.name} ${category} retail product`.toLowerCase(),
      resultType: "PRODUCT",
    };
  });
  const root = items.length
    ? {
        key: RETAIL_ROOT_KEY,
        name: "Retail Products",
        parentKey: null,
        path: [{ key: RETAIL_ROOT_KEY, name: "Retail Products" }],
        children: Array.from(categories, ([key, name]) => ({
          key,
          name,
          parentKey: RETAIL_ROOT_KEY,
          path: [
            { key: RETAIL_ROOT_KEY, name: "Retail Products" },
            { key, name },
          ],
          children: [],
        })).sort((left, right) => left.name.localeCompare(right.name, "en", { sensitivity: "base" })),
      }
    : null;
  return { items, categoryRoot: root };
}

export function formatRetailSellingUnit(item) {
  const label = String(item?.node?.unitLabel || "package").trim() || "package";
  return label.toLowerCase();
}
