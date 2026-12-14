const assert = require("node:assert/strict");
const test = require("node:test");
const jwt = require("jsonwebtoken");

const originalJwtSecret = process.env.JWT_SECRET;
const JWT_SECRET = "customer-profile-attributes-test-secret";
process.env.JWT_SECRET = JWT_SECRET;

const Customer = require("../models/Customer");
const DummyVendor = require("../models/DummyVendor");
const Session = require("../models/Session");
const Vendor = require("../models/Vendor");
const VendorCustomerProfile = require("../models/VendorCustomerProfile");
const controller = require("../controllers/vendorCustomerController");
const { requireVendorAccessFromExistingAuth } = require("../utils/vendorWriteAuth");
const {
  isValidCustomerMonthDay,
  validateOptionalCustomerMonthDay,
} = require("../utils/customerOccasionDate");

const VENDOR_A = "692403a24d4d3a1b6a7f0ae5";
const VENDOR_B = "692403a24d4d3a1b6a7f0ae6";
const CUSTOMER_ID = "690d8bf7a6dc67fbf8757115";
const SESSION_ID = "690d8bf7a6dc67fbf8757116";
const originalAuthMocks = {
  sessionFindOne: Session.findOne,
  dummyVendorExists: DummyVendor.exists,
  vendorExists: Vendor.exists,
};

test.after(() => {
  Session.findOne = originalAuthMocks.sessionFindOne;
  DummyVendor.exists = originalAuthMocks.dummyVendorExists;
  Vendor.exists = originalAuthMocks.vendorExists;
  if (originalJwtSecret === undefined) delete process.env.JWT_SECRET;
  else process.env.JWT_SECRET = originalJwtSecret;
});

function mockResponse() {
  return {
    statusCode: 200,
    payload: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.payload = payload;
      return this;
    },
  };
}

test("MM/DD validation accepts leap day and rejects impossible dates", () => {
  for (const value of ["", "01/01", "02/29", "11/22", "12/31"]) {
    assert.equal(isValidCustomerMonthDay(value), true, value);
  }
  for (const value of ["2/29", "02/30", "04/31", "13/01", "00/10", "11/00"]) {
    assert.equal(isValidCustomerMonthDay(value), false, value);
  }
  assert.deepEqual(validateOptionalCustomerMonthDay(null, "Birthday"), {
    ok: true,
    value: "",
  });
});

test("VendorCustomerProfile remains backward compatible and validates new attributes", async () => {
  const legacy = new VendorCustomerProfile({ vendorId: VENDOR_A, customerId: CUSTOMER_ID });
  await legacy.validate();
  assert.equal(legacy.birthdayMonthDay, "");
  assert.equal(legacy.anniversaryMonthDay, "");

  const valid = new VendorCustomerProfile({
    vendorId: VENDOR_A,
    customerId: CUSTOMER_ID,
    birthdayMonthDay: "02/29",
    anniversaryMonthDay: "04/30",
  });
  await valid.validate();

  const invalid = new VendorCustomerProfile({
    vendorId: VENDOR_A,
    customerId: CUSTOMER_ID,
    birthdayMonthDay: "02/30",
  });
  await assert.rejects(invalid.validate(), /Birthday must be a valid date/);
});

test("profile PATCH builder preserves omitted fields and supports explicit clearing", () => {
  const { buildCustomerProfileUpdates } = controller._private;
  assert.deepEqual(buildCustomerProfileUpdates({ name: "  Reena  " }), {
    ok: true,
    updates: { displayName: "Reena" },
  });
  assert.deepEqual(buildCustomerProfileUpdates({ birthdayMonthDay: "03/15" }), {
    ok: true,
    updates: { birthdayMonthDay: "03/15" },
  });
  assert.deepEqual(buildCustomerProfileUpdates({ anniversaryMonthDay: "" }), {
    ok: true,
    updates: { anniversaryMonthDay: "" },
  });
  assert.equal(buildCustomerProfileUpdates({ birthdayMonthDay: "04/31" }).ok, false);
  assert.equal(buildCustomerProfileUpdates({ unexpected: "value" }).ok, false);
});

test("profile PATCH uses authenticated vendor and writes only intended changes", async () => {
  const originals = {
    findById: Customer.findById,
    findOneAndUpdate: VendorCustomerProfile.findOneAndUpdate,
  };
  let captured = null;
  Customer.findById = () => ({ lean: async () => ({ _id: CUSTOMER_ID, phone: "9876543210" }) });
  VendorCustomerProfile.findOneAndUpdate = (query, update, options) => {
    captured = { query, update, options };
    return {
      lean: async () => ({
        vendorId: VENDOR_A,
        customerId: CUSTOMER_ID,
        displayName: "Existing Name",
        birthdayMonthDay: "03/15",
        anniversaryMonthDay: "",
      }),
    };
  };

  try {
    const req = {
      vendorWriteAuth: { vendorId: VENDOR_A },
      body: {
        vendorId: VENDOR_B,
        customerId: CUSTOMER_ID,
        birthdayMonthDay: "03/15",
      },
    };
    const res = mockResponse();
    await controller.updateVendorCustomerName(req, res);

    assert.equal(res.statusCode, 200);
    assert.equal(captured.query.vendorId, VENDOR_A);
    assert.deepEqual(captured.update.$set, { birthdayMonthDay: "03/15" });
    assert.equal(captured.update.$set.displayName, undefined);
    assert.equal(captured.options.runValidators, true);
    assert.equal(res.payload.data.anniversaryMonthDay, "");
  } finally {
    Customer.findById = originals.findById;
    VendorCustomerProfile.findOneAndUpdate = originals.findOneAndUpdate;
  }
});

test("invalid profile attributes are rejected before persistence", async () => {
  const original = VendorCustomerProfile.findOneAndUpdate;
  let writeCalled = false;
  VendorCustomerProfile.findOneAndUpdate = () => {
    writeCalled = true;
  };
  try {
    const req = {
      vendorWriteAuth: { vendorId: VENDOR_A },
      body: { vendorId: VENDOR_A, customerId: CUSTOMER_ID, birthdayMonthDay: "02/30" },
    };
    const res = mockResponse();
    await controller.updateVendorCustomerName(req, res);
    assert.equal(res.statusCode, 400);
    assert.equal(writeCalled, false);
  } finally {
    VendorCustomerProfile.findOneAndUpdate = original;
  }
});

test("profile lookup returns only the authenticated vendor's attributes for a shared mobile", async () => {
  const originals = {
    customerFindOne: Customer.findOne,
    profileFindOne: VendorCustomerProfile.findOne,
  };
  Customer.findOne = () => ({
    lean: async () => ({ _id: CUSTOMER_ID, phone: "9876543210", fullNumber: "919876543210" }),
  });
  VendorCustomerProfile.findOne = ({ vendorId }) => ({
    lean: async () =>
      String(vendorId) === VENDOR_A
        ? { displayName: "Vendor A Name", birthdayMonthDay: "03/15", anniversaryMonthDay: "" }
        : { displayName: "Vendor B Name", birthdayMonthDay: "", anniversaryMonthDay: "11/22" },
  });

  try {
    const aRes = mockResponse();
    await controller.getVendorCustomerProfile(
      { vendorWriteAuth: { vendorId: VENDOR_A }, query: { vendorId: VENDOR_A, phone: "9876543210" } },
      aRes
    );
    const bRes = mockResponse();
    await controller.getVendorCustomerProfile(
      { vendorWriteAuth: { vendorId: VENDOR_B }, query: { vendorId: VENDOR_B, phone: "+91 98765 43210" } },
      bRes
    );

    assert.deepEqual(aRes.payload.data, {
      customerId: CUSTOMER_ID,
      phone: "9876543210",
      fullNumber: "919876543210",
      name: "Vendor A Name",
      birthdayMonthDay: "03/15",
      anniversaryMonthDay: "",
    });
    assert.equal(bRes.payload.data.name, "Vendor B Name");
    assert.equal(bRes.payload.data.birthdayMonthDay, "");
    assert.equal(bRes.payload.data.anniversaryMonthDay, "11/22");
  } finally {
    Customer.findOne = originals.customerFindOne;
    VendorCustomerProfile.findOne = originals.profileFindOne;
  }
});

test("resolving a mobile does not create a vendor-customer profile", async () => {
  const originals = {
    customerFindOne: Customer.findOne,
    profileFindOneAndUpdate: VendorCustomerProfile.findOneAndUpdate,
  };
  let profileWriteCalled = false;
  Customer.findOne = () => ({
    lean: async () => ({ _id: CUSTOMER_ID, phone: "9876543210", fullNumber: "919876543210" }),
  });
  VendorCustomerProfile.findOneAndUpdate = () => {
    profileWriteCalled = true;
  };

  try {
    const res = mockResponse();
    await controller.resolveVendorCustomer(
      { body: { vendorId: VENDOR_A, phone: "+91 98765 43210" } },
      res
    );
    assert.equal(res.statusCode, 200);
    assert.equal(res.payload.data.customerId, CUSTOMER_ID);
    assert.equal(profileWriteCalled, false);
  } finally {
    Customer.findOne = originals.customerFindOne;
    VendorCustomerProfile.findOneAndUpdate = originals.profileFindOneAndUpdate;
  }
});

test("customer profile authorization rejects a session for another vendor", async () => {
  Session.findOne = () => ({
    sort() {
      return this;
    },
    lean: async () => ({
      _id: SESSION_ID,
      userId: CUSTOMER_ID,
      vendorId: VENDOR_A,
      authMethod: "OTP",
      isActive: true,
      expiryTime: new Date(Date.now() + 60_000),
    }),
  });
  DummyVendor.exists = async () => true;
  Vendor.exists = async () => false;
  const token = jwt.sign(
    { customerId: CUSTOMER_ID, vendorId: VENDOR_A, sessionId: SESSION_ID },
    JWT_SECRET
  );

  const result = await new Promise((resolve) => {
    const req = {
      headers: { authorization: `Bearer ${token}` },
      body: { vendorId: VENDOR_B },
    };
    const res = {
      statusCode: 200,
      status(code) {
        this.statusCode = code;
        return this;
      },
      json(payload) {
        resolve({ next: false, status: this.statusCode, payload });
      },
    };
    requireVendorAccessFromExistingAuth((request) => request.body.vendorId)(
      req,
      res,
      () => resolve({ next: true, status: 200 })
    );
  });

  assert.equal(result.next, false);
  assert.equal(result.status, 403);
  assert.equal(result.payload.code, "vendor_mismatch");
});
