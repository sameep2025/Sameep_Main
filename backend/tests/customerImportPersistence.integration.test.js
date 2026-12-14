const assert = require("node:assert/strict");
const test = require("node:test");
const mongoose = require("mongoose");
const { MongoMemoryServer } = require("mongodb-memory-server");
const BillingSession = require("../models/BillingSession");
const Customer = require("../models/Customer");
const Transaction = require("../models/Transaction");
const VendorCustomerProfile = require("../models/VendorCustomerProfile");
const { importValidatedRows } = require("../services/customerImportService");

let mongoServer;

test.before(async () => {
  mongoServer = await MongoMemoryServer.create();
  await mongoose.connect(mongoServer.getUri(), { dbName: "customer-import-test" });
});

test.after(async () => {
  if (mongoose.connection.readyState) await mongoose.disconnect();
  if (mongoServer) await mongoServer.stop();
});

test("customer import persists missing-only attributes and remains idempotent", async () => {
  const vendorId = new mongoose.Types.ObjectId();
  const batchId = new mongoose.Types.ObjectId();
  const existingCustomer = await Customer.create({ countryCode: "91", phone: "9876543210", fullNumber: "919876543210" });
  await VendorCustomerProfile.create({
    vendorId,
    customerId: existingCustomer._id,
    displayName: "Existing Vendor Name",
    birthdayMonthDay: "",
    anniversaryMonthDay: "12/15",
    associationSource: "BILLING",
  });
  const rows = [
    { rowNumber: 2, name: "Excel Name Must Not Replace", mobile: "9876543210", fullNumber: "919876543210", birthdayMonthDay: "02/29", anniversaryMonthDay: "" },
    { rowNumber: 3, name: "New Imported Customer", mobile: "9876543211", fullNumber: "919876543211", birthdayMonthDay: "", anniversaryMonthDay: "11/22" },
  ];

  const first = await importValidatedRows({ vendorId: String(vendorId), previewRows: rows, batchId: String(batchId) });
  const repeated = await importValidatedRows({ vendorId: String(vendorId), previewRows: rows, batchId: String(batchId) });
  assert.deepEqual(first, {
    newVendorCustomers: 1,
    enrichedProfiles: 1,
    failedRows: 0,
    unchangedRecords: 0,
    failedRecords: [],
  });
  assert.deepEqual(repeated, first);

  const existingProfile = await VendorCustomerProfile.findOne({ vendorId, customerId: existingCustomer._id }).lean();
  assert.equal(existingProfile.displayName, "Existing Vendor Name");
  assert.equal(existingProfile.birthdayMonthDay, "02/29");
  assert.equal(existingProfile.anniversaryMonthDay, "12/15");
  assert.equal(existingProfile.associationSource, "BILLING");
  assert.equal(String(existingProfile.lastEnrichedImportBatchId), String(batchId));

  const importedCustomer = await Customer.findOne({ fullNumber: "919876543211" }).lean();
  const importedProfile = await VendorCustomerProfile.findOne({ vendorId, customerId: importedCustomer._id }).lean();
  assert.equal(importedProfile.displayName, "New Imported Customer");
  assert.equal(importedProfile.anniversaryMonthDay, "11/22");
  assert.equal(importedProfile.associationSource, "EXCEL_IMPORT");
  assert.equal(String(importedProfile.sourceImportBatchId), String(batchId));

  assert.equal(await BillingSession.countDocuments({}), 0);
  assert.equal(await Transaction.countDocuments({}), 0);
});

test("5,000-row import completes in bounded batches against isolated MongoDB", async () => {
  const vendorId = new mongoose.Types.ObjectId();
  const batchId = new mongoose.Types.ObjectId();
  const rows = Array.from({ length: 5000 }, (_, index) => ({
    rowNumber: index + 2,
    name: `Scale Customer ${index}`,
    mobile: String(6000000000 + index),
    fullNumber: `91${6000000000 + index}`,
    birthdayMonthDay: index % 2 ? "" : "02/29",
    anniversaryMonthDay: "",
  }));
  const startedAt = Date.now();
  const counts = await importValidatedRows({ vendorId: String(vendorId), previewRows: rows, batchId: String(batchId) });
  const elapsedMs = Date.now() - startedAt;
  assert.deepEqual(counts, {
    newVendorCustomers: 5000,
    enrichedProfiles: 0,
    failedRows: 0,
    unchangedRecords: 0,
    failedRecords: [],
  });
  assert.equal(await VendorCustomerProfile.countDocuments({ vendorId }), 5000);
  assert.ok(elapsedMs < 60_000, `5,000-row import took ${elapsedMs}ms`);
});
