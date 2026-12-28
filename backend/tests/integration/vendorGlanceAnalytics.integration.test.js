const assert = require("node:assert/strict");
const test = require("node:test");
const mongoose = require("mongoose");
const { MongoMemoryServer } = require("mongodb-memory-server");

const BillingSession = require("../../models/BillingSession");
const CustomerMembership = require("../../models/CustomerMembership");
const { getVendorGlanceAnalytics } = require("../../services/vendorGlanceAnalyticsService");

test("business insights aggregate persisted bills with vendor, status, identity, and IST isolation", async (t) => {
  const mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri(), { autoIndex: false });
  t.after(async () => {
    await mongoose.disconnect();
    await mongod.stop();
  });

  const vendorId = new mongoose.Types.ObjectId();
  const otherVendorId = new mongoose.Types.ObjectId();
  const existingCustomerId = new mongoose.Types.ObjectId();
  const newCustomerId = new mongoose.Types.ObjectId();
  const importedCustomerId = new mongoose.Types.ObjectId();
  const menId = new mongoose.Types.ObjectId();
  const womenId = new mongoose.Types.ObjectId();
  const rootCategoryId = new mongoose.Types.ObjectId();
  const base = { vendorId, grossAmount: 100, discountAmount: 0, totalAmount: 100 };
  const line = (name, categoryId, categoryName, amount = 100, rootPrefixed = false) => ({
    name,
    qty: 1,
    price: amount,
    total: amount,
    finalLineAmount: amount,
    rootCategoryId: rootPrefixed ? rootCategoryId : undefined,
    categoryPathIds: categoryId
      ? rootPrefixed
        ? [rootCategoryId, categoryId, new mongoose.Types.ObjectId()]
        : [categoryId]
      : [],
    nodePath: categoryName ? [categoryName, name] : [],
  });

  await BillingSession.create([
    { ...base, customerId: existingCustomerId, status: "COMPLETED", createdAt: new Date("2026-11-10T05:00:00.000Z"), cartItems: [line("Old", menId, "Men")] },
    { ...base, customerId: existingCustomerId, status: "COMPLETED", createdAt: new Date("2026-12-28T02:00:00.000Z"), cartItems: [line("Haircut", menId, "Men", 100, true)] },
    { ...base, customerId: newCustomerId, status: "COMPLETED", createdAt: new Date("2026-12-28T03:00:00.000Z"), cartItems: [line("Facial", womenId, "Women", 100, true)] },
    { ...base, customerId: importedCustomerId, status: "COMPLETED", createdAt: new Date("2026-12-15T03:00:00.000Z"), cartItems: [line("Package", womenId, "Women")] },
    { ...base, customerId: null, status: "COMPLETED", createdAt: new Date("2026-12-28T04:00:00.000Z"), cartItems: [line("Walk-in", null, null)] },
    { ...base, vendorId: otherVendorId, customerId: existingCustomerId, status: "COMPLETED", createdAt: new Date("2026-12-28T04:30:00.000Z"), cartItems: [line("Other vendor", womenId, "Women")] },
    { ...base, customerId: new mongoose.Types.ObjectId(), status: "ACTIVE", createdAt: new Date("2026-12-28T05:00:00.000Z"), cartItems: [line("Active", womenId, "Women")] },
    { ...base, customerId: new mongoose.Types.ObjectId(), status: "CANCELLED", createdAt: new Date("2026-12-28T05:30:00.000Z"), cartItems: [line("Cancelled", womenId, "Women")] },
  ]);

  const result = await getVendorGlanceAnalytics({
    vendorId: String(vendorId),
    now: new Date("2026-12-28T06:00:00.000Z"),
    dependencies: { BillingSession, CustomerMembership },
  });

  assert.deepEqual(result.periods.today.customers, {
    totalCustomers: 2,
    newCustomers: 1,
    existingCustomers: 1,
    newCustomerPercentage: 50,
  });
  assert.deepEqual(result.periods.month.customers, {
    totalCustomers: 3,
    newCustomers: 2,
    existingCustomers: 1,
    newCustomerPercentage: 66.67,
  });
  assert.equal(result.periods.today.categorySales.totalSalesValue, 300);
  assert.deepEqual(result.periods.today.categorySales.categories.map((row) => row.name), [
    "Men",
    "Uncategorized",
    "Women",
  ]);
  assert.equal(result.periods.month.categorySales.totalSalesValue, 400);
});
