const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const XLSX = require("xlsx");
const CustomerImportBatch = require("../models/CustomerImportBatch");
const CustomerImportPreview = require("../models/CustomerImportPreview");
const VendorCustomerProfile = require("../models/VendorCustomerProfile");
const controller = require("../controllers/vendorCustomerImportController");
const service = require("../services/customerImportService");

function workbookBuffer(rows, headers = service.EXPECTED_HEADERS) {
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([headers, ...rows]), "Customers");
  return XLSX.write(workbook, { type: "buffer", bookType: "xlsx" });
}

function response() {
  return {
    statusCode: 200,
    payload: null,
    headers: {},
    status(code) { this.statusCode = code; return this; },
    setHeader(name, value) { this.headers[name.toLowerCase()] = value; },
    json(payload) { this.payload = payload; return this; },
    send(payload) { this.payload = payload; return this; },
  };
}

test("download template contains exact headers and text-formatted customer columns", () => {
  const buffer = service.makeTemplateWorkbook();
  const workbook = XLSX.read(buffer, { type: "buffer", cellStyles: true });
  const sheet = workbook.Sheets.Customers;
  assert.deepEqual(XLSX.utils.sheet_to_json(sheet, { header: 1, range: "A1:D2" })[0], service.EXPECTED_HEADERS);
  for (const address of ["A2", "B2", "C2", "D2", "A5001", "D5001"]) {
    assert.equal(sheet[address].t, "s");
    assert.equal(sheet[address].z, "@");
  }
});

test("customer rows normalize mobiles and accept leap day and blank optional dates", async () => {
  const parsed = await service.buildPreview(workbookBuffer([
    [" Asha  Rao ", "+91 98765 43210", "02/29", ""],
  ]));
  assert.equal(parsed.rows[0].name, "Asha Rao");
  assert.equal(parsed.rows[0].mobile, "9876543210");
  assert.equal(parsed.rows[0].fullNumber, "919876543210");
  assert.equal(parsed.rows[0].birthdayMonthDay, "02/29");
  assert.equal(parsed.errors.length, 0);
});

test("invalid headers, malformed workbooks, impossible dates, and invalid mobiles are rejected or reported", async () => {
  await assert.rejects(service.buildPreview(workbookBuffer([["Name", "9876543210", "", ""]], ["Name", "Mobile", "Birthday", "Anniversary"])), /Expected headers/);
  await assert.rejects(service.buildPreview(Buffer.from("not an xlsx workbook")), /valid \.xlsx workbook|worksheet|Expected headers/);
  const parsed = await service.buildPreview(workbookBuffer([
    ["", "123", "02/30", "04/31"],
  ]));
  assert.equal(parsed.rows.length, 0);
  assert.equal(parsed.errors.length, 1);
  assert.match(parsed.errors[0].message, /Customer name is required/);
  assert.match(parsed.errors[0].message, /valid 10-digit Indian mobile/);
});

test("compatible duplicate rows consolidate and conflicting attributes skip the full mobile group", async () => {
  const compatible = await service.buildPreview(workbookBuffer([
    ["Asha", "9876543210", "02/29", ""],
    ["Asha", "9876543210", "", "12/15"],
  ]));
  assert.equal(compatible.duplicateRows, 1);
  assert.equal(compatible.rows.length, 1);
  assert.equal(compatible.rows[0].anniversaryMonthDay, "12/15");

  const conflict = await service.buildPreview(workbookBuffer([
    ["Asha", "9876543210", "02/29", ""],
    ["Different Name", "9876543210", "02/29", ""],
  ]));
  assert.equal(conflict.rows.length, 0);
  assert.equal(conflict.errors.length, 2);
  assert.match(conflict.errors[0].message, /Conflicting duplicate/);
});

test("5,000 rows are accepted and 5,001 rows are rejected", async () => {
  const makeRows = (count) => Array.from({ length: count }, (_, index) => [
    `Customer ${index}`,
    String(6000000000 + index),
    "",
    "",
  ]);
  const startedAt = Date.now();
  const accepted = await service.buildPreview(workbookBuffer(makeRows(5000)));
  assert.equal(accepted.totalRows, 5000);
  assert.equal(accepted.rows.length, 5000);
  assert.ok(Date.now() - startedAt < 10_000);
  await assert.rejects(service.buildPreview(workbookBuffer(makeRows(5001))), /maximum of 5000/);
});

test("confirmation tokens are unguessable, hashed, and tamper-evident", () => {
  const token = service.makeConfirmationToken();
  const hash = service.hashConfirmationToken(token);
  assert.notEqual(hash, token);
  assert.equal(service.confirmationTokenMatches(token, hash), true);
  assert.equal(service.confirmationTokenMatches(`${token}x`, hash), false);
});

test("import models retain bounded previews, immutable history shape, and source metadata", async () => {
  assert.ok(CustomerImportPreview.schema.indexes().some(([keys, options]) => keys.expiresAt === 1 && options.expireAfterSeconds === 0));
  assert.ok(CustomerImportBatch.schema.indexes().some(([keys]) => keys.previewId === 1));
  const profile = new VendorCustomerProfile({
    vendorId: "692403a24d4d3a1b6a7f0ae5",
    customerId: "690d8bf7a6dc67fbf8757111",
    associationSource: "EXCEL_IMPORT",
    sourceImportBatchId: "690d8bf7a6dc67fbf8757112",
  });
  await profile.validate();
  assert.equal(profile.associationSource, "EXCEL_IMPORT");
});

test("error report protects spreadsheet consumers from formula injection", () => {
  assert.equal(controller._private.csvCell("=HYPERLINK(\"bad\")"), '"\'=HYPERLINK(""bad"")"');
});

test("all customer import endpoints require admin impersonation before file parsing", () => {
  const routeSource = fs.readFileSync(path.join(__dirname, "../routes/vendorCustomerImportRoutes.js"), "utf8");
  const serverSource = fs.readFileSync(path.join(__dirname, "../server.js"), "utf8");
  assert.match(routeSource, /requireVendorSessionAuthMethod\("ADMIN_IMPERSONATION"\)/);
  assert.match(routeSource, /router\.post\("\/:vendorId\/preview", \.\.\.authorize, receiveWorkbook, previewCustomerImport\)/);
  for (const endpoint of ["template.xlsx", "history", "errors.csv", "preview", "confirm"]) assert.match(routeSource, new RegExp(endpoint.replace(".", "\\.")));
  assert.match(serverSource, /customer-import.*vendorCustomerImportRoutes/);
});

test("customer import production path has no billing, loyalty, membership, OTP, or messaging writes", () => {
  const source = fs.readFileSync(path.join(__dirname, "../services/customerImportService.js"), "utf8");
  assert.doesNotMatch(source, /Transaction\.(create|update|bulkWrite)/);
  assert.doesNotMatch(source, /LoyaltyLedger\.(create|update|bulkWrite)/);
  assert.doesNotMatch(source, /CustomerMembership\.(create|update|bulkWrite)/);
  assert.doesNotMatch(source, /sendOtp|sendWhatsApp|marketingConsent/i);
});

test("bounded import creates identities and missing-only profiles without overwriting source fields", async () => {
  const Customer = require("../models/Customer");
  const BillingSession = require("../models/BillingSession");
  const CustomerMembership = require("../models/CustomerMembership");
  const Enquiry = require("../models/Enquiry");
  const originals = {
    customerBulk: Customer.bulkWrite,
    customerFind: Customer.find,
    profileFind: VendorCustomerProfile.find,
    profileBulk: VendorCustomerProfile.bulkWrite,
    billingAggregate: BillingSession.aggregate,
    membershipDistinct: CustomerMembership.distinct,
    enquiryFind: Enquiry.find,
  };
  const customerId = "690d8bf7a6dc67fbf8757111";
  let capturedCustomerOperations = null;
  let capturedProfileOperations = null;
  let profileFindCalls = 0;
  Customer.bulkWrite = async (operations) => { capturedCustomerOperations = operations; };
  Customer.find = () => ({ select: () => ({ lean: async () => [{ _id: customerId, phone: "9876543210", fullNumber: "919876543210" }] }) });
  VendorCustomerProfile.find = () => {
    profileFindCalls += 1;
    if (profileFindCalls === 1) return { lean: async () => [] };
    return {
      select: () => ({ lean: async () => [{
        customerId,
        sourceImportBatchId: "690d8bf7a6dc67fbf8757112",
        lastEnrichedImportBatchId: null,
      }] }),
    };
  };
  BillingSession.aggregate = async () => [];
  CustomerMembership.distinct = async () => [];
  Enquiry.find = () => ({ select: () => ({ lean: async () => [] }) });
  VendorCustomerProfile.bulkWrite = async (operations) => { capturedProfileOperations = operations; };
  try {
    const counts = await service.importValidatedRows({
      vendorId: "692403a24d4d3a1b6a7f0ae5",
      batchId: "690d8bf7a6dc67fbf8757112",
      previewRows: [{
        rowNumber: 2,
        name: "Asha",
        mobile: "9876543210",
        fullNumber: "919876543210",
        birthdayMonthDay: "02/29",
        anniversaryMonthDay: "",
      }],
    });
    assert.equal(capturedCustomerOperations.length, 1);
    assert.equal(capturedCustomerOperations[0].updateOne.update.$setOnInsert.fullNumber, "919876543210");
    assert.equal(capturedProfileOperations.length, 1);
    const setStage = capturedProfileOperations[0].updateOne.update[0].$set;
    assert.equal(setStage.displayName.$cond[1], "Asha");
    assert.equal(setStage.associationSource.$cond[1], "EXCEL_IMPORT");
    assert.equal(counts.newVendorCustomers, 1);
    assert.equal(counts.failedRows, 0);
  } finally {
    Customer.bulkWrite = originals.customerBulk;
    Customer.find = originals.customerFind;
    VendorCustomerProfile.find = originals.profileFind;
    VendorCustomerProfile.bulkWrite = originals.profileBulk;
    BillingSession.aggregate = originals.billingAggregate;
    CustomerMembership.distinct = originals.membershipDistinct;
    Enquiry.find = originals.enquiryFind;
  }
});

test("server-derived admin identity ignores request body actor claims", () => {
  const actor = controller._private.actorFromRequest({
    body: { adminActorId: "forged", adminActorName: "Forged" },
    vendorSessionAuth: {
      sessionId: "session-1",
      session: { actorId: "real-admin", actorName: "Real Admin" },
    },
  });
  assert.deepEqual(actor, { actorId: "real-admin", actorName: "Real Admin", sessionId: "session-1" });
});

test("Quick Billing lookup queries imported profile names without a 1,000-profile cap", async () => {
  const Customer = require("../models/Customer");
  const vendorCustomerController = require("../controllers/vendorCustomerController");
  const originals = { customerFind: Customer.find, profileFind: VendorCustomerProfile.find };
  const customerId = "690d8bf7a6dc67fbf8757111";
  let profileQuery = null;
  VendorCustomerProfile.find = (query) => {
    profileQuery = query;
    return {
      select() { return this; },
      sort() { return this; },
      limit() { return this; },
      lean: async () => [{ customerId, displayName: "Imported Customer 4999", birthdayMonthDay: "", anniversaryMonthDay: "" }],
    };
  };
  Customer.find = () => ({ select: () => ({ lean: async () => [{ _id: customerId, phone: "9876543210", fullNumber: "919876543210" }] }) });
  try {
    const results = await vendorCustomerController._private.searchVendorCustomers({
      vendorId: "692403a24d4d3a1b6a7f0ae5",
      searchText: "Imported Customer",
      limit: 10,
    });
    assert.equal(results.length, 1);
    assert.equal(results[0].name, "Imported Customer 4999");
    assert.ok(profileQuery.$or[0].$and.length >= 2);
  } finally {
    Customer.find = originals.customerFind;
    VendorCustomerProfile.find = originals.profileFind;
  }
});

test("confirmation lookup is bound to vendor, admin actor, session and unexpired preview", async () => {
  const originalFindOne = CustomerImportPreview.findOne;
  let capturedQuery = null;
  CustomerImportPreview.findOne = (query) => {
    capturedQuery = query;
    return { select: () => ({ lean: async () => null }) };
  };
  try {
    const res = response();
    await controller.confirmCustomerImport({
      params: { vendorId: "692403a24d4d3a1b6a7f0ae5", previewId: "690d8bf7a6dc67fbf8757111" },
      vendorWriteAuth: { vendorId: "692403a24d4d3a1b6a7f0ae5" },
      vendorSessionAuth: { sessionId: "session-a", session: { actorId: "admin-a", actorName: "Admin A" } },
      body: { confirmationToken: "forged", confirmGenuineCustomers: true },
    }, res);
    assert.equal(res.statusCode, 404);
    assert.equal(String(capturedQuery.vendorId), "692403a24d4d3a1b6a7f0ae5");
    assert.equal(capturedQuery.adminActorId, "admin-a");
    assert.equal(capturedQuery.adminSessionId, "session-a");
    assert.ok(capturedQuery.expiresAt.$gt instanceof Date);
  } finally {
    CustomerImportPreview.findOne = originalFindOne;
  }
});

test("error report rejects malformed preview IDs before querying MongoDB", async () => {
  const originalFindOne = CustomerImportPreview.findOne;
  let queried = false;
  CustomerImportPreview.findOne = () => {
    queried = true;
    throw new Error("must not query");
  };
  try {
    const res = response();
    await controller.downloadCustomerImportErrors(
      { params: { previewId: "not-an-object-id" } },
      res
    );
    assert.equal(res.statusCode, 400);
    assert.equal(res.payload.message, "Invalid import preview");
    assert.equal(queried, false);
  } finally {
    CustomerImportPreview.findOne = originalFindOne;
  }
});

test("subsequent import reason is enforced by the backend before persistence", async () => {
  const originals = {
    previewFindOne: CustomerImportPreview.findOne,
    batchFind: CustomerImportBatch.find,
    batchFindOne: CustomerImportBatch.findOne,
  };
  const token = service.makeConfirmationToken();
  CustomerImportPreview.findOne = () => ({ select: () => ({ lean: async () => ({
    _id: "690d8bf7a6dc67fbf8757111",
    vendorId: "692403a24d4d3a1b6a7f0ae5",
    adminActorId: "admin-a",
    adminSessionId: "session-a",
    confirmationTokenHash: service.hashConfirmationToken(token),
    rows: [{ mobile: "9876543210" }],
  }) }) });
  CustomerImportBatch.find = () => ({
    select: () => ({
      sort: () => ({ lean: async () => [{ completedAt: new Date(), counts: { newVendorCustomers: 10 } }] }),
    }),
  });
  let persistenceReached = false;
  CustomerImportBatch.findOne = async () => { persistenceReached = true; return null; };
  try {
    const res = response();
    await controller.confirmCustomerImport({
      params: { vendorId: "692403a24d4d3a1b6a7f0ae5", previewId: "690d8bf7a6dc67fbf8757111" },
      vendorWriteAuth: { vendorId: "692403a24d4d3a1b6a7f0ae5" },
      vendorSessionAuth: { sessionId: "session-a", session: { actorId: "admin-a", actorName: "Admin A" } },
      body: { confirmationToken: token, confirmGenuineCustomers: true, reason: "" },
    }, res);
    assert.equal(res.statusCode, 400);
    assert.match(res.payload.message, /reason is required/i);
    assert.equal(persistenceReached, false);
  } finally {
    CustomerImportPreview.findOne = originals.previewFindOne;
    CustomerImportBatch.find = originals.batchFind;
    CustomerImportBatch.findOne = originals.batchFindOne;
  }
});
