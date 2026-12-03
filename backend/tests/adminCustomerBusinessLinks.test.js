const assert = require("node:assert/strict");
const test = require("node:test");
const mongoose = require("mongoose");
const {
  customerMobile,
  linkCustomersToBusinesses,
  loadAdminCustomersWithBusinesses,
  normalizeIndianMobile,
} = require("../services/adminCustomerBusinessLinkService");

process.env.JWT_SECRET = process.env.JWT_SECRET || "admin-customer-links-test-secret";

function id() {
  return new mongoose.Types.ObjectId();
}

test("Indian mobile normalization accepts complete supported formats only", () => {
  assert.equal(normalizeIndianMobile("+91 98765-43210"), "9876543210");
  assert.equal(normalizeIndianMobile("91 98765 43210"), "9876543210");
  assert.equal(normalizeIndianMobile("9876543210"), "9876543210");
  assert.equal(normalizeIndianMobile("876543210"), "");
  assert.equal(normalizeIndianMobile("1234567890"), "");
  assert.equal(customerMobile({ countryCode: "+91", phone: "98765 43210" }), "9876543210");
});

test("explicit customer relationships take priority over fallback phone matches", () => {
  const customerId = id();
  const explicitVendorId = id();
  const phoneOnlyVendorId = id();
  const [linked] = linkCustomersToBusinesses([{
    _id: customerId,
    fullNumber: "919876543210",
  }], [
    {
      source: "dummy",
      vendor: {
        _id: phoneOnlyVendorId,
        customerId: id(),
        phone: "+91 98765 43210",
        businessName: "Phone Match",
      },
    },
    {
      source: "dummy",
      vendor: {
        _id: explicitVendorId,
        customerId,
        phone: "9000000000",
        businessName: "Authoritative Salon",
        categoryId: { _id: id(), name: "Salon & Spa" },
        status: "Published",
      },
    },
  ]);
  assert.deepEqual(linked.linkedBusiness, {
    state: "LINKED",
    vendorId: String(explicitVendorId),
    source: "dummy",
    businessName: "Authoritative Salon",
    categoryName: "Salon & Spa",
    categoryId: String(linked.linkedBusiness.categoryId),
    businessStatus: "Published",
  });
});

test("phone fallback links one business and flags duplicate historical matches", () => {
  const firstCustomer = { _id: id(), fullNumber: "919876543210" };
  const secondCustomer = { _id: id(), fullNumber: "918765432109" };
  const noBusinessCustomer = { _id: id(), fullNumber: "917654321098" };
  const rows = linkCustomersToBusinesses(
    [firstCustomer, secondCustomer, noBusinessCustomer],
    [
      { source: "dummy", vendor: { _id: id(), phone: "9876543210", businessName: "One Salon", categoryId: { name: "Salon & Spa" }, status: "Inactive" } },
      { source: "dummy", vendor: { _id: id(), phone: "+91 87654 32109", businessName: "Duplicate One" } },
      { source: "legacy", vendor: { _id: id(), phone: "91-87654-32109", businessName: "Duplicate Two" } },
    ]
  );
  assert.equal(rows[0].linkedBusiness.businessName, "One Salon");
  assert.equal(rows[0].linkedBusiness.businessStatus, "Inactive");
  assert.deepEqual(rows[1].linkedBusiness, { state: "CONFLICT", matchCount: 2 });
  assert.deepEqual(rows[2].linkedBusiness, { state: "NONE" });
});

function queryResult(rows, observations = {}) {
  return {
    select(value) { observations.select = value; return this; },
    sort(value) { observations.sort = value; return this; },
    populate(path, fields) { observations.populate = { path, fields }; return this; },
    async lean() { return rows; },
  };
}

test("customer business loading uses fixed bulk queries and deterministic customer ordering", async () => {
  const customerId = id();
  const customerObservations = {};
  let dummyFindCount = 0;
  let legacyFindCount = 0;
  const rows = await loadAdminCustomersWithBusinesses({
    CustomerModel: {
      find() {
        return queryResult([{
          _id: customerId,
          countryCode: "91",
          phone: "9876543210",
          fullNumber: "919876543210",
        }], customerObservations);
      },
    },
    DummyVendorModel: {
      find(match) {
        dummyFindCount += 1;
        assert.equal(Array.isArray(match.$or), true);
        return queryResult([{
          _id: id(),
          customerId,
          phone: "9876543210",
          businessName: "Bulk Salon",
          categoryId: { _id: id(), name: "Salon & Spa" },
          status: "Published",
        }]);
      },
    },
    VendorModel: {
      find() {
        legacyFindCount += 1;
        return queryResult([]);
      },
    },
  });
  assert.deepEqual(customerObservations.sort, { createdAt: -1, _id: -1 });
  assert.equal(dummyFindCount, 1);
  assert.equal(legacyFindCount, 1);
  assert.equal(rows[0].linkedBusiness.businessName, "Bulk Salon");
});

test("customer business listing remains admin-only", async () => {
  const customerRoutes = require("../routes/customerRoutes");
  const route = customerRoutes.stack.find((entry) => entry.route?.path === "/" && entry.route?.methods?.get);
  assert.ok(route);
  const requireAdmin = route.route.stack[0].handle;
  const result = await new Promise((resolve, reject) => {
    const res = {
      statusCode: 200,
      status(code) { this.statusCode = code; return this; },
      json(payload) { resolve({ status: this.statusCode, payload }); },
    };
    try {
      requireAdmin({ headers: {} }, res, () => resolve({ status: 200, next: true }));
    } catch (error) {
      reject(error);
    }
  });
  assert.equal(result.status, 401);
  assert.equal(result.next, undefined);
});
