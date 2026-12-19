const assert = require("node:assert/strict");
const { after, afterEach, before, test } = require("node:test");
const express = require("express");
const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");
const request = require("supertest");

const originalJwtSecret = process.env.JWT_SECRET;
process.env.JWT_SECRET = "inventory-api-integration-secret";

const Customer = require("../../models/Customer");
const BillingPayment = require("../../models/BillingPayment");
const BillingSession = require("../../models/BillingSession");
const DummyVendor = require("../../models/DummyVendor");
const InventoryProduct = require("../../models/InventoryProduct");
const InventoryServiceMapping = require("../../models/InventoryServiceMapping");
const InventorySettings = require("../../models/InventorySettings");
const InventoryStockBalance = require("../../models/InventoryStockBalance");
const InventoryStockLedger = require("../../models/InventoryStockLedger");
const Session = require("../../models/Session");
const Transaction = require("../../models/Transaction");
const VendorMenuNode = require("../../models/VendorMenuNode");
const VendorResource = require("../../models/VendorResource");
const inventoryRoutes = require("../../routes/vendorInventoryRoutes");
const billingRoutes = require("../../routes/billingRoutes");
const vendorCustomerRoutes = require("../../routes/vendorCustomerRoutes");
const vendorMenuRoutes = require("../../routes/vendorMenuRoutes");
const { postInventoryMovement } = require("../../services/inventoryStockService");
const { PrepaidMongoIntegrationHarness } = require("./mongoReplSetHarness");

const harness = new PrepaidMongoIntegrationHarness();
const indexedModels = [
  Customer,
  BillingPayment,
  BillingSession,
  DummyVendor,
  Session,
  Transaction,
  InventoryProduct,
  InventoryStockBalance,
  InventoryStockLedger,
  InventoryServiceMapping,
  InventorySettings,
  VendorMenuNode,
  VendorResource,
];
let suffix = 0;

function app() {
  const instance = express();
  instance.use(express.json());
  instance.use("/api/vendor/inventory", inventoryRoutes);
  instance.use("/api/vendor/dashboard", vendorCustomerRoutes);
  instance.use("/api/vendor-menu", vendorMenuRoutes);
  instance.use("/api/billing", billingRoutes);
  return instance;
}

function auth(token) {
  return { Authorization: `Bearer ${token}` };
}

async function vendorSession() {
  suffix += 1;
  const phone = `79999${String(suffix).padStart(5, "0")}`;
  const owner = await Customer.create({
    countryCode: "91",
    phone,
    fullNumber: `91${phone}`,
    displayName: `Inventory Owner ${suffix}`,
  });
  const vendor = await DummyVendor.create({
    customerId: owner._id,
    phone: owner.fullNumber,
    businessName: `Inventory Vendor ${suffix}`,
    contactName: owner.displayName,
    categoryId: new mongoose.Types.ObjectId(),
    subdomain: `inventory-api-${suffix}`,
    status: "Active",
  });
  const session = await Session.create({
    userId: owner._id,
    vendorId: String(vendor._id),
    sessionType: "STANDARD",
    authMethod: "PASSCODE",
    expiryTime: new Date(Date.now() + 60 * 60 * 1000),
    isActive: true,
  });
  const token = jwt.sign(
    { customerId: String(owner._id), vendorId: String(vendor._id), sessionId: String(session._id) },
    process.env.JWT_SECRET,
    { expiresIn: "1h" }
  );
  return { owner, vendor, token };
}

async function createProduct(http, identity, overrides = {}) {
  const response = await request(http)
    .post(`/api/vendor/inventory/${identity.vendor._id}/products`)
    .set(auth(identity.token))
    .send({
      name: `Shampoo ${suffix}`,
      category: "Hair Care",
      baseUnit: "ml",
      packageSizeBaseUnits: 500,
      packageLabel: "bottle",
      lowStockThresholdBaseUnits: 100,
      retailEnabled: false,
      retailPricePaise: null,
      gstRateBps: 1800,
      hsn: "330510",
      ...overrides,
    });
  assert.equal(response.status, 201, JSON.stringify(response.body));
  return response.body.data;
}

async function createService(identity, overrides = {}) {
  await DummyVendor.updateOne({ _id: identity.vendor._id }, { $set: { pricingSource: "self_managed" } });
  return VendorMenuNode.create({
    vendorId: identity.vendor._id,
    parentNodeId: null,
    name: `Hair Wash ${suffix}`,
    level: 1,
    isLeaf: true,
    price: 500,
    pricingStatus: "Active",
    customType: "service_item",
    sourceType: "manual_upload",
    uploadBatchId: `inventory-mapping-${suffix}`,
    datasetStatus: "active",
    pathNames: ["Hair", `Hair Wash ${suffix}`],
    ...overrides,
  });
}

before(async () => {
  await harness.start();
  await harness.createSchemaIndexes(indexedModels);
});

afterEach(async () => {
  await harness.clearData();
});

after(async () => {
  await harness.stop();
  if (originalJwtSecret === undefined) delete process.env.JWT_SECRET;
  else process.env.JWT_SECRET = originalJwtSecret;
});

test("settings default to disabled and lifecycle actions are authenticated and idempotent", async () => {
  const http = app();
  const first = await vendorSession();
  const second = await vendorSession();
  const path = `/api/vendor/inventory/${first.vendor._id}/settings`;

  assert.equal((await request(http).get(path)).status, 401);
  assert.equal((await request(http).get(path).set(auth(second.token))).status, 403);

  const initial = await request(http).get(path).set(auth(first.token));
  assert.equal(initial.status, 200);
  assert.equal(initial.body.data.status, "DISABLED");

  const activated = await request(http).post(`${path}/activate`).set(auth(first.token));
  assert.equal(activated.status, 200);
  assert.equal(activated.body.data.status, "ACTIVE");
  const repeatedActivation = await request(http).post(`${path}/activate`).set(auth(first.token));
  assert.equal(repeatedActivation.status, 200);
  assert.equal(await InventorySettings.countDocuments({ vendorId: first.vendor._id }), 1);

  const paused = await request(http).post(`${path}/pause`).set(auth(first.token));
  assert.equal(paused.status, 200);
  assert.equal(paused.body.data.status, "PAUSED");
  assert.equal((await request(http).post(`${path}/pause`).set(auth(first.token))).status, 200);

  const resumed = await request(http).post(`${path}/resume`).set(auth(first.token));
  assert.equal(resumed.status, 200);
  assert.equal(resumed.body.data.status, "ACTIVE");
  assert.equal((await request(http).post(`${path}/resume`).set(auth(first.token))).status, 200);
});

test("product CRUD enforces normalized uniqueness, ownership, retail rules and archive safety", async () => {
  const http = app();
  const first = await vendorSession();
  const second = await vendorSession();
  const base = `/api/vendor/inventory/${first.vendor._id}`;

  const invalidRetail = await request(http)
    .post(`${base}/products`)
    .set(auth(first.token))
    .send({
      name: "Retail Serum",
      baseUnit: "ml",
      packageSizeBaseUnits: 100,
      retailEnabled: true,
    });
  assert.equal(invalidRetail.status, 400);
  assert.equal(invalidRetail.body.code, "retail_price_required");

  const product = await createProduct(http, first, { name: " Hair   Serum " });
  const duplicate = await request(http)
    .post(`${base}/products`)
    .set(auth(first.token))
    .send({
      name: "hair serum",
      baseUnit: "ml",
      packageSizeBaseUnits: 250,
      retailEnabled: false,
    });
  assert.equal(duplicate.status, 409);

  const crossVendor = await request(http)
    .get(`${base}/products/${product.id}`)
    .set(auth(second.token));
  assert.equal(crossVendor.status, 403);

  const updated = await request(http)
    .patch(`${base}/products/${product.id}`)
    .set(auth(first.token))
    .send({ packageSizeBaseUnits: 250, retailEnabled: true, retailPricePaise: 45_000 });
  assert.equal(updated.status, 200);
  assert.equal(updated.body.data.packageSizeBaseUnits, 250);
  assert.equal(updated.body.data.retailEnabled, true);

  const archived = await request(http)
    .post(`${base}/products/${product.id}/archive`)
    .set(auth(first.token));
  assert.equal(archived.status, 200);
  assert.equal(archived.body.data.status, "ARCHIVED");
  const blockedReceipt = await request(http)
    .post(`${base}/products/${product.id}/stock-receipts`)
    .set(auth(first.token))
    .set("Idempotency-Key", "archived-receipt")
    .send({ packageQuantity: 1, purchaseCostPerPackagePaise: 10_000 });
  assert.equal(blockedReceipt.status, 404);

  const restored = await request(http)
    .post(`${base}/products/${product.id}/restore`)
    .set(auth(first.token));
  assert.equal(restored.status, 200);
  assert.equal(restored.body.data.status, "ACTIVE");

  const list = await request(http)
    .get(`${base}/products?search=serum&category=hair%20care&page=1&limit=10`)
    .set(auth(first.token));
  assert.equal(list.status, 200);
  assert.equal(list.body.pagination.total, 1);
  assert.equal(list.body.data[0].stock.initialized, false);
});

test("inventory stock reports preserve WAC, unknown costs, archived rows, filters and vendor isolation", async () => {
  const http = app();
  const identity = await vendorSession();
  const outsider = await vendorSession();
  const known = await createProduct(http, identity, {
    name: "Report Known Product",
    category: "Report Category",
    baseUnit: "pcs",
    packageSizeBaseUnits: 5,
    packageLabel: "box",
    lowStockThresholdBaseUnits: 10,
  });
  const unknown = await createProduct(http, identity, {
    name: "Report Unknown Product",
    category: "Report Category",
    baseUnit: "pcs",
    packageSizeBaseUnits: 1,
    packageLabel: "piece",
    lowStockThresholdBaseUnits: 0,
  });
  const negative = await createProduct(http, identity, {
    name: "Report Negative Product",
    category: "Report Category",
    baseUnit: "pcs",
    packageSizeBaseUnits: 1,
    packageLabel: "piece",
    lowStockThresholdBaseUnits: 3,
  });
  const base = `/api/vendor/inventory/${identity.vendor._id}`;
  await request(http)
    .post(`${base}/products/${known.id}/opening-stock`)
    .set(auth(identity.token))
    .set("Idempotency-Key", "report-known-opening")
    .send({ quantityBaseUnits: 5, purchaseCostPerPackagePaise: 1000 });
  await request(http)
    .post(`${base}/products/${unknown.id}/opening-stock`)
    .set(auth(identity.token))
    .set("Idempotency-Key", "report-unknown-opening")
    .send({ quantityBaseUnits: 2 });
  await request(http)
    .post(`${base}/products/${negative.id}/usage`)
    .set(auth(identity.token))
    .set("Idempotency-Key", "report-negative-usage")
    .send({ quantityBaseUnits: 2, reason: "Report test" });
  await request(http).post(`${base}/products/${unknown.id}/archive`).set(auth(identity.token));

  const current = await request(http)
    .get(`${base}/reports/current-stock?status=ALL&category=Report%20Category`)
    .set(auth(identity.token));
  assert.equal(current.status, 200, JSON.stringify(current.body));
  assert.equal(current.body.data.rows.length, 3);
  const knownRow = current.body.data.rows.find((row) => row.productId === known.id);
  const unknownRow = current.body.data.rows.find((row) => row.productId === unknown.id);
  const negativeRow = current.body.data.rows.find((row) => row.productId === negative.id);
  assert.equal(knownRow.weightedAverageUnitCostPaise, 200);
  assert.equal(knownRow.totalInventoryValuePaise, 1000);
  assert.equal(knownRow.packageEquivalent, 1);
  assert.equal(unknownRow.archived, true);
  assert.equal(unknownRow.weightedAverageUnitCostPaise, null);
  assert.equal(unknownRow.totalInventoryValuePaise, null);
  assert.equal(negativeRow.quantityBaseUnits, -2);
  assert.equal(negativeRow.stockStatus, "NEGATIVE");

  const low = await request(http)
    .get(`${base}/reports/low-stock?status=ALL&category=Report%20Category`)
    .set(auth(identity.token));
  assert.equal(low.status, 200, JSON.stringify(low.body));
  assert.deepEqual(low.body.data.rows.map((row) => row.stockStatus).sort(), ["LOW_STOCK", "NEGATIVE"]);
  assert.equal(low.body.data.rows.find((row) => row.productId === negative.id).suggestedReplenishmentBaseUnits, 5);

  const csv = await request(http)
    .get(`${base}/reports/current-stock/csv?status=ALL&category=Report%20Category`)
    .set(auth(identity.token));
  assert.equal(csv.status, 200);
  assert.match(csv.headers["content-type"], /text\/csv/);
  assert.match(csv.text, /Report Known Product/);
  assert.match(csv.text, /Report Unknown Product/);
  assert.match(csv.text, /Report Negative Product/);
  assert.equal((await request(http).get(`${base}/reports/current-stock`).set(auth(outsider.token))).status, 403);
});

test("product consumption report aggregates applied service ledger costs, bills and CSV filters", async () => {
  const http = app();
  const identity = await vendorSession();
  const outsider = await vendorSession();
  const known = await createProduct(http, identity, {
    name: "Consumption Known Product",
    category: "Consumption Category",
    baseUnit: "ml",
    packageSizeBaseUnits: 10,
    packageLabel: "bottle",
  });
  const unknown = await createProduct(http, identity, {
    name: "Consumption Unknown Product",
    category: "Consumption Category",
    baseUnit: "pcs",
    packageSizeBaseUnits: 1,
    packageLabel: "piece",
  });
  const base = `/api/vendor/inventory/${identity.vendor._id}`;
  const opening = await request(http)
    .post(`${base}/products/${known.id}/opening-stock`)
    .set(auth(identity.token))
    .set("Idempotency-Key", "consumption-known-opening")
    .send({ quantityBaseUnits: 100, purchaseCostPerPackagePaise: 1000 });
  assert.equal(opening.status, 201, JSON.stringify(opening.body));

  const billId = new mongoose.Types.ObjectId();
  const movement = {
    vendorId: identity.vendor._id,
    productId: known.id,
    movementType: "SERVICE_CONSUMPTION",
    quantityBaseUnits: 10,
    idempotencyKey: "consumption-known-service-a",
    source: { type: "BILL", billingSessionId: billId },
    actor: { type: "SYSTEM", id: "billing-completion" },
  };
  await postInventoryMovement(movement);
  await postInventoryMovement({ ...movement, quantityBaseUnits: 5, idempotencyKey: "consumption-known-service-b" });
  const replay = await postInventoryMovement(movement);
  assert.equal(replay.idempotentReplay, true);
  await postInventoryMovement({
    ...movement,
    productId: unknown.id,
    quantityBaseUnits: 3,
    idempotencyKey: "consumption-unknown-service",
  });
  await postInventoryMovement({
    ...movement,
    movementType: "RETAIL_SALE",
    quantityBaseUnits: 2,
    idempotencyKey: "consumption-excluded-retail",
  });
  await postInventoryMovement({
    ...movement,
    movementType: "MANUAL_USAGE",
    quantityBaseUnits: 2,
    idempotencyKey: "consumption-excluded-manual",
  });
  await request(http).post(`${base}/products/${unknown.id}/archive`).set(auth(identity.token));

  const response = await request(http)
    .get(`${base}/reports/product-consumption?period=today&category=Consumption%20Category`)
    .set(auth(identity.token));
  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.equal(response.body.data.rows.length, 2);
  const knownRow = response.body.data.rows.find((row) => row.productId === known.id);
  const unknownRow = response.body.data.rows.find((row) => row.productId === unknown.id);
  assert.equal(knownRow.quantityBaseUnits, 15);
  assert.equal(knownRow.distinctBillCount, 1);
  assert.equal(knownRow.recordedConsumptionCostPaise, 1500);
  assert.equal(unknownRow.quantityBaseUnits, 3);
  assert.equal(unknownRow.recordedConsumptionCostPaise, null);
  assert.equal(unknownRow.costState, "UNKNOWN");
  assert.equal(unknownRow.archived, true);
  assert.deepEqual(response.body.data.summary.quantityTotalsByUnit, { ml: 15, g: 0, pcs: 3 });
  assert.equal(response.body.data.summary.distinctBillCount, 1);
  assert.equal(response.body.data.summary.recordedConsumptionCostPaise, null);

  const unallocated = await request(http)
    .get(`${base}/reports/service-consumption?period=today`)
    .set(auth(identity.token));
  assert.equal(unallocated.status, 200, JSON.stringify(unallocated.body));
  assert.equal(unallocated.body.data.rows.length, 1);
  assert.equal(unallocated.body.data.rows[0].attributionAvailable, false);
  assert.equal(unallocated.body.data.rows[0].serviceUnitsPerformed, null);
  assert.equal(unallocated.body.data.summary.unallocatedMovementCount, 3);
  assert.deepEqual(unallocated.body.data.summary.quantityTotalsByUnit, { ml: 15, g: 0, pcs: 3 });

  const productFiltered = await request(http)
    .get(`${base}/reports/product-consumption?period=today&productId=${known.id}`)
    .set(auth(identity.token));
  assert.equal(productFiltered.status, 200);
  assert.deepEqual(productFiltered.body.data.rows.map((row) => row.productId), [known.id]);

  const csv = await request(http)
    .get(`${base}/reports/product-consumption/csv?period=today&category=Consumption%20Category`)
    .set(auth(identity.token));
  assert.equal(csv.status, 200);
  assert.match(csv.headers["content-type"], /text\/csv/);
  assert.match(csv.text, /Consumption Known Product/);
  assert.match(csv.text, /Consumption Unknown Product/);
  assert.match(csv.text, /Unknown/);

  const empty = await request(http)
    .get(`${base}/reports/product-consumption?period=custom&from=2020-01-01&to=2020-01-02`)
    .set(auth(identity.token));
  assert.equal(empty.status, 200);
  assert.equal(empty.body.data.rows.length, 0);
  assert.equal((await request(http).get(`${base}/reports/product-consumption?period=today`)).status, 401);
  assert.equal((await request(http).get(`${base}/reports/product-consumption?period=today`).set(auth(outsider.token))).status, 403);
  assert.equal((await request(http).get(`${base}/reports/service-consumption?period=today`).set(auth(outsider.token))).status, 403);
});

test("opening, receipts, adjustments and usage are atomic, idempotent and retain history details", async () => {
  const http = app();
  const identity = await vendorSession();
  const product = await createProduct(http, identity, { name: "Colour Tube" });
  const base = `/api/vendor/inventory/${identity.vendor._id}/products/${product.id}`;

  const openingRequest = () => request(http)
    .post(`${base}/opening-stock`)
    .set(auth(identity.token))
    .set("Idempotency-Key", "opening-colour")
    .send({ quantityBaseUnits: 500 });
  const opening = await openingRequest();
  assert.equal(opening.status, 201);
  assert.equal(opening.body.data.product.stock.costState, "UNKNOWN");
  const replay = await openingRequest();
  assert.equal(replay.status, 201);
  assert.equal(replay.body.idempotentReplay, true);
  assert.equal(await InventoryStockLedger.countDocuments(), 1);

  const secondOpening = await request(http)
    .post(`${base}/opening-stock`)
    .set(auth(identity.token))
    .set("Idempotency-Key", "second-opening")
    .send({ quantityBaseUnits: 100 });
  assert.equal(secondOpening.status, 409);

  const receipt = await request(http)
    .post(`${base}/stock-receipts`)
    .set(auth(identity.token))
    .set("Idempotency-Key", "receipt-colour")
    .send({
      packageQuantity: 2,
      purchaseCostPerPackagePaise: 50_000,
      supplierName: "Salon Supplier",
      invoiceReference: "INV-100",
      notes: "Two packages",
    });
  assert.equal(receipt.status, 201);
  assert.equal(receipt.body.data.product.stock.quantityBaseUnits, 1500);
  assert.equal(receipt.body.data.product.stock.costState, "UNKNOWN");

  const adjustment = await request(http)
    .post(`${base}/adjustments`)
    .set(auth(identity.token))
    .set("Idempotency-Key", "adjust-colour")
    .send({ direction: "OUT", quantityBaseUnits: 200, reason: "Damaged stock" });
  assert.equal(adjustment.status, 201);

  const usage = await request(http)
    .post(`${base}/usage`)
    .set(auth(identity.token))
    .set("Idempotency-Key", "usage-colour")
    .send({ quantityBaseUnits: 1400, reason: "Training usage" });
  assert.equal(usage.status, 201);
  assert.equal(usage.body.data.product.stock.quantityBaseUnits, -100);

  const history = await request(http)
    .get(`/api/vendor/inventory/${identity.vendor._id}/history?page=1&limit=2`)
    .set(auth(identity.token));
  assert.equal(history.status, 200);
  assert.equal(history.body.pagination.total, 4);
  assert.equal(history.body.data.length, 2);

  const receipts = await request(http)
    .get(`${base}/history?movementType=STOCK_RECEIPT`)
    .set(auth(identity.token));
  assert.equal(receipts.status, 200);
  assert.equal(receipts.body.data[0].source.supplierName, "Salon Supplier");
  assert.equal(receipts.body.data[0].source.invoiceReference, "INV-100");

  const prospectivePackageChange = await request(http)
    .patch(base)
    .set(auth(identity.token))
    .send({ packageSizeBaseUnits: 250 });
  assert.equal(prospectivePackageChange.status, 200);
  assert.equal(prospectivePackageChange.body.data.packageSizeBaseUnits, 250);
  assert.equal(prospectivePackageChange.body.data.stock.quantityBaseUnits, -100);

  const rejectedBaseUnit = await request(http)
    .patch(base)
    .set(auth(identity.token))
    .send({ baseUnit: "g" });
  assert.equal(rejectedBaseUnit.status, 409);
  assert.equal(rejectedBaseUnit.body.code, "inventory_base_unit_locked");

  await request(http).post(`${base}/archive`).set(auth(identity.token));
  const archivedDetail = await request(http).get(base).set(auth(identity.token));
  assert.equal(archivedDetail.body.data.status, "ARCHIVED");
  assert.equal(archivedDetail.body.data.stock.quantityBaseUnits, -100);
  assert.equal((await request(http).get(`${base}/history`).set(auth(identity.token))).body.pagination.total, 4);
  await request(http).post(`${base}/restore`).set(auth(identity.token));
});

test("physical stock checks reject stale previews and audit directional and zero discrepancies", async () => {
  const http = app();
  const identity = await vendorSession();
  const product = await createProduct(http, identity, { name: "Developer Bottle", packageSizeBaseUnits: 100 });
  const base = `/api/vendor/inventory/${identity.vendor._id}/products/${product.id}`;

  await request(http)
    .post(`${base}/opening-stock`)
    .set(auth(identity.token))
    .set("Idempotency-Key", "check-opening")
    .send({ quantityBaseUnits: 20, purchaseCostPerPackagePaise: 10_000 });

  const preview = await request(http)
    .post(`${base}/stock-checks/preview`)
    .set(auth(identity.token))
    .send({ physicalCountBaseUnits: 15 });
  assert.equal(preview.status, 200);
  assert.equal(preview.body.data.differenceBaseUnits, -5);

  await request(http)
    .post(`${base}/usage`)
    .set(auth(identity.token))
    .set("Idempotency-Key", "between-preview-and-confirm")
    .send({ quantityBaseUnits: 1, reason: "Sample" });

  const stale = await request(http)
    .post(`${base}/stock-checks/confirm`)
    .set(auth(identity.token))
    .set("Idempotency-Key", "stale-check")
    .send({
      physicalCountBaseUnits: 15,
      expectedBalanceVersion: preview.body.data.expectedBalanceVersion,
      reason: "Physical count",
    });
  assert.equal(stale.status, 409);
  assert.equal(stale.body.code, "stale_stock_check");

  const fresh = await request(http)
    .post(`${base}/stock-checks/preview`)
    .set(auth(identity.token))
    .send({ physicalCountBaseUnits: 15 });
  const confirmed = await request(http)
    .post(`${base}/stock-checks/confirm`)
    .set(auth(identity.token))
    .set("Idempotency-Key", "directional-check")
    .send({
      physicalCountBaseUnits: 15,
      expectedBalanceVersion: fresh.body.data.expectedBalanceVersion,
      reason: "Physical count",
    });
  assert.equal(confirmed.status, 201);
  assert.equal(confirmed.body.data.movement.movementType, "STOCK_CHECK_OUT");

  const zeroPreview = await request(http)
    .post(`${base}/stock-checks/preview`)
    .set(auth(identity.token))
    .send({ physicalCountBaseUnits: 15 });
  const zero = await request(http)
    .post(`${base}/stock-checks/confirm`)
    .set(auth(identity.token))
    .set("Idempotency-Key", "zero-check")
    .send({
      physicalCountBaseUnits: 15,
      expectedBalanceVersion: zeroPreview.body.data.expectedBalanceVersion,
      reason: "Verified count",
    });
  assert.equal(zero.status, 201);
  assert.equal(zero.body.data.movement.movementType, "STOCK_CHECK");
  assert.equal(zero.body.data.movement.quantityDeltaBaseUnits, 0);
});

test("listing filters and concurrent API usage preserve stock without lost updates", async () => {
  const http = app();
  const identity = await vendorSession();
  const first = await createProduct(http, identity, { name: "Low Product", lowStockThresholdBaseUnits: 5 });
  await createProduct(http, identity, { name: "Normal Product", lowStockThresholdBaseUnits: 0 });
  const base = `/api/vendor/inventory/${identity.vendor._id}`;

  const low = await request(http).get(`${base}/products?lowStock=true&limit=1`).set(auth(identity.token));
  assert.equal(low.status, 200);
  assert.equal(low.body.pagination.total, 2);
  assert.equal(low.body.data[0].name, "Low Product");

  const productPath = `${base}/products/${first.id}`;
  await request(http)
    .post(`${productPath}/opening-stock`)
    .set(auth(identity.token))
    .set("Idempotency-Key", "concurrent-api-opening")
    .send({ quantityBaseUnits: 3 });

  const responses = await Promise.all(Array.from({ length: 4 }, (_, index) =>
    request(http)
      .post(`${productPath}/usage`)
      .set(auth(identity.token))
      .set("Idempotency-Key", `concurrent-api-${index}`)
      .send({ quantityBaseUnits: 1, reason: "Concurrent usage" })
  ));
  assert.ok(responses.every((response) => response.status === 201));
  const detail = await request(http).get(productPath).set(auth(identity.token));
  assert.equal(detail.body.data.stock.quantityBaseUnits, -1);

  const negative = await request(http).get(`${base}/products?negativeStock=true`).set(auth(identity.token));
  assert.equal(negative.status, 200);
  assert.equal(negative.body.pagination.total, 1);
  assert.equal(negative.body.data[0].id, first.id);

  const summary = await request(http).get(`${base}/summary`).set(auth(identity.token));
  assert.equal(summary.status, 200);
  assert.equal(summary.body.data.activeProducts, 2);
  assert.equal(summary.body.data.initializedProducts, 1);
  assert.equal(summary.body.data.negativeStockProducts, 1);
  assert.equal(summary.body.data.valuationComplete, true);
});

test("invalid limits, reasons, idempotency keys and dates fail without stock writes", async () => {
  const http = app();
  const identity = await vendorSession();
  const product = await createProduct(http, identity, { name: "Validation Product" });
  const base = `/api/vendor/inventory/${identity.vendor._id}/products/${product.id}`;

  const noKey = await request(http)
    .post(`${base}/usage`)
    .set(auth(identity.token))
    .send({ quantityBaseUnits: 1, reason: "Use" });
  assert.equal(noKey.status, 400);

  const noReason = await request(http)
    .post(`${base}/adjustments`)
    .set(auth(identity.token))
    .set("Idempotency-Key", "missing-reason")
    .send({ direction: "OUT", quantityBaseUnits: 1 });
  assert.equal(noReason.status, 400);

  const tooLarge = await request(http)
    .post(`${base}/stock-receipts`)
    .set(auth(identity.token))
    .set("Idempotency-Key", "too-large")
    .send({ packageQuantity: 10_000_001, purchaseCostPerPackagePaise: 1 });
  assert.equal(tooLarge.status, 400);

  const retailTooLarge = await request(http)
    .patch(base)
    .set(auth(identity.token))
    .send({ retailEnabled: true, retailPricePaise: 100_000_001 });
  assert.equal(retailTooLarge.status, 400);

  const oldDate = await request(http)
    .post(`${base}/usage`)
    .set(auth(identity.token))
    .set("Idempotency-Key", "old-date")
    .send({
      quantityBaseUnits: 1,
      reason: "Old usage",
      actualUsageDate: new Date(Date.now() - 31 * 24 * 60 * 60 * 1000),
    });
  assert.equal(oldDate.status, 400);
  assert.equal(await InventoryStockLedger.countDocuments(), 0);
  assert.equal(await InventoryStockBalance.countDocuments(), 0);
});

test("summary values known stock without treating unknown-cost stock as zero", async () => {
  const http = app();
  const identity = await vendorSession();
  const known = await createProduct(http, identity, {
    name: "Known Cost Product",
    packageSizeBaseUnits: 10,
  });
  const unknown = await createProduct(http, identity, {
    name: "Unknown Cost Product",
    packageSizeBaseUnits: 10,
  });
  const base = `/api/vendor/inventory/${identity.vendor._id}/products`;

  await request(http)
    .post(`${base}/${known.id}/opening-stock`)
    .set(auth(identity.token))
    .set("Idempotency-Key", "known-summary-opening")
    .send({ quantityBaseUnits: 10, purchaseCostPerPackagePaise: 1000 });
  await request(http)
    .post(`${base}/${unknown.id}/opening-stock`)
    .set(auth(identity.token))
    .set("Idempotency-Key", "unknown-summary-opening")
    .send({ quantityBaseUnits: 5 });

  const response = await request(http)
    .get(`/api/vendor/inventory/${identity.vendor._id}/summary`)
    .set(auth(identity.token));
  assert.equal(response.status, 200);
  assert.equal(response.body.data.knownStockValuationPaise, 1000);
  assert.equal(response.body.data.unknownCostProducts, 1);
  assert.equal(response.body.data.valuationComplete, false);
});

test("mapping APIs support multiple products, shared products, whole units and soft removal", async () => {
  const http = app();
  const identity = await vendorSession();
  const second = await vendorSession();
  const serviceOne = await createService(identity, { name: "Hair Spa", pathNames: ["Hair", "Hair Spa"] });
  const serviceTwo = await createService(identity, { name: "Hair Wash", pathNames: ["Hair", "Hair Wash"] });
  const foreignService = await createService(second, { name: "Foreign Service", pathNames: ["Other", "Foreign Service"] });
  const liquid = await createProduct(http, identity, { name: "Mapping Shampoo", baseUnit: "ml" });
  const cream = await createProduct(http, identity, { name: "Mapping Cream", baseUnit: "g" });
  const piece = await createProduct(http, identity, { name: "Mapping Cap", baseUnit: "pcs" });
  const foreignProduct = await createProduct(http, second, { name: "Foreign Product" });
  const base = `/api/vendor/inventory/${identity.vendor._id}`;

  const eligible = await request(http).get(`${base}/services`).set(auth(identity.token));
  assert.equal(eligible.status, 200);
  assert.ok(eligible.body.data.some((service) => service.id === String(serviceOne._id)));
  assert.ok(!eligible.body.data.some((service) => service.id === String(foreignService._id)));

  const create = (serviceId, productId, quantity) => request(http)
    .post(`${base}/mappings`)
    .set(auth(identity.token))
    .send({
      serviceSource: "vendor_menu_node",
      serviceId,
      productId,
      defaultConsumptionBaseUnits: quantity,
    });

  const first = await create(serviceOne._id, liquid.id, 12);
  assert.equal(first.status, 201, JSON.stringify(first.body));
  assert.equal(first.body.data.defaultConsumptionBaseUnits, 12);
  const baseUnitChange = await request(http)
    .patch(`${base}/products/${liquid.id}`)
    .set(auth(identity.token))
    .send({ baseUnit: "pcs" });
  assert.equal(baseUnitChange.status, 409);
  assert.equal(baseUnitChange.body.code, "inventory_base_unit_locked");
  const duplicate = await create(serviceOne._id, liquid.id, 12);
  assert.equal(duplicate.status, 409);

  assert.equal((await create(serviceOne._id, cream.id, 4)).status, 201);
  assert.equal((await create(serviceTwo._id, liquid.id, 8)).status, 201);
  for (const productId of [liquid.id, cream.id, piece.id]) {
    const decimal = await create(serviceOne._id, productId, 1.5);
    assert.equal(decimal.status, 400);
    assert.equal(decimal.body.code, "mapping_consumption_whole_number_required");
  }
  assert.equal((await create(serviceOne._id, piece.id, 2)).status, 201);

  assert.notEqual((await create(foreignService._id, liquid.id, 1)).status, 201);
  assert.notEqual((await create(serviceOne._id, foreignProduct.id, 1)).status, 201);
  assert.equal((await request(http).get(`${base}/mappings`).set(auth(second.token))).status, 403);

  const updated = await request(http)
    .patch(`${base}/mappings/${first.body.data.id}`)
    .set(auth(identity.token))
    .send({ defaultConsumptionBaseUnits: 15 });
  assert.equal(updated.status, 200);
  assert.equal(updated.body.data.defaultConsumptionBaseUnits, 15);

  const removed = await request(http)
    .delete(`${base}/mappings/${first.body.data.id}`)
    .set(auth(identity.token));
  assert.equal(removed.status, 200);
  assert.equal(removed.body.data.status, "INACTIVE");
  const restored = await create(serviceOne._id, liquid.id, 10);
  assert.equal(restored.status, 201);
  assert.equal(restored.body.data.id, first.body.data.id);
  assert.equal(await InventoryServiceMapping.countDocuments({ vendorId: identity.vendor._id }), 4);
});

test("billing consumption preview resolves defaults, overrides, units, stock and lifecycle server-side", async () => {
  const http = app();
  const identity = await vendorSession();
  const service = await createService(identity, { name: "Mapped Colour Service" });
  const liquid = await createProduct(http, identity, { name: "Mapped Liquid", baseUnit: "ml" });
  const pieces = await createProduct(http, identity, { name: "Mapped Pieces", baseUnit: "pcs" });
  const base = `/api/vendor/inventory/${identity.vendor._id}`;
  const liquidMapping = await request(http).post(`${base}/mappings`).set(auth(identity.token)).send({
    serviceSource: "vendor_menu_node",
    serviceId: service._id,
    productId: liquid.id,
    defaultConsumptionBaseUnits: 12,
  });
  const pieceMapping = await request(http).post(`${base}/mappings`).set(auth(identity.token)).send({
    serviceSource: "vendor_menu_node",
    serviceId: service._id,
    productId: pieces.id,
    defaultConsumptionBaseUnits: 2,
  });
  assert.equal(liquidMapping.status, 201);
  assert.equal(pieceMapping.status, 201);
  await request(http)
    .post(`${base}/products/${liquid.id}/opening-stock`)
    .set(auth(identity.token))
    .set("Idempotency-Key", "preview-liquid-opening")
    .send({ quantityBaseUnits: 20 });

  const preview = await request(http)
    .post(`${base}/consumption-preview`)
    .set(auth(identity.token))
    .send({
      cartItems: [{
        lineKey: "colour-line",
        itemId: service._id,
        itemSource: "vendor_menu_node",
        itemType: "SERVICE",
        name: service.name,
        qty: 2,
        inventoryConsumptionOverrides: [{
          mappingId: liquidMapping.body.data.id,
          totalConsumptionBaseUnits: 18,
        }],
      }],
    });
  assert.equal(preview.status, 200, JSON.stringify(preview.body));
  assert.equal(preview.body.data.lines[0].consumptions.length, 2);
  const liquidRow = preview.body.data.lines[0].consumptions.find((row) => row.productId === liquid.id);
  const piecesRow = preview.body.data.lines[0].consumptions.find((row) => row.productId === pieces.id);
  assert.equal(liquidRow.defaultTotalConsumptionBaseUnits, 24);
  assert.equal(liquidRow.finalConsumptionBaseUnits, 18);
  assert.equal(liquidRow.availableStockBaseUnits, 20);
  assert.equal(piecesRow.finalConsumptionBaseUnits, 4);

  const skippedLiquid = await request(http)
    .post(`${base}/consumption-preview`)
    .set(auth(identity.token))
    .send({
      cartItems: [{
        itemId: service._id,
        itemSource: "vendor_menu_node",
        qty: 1,
        inventoryConsumptionOverrides: [{
          mappingId: liquidMapping.body.data.id,
          totalConsumptionBaseUnits: 0,
        }],
      }],
    });
  assert.equal(skippedLiquid.status, 200, JSON.stringify(skippedLiquid.body));
  const skippedRow = skippedLiquid.body.data.lines[0].consumptions
    .find((row) => row.productId === liquid.id);
  assert.equal(skippedRow.overrideTotalConsumptionBaseUnits, 0);
  assert.equal(skippedRow.finalConsumptionBaseUnits, 0);
  assert.ok(!skippedLiquid.body.data.aggregatedProducts.some((row) => row.productId === liquid.id));

  for (const mappingId of [liquidMapping.body.data.id, pieceMapping.body.data.id]) {
    const invalidOverride = await request(http)
      .post(`${base}/consumption-preview`)
      .set(auth(identity.token))
      .send({
        cartItems: [{
          itemId: service._id,
          itemSource: "vendor_menu_node",
          qty: 1,
          inventoryConsumptionOverrides: [{
            mappingId,
            totalConsumptionBaseUnits: 1.5,
          }],
        }],
      });
    assert.equal(invalidOverride.status, 400);
    assert.equal(invalidOverride.body.code, "inventory_consumption_whole_number_required");
  }

  await request(http).post(`${base}/products/${liquid.id}/archive`).set(auth(identity.token));
  const archivedOverride = await request(http)
    .post(`${base}/consumption-preview`)
    .set(auth(identity.token))
    .send({
      cartItems: [{
        itemId: service._id,
        itemSource: "vendor_menu_node",
        qty: 1,
        inventoryConsumptionOverrides: [{
          mappingId: liquidMapping.body.data.id,
          totalConsumptionBaseUnits: 1,
        }],
      }],
    });
  assert.equal(archivedOverride.status, 409);
  assert.equal(archivedOverride.body.code, "inventory_override_mapping_ineligible");
});

test("completed bills deduct mapped service stock once and retain immutable consumption snapshots", async () => {
  const http = app();
  const identity = await vendorSession();
  const service = await createService(identity, { name: "Billing Mapped Service", price: 500 });
  const sharedProductService = await createService(identity, { name: "Shared Product Service", price: 100 });
  const product = await createProduct(http, identity, { name: "Billing Consumption Product", baseUnit: "ml" });
  const inventoryBase = `/api/vendor/inventory/${identity.vendor._id}`;
  const mapping = await request(http).post(`${inventoryBase}/mappings`).set(auth(identity.token)).send({
    serviceSource: "vendor_menu_node",
    serviceId: service._id,
    productId: product.id,
    defaultConsumptionBaseUnits: 12,
  });
  assert.equal(mapping.status, 201);
  const sharedMapping = await request(http).post(`${inventoryBase}/mappings`).set(auth(identity.token)).send({
    serviceSource: "vendor_menu_node",
    serviceId: sharedProductService._id,
    productId: product.id,
    defaultConsumptionBaseUnits: 5,
  });
  assert.equal(sharedMapping.status, 201);
  await request(http)
    .post(`${inventoryBase}/products/${product.id}/opening-stock`)
    .set(auth(identity.token))
    .set("Idempotency-Key", "billing-consumption-opening")
    .send({ quantityBaseUnits: 100, purchaseCostPerPackagePaise: 50_000 });
  await request(http).post(`${inventoryBase}/settings/activate`).set(auth(identity.token));

  const created = await request(http)
    .post("/api/billing/create")
    .set(auth(identity.token))
    .send({ vendorId: identity.vendor._id });
  assert.equal(created.status, 200, JSON.stringify(created.body));
  const billingId = created.body.data._id;
  const updated = await request(http)
    .post("/api/billing/update")
    .set(auth(identity.token))
    .send({
      billingId,
      cartItems: [
        {
          itemId: service._id,
          itemSource: "vendor_menu_node",
          itemType: "SERVICE",
          name: service.name,
          price: 500,
          qty: 2,
          total: 1000,
          inventoryConsumptionOverrides: [{
            mappingId: mapping.body.data.id,
            totalConsumptionBaseUnits: 24,
          }],
        },
        {
          itemId: sharedProductService._id,
          itemSource: "vendor_menu_node",
          itemType: "SERVICE",
          name: sharedProductService.name,
          price: 100,
          qty: 1,
          total: 100,
        },
      ],
    });
  assert.equal(updated.status, 200, JSON.stringify(updated.body));

  const [first, duplicate] = await Promise.all([
    request(http).post("/api/billing/complete").set(auth(identity.token)).send({ billingId, paymentMode: "ONLINE" }),
    request(http).post("/api/billing/complete").set(auth(identity.token)).send({ billingId, paymentMode: "ONLINE" }),
  ]);
  assert.deepEqual([first.status, duplicate.status].sort(), [200, 400]);

  const balance = await InventoryStockBalance.findOne({ productId: product.id }).lean();
  assert.equal(balance.quantityBaseUnits, 71);
  const movements = await InventoryStockLedger.find({
    productId: product.id,
    movementType: "SERVICE_CONSUMPTION",
  }).lean();
  assert.equal(movements.length, 1);
  assert.equal(movements[0].quantityDeltaBaseUnits, -29);
  assert.equal(movements[0].idempotencyKey, `bill:${billingId}:service-consumption:${product.id}`);

  const completed = await BillingSession.findById(billingId).lean();
  assert.equal(completed.inventoryConsumptionSnapshot.settingsStatus, "ACTIVE");
  assert.equal(completed.inventoryConsumptionSnapshot.lines[0].consumptions[0].defaultTotalConsumptionBaseUnits, 24);
  assert.equal(completed.inventoryConsumptionSnapshot.lines[0].consumptions[0].overrideTotalConsumptionBaseUnits, 24);
  assert.equal(completed.inventoryConsumptionSnapshot.aggregatedProducts[0].finalConsumptionBaseUnits, 29);
  assert.equal(completed.inventoryConsumptionSnapshot.aggregatedProducts[0].deductionQuantityBaseUnits, 29);

  const serviceReport = await request(http)
    .get(`${inventoryBase}/reports/service-consumption?period=today&productId=${product.id}`)
    .set(auth(identity.token));
  assert.equal(serviceReport.status, 200, JSON.stringify(serviceReport.body));
  assert.equal(serviceReport.body.data.rows.length, 2);
  const mappedServiceRow = serviceReport.body.data.rows.find((row) => row.serviceId === String(service._id));
  const sharedServiceRow = serviceReport.body.data.rows.find((row) => row.serviceId === String(sharedProductService._id));
  assert.equal(mappedServiceRow.serviceUnitsPerformed, 2);
  assert.equal(mappedServiceRow.products[0].quantityBaseUnits, 24);
  assert.equal(sharedServiceRow.serviceUnitsPerformed, 1);
  assert.equal(sharedServiceRow.products[0].quantityBaseUnits, 5);
  assert.equal(serviceReport.body.data.summary.quantityTotalsByUnit.ml, 29);
  assert.equal(serviceReport.body.data.summary.unallocatedMovementCount, 0);
  const productReport = await request(http)
    .get(`${inventoryBase}/reports/product-consumption?period=today&productId=${product.id}`)
    .set(auth(identity.token));
  assert.equal(productReport.status, 200);
  assert.equal(productReport.body.data.summary.quantityTotalsByUnit.ml, 29);
  assert.equal(
    serviceReport.body.data.summary.knownRecordedConsumptionCostPaise,
    productReport.body.data.summary.knownRecordedConsumptionCostPaise
  );
  assert.equal(
    serviceReport.body.data.summary.recordedConsumptionCostPaise,
    productReport.body.data.summary.recordedConsumptionCostPaise
  );

  const serviceCsv = await request(http)
    .get(`${inventoryBase}/reports/service-consumption/csv?period=today&productId=${product.id}`)
    .set(auth(identity.token));
  assert.equal(serviceCsv.status, 200);
  assert.match(serviceCsv.text, /Billing Mapped Service/);
  assert.match(serviceCsv.text, /Shared Product Service/);

  const cancelled = await request(http)
    .post(`/api/billing/${billingId}/cancel/vendor-confirm`)
    .set(auth(identity.token))
    .send({ reason: "WRONG_SERVICES" });
  assert.equal(cancelled.status, 200, JSON.stringify(cancelled.body));
  const balanceAfterCancellation = await InventoryStockBalance.findOne({ productId: product.id }).lean();
  assert.equal(balanceAfterCancellation.quantityBaseUnits, 71);
  assert.equal(await InventoryStockLedger.countDocuments({ movementType: "SERVICE_CONSUMPTION" }), 1);

  const subsequent = await request(http)
    .post("/api/billing/create")
    .set(auth(identity.token))
    .send({ vendorId: identity.vendor._id });
  const subsequentId = subsequent.body.data._id;
  await request(http).post("/api/billing/update").set(auth(identity.token)).send({
    billingId: subsequentId,
    cartItems: [{
      itemId: service._id,
      itemSource: "vendor_menu_node",
      itemType: "SERVICE",
      name: service.name,
      price: 500,
      qty: 10,
      total: 5000,
    }],
  });
  const subsequentCompletion = await request(http)
    .post("/api/billing/complete")
    .set(auth(identity.token))
    .send({ billingId: subsequentId, paymentMode: "CARD" });
  assert.equal(subsequentCompletion.status, 200, JSON.stringify(subsequentCompletion.body));
  const negativeBalance = await InventoryStockBalance.findOne({ productId: product.id }).lean();
  assert.equal(negativeBalance.quantityBaseUnits, -49);
  assert.equal(await InventoryStockLedger.countDocuments({ movementType: "SERVICE_CONSUMPTION" }), 2);

  await InventoryServiceMapping.updateOne(
    { _id: mapping.body.data.id },
    { $set: { defaultConsumptionBaseUnits: 99 } }
  );
  const unchanged = await BillingSession.findById(billingId).lean();
  assert.equal(unchanged.inventoryConsumptionSnapshot.lines[0].consumptions[0].defaultConsumptionPerService, 12);
});

test("HTTP partial billing requires a valid customer mobile and preserves legacy anonymous settlement", async () => {
  const http = app();
  const identity = await vendorSession();
  const service = await createService(identity, { name: "Partial Payment Service", price: 500 });

  async function createAndUpdateBill(customerId = null) {
    const created = await request(http)
      .post("/api/billing/create")
      .set(auth(identity.token))
      .send({ vendorId: identity.vendor._id, customerId });
    assert.equal(created.status, 200, JSON.stringify(created.body));
    const billingId = created.body.data._id;
    const updated = await request(http)
      .post("/api/billing/update")
      .set(auth(identity.token))
      .send({
        billingId,
        cartItems: [{
          itemId: service._id,
          itemSource: "vendor_menu_node",
          itemType: "SERVICE",
          name: service.name,
          price: 500,
          qty: 1,
          total: 500,
        }],
      });
    assert.equal(updated.status, 200, JSON.stringify(updated.body));
    return billingId;
  }

  const fullId = await createAndUpdateBill();
  const full = await request(http)
    .post("/api/billing/complete")
    .set(auth(identity.token))
    .send({ billingId: fullId, paymentMode: "ONLINE" });
  assert.equal(full.status, 200, JSON.stringify(full.body));
  assert.equal(full.body.type, "WALK_IN");
  assert.equal(full.body.settlement.paymentStatus, "PAID");

  const partialId = await createAndUpdateBill();
  const partial = await request(http)
    .post("/api/billing/complete")
    .set(auth(identity.token))
    .send({
      billingId: partialId,
      amountReceivedPaise: 20000,
      paymentMode: "CASH",
      paymentBreakdown: { cashAmountPaise: 20000, onlineAmountPaise: 0, cardAmountPaise: 0 },
    });
  assert.equal(partial.status, 400, JSON.stringify(partial.body));
  assert.equal(partial.body.code, "partial_payment_customer_mobile_required");
  assert.equal((await BillingSession.findById(partialId).lean()).status, "ACTIVE");
  assert.equal(await BillingPayment.countDocuments({ billingSessionId: partialId }), 0);
  assert.equal(await Transaction.countDocuments({ billingSessionId: partialId }), 0);

  const zeroId = await createAndUpdateBill();
  const zero = await request(http)
    .post("/api/billing/complete")
    .set(auth(identity.token))
    .send({ billingId: zeroId, amountReceivedPaise: 0 });
  assert.equal(zero.status, 400, JSON.stringify(zero.body));
  assert.equal(zero.body.code, "partial_payment_customer_mobile_required");
  assert.equal(await BillingPayment.countDocuments({ billingSessionId: zeroId }), 0);
  const zeroBill = await BillingSession.findById(zeroId).lean();
  assert.equal(zeroBill.status, "ACTIVE");
  assert.equal(zeroBill.paymentMode, undefined);
  assert.equal(zeroBill.paymentBreakdown, undefined);

  const registeredId = await createAndUpdateBill(identity.owner._id);
  const registered = await request(http)
    .post("/api/billing/complete")
    .set(auth(identity.token))
    .send({ billingId: registeredId, amountReceivedPaise: 10000, paymentMode: "ONLINE" });
  assert.equal(registered.status, 200, JSON.stringify(registered.body));
  assert.equal(registered.body.type, "CUSTOMER");
  assert.equal(registered.body.settlement.outstandingPaise, 40000);
  assert.equal(await BillingPayment.countDocuments({ billingSessionId: registeredId }), 1);
  assert.equal((await BillingSession.findById(registeredId).lean()).customerPhoneSnapshot, identity.owner.fullNumber);

  const newCustomerPhone = `78888${String(++suffix).padStart(5, "0")}`;
  const resolvedNewCustomer = await request(http)
    .post("/api/vendor/dashboard/customer/resolve")
    .set(auth(identity.token))
    .send({ vendorId: identity.vendor._id, phone: newCustomerPhone });
  assert.equal(resolvedNewCustomer.status, 200, JSON.stringify(resolvedNewCustomer.body));
  const resolvedNewCustomerId = resolvedNewCustomer.body.data.customerId;
  const newCustomerId = await createAndUpdateBill(resolvedNewCustomerId);
  const newCustomerPartial = await request(http)
    .post("/api/billing/complete")
    .set(auth(identity.token))
    .send({ billingId: newCustomerId, amountReceivedPaise: 15000, paymentMode: "CARD" });
  assert.equal(newCustomerPartial.status, 200, JSON.stringify(newCustomerPartial.body));
  assert.equal(
    (await BillingSession.findById(newCustomerId).lean()).customerPhoneSnapshot,
    `91${newCustomerPhone}`
  );

  const invalidCustomer = await Customer.create({
    countryCode: "91",
    phone: "12345",
    fullNumber: `invalid-partial-${suffix}`,
  });
  const invalidCustomerId = await createAndUpdateBill(invalidCustomer._id);
  const invalidCustomerPartial = await request(http)
    .post("/api/billing/complete")
    .set(auth(identity.token))
    .send({ billingId: invalidCustomerId, amountReceivedPaise: 10000, paymentMode: "ONLINE" });
  assert.equal(invalidCustomerPartial.status, 400, JSON.stringify(invalidCustomerPartial.body));
  assert.equal(invalidCustomerPartial.body.code, "partial_payment_customer_mobile_required");
  assert.equal((await BillingSession.findById(invalidCustomerId).lean()).status, "ACTIVE");

  const legacyCompletedAt = new Date();
  const legacyAnonymous = await BillingSession.create({
    vendorId: identity.vendor._id,
    customerId: null,
    billingMode: "WALK_IN",
    status: "COMPLETED",
    completedAt: legacyCompletedAt,
    cartItems: [],
    totalAmount: 500,
    grossAmount: 500,
    paymentTrackingVersion: 1,
    payablePaise: 50000,
    receivedPaise: 20000,
    outstandingPaise: 30000,
    paymentStatus: "PARTIALLY_PAID",
    latestPaymentAt: legacyCompletedAt,
    paymentMode: "CASH",
    paymentBreakdown: { cashAmountPaise: 20000, onlineAmountPaise: 0, cardAmountPaise: 0 },
  });
  await Transaction.create({
    vendorId: identity.vendor._id,
    customerId: null,
    billingSessionId: legacyAnonymous._id,
    totalAmount: 500,
    grossAmount: 500,
    finalPaidAmount: 500,
    paymentMode: "CASH",
    paymentStatus: "PARTIALLY_PAID",
    billingSource: "POS_OFFLINE",
    status: "COMPLETED",
  });
  const legacyCollection = await request(http)
    .post(`/api/billing/${legacyAnonymous._id}/payments`)
    .set(auth(identity.token))
    .send({
      amountPaise: 10000,
      paymentMode: "CASH",
      paymentBreakdown: { cashAmountPaise: 10000, onlineAmountPaise: 0, cardAmountPaise: 0 },
      idempotencyKey: "legacy-anonymous-collection",
    });
  assert.equal(legacyCollection.status, 201, JSON.stringify(legacyCollection.body));
  assert.equal(legacyCollection.body.data.settlement.outstandingPaise, 20000);
  const cancelled = await request(http)
    .post(`/api/billing/${legacyAnonymous._id}/cancel/vendor-confirm`)
    .set(auth(identity.token))
    .send({ reason: "WRONG_AMOUNT" });
  assert.equal(cancelled.status, 200, JSON.stringify(cancelled.body));
  assert.equal((await BillingSession.findById(legacyAnonymous._id).lean()).paymentStatus, "CANCELLED");

});

test("retail catalog and mixed billing use authoritative prices and idempotent stock deductions", async () => {
  const http = app();
  const identity = await vendorSession();
  const otherIdentity = await vendorSession();
  const sellerOne = await VendorResource.create({ vendorId: identity.vendor._id, name: "Retail Seller One" });
  const sellerTwo = await VendorResource.create({ vendorId: identity.vendor._id, name: "Retail Seller Two" });
  const foreignSeller = await VendorResource.create({ vendorId: otherIdentity.vendor._id, name: "Foreign Seller" });
  const service = await createService(identity, { name: "Gold Facial", price: 500 });
  const product = await createProduct(http, identity, {
    name: "Gold Facial Kit",
    category: "Facial Products",
    baseUnit: "pcs",
    packageSizeBaseUnits: 1,
    packageLabel: "piece",
    retailEnabled: true,
    retailPricePaise: 20_000,
    gstRateBps: 1800,
    hsn: "330499",
  });
  await createProduct(http, identity, { name: "Internal Use Only", retailEnabled: false });
  const archived = await createProduct(http, identity, {
    name: "Archived Retail Kit",
    retailEnabled: true,
    retailPricePaise: 10_000,
  });
  const base = `/api/vendor/inventory/${identity.vendor._id}`;
  await request(http).post(`${base}/products/${archived.id}/archive`).set(auth(identity.token));

  const catalog = await request(http).get(`${base}/retail-catalog`).set(auth(identity.token));
  assert.equal(catalog.status, 200, JSON.stringify(catalog.body));
  assert.deepEqual(catalog.body.data.map((row) => row.name), ["Gold Facial Kit"]);
  assert.equal(catalog.body.data[0].retailPricePaise, 20_000);
  assert.equal(catalog.body.data[0].stock.averageUnitCostPaise, undefined);

  await request(http)
    .post(`${base}/products/${product.id}/opening-stock`)
    .set(auth(identity.token))
    .set("Idempotency-Key", "gold-kit-opening")
    .send({ quantityBaseUnits: 13, purchaseCostPerPackagePaise: 12_000 });
  const mapping = await request(http).post(`${base}/mappings`).set(auth(identity.token)).send({
    serviceSource: "vendor_menu_node",
    serviceId: service._id,
    productId: product.id,
    defaultConsumptionBaseUnits: 1,
  });
  assert.equal(mapping.status, 201, JSON.stringify(mapping.body));
  await request(http).post(`${base}/settings/activate`).set(auth(identity.token));

  const created = await request(http)
    .post("/api/billing/create")
    .set(auth(identity.token))
    .send({ vendorId: identity.vendor._id });
  const billingId = created.body.data._id;
  const invalidPercentages = await request(http).post("/api/billing/update").set(auth(identity.token)).send({
    billingId,
    cartItems: [{
      itemId: product.id,
      itemSource: "inventory_product",
      itemType: "PRODUCT",
      name: product.name,
      price: 200,
      qty: 1,
      total: 200,
      stylistAllocations: [
        { resourceId: sellerOne._id, allocationBps: 6000 },
        { resourceId: sellerTwo._id, allocationBps: 3000 },
      ],
    }],
  });
  assert.equal(invalidPercentages.status, 400, JSON.stringify(invalidPercentages.body));
  assert.equal(invalidPercentages.body.code, "stylist_percentage_total_invalid");
  const rejected = await request(http).post("/api/billing/update").set(auth(identity.token)).send({
    billingId,
    cartItems: [{
      itemId: product.id,
      itemSource: "inventory_product",
      itemType: "PRODUCT",
      name: product.name,
      price: 200,
      qty: 1,
      total: 200,
      stylistAllocations: [{ resourceId: foreignSeller._id, allocationBps: 10000 }],
    }],
  });
  assert.equal(rejected.status, 400, JSON.stringify(rejected.body));
  assert.equal(rejected.body.code, "stylist_ownership_invalid");
  const updated = await request(http).post("/api/billing/update").set(auth(identity.token)).send({
    billingId,
    cartItems: [
      {
        itemId: service._id,
        itemSource: "vendor_menu_node",
        itemType: "SERVICE",
        name: service.name,
        price: 500,
        qty: 1,
        total: 500,
      },
      {
        itemId: product.id,
        lineKey: `${product.id}:retail`,
        itemSource: "inventory_product",
        itemType: "PRODUCT",
        name: "Client-controlled name",
        price: 1,
        qty: 2,
        total: 1,
        stylistAllocations: [
          { resourceId: sellerOne._id, resourceName: "Forged", allocationBps: 6000 },
          { resourceId: sellerTwo._id, resourceName: "Forged", allocationBps: 4000 },
        ],
      },
    ],
  });
  assert.equal(updated.status, 200, JSON.stringify(updated.body));
  const savedActive = await BillingSession.findById(billingId).lean();
  assert.equal(savedActive.cartItems[1].name, "Gold Facial Kit");
  assert.equal(savedActive.cartItems[1].price, 200);
  assert.deepEqual(
    savedActive.cartItems[1].stylistAllocations.map((row) => [row.resourceName, row.allocationBps]),
    [["Retail Seller One", 6000], ["Retail Seller Two", 4000]]
  );
  assert.equal(savedActive.cartItems[1].retailStaffId, null);
  assert.equal(savedActive.totalAmount, 900);

  const completed = await request(http)
    .post("/api/billing/complete")
    .set(auth(identity.token))
    .send({ billingId, paymentMode: "ONLINE" });
  assert.equal(completed.status, 200, JSON.stringify(completed.body));
  assert.equal(completed.body.inventoryDeduction.status, "APPLIED");
  const balance = await InventoryStockBalance.findOne({ productId: product.id }).lean();
  assert.equal(balance.quantityBaseUnits, 10);
  const ledgers = await InventoryStockLedger.find({ productId: product.id }).sort({ postedAt: 1 }).lean();
  const serviceLedger = ledgers.find((row) => row.movementType === "SERVICE_CONSUMPTION");
  const retailLedger = ledgers.find((row) => row.movementType === "RETAIL_SALE");
  assert.equal(serviceLedger.quantityDeltaBaseUnits, -1);
  assert.equal(retailLedger.quantityDeltaBaseUnits, -2);
  assert.equal(retailLedger.knownMovementCostPaise, 24_000);

  const bill = await BillingSession.findById(billingId).lean();
  assert.equal(bill.inventoryConsumptionSnapshot.deductionStatus, "APPLIED");
  assert.equal(bill.inventoryConsumptionSnapshot.retailLines.length, 1);
  assert.equal(bill.inventoryConsumptionSnapshot.retailLines[0].quantityPackages, 2);
  assert.deepEqual(
    bill.inventoryConsumptionSnapshot.retailLines[0].staffAllocations.map((row) => [row.resourceName, row.allocationBps]),
    [["Retail Seller One", 6000], ["Retail Seller Two", 4000]]
  );
  assert.equal(bill.inventoryConsumptionSnapshot.retailLines.reduce((sum, line) => sum + line.totalPricePaise, 0), 40_000);
  assert.equal(bill.inventoryConsumptionSnapshot.aggregatedProducts[0].serviceDeductionQuantityBaseUnits, 1);
  assert.equal(bill.inventoryConsumptionSnapshot.aggregatedProducts[0].retailDeductionQuantityBaseUnits, 2);

  const retry = await request(http)
    .post(`${base}/billing/${billingId}/retry-deduction`)
    .set(auth(identity.token));
  assert.equal(retry.status, 200, JSON.stringify(retry.body));
  assert.equal(retry.body.data.idempotentReplay, true);
  assert.equal((await InventoryStockBalance.findOne({ productId: product.id }).lean()).quantityBaseUnits, 10);

  const retailReport = await request(http)
    .get(`${base}/reports/retail-sales?period=today&productId=${product.id}`)
    .set(auth(identity.token));
  assert.equal(retailReport.status, 200, JSON.stringify(retailReport.body));
  assert.equal(retailReport.body.data.rows.length, 1);
  assert.equal(retailReport.body.data.rows[0].productName, "Gold Facial Kit");
  assert.equal(retailReport.body.data.rows[0].quantityPackages, 2);
  assert.equal(retailReport.body.data.rows[0].quantityBaseUnits, 2);
  assert.equal(retailReport.body.data.rows[0].grossSalesPaise, 40_000);
  assert.equal(retailReport.body.data.rows[0].allocatedDiscountsPaise, 0);
  assert.equal(retailReport.body.data.rows[0].netSalesPaise, 40_000);
  assert.equal(retailReport.body.data.rows[0].recordedInventoryCostPaise, 24_000);
  assert.equal(retailReport.body.data.rows[0].grossProfitPaise, 16_000);
  assert.equal(retailReport.body.data.rows[0].distinctBillCount, 1);
  const retailCsv = await request(http)
    .get(`${base}/reports/retail-sales/csv?period=today&productId=${product.id}`)
    .set(auth(identity.token));
  assert.equal(retailCsv.status, 200, retailCsv.text);
  assert.match(retailCsv.text, /Gold Facial Kit/);
  assert.match(retailCsv.headers["content-type"], /text\/csv/);

  const historical = await request(http)
    .get(`/api/billing/${billingId}/vendor-detail?includeInventoryMovements=true`)
    .set(auth(identity.token));
  assert.equal(historical.status, 200, JSON.stringify(historical.body));
  assert.deepEqual(historical.body.data.items.map((item) => item.name), [service.name, "Gold Facial Kit"]);
  assert.equal(historical.body.data.inventory.retailLines.length, 1);
  assert.deepEqual(
    historical.body.data.inventory.retailLines[0].staffAllocations.map((row) => [row.resourceName, row.allocationPercent]),
    [["Retail Seller One", 60], ["Retail Seller Two", 40]]
  );
  assert.deepEqual(
    historical.body.data.inventoryMovements.map((row) => row.movementType),
    ["SERVICE_CONSUMPTION", "RETAIL_SALE"]
  );
  assert.equal(historical.body.data.inventoryMovements[0].breakdown[0].serviceName, service.name);
  assert.equal(historical.body.data.inventoryMovements[1].breakdown[0].productName, "Gold Facial Kit");
  const outsider = await vendorSession();
  const unauthorizedReport = await request(http)
    .get(`${base}/reports/retail-sales?period=today`)
    .set(auth(outsider.token));
  assert.equal(unauthorizedReport.status, 403, JSON.stringify(unauthorizedReport.body));
  const unauthorized = await request(http)
    .get(`/api/billing/${billingId}/vendor-detail?includeInventoryMovements=true`)
    .set(auth(outsider.token));
  assert.equal(unauthorized.status, 403, JSON.stringify(unauthorized.body));
  const history = await request(http).get(`${base}/history`).set(auth(identity.token));
  const retailHistory = history.body.data.find((row) => row.movementType === "RETAIL_SALE");
  assert.equal(retailHistory.source.billingSessionId, String(billingId));

  await request(http)
    .post(`/api/billing/${billingId}/cancel/vendor-confirm`)
    .set(auth(identity.token))
    .send({ reason: "WRONG_SERVICES" });
  assert.equal((await InventoryStockBalance.findOne({ productId: product.id }).lean()).quantityBaseUnits, 10);
  const cancelledReport = await request(http)
    .get(`${base}/reports/retail-sales?period=today&productId=${product.id}`)
    .set(auth(identity.token));
  assert.equal(cancelledReport.status, 200, JSON.stringify(cancelledReport.body));
  assert.equal(cancelledReport.body.data.rows.length, 0);
});

test("retail-only billing allows negative stock and paused inventory skips deductions", async () => {
  const http = app();
  const identity = await vendorSession();
  const product = await createProduct(http, identity, {
    name: "Retail Only Bottle",
    baseUnit: "ml",
    packageSizeBaseUnits: 500,
    packageLabel: "bottle",
    retailEnabled: true,
    retailPricePaise: 15_000,
  });
  const base = `/api/vendor/inventory/${identity.vendor._id}`;
  await request(http)
    .post(`${base}/products/${product.id}/opening-stock`)
    .set(auth(identity.token))
    .set("Idempotency-Key", "retail-only-opening")
    .send({ quantityBaseUnits: 500, purchaseCostPerPackagePaise: 8_000 });
  await request(http).post(`${base}/settings/activate`).set(auth(identity.token));

  async function retailBill(quantity) {
    const created = await request(http)
      .post("/api/billing/create")
      .set(auth(identity.token))
      .send({ vendorId: identity.vendor._id });
    const billingId = created.body.data._id;
    const updated = await request(http).post("/api/billing/update").set(auth(identity.token)).send({
      billingId,
      cartItems: [{
        itemId: product.id,
        itemSource: "inventory_product",
        itemType: "PRODUCT",
        name: product.name,
        price: 150,
        qty: quantity,
        total: 150 * quantity,
      }],
    });
    assert.equal(updated.status, 200, JSON.stringify(updated.body));
    const completed = await request(http)
      .post("/api/billing/complete")
      .set(auth(identity.token))
      .send({ billingId, paymentMode: "CARD" });
    assert.equal(completed.status, 200, JSON.stringify(completed.body));
    return { billingId, completed };
  }

  const first = await retailBill(2);
  assert.equal(first.completed.body.inventoryDeduction.status, "APPLIED");
  assert.equal((await InventoryStockBalance.findOne({ productId: product.id }).lean()).quantityBaseUnits, -500);
  assert.equal(await InventoryStockLedger.countDocuments({ productId: product.id, movementType: "RETAIL_SALE" }), 1);

  await request(http).post(`${base}/settings/pause`).set(auth(identity.token));
  const paused = await retailBill(1);
  assert.equal(paused.completed.body.inventoryDeduction.status, "SKIPPED");
  assert.equal((await InventoryStockBalance.findOne({ productId: product.id }).lean()).quantityBaseUnits, -500);
  const pausedBill = await BillingSession.findById(paused.billingId).lean();
  assert.equal(pausedBill.inventoryConsumptionSnapshot.settingsStatus, "PAUSED");
  assert.equal(pausedBill.inventoryConsumptionSnapshot.deductionStatus, "SKIPPED");
});

test("paused and disabled inventory produce snapshots without stock deductions", async () => {
  const http = app();
  const identity = await vendorSession();
  const service = await createService(identity, { name: "Status Gate Service", price: 100 });
  const product = await createProduct(http, identity, { name: "Status Gate Product" });
  const inventoryBase = `/api/vendor/inventory/${identity.vendor._id}`;
  await request(http).post(`${inventoryBase}/mappings`).set(auth(identity.token)).send({
    serviceSource: "vendor_menu_node",
    serviceId: service._id,
    productId: product.id,
    defaultConsumptionBaseUnits: 5,
  });

  for (const expectedStatus of ["DISABLED", "PAUSED"]) {
    if (expectedStatus === "PAUSED") {
      await request(http).post(`${inventoryBase}/settings/activate`).set(auth(identity.token));
      await request(http).post(`${inventoryBase}/settings/pause`).set(auth(identity.token));
    }
    const created = await request(http)
      .post("/api/billing/create")
      .set(auth(identity.token))
      .send({ vendorId: identity.vendor._id });
    const billingId = created.body.data._id;
    await request(http).post("/api/billing/update").set(auth(identity.token)).send({
      billingId,
      cartItems: [{
        itemId: service._id,
        itemSource: "vendor_menu_node",
        itemType: "SERVICE",
        name: service.name,
        price: 100,
        qty: 1,
        total: 100,
      }],
    });
    const completed = await request(http)
      .post("/api/billing/complete")
      .set(auth(identity.token))
      .send({ billingId, paymentMode: "CASH" });
    assert.equal(completed.status, 200, JSON.stringify(completed.body));
    const bill = await BillingSession.findById(billingId).lean();
    assert.equal(bill.inventoryConsumptionSnapshot.settingsStatus, expectedStatus);
    assert.equal(bill.inventoryConsumptionSnapshot.deductionApplied, false);
  }
  assert.equal(await InventoryStockLedger.countDocuments({ movementType: "SERVICE_CONSUMPTION" }), 0);
});

test("product and service lifecycle changes retain mappings and use exact service IDs", async () => {
  const http = app();
  const identity = await vendorSession();
  const original = await createService(identity, { name: "Lifecycle Service", pathNames: ["Hair", "Lifecycle Service"] });
  const product = await createProduct(http, identity, { name: "Lifecycle Product" });
  const base = `/api/vendor/inventory/${identity.vendor._id}`;
  const created = await request(http)
    .post(`${base}/mappings`)
    .set(auth(identity.token))
    .send({
      serviceSource: "vendor_menu_node",
      serviceId: original._id,
      productId: product.id,
      defaultConsumptionBaseUnits: 5,
    });
  assert.equal(created.status, 201, JSON.stringify(created.body));

  await request(http).post(`${base}/products/${product.id}/archive`).set(auth(identity.token));
  let mapping = await InventoryServiceMapping.findById(created.body.data.id).lean();
  assert.equal(mapping.productLifecycleState, "ARCHIVED");
  await request(http).post(`${base}/products/${product.id}/restore`).set(auth(identity.token));
  mapping = await InventoryServiceMapping.findById(mapping._id).lean();
  assert.equal(mapping.productLifecycleState, "ACTIVE");

  const archiveService = await request(http)
    .patch(`/api/vendor-menu/${identity.vendor._id}/nodes/${original._id}`)
    .set(auth(identity.token))
    .send({ pricingStatus: "Inactive" });
  assert.equal(archiveService.status, 200, JSON.stringify(archiveService.body));
  mapping = await InventoryServiceMapping.findById(mapping._id).lean();
  assert.equal(mapping.serviceLifecycleState, "ARCHIVED");
  const restoreService = await request(http)
    .patch(`/api/vendor-menu/${identity.vendor._id}/nodes/${original._id}`)
    .set(auth(identity.token))
    .send({ pricingStatus: "Active" });
  assert.equal(restoreService.status, 200, JSON.stringify(restoreService.body));
  mapping = await InventoryServiceMapping.findById(mapping._id).lean();
  assert.equal(mapping.serviceLifecycleState, "ACTIVE");

  const replacementResponse = await request(http)
    .post(`/api/vendor-menu/${identity.vendor._id}/save-tree`)
    .set(auth(identity.token))
    .send({
      sourceType: "manual_upload",
      archiveExisting: true,
      items: [{ fullPath: ["Hair", "Lifecycle Service"], price: 500 }],
    });
  assert.equal(replacementResponse.status, 201, JSON.stringify(replacementResponse.body));
  const replacement = await VendorMenuNode.findOne({
    vendorId: identity.vendor._id,
    datasetStatus: "active",
    isLeaf: true,
  }).lean();
  assert.notEqual(String(replacement._id), String(original._id));
  mapping = await InventoryServiceMapping.findById(mapping._id).lean();
  assert.equal(mapping.serviceLifecycleState, "ARCHIVED");
  assert.equal(await InventoryServiceMapping.countDocuments({ serviceId: replacement._id }), 0);

  const deleted = await request(http)
    .delete(`/api/vendor-menu/${identity.vendor._id}/nodes/${original._id}?datasetStatus=archived`)
    .set(auth(identity.token));
  assert.equal(deleted.status, 200, JSON.stringify(deleted.body));
  mapping = await InventoryServiceMapping.findById(mapping._id).lean();
  assert.equal(mapping.serviceLifecycleState, "DELETED");
});
