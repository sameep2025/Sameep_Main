const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const jwt = require("jsonwebtoken");

const originalJwtSecret = process.env.JWT_SECRET;
const JWT_SECRET = "menu-excel-authorization-test-secret";
process.env.JWT_SECRET = JWT_SECRET;

const Session = require("../models/Session");
const DummyVendor = require("../models/DummyVendor");
const Vendor = require("../models/Vendor");
const {
  requireVendorParamWriteAccess,
  requireVendorSessionAuthMethod,
} = require("../utils/vendorWriteAuth");

const CUSTOMER_ID = "507f1f77bcf86cd799439201";
const VENDOR_ID = "507f1f77bcf86cd799439202";
const OTHER_VENDOR_ID = "507f1f77bcf86cd799439203";
const SESSION_ID = "507f1f77bcf86cd799439204";

function createResponse(resolve) {
  return {
    statusCode: 200,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      resolve({ next: false, status: this.statusCode, payload });
    },
  };
}

function runAuthorization({ authMethod, requestedVendorId = VENDOR_ID, token = "session" }) {
  return new Promise((resolve) => {
    const req = {
      headers: token ? { authorization: `Bearer ${token}` } : {},
      params: { vendorId: requestedVendorId },
      body: {},
    };
    const res = createResponse(resolve);
    const requireAdminImpersonation = requireVendorSessionAuthMethod("ADMIN_IMPERSONATION");

    Session.findOne = () => ({
      sort() {
        return this;
      },
      lean: async () => ({
        _id: SESSION_ID,
        userId: CUSTOMER_ID,
        vendorId: VENDOR_ID,
        isActive: true,
        expiryTime: new Date(Date.now() + 60_000),
        authMethod,
      }),
    });

    requireVendorParamWriteAccess()(req, res, () => {
      requireAdminImpersonation(req, res, () => resolve({ next: true, status: 200, req }));
    });
  });
}

const originalSessionFind = Session.findOne;
const originalDummyExists = DummyVendor.exists;
const originalVendorExists = Vendor.exists;

test.beforeEach(() => {
  DummyVendor.exists = async (query) =>
    String(query._id) === VENDOR_ID && String(query.customerId) === CUSTOMER_ID;
  Vendor.exists = async () => false;
});

test.after(() => {
  Session.findOne = originalSessionFind;
  DummyVendor.exists = originalDummyExists;
  Vendor.exists = originalVendorExists;
  if (originalJwtSecret === undefined) delete process.env.JWT_SECRET;
  else process.env.JWT_SECRET = originalJwtSecret;
});

test("Excel menu bulk routes require the admin impersonation guard before parsing", () => {
  const source = fs.readFileSync(
    path.join(__dirname, "../routes/vendorMenuRoutes.js"),
    "utf8"
  );

  assert.match(
    source,
    /"\/:vendorId\/import-excel",[\s\S]*?requireVendorParamWriteAccess\(\),[\s\S]*?requireAdminImpersonation,[\s\S]*?upload\.single\("file"\)/
  );
  assert.match(
    source,
    /"\/:vendorId\/save-tree",[\s\S]*?requireVendorParamWriteAccess\(\),[\s\S]*?requireAdminForExcelTree/
  );
  assert.match(source, /req\.body\?\.sourceType === "manual_upload"/);
  assert.match(source, /router\.post\("\/:vendorId\/nodes", requireVendorParamWriteAccess\(\)/);
});

test("ADMIN_IMPERSONATION can perform vendor-scoped Excel menu operations", async () => {
  const token = jwt.sign(
    { customerId: CUSTOMER_ID, vendorId: VENDOR_ID, sessionId: SESSION_ID },
    JWT_SECRET
  );
  const result = await runAuthorization({ authMethod: "ADMIN_IMPERSONATION", token });

  assert.equal(result.next, true);
  assert.equal(result.req.vendorSessionAuth.authMethod, "ADMIN_IMPERSONATION");
});

test("OTP, passcode, future staff, direct admin, and unauthenticated sessions cannot bulk import menus", async () => {
  for (const authMethod of ["OTP", "PASSCODE", "STAFF"]) {
    const token = jwt.sign(
      { customerId: CUSTOMER_ID, vendorId: VENDOR_ID, sessionId: SESSION_ID },
      JWT_SECRET
    );
    const result = await runAuthorization({ authMethod, token });
    assert.equal(result.status, 403, authMethod);
    assert.equal(result.payload.code, "auth_method_forbidden", authMethod);
  }

  const unauthenticated = await runAuthorization({ authMethod: "ADMIN_IMPERSONATION", token: "" });
  assert.equal(unauthenticated.status, 401);

  const directAdminToken = jwt.sign({ adminId: "ynot-admin" }, JWT_SECRET);
  const directAdmin = await runAuthorization({
    authMethod: "ADMIN_IMPERSONATION",
    token: directAdminToken,
  });
  assert.equal(directAdmin.status, 403);
  assert.equal(directAdmin.payload.code, "auth_method_forbidden");
});

test("admin impersonation cannot import a menu for another vendor", async () => {
  const token = jwt.sign(
    { customerId: CUSTOMER_ID, vendorId: VENDOR_ID, sessionId: SESSION_ID },
    JWT_SECRET
  );
  const result = await runAuthorization({
    authMethod: "ADMIN_IMPERSONATION",
    requestedVendorId: OTHER_VENDOR_ID,
    token,
  });

  assert.equal(result.status, 403);
  assert.equal(result.payload.code, "vendor_mismatch");
});
