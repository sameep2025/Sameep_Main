const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const mongoose = require("mongoose");

const BillingSession = require("../models/BillingSession");
const {
  BillingOperatorAttributionError,
  attachBillingOperator,
  buildInternalBillingOperator,
  resolveBillingOperatorSnapshot,
} = require("../services/billingOperatorAttributionService");

const OWNER_ID = "690000000000000000000001";
const ADMIN_ID = "690000000000000000000002";
const STAFF_ID = "690000000000000000000003";
const VENDOR_ID = new mongoose.Types.ObjectId("690000000000000000000010");

test("owner OTP and Quick Login resolve from server session identity", async () => {
  for (const authMethod of ["OTP", "PASSCODE"]) {
    const snapshot = await resolveBillingOperatorSnapshot({
      vendorWriteAuth: { authType: "vendor", customerId: OWNER_ID },
      vendorSessionAuth: {
        customerId: OWNER_ID,
        authMethod,
        session: {
          authMethod,
          actorType: "OWNER",
          actorId: OWNER_ID,
          actorName: "Salon Owner",
        },
      },
    });
    assert.deepEqual(snapshot, {
      actorType: "OWNER",
      actorId: OWNER_ID,
      actorName: "Salon Owner",
      designation: "",
      authMethod,
    });
  }
});

test("legacy owner sessions resolve the authenticated customer without trusting request data", async () => {
  let queriedId = "";
  const snapshot = await resolveBillingOperatorSnapshot({
    vendorWriteAuth: { authType: "vendor", customerId: OWNER_ID },
    vendorSessionAuth: {
      customerId: OWNER_ID,
      authMethod: "OTP",
      session: { authMethod: "OTP" },
    },
    CustomerModel: {
      findById(id) {
        queriedId = String(id);
        return { lean: async () => ({ displayName: "Legacy Owner" }) };
      },
    },
  });
  assert.equal(queriedId, OWNER_ID);
  assert.equal(snapshot.actorName, "Legacy Owner");
  assert.equal(snapshot.actorId, OWNER_ID);
});

test("admin impersonation preserves the actual admin identity", async () => {
  const current = await resolveBillingOperatorSnapshot({
    vendorWriteAuth: { authType: "vendor", customerId: OWNER_ID },
    vendorSessionAuth: {
      authMethod: "ADMIN_IMPERSONATION",
      session: {
        authMethod: "ADMIN_IMPERSONATION",
        actorType: "ADMIN",
        actorId: ADMIN_ID,
        actorName: "admin@ynot.co.in",
      },
    },
  });
  assert.equal(current.actorType, "ADMIN");
  assert.equal(current.actorId, ADMIN_ID);
  assert.equal(current.actorName, "admin@ynot.co.in");

  const legacy = await resolveBillingOperatorSnapshot({
    vendorWriteAuth: { authType: "vendor", customerId: OWNER_ID },
    vendorSessionAuth: {
      authMethod: "ADMIN_IMPERSONATION",
      session: {
        authMethod: "ADMIN_IMPERSONATION",
        deviceInfo: `Admin handoff created by ${ADMIN_ID}`,
      },
    },
  });
  assert.equal(legacy.actorId, ADMIN_ID);
  assert.equal(legacy.actorName, "YNOT Admin");
});

test("staff passcode resolves the validated staff principal without trusting request data", async () => {
  const snapshot = await resolveBillingOperatorSnapshot({
    vendorWriteAuth: { authType: "vendor", customerId: "" },
    vendorSessionAuth: {
      authMethod: "STAFF_PASSCODE",
      session: {
        authMethod: "STAFF_PASSCODE",
        principalType: "STAFF",
        principalId: STAFF_ID,
        actorId: STAFF_ID,
        actorName: "Raju",
        actorDesignation: "Manager",
      },
    },
  });
  assert.deepEqual(snapshot, {
    actorType: "STAFF",
    actorId: STAFF_ID,
    actorName: "Raju",
    designation: "Manager",
    authMethod: "STAFF_PASSCODE",
  });

  await assert.rejects(
    resolveBillingOperatorSnapshot({
      vendorSessionAuth: {
        authMethod: "STAFF_PASSCODE",
        session: { authMethod: "STAFF_PASSCODE", principalType: "OWNER", actorName: "Forged" },
      },
    }),
    (error) => error instanceof BillingOperatorAttributionError
  );
});

test("direct server-validated admin context is supported and unsupported sessions fail closed", async () => {
  const directAdmin = await resolveBillingOperatorSnapshot({
    vendorWriteAuth: {
      authType: "admin",
      admin: { id: ADMIN_ID, email: "admin@ynot.co.in" },
    },
  });
  assert.equal(directAdmin.actorId, ADMIN_ID);
  assert.equal(directAdmin.authMethod, "ADMIN_IMPERSONATION");

  await assert.rejects(
    resolveBillingOperatorSnapshot({
      vendorWriteAuth: { authType: "vendor", customerId: OWNER_ID },
      vendorSessionAuth: { authMethod: "UNKNOWN", session: { authMethod: "UNKNOWN" } },
    }),
    (error) => error instanceof BillingOperatorAttributionError
  );
});

test("middleware ignores frontend actor fields and attaches only authenticated identity", async () => {
  const req = {
    body: { billedBy: { actorType: "ADMIN", actorId: "forged" } },
    vendorWriteAuth: { authType: "vendor", customerId: OWNER_ID },
    vendorSessionAuth: {
      customerId: OWNER_ID,
      authMethod: "PASSCODE",
      session: { authMethod: "PASSCODE", actorId: OWNER_ID, actorName: "Owner" },
    },
  };
  let nextCalled = false;
  await attachBillingOperator(req, {}, () => { nextCalled = true; });
  assert.equal(nextCalled, true);
  assert.equal(req.billingOperator.actorType, "OWNER");
  assert.equal(req.billingOperator.actorId, OWNER_ID);
});

test("BillingSession accepts immutable operator snapshots and legacy bills without them", () => {
  const current = new BillingSession({
    vendorId: VENDOR_ID,
    billedBy: {
      actorType: "ADMIN",
      actorId: ADMIN_ID,
      actorName: "admin@ynot.co.in",
      designation: "",
      authMethod: "ADMIN_IMPERSONATION",
    },
  });
  const historical = new BillingSession({ vendorId: VENDOR_ID });
  assert.equal(current.validateSync(), undefined);
  assert.equal(historical.validateSync(), undefined);
  assert.equal(typeof BillingSession.schema.path("billedBy").options.immutable, "function");
});

function castBillingUpdate(filter, update) {
  const query = BillingSession.findOneAndUpdate(filter, update, { new: true });
  return query._castUpdate(query.getUpdate());
}

test("Mongoose casting allows billedBy only during the atomic ACTIVE to COMPLETED transition", () => {
  const owner = {
    actorType: "OWNER",
    actorId: OWNER_ID,
    actorName: "Salon Owner",
    designation: "",
    authMethod: "OTP",
  };

  const completion = castBillingUpdate(
    { _id: new mongoose.Types.ObjectId(), status: "ACTIVE" },
    { $set: { status: "COMPLETED", billedBy: owner } }
  );
  assert.equal(completion.$set.billedBy.actorId, OWNER_ID);

  const repeatedCompletion = castBillingUpdate(
    { _id: new mongoose.Types.ObjectId(), status: "COMPLETED" },
    { $set: { status: "COMPLETED", billedBy: { ...owner, actorId: ADMIN_ID } } }
  );
  assert.equal(repeatedCompletion.$set.billedBy, undefined);

  const activeEdit = castBillingUpdate(
    { _id: new mongoose.Types.ObjectId(), status: "ACTIVE" },
    { $set: { billedBy: owner } }
  );
  assert.equal(activeEdit.$set, undefined);

  const removal = castBillingUpdate(
    { _id: new mongoose.Types.ObjectId(), status: "COMPLETED" },
    { $unset: { billedBy: 1 } }
  );
  assert.equal(removal.$unset, undefined);
});

test("internal bill lists serialize owner, admin, staff and historical operator snapshots", () => {
  assert.deepEqual(buildInternalBillingOperator(null), null);
  assert.deepEqual(
    buildInternalBillingOperator({
      actorType: "OWNER",
      actorId: OWNER_ID,
      actorName: "Salon Owner",
      designation: "Owner",
      authMethod: "OTP",
    }),
    {
      actorType: "OWNER",
      actorId: OWNER_ID,
      actorName: "Salon Owner",
      designation: "Owner",
      authMethod: "OTP",
    }
  );
  assert.equal(
    buildInternalBillingOperator({
      actorType: "STAFF",
      actorId: STAFF_ID,
      actorName: "Raju",
      designation: "Manager",
      authMethod: "STAFF_PASSCODE",
    }).actorName,
    "Raju"
  );

  const registeredCustomer = fs.readFileSync(
    path.resolve(__dirname, "../controllers/vendorCustomerController.js"),
    "utf8"
  );
  const walkIn = fs.readFileSync(
    path.resolve(__dirname, "../controllers/billingController.js"),
    "utf8"
  );
  const revenue = fs.readFileSync(
    path.resolve(__dirname, "../controllers/vendorDashboardController.js"),
    "utf8"
  );
  const todayRevenue = fs.readFileSync(
    path.resolve(__dirname, "../controllers/vendorBillingController.js"),
    "utf8"
  );

  assert.match(registeredCustomer, /billedBy: buildInternalBillingOperator\(bill\.billedBy\)/);
  assert.match(walkIn, /function buildVendorBillListItem[\s\S]*billedBy: buildInternalBillingOperator\(bill\.billedBy\)/);
  assert.match(revenue, /billedBy: buildInternalBillingOperator\(bill\.billedBy\)/);
  assert.match(todayRevenue, /billedBy: buildInternalBillingOperator\(bill\.billedBy\)/);
});

test("completion writes only server operator data and public bill response remains private", () => {
  const controller = fs.readFileSync(
    path.resolve(__dirname, "../controllers/billingController.js"),
    "utf8"
  );
  const publicStart = controller.indexOf("async function buildPublicBillResponse");
  const publicEnd = controller.indexOf("function toSafeNumber", publicStart);
  const vendorStart = controller.indexOf("async function buildVendorHistoricalBillResponse");
  const vendorEnd = controller.indexOf("function buildVendorBillListItem", vendorStart);
  const completionStart = controller.indexOf("exports.completeBillingSession");

  assert.doesNotMatch(controller.slice(publicStart, publicEnd), /billedBy/);
  assert.match(
    controller.slice(vendorStart, vendorEnd),
    /billedBy: buildInternalBillingOperator\(bill\.billedBy\)/
  );
  assert.match(controller.slice(completionStart), /req\.billingOperator \? \{ billedBy: req\.billingOperator \}/);
  assert.match(
    controller.slice(completionStart),
    /findOneAndUpdate\(\s*\{ _id: billingId, status: "ACTIVE" \}/
  );
  assert.doesNotMatch(controller.slice(completionStart), /req\.body\.billedBy/);
});
