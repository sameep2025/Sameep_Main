const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const BillingSession = require("../models/BillingSession");
const CustomerMembership = require("../models/CustomerMembership");
const Enquiry = require("../models/Enquiry");
const VendorCustomerProfile = require("../models/VendorCustomerProfile");
const controller = require("../controllers/vendorCustomerController");
const directoryService = require("../services/vendorCustomerDirectoryService");

const VENDOR_A = "692403a24d4d3a1b6a7f0ae5";
const CUSTOMER_A = "690d8bf7a6dc67fbf8757111";
const CUSTOMER_B = "690d8bf7a6dc67fbf8757112";
const CUSTOMER_C = "690d8bf7a6dc67fbf8757113";

function response() {
  return {
    statusCode: 200,
    payload: null,
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.payload = payload; return this; },
  };
}

function fixture() {
  return {
    profiles: [{
      customerId: CUSTOMER_A,
      displayName: "  Asha Profile  ",
      birthdayMonthDay: "02/29",
      anniversaryMonthDay: "",
    }],
    bills: [
      { _id: CUSTOMER_A, name: "Old Asha", phone: "9876543210" },
      { _id: CUSTOMER_B, name: "Bina Bill", phone: "9876543211" },
    ],
    memberships: [
      { _id: CUSTOMER_A, phone: "9876543210" },
      { _id: CUSTOMER_C, phone: "9876543212" },
    ],
    appointments: [
      { customerId: CUSTOMER_B, phone: "9876543211", appointment: { customerName: "Bina Appointment" } },
      { customerId: "", phone: "9876543213", appointment: { customerName: "Charu Appointment" } },
    ],
    customers: [
      { _id: CUSTOMER_A, phone: "9876543210", fullNumber: "919876543210" },
      { _id: CUSTOMER_B, phone: "9876543211", fullNumber: "919876543211" },
      { _id: CUSTOMER_C, phone: "9876543212", fullNumber: "919876543212" },
    ],
  };
}

test("directory includes every approved association source and deduplicates customers", () => {
  const rows = directoryService._private.assembleVendorCustomerDirectory(fixture());
  assert.equal(rows.length, 4);

  const asha = rows.find((row) => row.customerId === CUSTOMER_A);
  assert.equal(asha.name, "Asha Profile");
  assert.equal(asha.birthdayMonthDay, "02/29");
  assert.equal(asha.hasProfile, true);

  assert.equal(rows.find((row) => row.customerId === CUSTOMER_B).name, "Bina Bill");
  assert.equal(rows.find((row) => row.customerId === CUSTOMER_C).phone, "9876543212");
  assert.equal(rows.find((row) => row.associationKey === "phone:9876543213").name, "Charu Appointment");
});

test("anonymous and unassociated global customers are excluded", () => {
  const data = fixture();
  data.bills.push({ _id: null, name: "Walk-in", phone: "" });
  data.customers.push({ _id: "690d8bf7a6dc67fbf8757199", phone: "9999999999" });
  const rows = directoryService._private.assembleVendorCustomerDirectory(data);
  assert.equal(rows.some((row) => row.phone === "9999999999"), false);
  assert.equal(rows.some((row) => row.name === "Walk-in"), false);
});

test("search, stable name sorting, pagination, and totals are deterministic", () => {
  const rows = directoryService._private.assembleVendorCustomerDirectory(fixture());
  const firstPage = directoryService._private.filterAndPageDirectory(rows, { limit: 2, offset: 0 });
  assert.deepEqual(firstPage.items.map((row) => row.name), ["Asha Profile", "Bina Bill"]);
  assert.equal(firstPage.pagination.total, 4);
  assert.equal(firstPage.pagination.hasMore, true);
  assert.equal(firstPage.pagination.nextOffset, 2);

  const byName = directoryService._private.filterAndPageDirectory(rows, { search: "  bina  " });
  assert.equal(byName.pagination.total, 1);
  assert.equal(byName.items[0].customerId, CUSTOMER_B);

  const byMobile = directoryService._private.filterAndPageDirectory(rows, { search: "43213" });
  assert.equal(byMobile.pagination.total, 1);
  assert.equal(byMobile.items[0].phone, "9876543213");
});

test("large directories page without N+1 behavior in the pure directory stage", () => {
  const profiles = Array.from({ length: 5000 }, (_, index) => {
    const id = `690d8bf7a6dc${index.toString(16).padStart(12, "0")}`.slice(0, 24);
    return { customerId: id, displayName: `Customer ${String(index).padStart(4, "0")}` };
  });
  const customers = profiles.map((profile, index) => ({
    _id: profile.customerId,
    phone: String(9000000000 + index),
  }));
  const rows = directoryService._private.assembleVendorCustomerDirectory({ profiles, customers });
  const page = directoryService._private.filterAndPageDirectory(rows, { limit: 20, offset: 4980 });
  assert.equal(page.pagination.total, 5000);
  assert.equal(page.items.length, 20);
  assert.equal(page.pagination.hasMore, false);
});

test("directory edit rejects a customer without a vendor association before writing", async () => {
  const originals = {
    profileExists: VendorCustomerProfile.exists,
    billExists: BillingSession.exists,
    membershipExists: CustomerMembership.exists,
    enquiryExists: Enquiry.exists,
    profileUpdate: VendorCustomerProfile.findOneAndUpdate,
  };
  let writeCalled = false;
  VendorCustomerProfile.exists = async () => null;
  BillingSession.exists = async () => null;
  CustomerMembership.exists = async () => null;
  Enquiry.exists = async () => null;
  VendorCustomerProfile.findOneAndUpdate = () => { writeCalled = true; };

  const Customer = require("../models/Customer");
  const originalCustomerFindById = Customer.findById;
  Customer.findById = () => ({
    lean: async () => ({ _id: CUSTOMER_A, phone: "9876543210", fullNumber: "919876543210" }),
  });
  try {
    const res = response();
    await controller.updateVendorCustomerDirectoryProfile({
      vendorWriteAuth: { vendorId: VENDOR_A },
      body: { customerId: CUSTOMER_A, name: "Updated" },
    }, res);
    assert.equal(res.statusCode, 404);
    assert.equal(writeCalled, false);
  } finally {
    Customer.findById = originalCustomerFindById;
    VendorCustomerProfile.exists = originals.profileExists;
    BillingSession.exists = originals.billExists;
    CustomerMembership.exists = originals.membershipExists;
    Enquiry.exists = originals.enquiryExists;
    VendorCustomerProfile.findOneAndUpdate = originals.profileUpdate;
  }
});

test("directory edit creates a vendor profile for an associated legacy customer and supports clearing", async () => {
  const Customer = require("../models/Customer");
  const originals = {
    customerFindById: Customer.findById,
    profileExists: VendorCustomerProfile.exists,
    billExists: BillingSession.exists,
    membershipExists: CustomerMembership.exists,
    enquiryExists: Enquiry.exists,
    profileUpdate: VendorCustomerProfile.findOneAndUpdate,
  };
  let capturedUpdate = null;
  Customer.findById = () => ({
    lean: async () => ({ _id: CUSTOMER_B, phone: "9876543211", fullNumber: "919876543211" }),
  });
  VendorCustomerProfile.exists = async () => null;
  BillingSession.exists = async () => ({ _id: "bill" });
  CustomerMembership.exists = async () => null;
  Enquiry.exists = async () => null;
  VendorCustomerProfile.findOneAndUpdate = (query, update, options) => {
    capturedUpdate = { query, update, options };
    return {
      lean: async () => ({
        customerId: CUSTOMER_B,
        displayName: "Bina Updated",
        birthdayMonthDay: "",
        anniversaryMonthDay: "02/29",
      }),
    };
  };

  try {
    const res = response();
    await controller.updateVendorCustomerDirectoryProfile({
      vendorWriteAuth: { vendorId: VENDOR_A },
      body: {
        customerId: CUSTOMER_B,
        name: "Bina Updated",
        birthdayMonthDay: "",
        anniversaryMonthDay: "02/29",
      },
    }, res);
    assert.equal(res.statusCode, 200);
    assert.equal(String(capturedUpdate.query.vendorId), VENDOR_A);
    assert.deepEqual(capturedUpdate.update.$set, {
      displayName: "Bina Updated",
      birthdayMonthDay: "",
      anniversaryMonthDay: "02/29",
    });
    assert.equal(capturedUpdate.options.upsert, true);
    assert.equal(capturedUpdate.options.runValidators, true);
    assert.equal(res.payload.data.name, "Bina Updated");
  } finally {
    Customer.findById = originals.customerFindById;
    VendorCustomerProfile.exists = originals.profileExists;
    BillingSession.exists = originals.billExists;
    CustomerMembership.exists = originals.membershipExists;
    Enquiry.exists = originals.enquiryExists;
    VendorCustomerProfile.findOneAndUpdate = originals.profileUpdate;
  }
});

test("directory routes are authenticated and use the dedicated handlers", () => {
  const source = fs.readFileSync(path.join(__dirname, "../routes/vendorCustomerRoutes.js"), "utf8");
  assert.match(source, /router\.get\([\s\S]*"\/customer-directory"[\s\S]*requireVendorAccessFromExistingAuth\(resolveVendorQueryId\)[\s\S]*getVendorCustomerDirectory/);
  assert.match(source, /router\.patch\([\s\S]*"\/customer-directory"[\s\S]*requireVendorAccessFromExistingAuth\(resolveVendorBodyOrQueryId\)[\s\S]*updateVendorCustomerDirectoryProfile/);
});

test("association queries exclude cancelled bills and enquiry-only contacts", () => {
  const source = fs.readFileSync(path.join(__dirname, "../services/vendorCustomerDirectoryService.js"), "utf8");
  assert.match(source, /status:\s*"COMPLETED"/);
  assert.match(source, /"appointment\.status":\s*"CONFIRMED"/);
  assert.doesNotMatch(source, /status:\s*\{\s*\$in:\s*\["COMPLETED",\s*"CANCELLED"/);
});
