const assert = require("node:assert/strict");
const test = require("node:test");
const mongoose = require("mongoose");

const dashboardController = require("../controllers/vendorDashboardController");
const dashboardRoutes = require("../routes/vendorDashboardRoutes");
const {
  getVendorGlanceAnalytics,
  _private,
} = require("../services/vendorGlanceAnalyticsService");

const VENDOR_ID = "692403a24d4d3a1b6a7f0ae5";
const OTHER_VENDOR_ID = "692403a24d4d3a1b6a7f0ae6";
const CUSTOMER_A = new mongoose.Types.ObjectId("692403a24d4d3a1b6a7f0ae7");
const CUSTOMER_B = new mongoose.Types.ObjectId("692403a24d4d3a1b6a7f0ae8");
const MEN_ID = new mongoose.Types.ObjectId("692403a24d4d3a1b6a7f0ae9");
const ROOT_ID = new mongoose.Types.ObjectId("692403a24d4d3a1b6a7f0aea");
const WOMEN_ID = new mongoose.Types.ObjectId("692403a24d4d3a1b6a7f0aeb");

function queryResult(rows) {
  return {
    select() { return this; },
    sort() { return this; },
    lean: async () => rows,
  };
}

function membershipModel(rows = []) {
  return { find: () => ({ lean: async () => rows }) };
}

test("customer analytics is mutually exclusive and zero-safe", () => {
  const start = new Date("2026-12-27T18:30:00.000Z");
  const rows = [{ _id: CUSTOMER_A }, { _id: CUSTOMER_B }];
  const firstVisits = new Map([
    [String(CUSTOMER_A), new Date("2026-12-01T10:00:00.000Z")],
    [String(CUSTOMER_B), new Date("2026-12-28T03:00:00.000Z")],
  ]);
  assert.deepEqual(_private.buildCustomerPeriod(rows, firstVisits, start), {
    totalCustomers: 2,
    newCustomers: 1,
    existingCustomers: 1,
    newCustomerPercentage: 50,
  });
  assert.deepEqual(_private.buildCustomerPeriod([], new Map(), start), {
    totalCustomers: 0,
    newCustomers: 0,
    existingCustomers: 0,
    newCustomerPercentage: 0,
  });
});

test("category identity normalizes Quick Billing roots, legacy paths, retail, and malformed snapshots", () => {
  assert.deepEqual(_private.resolveCategory({
    rootCategoryId: String(ROOT_ID).toUpperCase(),
    categoryPathIds: [ROOT_ID, String(MEN_ID), new mongoose.Types.ObjectId()],
    nodePath: ["Men", "Haircut"],
  }), {
    key: `category:${MEN_ID}`,
    categoryId: String(MEN_ID),
    label: "Men",
  });
  assert.deepEqual(_private.resolveCategory({
    categoryPathIds: [MEN_ID],
    nodePath: ["Men", "Haircut"],
  }), {
    key: `category:${MEN_ID}`,
    categoryId: String(MEN_ID),
    label: "Men",
  });
  assert.equal(_private.resolveCategory({
    rootCategoryId: ROOT_ID,
    categoryPathIds: [MEN_ID],
    nodePath: ["Men", "Haircut"],
  }).key, `category:${MEN_ID}`);
  assert.equal(_private.resolveCategory({ itemType: "PRODUCT" }).key, "retail-products");
  assert.equal(_private.resolveCategory({ nodePath: ["Unknown"] }).key, "uncategorized");
  assert.equal(_private.resolveCategory({
    rootCategoryId: ROOT_ID,
    categoryPathIds: [ROOT_ID],
    nodePath: ["Men"],
  }).key, "uncategorized");
  assert.equal(_private.resolveCategory({
    rootCategoryId: ROOT_ID,
    categoryPathIds: [ROOT_ID, "not-an-object-id"],
    nodePath: ["Men"],
  }).key, "uncategorized");
  assert.equal(_private.resolveCategory({
    rootCategoryId: ROOT_ID,
    categoryPathIds: [ROOT_ID, ROOT_ID],
    nodePath: ["Men"],
  }).key, "uncategorized");
  assert.equal(_private.resolveCategory({
    rootCategoryId: ROOT_ID,
    categoryPathIds: [ROOT_ID, MEN_ID],
    nodePath: [],
  }).key, "uncategorized");
});

test("root-prefixed mixed and separate bills retain six independent category totals", async () => {
  const categoryIds = {
    Men: MEN_ID,
    Women: WOMEN_ID,
    "Beauty Services": new mongoose.Types.ObjectId(),
    "Beauty Essentials": new mongoose.Types.ObjectId(),
    Training: new mongoose.Types.ObjectId(),
  };
  const quickBillingLine = (categoryName, amount, name = `${categoryName} item`) => ({
    name,
    total: amount,
    finalLineAmount: amount,
    rootCategoryId: ROOT_ID,
    categoryPathIds: [ROOT_ID, categoryIds[categoryName], new mongoose.Types.ObjectId()],
    nodePath: [categoryName, name],
  });
  const bills = [
    {
      _id: new mongoose.Types.ObjectId(),
      createdAt: new Date("2026-12-20T05:00:00.000Z"),
      totalAmount: 150,
      cartItems: [quickBillingLine("Men", 50), quickBillingLine("Women", 100)],
    },
    ...["Beauty Services", "Beauty Essentials", "Training"].map((categoryName, index) => ({
      _id: new mongoose.Types.ObjectId(),
      createdAt: new Date(`2026-12-28T0${index + 1}:00:00.000Z`),
      totalAmount: (index + 2) * 100,
      cartItems: [quickBillingLine(categoryName, (index + 2) * 100)],
    })),
    {
      _id: new mongoose.Types.ObjectId(),
      createdAt: new Date("2026-12-28T04:00:00.000Z"),
      totalAmount: 500,
      cartItems: [
        quickBillingLine("Men", 400, "Haircut"),
        { name: "Shampoo", itemType: "PRODUCT", total: 100, finalLineAmount: 100 },
      ],
    },
  ];
  const BillingSession = {
    aggregate: async () => [],
    find: () => queryResult(bills),
  };

  const result = await getVendorGlanceAnalytics({
    vendorId: VENDOR_ID,
    now: new Date("2026-12-28T06:00:00.000Z"),
    dependencies: { BillingSession, CustomerMembership: membershipModel() },
  });
  const today = result.periods.today.categorySales;
  const month = result.periods.month.categorySales;

  assert.deepEqual(today.categories.map(({ name, salesAmount }) => [name, salesAmount]), [
    ["Men", 400],
    ["Training", 400],
    ["Beauty Essentials", 300],
    ["Beauty Services", 200],
    ["Retail Products", 100],
  ]);
  assert.deepEqual(month.categories.map(({ name, salesAmount }) => [name, salesAmount]), [
    ["Men", 450],
    ["Training", 400],
    ["Beauty Essentials", 300],
    ["Beauty Services", 200],
    ["Retail Products", 100],
    ["Women", 100],
  ]);
  assert.equal(today.totalSalesValue, 1400);
  assert.equal(month.totalSalesValue, 1550);
  assert.equal(month.categories.reduce((sum, row) => sum + row.salesAmount, 0), month.totalSalesValue);
  assert.ok(Math.abs(
    month.categories.reduce((sum, row) => sum + row.contributionPercentage, 0) - 100
  ) <= 0.01);
});

test("category renames keep stable identity while financial reconciliation remains unchanged", async () => {
  const bills = [
    {
      _id: new mongoose.Types.ObjectId(),
      createdAt: new Date("2026-12-10T05:00:00.000Z"),
      totalAmount: 80,
      cartItems: [{
        name: "Haircut",
        total: 100,
        finalLineAmount: 80,
        rootCategoryId: ROOT_ID,
        categoryPathIds: [ROOT_ID, MEN_ID, new mongoose.Types.ObjectId()],
        nodePath: ["Gentlemen", "Haircut"],
      }],
    },
    {
      _id: new mongoose.Types.ObjectId(),
      createdAt: new Date("2026-12-28T04:00:00.000Z"),
      totalAmount: 90,
      cartItems: [{
        name: "Beard",
        total: 100,
        finalLineAmount: 90,
        rootCategoryId: ROOT_ID,
        categoryPathIds: [ROOT_ID, MEN_ID, new mongoose.Types.ObjectId()],
        nodePath: ["Men", "Beard"],
      }],
    },
  ];
  const BillingSession = { aggregate: async () => [], find: () => queryResult(bills) };
  const result = await getVendorGlanceAnalytics({
    vendorId: VENDOR_ID,
    now: new Date("2026-12-28T06:00:00.000Z"),
    dependencies: { BillingSession, CustomerMembership: membershipModel() },
  });

  assert.deepEqual(result.periods.today.categorySales.categories.map((row) => [row.name, row.salesAmount]), [["Men", 90]]);
  assert.deepEqual(result.periods.month.categorySales.categories.map((row) => [row.name, row.salesAmount]), [["Men", 170]]);
  assert.equal(result.periods.month.categorySales.reconciliation.complete, true);
});

test("glance analytics returns Today and This Month with bounded vendor-scoped queries", async () => {
  const aggregatePipelines = [];
  const findQueries = [];
  const bills = [
    {
      _id: new mongoose.Types.ObjectId(),
      createdAt: new Date("2026-12-10T05:00:00.000Z"),
      grossAmount: 100,
      discountAmount: 20,
      totalAmount: 80,
      cartItems: [{
        name: "Haircut",
        total: 100,
        finalLineAmount: 80,
        categoryPathIds: [MEN_ID],
        nodePath: ["Men", "Haircut"],
      }],
    },
    {
      _id: new mongoose.Types.ObjectId(),
      createdAt: new Date("2026-12-28T04:00:00.000Z"),
      grossAmount: 170,
      discountAmount: 0,
      totalAmount: 170,
      pointsRedeemed: 20,
      receivedPaise: 5000,
      outstandingPaise: 10000,
      cartItems: [
        { name: "Beard", total: 100, finalLineAmount: 100, categoryPathIds: [MEN_ID], nodePath: ["Gentlemen", "Beard"] },
        { name: "Shampoo", itemType: "PRODUCT", total: 40, finalLineAmount: 40, nodePath: ["Retail Products", "Hair"] },
        { name: "Legacy", total: 30, finalLineAmount: 30 },
      ],
    },
  ];
  const BillingSession = {
    aggregate: async (pipeline) => {
      aggregatePipelines.push(pipeline);
      if (pipeline[0].$match.customerId?.$in) {
        return [
          { _id: CUSTOMER_A, firstVisit: new Date("2026-11-01T00:00:00.000Z") },
          { _id: CUSTOMER_B, firstVisit: new Date("2026-12-28T04:00:00.000Z") },
        ];
      }
      return [
        { _id: CUSTOMER_A, servedToday: 1 },
        { _id: CUSTOMER_B, servedToday: 1 },
      ];
    },
    find(query) {
      findQueries.push(query);
      return queryResult(bills);
    },
  };

  const result = await getVendorGlanceAnalytics({
    vendorId: VENDOR_ID,
    now: new Date("2026-12-28T06:00:00.000Z"),
    dependencies: { BillingSession, CustomerMembership: membershipModel() },
  });

  assert.equal(result.timezone, "Asia/Kolkata");
  assert.equal(result.periods.today.from, "2026-12-27T18:30:00.000Z");
  assert.equal(result.periods.month.from, "2026-11-30T18:30:00.000Z");
  assert.deepEqual(result.periods.today.customers, {
    totalCustomers: 2,
    newCustomers: 1,
    existingCustomers: 1,
    newCustomerPercentage: 50,
  });
  assert.equal(result.periods.today.categorySales.totalSalesValue, 170);
  assert.deepEqual(result.periods.today.categorySales.categories.map((row) => [row.name, row.salesAmount]), [
    ["Gentlemen", 100],
    ["Retail Products", 40],
    ["Uncategorized", 30],
  ]);
  assert.equal(result.periods.month.categorySales.totalSalesValue, 250);
  assert.equal(result.periods.month.categorySales.categories[0].name, "Gentlemen");
  assert.equal(result.periods.month.categorySales.categories[0].salesAmount, 180);

  assert.equal(String(findQueries[0].vendorId), VENDOR_ID);
  assert.equal(findQueries[0].status, "COMPLETED");
  assert.equal(findQueries[0].createdAt.$gte.toISOString(), "2026-11-30T18:30:00.000Z");
  assert.equal(aggregatePipelines.length, 2);
  assert.equal(String(aggregatePipelines[0][0].$match.vendorId), VENDOR_ID);
  assert.equal(aggregatePipelines[0][0].$match.customerId.$ne, null);
  assert.equal(aggregatePipelines[1][0].$match.customerId.$in.length, 2);
  assert.notEqual(String(aggregatePipelines[0][0].$match.vendorId), OTHER_VENDOR_ID);
});

test("empty periods avoid lifetime and membership queries", async () => {
  let aggregateCalls = 0;
  let membershipCalls = 0;
  const BillingSession = {
    aggregate: async () => { aggregateCalls += 1; return []; },
    find: () => queryResult([]),
  };
  const CustomerMembership = {
    find: () => { membershipCalls += 1; return { lean: async () => [] }; },
  };
  const result = await getVendorGlanceAnalytics({
    vendorId: VENDOR_ID,
    now: new Date("2026-12-28T06:00:00.000Z"),
    dependencies: { BillingSession, CustomerMembership },
  });
  assert.equal(aggregateCalls, 1);
  assert.equal(membershipCalls, 0);
  assert.equal(result.periods.today.categorySales.totalSalesValue, 0);
  assert.deepEqual(result.periods.month.categorySales.categories, []);
});

test("historical membership allocation failure is preserved and disclosed as Uncategorized", async () => {
  const bill = {
    _id: new mongoose.Types.ObjectId(),
    createdAt: new Date("2026-12-28T04:00:00.000Z"),
    grossAmount: 100,
    discountAmount: 20,
    membershipDiscountAmount: 20,
    totalAmount: 80,
    membershipBillingSnapshot: { customerMembershipId: new mongoose.Types.ObjectId() },
    cartItems: [{ name: "Legacy", total: 100, categoryPathIds: [MEN_ID], nodePath: ["Men"] }],
  };
  const BillingSession = {
    aggregate: async () => [],
    find: () => queryResult([bill]),
  };
  const result = await getVendorGlanceAnalytics({
    vendorId: VENDOR_ID,
    now: new Date("2026-12-28T06:00:00.000Z"),
    dependencies: { BillingSession, CustomerMembership: membershipModel() },
  });
  assert.equal(result.periods.today.categorySales.totalSalesValue, 80);
  assert.equal(result.periods.today.categorySales.categories[0].name, "Uncategorized");
  assert.deepEqual(result.periods.today.categorySales.reconciliation, {
    complete: false,
    unreconciledBillCount: 1,
  });
});

test("dashboard route retains shared authentication middleware and controller rejects invalid vendors", async () => {
  const route = dashboardRoutes.stack.find((layer) => layer.route?.path === "/glance-analytics");
  assert.ok(route);
  assert.equal(route.route.stack.length, 2);
  assert.equal(route.route.stack[1].handle, dashboardController.getGlanceAnalytics);

  const res = {
    statusCode: 200,
    payload: null,
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.payload = payload; return this; },
  };
  await dashboardController.getGlanceAnalytics({ query: { vendorId: "invalid" } }, res);
  assert.equal(res.statusCode, 400);
  assert.equal(res.payload.success, false);
});
