import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  INVENTORY_TABS,
  calculateExpectedStock,
  calculateStockReceipt,
  formatInventoryDateInput,
  getInventoryActivityDateLimits,
  getInventoryQuantityLabel,
  getInventoryReportRowKey,
  getMappingConsumptionError,
  getServiceProductBreakdown,
  getServiceProductRowKey,
  getSimilarProductWarning,
  getStockPresentation,
  isInventoryReportCurrent,
  isPositiveWholeNumber,
} from "../app/components/dashboard/inventoryUi.mjs";
import {
  buildCategorizedSelectionTree,
  collectExpandableIds,
  filterTreeBySearch,
} from "../app/components/dashboard/selectionTreeUtils.mjs";
import {
  buildInventoryConsumptionOverrideCommit,
  buildInventoryConsumptionPreviewItems,
  createInventoryConsumptionDrafts,
  createInventoryConsumptionPreviewKey,
  indexInventoryConsumptionLines,
  updateInventoryConsumptionOverride,
  validateInventoryConsumptionOverride,
} from "../app/_Explore/inventoryConsumptionUi.mjs";
import {
  buildQuickBillingRetailCatalog,
  formatRetailSellingUnit,
} from "../app/_Explore/quickBillingRetailUi.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dashboard = fs.readFileSync(path.join(root, "app/components/dashboard/InventoryDashboard.jsx"), "utf8");
const css = fs.readFileSync(path.join(root, "app/components/dashboard/InventoryDashboard.css"), "utf8");
const api = fs.readFileSync(path.join(root, "app/components/dashboard/inventoryApi.js"), "utf8");
const mapping = fs.readFileSync(path.join(root, "app/components/dashboard/InventoryServiceMapping.jsx"), "utf8");
const explore = fs.readFileSync(path.join(root, "app/_Explore/Explore.jsx"), "utf8");
const consumptionComponent = fs.readFileSync(
  path.join(root, "app/_Explore/components/QuickBillingInventoryConsumption.jsx"),
  "utf8"
);
const multiStylistSelector = fs.readFileSync(
  path.join(root, "app/_Explore/components/MultiStylistSelector.jsx"),
  "utf8"
);
const retailPerformance = fs.readFileSync(
  path.join(root, "app/components/dashboard/RetailSalesPerformance.jsx"),
  "utf8"
);
const reports = fs.readFileSync(
  path.join(root, "app/components/dashboard/InventoryReports.jsx"),
  "utf8"
);

function product(overrides = {}) {
  return {
    id: "p1",
    name: "Shampoo",
    baseUnit: "ml",
    packageSizeBaseUnits: 500,
    packageLabel: "bottle",
    lowStockThresholdBaseUnits: 300,
    stock: {
      initialized: true,
      quantityBaseUnits: 2750,
      packages: 5,
      remainderBaseUnits: 250,
    },
    ...overrides,
  };
}

test("dual-unit presentation distinguishes package, uninitialized, zero and negative stock", () => {
  assert.deepEqual(getStockPresentation(product()), {
    primary: "5 bottles + 250 ml",
    secondary: "2,750 ml",
    tone: "normal",
  });
  assert.equal(getStockPresentation(product({ stock: { initialized: false, quantityBaseUnits: 0 } })).primary, "Stock Not Set Up");
  assert.equal(getStockPresentation(product({ stock: { initialized: true, quantityBaseUnits: 0 } })).primary, "Out of Stock");
  const negative = getStockPresentation(product({ stock: { initialized: true, quantityBaseUnits: -125 } }));
  assert.equal(negative.primary, "-125 ml");
  assert.equal(negative.tone, "negative");
});

test("receipt and adjustment calculations use whole base units", () => {
  assert.deepEqual(calculateStockReceipt(product(), 5, 300), {
    quantityBaseUnits: 2500,
    totalPurchaseRupees: 1500,
  });
  assert.equal(calculateExpectedStock(100, "IN", 25), 125);
  assert.equal(calculateExpectedStock(100, "OUT", 125), -25);
  assert.equal(isPositiveWholeNumber(2), true);
  assert.equal(isPositiveWholeNumber(2.5), false);
});

test("opening stock package calculation preserves integer base units and package valuation", () => {
  const opening = calculateStockReceipt(
    product({ packageSizeBaseUnits: 1000, packageLabel: "bottle" }),
    5,
    600
  );
  assert.deepEqual(opening, {
    quantityBaseUnits: 5000,
    totalPurchaseRupees: 3000,
  });
  assert.ok(Number.isSafeInteger(opening.quantityBaseUnits));
});

test("stock operation labels use the selected product base unit", () => {
  assert.equal(getInventoryQuantityLabel("usage", product({ baseUnit: "ml" })), "Quantity Used (ml)");
  assert.equal(getInventoryQuantityLabel("usage", product({ baseUnit: "g" })), "Quantity Used (g)");
  assert.equal(getInventoryQuantityLabel("usage", product({ baseUnit: "pcs" })), "Quantity Used (pcs)");
  assert.equal(getInventoryQuantityLabel("adjustment", product({ baseUnit: "g" })), "Adjustment Quantity (g)");
  assert.equal(getInventoryQuantityLabel("check", product({ baseUnit: "pcs" })), "Physical Count (pcs)");
});

test("activity dates default locally and remain within the inclusive previous 30 days", () => {
  const now = new Date(2026, 11, 1, 23, 30);
  assert.equal(formatInventoryDateInput(now), "2026-12-01");
  assert.deepEqual(getInventoryActivityDateLimits(now), {
    min: "2026-11-01",
    max: "2026-12-01",
  });
});

test("service mapping quantities require positive whole numbers for every unit", () => {
  assert.equal(getMappingConsumptionError(1, "ml"), "");
  assert.equal(getMappingConsumptionError(2, "g"), "");
  assert.equal(getMappingConsumptionError(3, "pcs"), "");
  for (const unit of ["ml", "g", "pcs"]) {
    assert.match(getMappingConsumptionError(1.5, unit), /whole-number/);
  }
  assert.match(getMappingConsumptionError(0, "ml"), /positive whole-number/);
});

test("product name helper warns about similar names without blocking valid names", () => {
  const products = [{ id: "a", name: "Hair Serum" }, { id: "b", name: "Conditioner" }];
  assert.match(getSimilarProductWarning("Premium Hair Oil", products), /Hair Serum/);
  assert.equal(getSimilarProductWarning("Nail Polish", products), "");
});

test("active dashboard navigation opens the inventory workspace", () => {
  assert.match(explore, /import InventoryDashboard/);
  assert.match(explore, /title: "Inventory Management"/);
  assert.match(explore, /setViewMode\("inventory-dashboard"\)/);
  assert.match(explore, /<InventoryDashboard vendorId=\{vendorId\}/);
});

test("inventory UI covers lifecycle, product and stock workflows without claiming future features", () => {
  assert.match(dashboard, /Activate Inventory/);
  assert.match(dashboard, /Pause Inventory/);
  assert.match(dashboard, /Resume Inventory/);
  assert.match(dashboard, /View Details/);
  assert.match(dashboard, /Enter Opening Stock/);
  assert.match(dashboard, /Add Stock/);
  assert.match(dashboard, /Stock Adjustment/);
  assert.match(dashboard, /Physical Stock Check/);
  assert.match(dashboard, /Record Usage/);
  assert.match(dashboard, /Stock History/);
  assert.equal(INVENTORY_TABS.find((tab) => tab.id === "mapping")?.label, "Service Mapping");
  assert.match(dashboard, /<InventoryServiceMapping/);
  assert.match(explore, /QuickBillingInventoryConsumption/);
});

test("stock mutations use stable idempotency keys and stale-check responses force a new preview", () => {
  assert.match(api, /"Idempotency-Key": idempotencyKey/);
  assert.match(dashboard, /createInventoryOperationKey\(type\)/);
  assert.match(dashboard, /requestError\.code === "stale_stock_check"/);
  assert.match(dashboard, /setPreview\(null\)/);
  assert.match(dashboard, /expectedBalanceVersion: preview\.expectedBalanceVersion/);
  assert.match(dashboard, /disabled=\{submitting\}/);
});

test("opening stock accepts packages and submits converted base units with a live value preview", () => {
  assert.match(dashboard, /Number of Packages/);
  assert.match(dashboard, /Package size:/);
  assert.match(dashboard, /Total opening stock:/);
  assert.match(dashboard, /Total stock value:/);
  assert.match(dashboard, /quantityBaseUnits: packageCalculation\.quantityBaseUnits/);
  assert.match(dashboard, /type === "opening" && packageCalculation\.quantityBaseUnits > 10_000_000/);
  assert.match(dashboard, /Initial cost cannot exceed/);
  assert.match(dashboard, /disabled=\{submitting\}/);
});

test("stock operation date control is mobile-friendly and keeps existing API date fields", () => {
  assert.match(dashboard, /actualDate: getInventoryActivityDateLimits\(\)\.max/);
  assert.match(dashboard, /getInventoryQuantityLabel\(type, product\)/);
  assert.match(dashboard, /className="inventory-date-input"/);
  assert.match(dashboard, /input\.showPicker\(\)/);
  assert.match(dashboard, /actualPurchaseDate: form\.actualDate \|\| undefined/);
  assert.match(dashboard, /actualActivityDate: form\.actualDate \|\| undefined/);
  assert.match(dashboard, /actualUsageDate: form\.actualDate \|\| undefined/);
  assert.match(dashboard, /actualCountDate: form\.actualDate \|\| undefined/);
  assert.match(css, /color-scheme: dark/);
  assert.match(css, /::-webkit-calendar-picker-indicator/);
});

test("service mapping tab supports searchable multi-product CRUD", () => {
  assert.equal(INVENTORY_TABS.find((tab) => tab.id === "mapping")?.comingSoon, undefined);
  assert.match(dashboard, /<InventoryServiceMapping/);
  assert.match(mapping, /Search service or category/);
  assert.match(mapping, /buildCategorizedSelectionTree/);
  assert.match(mapping, /type="radio"/);
  assert.match(mapping, /Choose one service from your category hierarchy/);
  assert.match(mapping, /selectedService\.pathNames/);
  assert.match(mapping, /Search products/);
  assert.match(mapping, /Default Consumption/);
  assert.match(mapping, /method: "POST"/);
  assert.match(mapping, /method: "PATCH"/);
  assert.match(mapping, /method: "DELETE"/);
  assert.match(mapping, /Historical mapping details will be retained/);
  assert.doesNotMatch(mapping, /api\/billing|SERVICE_CONSUMPTION/);
  assert.match(css, /inventory-mapping-row/);
  assert.match(css, /@media \(max-width: 600px\)/);
});

test("Quick Billing inventory preview preserves exact service identity and per-line overrides", () => {
  const items = [{
    cartKey: "service-line",
    itemId: "service-id",
    itemSource: "vendor_menu_node",
    itemType: "SERVICE",
    name: "Hair Spa",
    qty: 2,
  }];
  const overridden = updateInventoryConsumptionOverride(items[0], "mapping-1", 12);
  const requestItems = buildInventoryConsumptionPreviewItems([overridden]);
  assert.deepEqual(requestItems[0].inventoryConsumptionOverrides, [{
    mappingId: "mapping-1",
    totalConsumptionBaseUnits: 12,
  }]);
  assert.equal(requestItems[0].itemId, "service-id");
  assert.equal(requestItems[0].itemSource, "vendor_menu_node");
  assert.match(createInventoryConsumptionPreviewKey([overridden]), /mapping-1/);
  assert.equal(
    indexInventoryConsumptionLines({ lines: [{ lineKey: "service-line" }] }).get("service-line").lineKey,
    "service-line"
  );
  assert.deepEqual(updateInventoryConsumptionOverride(overridden, "mapping-1", null).inventoryConsumptionOverrides, []);
});

test("Quick Billing inventory overrides require whole numbers and intentionally allow zero", () => {
  assert.deepEqual(validateInventoryConsumptionOverride("12", "ml"), {
    valid: true,
    reset: false,
    value: 12,
  });
  for (const unit of ["ml", "g", "pcs"]) {
    assert.equal(validateInventoryConsumptionOverride("1.5", unit).valid, false);
  }
  assert.deepEqual(validateInventoryConsumptionOverride("0", "g"), {
    valid: true,
    reset: false,
    value: 0,
  });
  assert.equal(validateInventoryConsumptionOverride("", "g").reset, true);
  assert.equal(validateInventoryConsumptionOverride("-1", "ml").valid, false);
});

test("Quick Billing consumption drafts support continuous typing and commit only on Done", () => {
  const consumptions = [
    { mappingId: "mapping-1", baseUnit: "ml" },
    { mappingId: "mapping-2", baseUnit: "pcs" },
  ];
  const existingItem = {
    inventoryConsumptionOverrides: [{
      mappingId: "mapping-1",
      totalConsumptionBaseUnits: 20,
    }],
  };
  const drafts = createInventoryConsumptionDrafts(existingItem);
  assert.deepEqual(drafts, { "mapping-1": "20" });

  drafts["mapping-1"] = "30";
  drafts["mapping-2"] = "0";
  assert.deepEqual(buildInventoryConsumptionOverrideCommit(consumptions, drafts), {
    valid: true,
    errors: {},
    overrides: [
      { mappingId: "mapping-1", totalConsumptionBaseUnits: 30 },
      { mappingId: "mapping-2", totalConsumptionBaseUnits: 0 },
    ],
  });

  drafts["mapping-1"] = "";
  assert.deepEqual(
    buildInventoryConsumptionOverrideCommit(consumptions, drafts).overrides,
    [{ mappingId: "mapping-2", totalConsumptionBaseUnits: 0 }]
  );
  drafts["mapping-1"] = "3.5";
  const invalid = buildInventoryConsumptionOverrideCommit(consumptions, drafts);
  assert.equal(invalid.valid, false);
  assert.match(invalid.errors["mapping-1"], /whole-number/);
});

test("Quick Billing Item Details exposes defaults, stock warnings and nonblocking status guidance", () => {
  assert.match(explore, /inventory\/.*consumption-preview|\/consumption-preview/);
  assert.match(explore, /inventoryConsumptionOverrides/);
  assert.match(consumptionComponent, /Item Details/);
  assert.match(consumptionComponent, /Default total:/);
  assert.match(consumptionComponent, /stock negative; billing is still allowed/i);
  assert.match(consumptionComponent, /Overrides apply only to this bill line/);
  assert.match(consumptionComponent, /step="1"/);
  assert.match(mapping, /inputMode="numeric"/);
  assert.match(consumptionComponent, /Inventory is \{settingsStatus\.toLowerCase\(\)\}/);
});

test("Quick Billing Item Details keeps keystrokes local and supports save or cancel", () => {
  assert.match(consumptionComponent, /setDrafts\(\(current\)/);
  assert.doesNotMatch(consumptionComponent, /\bonOverride\s*[=:(]/);
  assert.match(consumptionComponent, /onCommit\(result\.overrides\)/);
  assert.match(consumptionComponent, />Cancel<\/button>/);
  assert.match(consumptionComponent, /Close item details without saving/);
  assert.match(consumptionComponent, /event\.key === "Escape"/);
  assert.match(explore, /\[vendorId, cartOrigin, inventoryConsumptionPreviewKey\]/);
  assert.doesNotMatch(explore, /inventoryConsumptionPreviewKey, cartItems\]/);
});

test("Quick Billing discovers only active retail products with package pricing and category navigation", () => {
  const catalog = buildQuickBillingRetailCatalog([
    {
      id: "product-1",
      name: "Gold Facial Kit",
      category: "Facial Products",
      status: "ACTIVE",
      retailEnabled: true,
      retailPricePaise: 20_000,
      packageLabel: "Piece",
      packageSizeBaseUnits: 1,
      baseUnit: "pcs",
      stock: { quantityBaseUnits: 13 },
    },
    { id: "product-2", name: "Internal", status: "ACTIVE", retailEnabled: false, retailPricePaise: null },
    { id: "product-3", name: "Archived", status: "ARCHIVED", retailEnabled: true, retailPricePaise: 1000 },
  ]);
  assert.equal(catalog.items.length, 1);
  assert.equal(catalog.items[0].node.itemSource, "inventory_product");
  assert.equal(catalog.items[0].node.itemType, "PRODUCT");
  assert.equal(catalog.items[0].node.price, 200);
  assert.equal(formatRetailSellingUnit(catalog.items[0]), "piece");
  assert.deepEqual(catalog.items[0].categoryKeys, ["retail-products", "retail:facial-products"]);
  assert.equal(catalog.categoryRoot.children[0].name, "Facial Products");
  assert.match(explore, /Search services or retail products/);
  assert.match(explore, /addRetailBillingItem/);
  assert.match(explore, /item\.itemType !== "PRODUCT"/);
});

test("retail staff attribution reuses the optional multi-staff percentage selector", () => {
  assert.match(explore, /resourceLabel="Sold By \(Staff\)"/);
  assert.match(explore, /multipleSelectionLabel="staff"/);
  assert.match(multiStylistSelector, /type="checkbox"/);
  assert.match(multiStylistSelector, /allocation percentage/);
  assert.match(multiStylistSelector, /totalPercent/);
  assert.doesNotMatch(explore, /duplicateRetailLine|Add separate staff line|RetailStaffSelector/);
  assert.match(retailPerformance, /Retail Sales by Staff/);
  assert.match(retailPerformance, /does not change service performance/);
});

test("stock history resolves bill-linked movements without exposing bill actions for manual rows", () => {
  assert.match(dashboard, /\["SERVICE_CONSUMPTION", "RETAIL_SALE"\]/);
  assert.match(dashboard, /movement\.source\?\.billingSessionId/);
  assert.match(dashboard, />View Bill<\/button>/);
  assert.match(dashboard, />Bill Items</);
  assert.match(dashboard, />Inventory Movements</);
  assert.match(dashboard, /Opened movement/);
  assert.match(dashboard, /bill\.items/);
  assert.match(css, /white-space:\s*nowrap/);
  assert.match(css, /grid-template-columns:\s*42px minmax\(0, 1fr\) minmax\(120px, auto\) auto/);
  assert.match(api, /\/api\/billing\/\$\{encodeURIComponent\(billingSessionId\)\}\/vendor-detail/);
  assert.match(api, /includeInventoryMovements=true/);
});

test("service mapping selector supports arbitrary category depth and exact single selection", () => {
  const services = [
    {
      key: "vendor_menu_node:service-1",
      sourceType: "vendor_menu_node",
      name: "Balayage",
      path: ["Hair", "Colour", "Advanced", "Balayage"],
      service: { id: "service-1", source: "vendor_menu_node" },
    },
    {
      key: "vendor_menu_node:service-2",
      sourceType: "vendor_menu_node",
      name: "Hair Spa",
      path: ["Hair", "Treatments", "Hair Spa"],
      service: { id: "service-2", source: "vendor_menu_node" },
    },
  ];
  const tree = buildCategorizedSelectionTree(services, {
    groupPrefix: "inventory-service-group",
    fallbackCategory: "Services",
  });

  assert.equal(tree[0].name, "Hair");
  assert.equal(tree[0].children[0].name, "Colour");
  assert.equal(tree[0].children[0].children[0].name, "Advanced");
  assert.equal(tree[0].children[0].children[0].children[0].id, "vendor_menu_node:service-1");
  assert.equal(filterTreeBySearch(tree, "balayage")[0].children[0].children[0].children.length, 1);
  assert.equal(filterTreeBySearch(tree, "treatments")[0].children[0].name, "Treatments");
  assert.ok(collectExpandableIds(tree).length >= 4);
  assert.match(css, /inventory-service-tree-row\.selected/);
  assert.match(css, /--inventory-service-depth/);
});

test("history is read-only and inventory panels adapt to narrow mobile widths", () => {
  assert.doesNotMatch(dashboard, /delete.*history|edit.*movement/i);
  assert.match(css, /@media \(max-width: 600px\)/);
  assert.match(css, /height: min\(92vh, 820px\)/);
  assert.match(css, /grid-template-columns: repeat\(2, minmax\(0, 1fr\)\)/);
  assert.match(css, /@media \(max-width: 380px\)/);
});

test("inventory reports expose stock and product consumption with matching CSV filters", () => {
  assert.match(dashboard, /<InventoryReports vendorId=\{vendorId\} categories=\{categories\} products=\{productOptions\}/);
  assert.match(reports, /Current Stock/);
  assert.match(reports, /Low \/ Negative Stock/);
  assert.match(reports, /Product Consumption/);
  assert.match(reports, /Service-wise Consumption/);
  assert.match(reports, /Retail Product Sales/);
  assert.match(reports, /Today/);
  assert.match(reports, /This Month/);
  assert.match(reports, /Last Month/);
  assert.match(reports, /Custom Date Range/);
  assert.match(reports, /recordedConsumptionCostPaise === null \? "Unknown"/);
  assert.match(reports, /quantityTotalsByUnit/);
  assert.match(reports, /\["ml", "g", "pcs"\]/);
  assert.match(reports, /No service consumption matches this report/);
  assert.match(reports, /inventory-service-report-row/);
  assert.match(reports, /breakdown\.products\.map/);
  assert.match(reports, /Unallocated historical consumption|Unallocated movements/);
  assert.match(reports, /Service category \/ path/);
  assert.doesNotMatch(reports, /const PENDING_REPORTS = \["Service-wise Consumption"/);
  assert.match(reports, /reportType === "retail-sales"/);
  assert.match(reports, /Allocated discounts/);
  assert.match(reports, /Gross profit/);
  assert.match(reports, /Financial allocation incomplete/);
  assert.match(reports, /No retail product sales matches this report|No retail product sales match this report/);
  assert.match(reports, /Known inventory cost/);
  assert.match(reports, /activeReport\.summary\.knownInventoryCostPaise/);
  assert.match(reports, /activeReport\.summary\.grossProfitPaise === null \? "Unavailable"/);
  assert.doesNotMatch(reports, /const PENDING_REPORTS = \["Retail Product Sales"\]/);
  assert.match(reports, /weightedAverageUnitCostPaise === null \? "Unknown"/);
  assert.match(reports, /suggestedReplenishmentBaseUnits === null \? "Not available"/);
  assert.match(reports, /row\.archived/);
  assert.match(reports, /downloadInventoryReportCsv\(vendorId, reportType, filters\)/);
  assert.match(api, /reports\/\$\{encodeURIComponent\(reportType\)\}\/csv\$\{inventoryQuery\(filters\)\}/);
  assert.match(css, /inventory-report-metrics/);
  assert.match(css, /inventory-service-product-breakdown/);
  assert.match(css, /@media \(max-width: 380px\)/);
});

test("service consumption rendering rejects stale report shapes and handles product breakdown contracts", () => {
  const stockReport = { reportType: "current-stock", rows: [{ productId: "stock-1" }] };
  const serviceReport = { reportType: "service-consumption", rows: [] };
  assert.equal(isInventoryReportCurrent(stockReport, "service-consumption"), false);
  assert.equal(isInventoryReportCurrent(serviceReport, "service-consumption"), true);

  const oneProduct = getServiceProductBreakdown({
    products: [{ productId: "product-1", productName: "Shampoo", baseUnit: "ml" }],
  });
  assert.equal(oneProduct.state, "available");
  assert.equal(oneProduct.products.length, 1);

  const multipleProducts = getServiceProductBreakdown({
    products: [
      { productId: "shared-product", productName: "Shampoo", baseUnit: "ml" },
      { productId: "product-2", productName: "Serum", baseUnit: "ml" },
    ],
  });
  assert.equal(multipleProducts.state, "available");
  assert.deepEqual(
    multipleProducts.products.map(getServiceProductRowKey),
    ["shared-product", "product-2"]
  );

  assert.deepEqual(getServiceProductBreakdown({ products: [] }), { state: "empty", products: [] });
  assert.deepEqual(getServiceProductBreakdown({}), { state: "missing", products: [] });

  const sharedProductServices = [
    { serviceKey: "vendor_menu_node:service-1", products: [{ productId: "shared-product" }] },
    { serviceKey: "vendor_menu_node:service-2", products: [{ productId: "shared-product" }] },
  ];
  assert.deepEqual(
    sharedProductServices.map((row, index) => getInventoryReportRowKey("service-consumption", row, index)),
    ["vendor_menu_node:service-1", "vendor_menu_node:service-2"]
  );

  const unallocated = { serviceKey: "__unallocated__", attributionAvailable: false };
  assert.equal(getInventoryReportRowKey("service-consumption", unallocated, 0), "__unallocated__");
  assert.notEqual(
    getInventoryReportRowKey("service-consumption", { serviceName: "Historical service" }, 0),
    getInventoryReportRowKey("service-consumption", { serviceName: "Historical service" }, 1)
  );
  assert.equal(getInventoryReportRowKey("product-consumption", { productId: "product-1" }, 0), "product-1");
  assert.equal(getInventoryReportRowKey("current-stock", { productId: "stock-1" }, 0), "stock-1");
  assert.equal(getInventoryReportRowKey("low-stock", { productId: "low-1" }, 0), "low-1");
  assert.equal(getInventoryReportRowKey("retail-sales", { productId: "retail-1" }, 0), "retail-1");
  assert.match(reports, /isInventoryReportCurrent\(report, reportType\)/);
  assert.match(reports, /Product breakdown is missing from the report response/);
});
