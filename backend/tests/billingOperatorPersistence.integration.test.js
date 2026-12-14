const assert = require("node:assert/strict");
const { after, before, test } = require("node:test");
const mongoose = require("mongoose");
const { MongoMemoryServer } = require("mongodb-memory-server");

const BillingSession = require("../models/BillingSession");

let mongoServer;

before(async () => {
  mongoServer = await MongoMemoryServer.create();
  await mongoose.connect(mongoServer.getUri(), {
    dbName: "billing-operator-attribution-tests",
  });
});

after(async () => {
  if (mongoose.connection.readyState !== 0) {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  }
  if (mongoServer) await mongoServer.stop();
});

function actor(authMethod) {
  if (authMethod === "ADMIN_IMPERSONATION") {
    return {
      actorType: "ADMIN",
      actorId: "690000000000000000000002",
      actorName: "admin@ynot.co.in",
      designation: "",
      authMethod,
    };
  }
  if (authMethod === "STAFF_PASSCODE") {
    return {
      actorType: "STAFF",
      actorId: "690000000000000000000003",
      actorName: "Raju",
      designation: "Manager",
      authMethod,
    };
  }
  return {
    actorType: "OWNER",
    actorId: "690000000000000000000001",
    actorName: "Salon Owner",
    designation: "",
    authMethod,
  };
}

async function createActiveBill() {
  return BillingSession.create({
    vendorId: new mongoose.Types.ObjectId(),
    status: "ACTIVE",
  });
}

async function completeBill(id, billedBy) {
  return BillingSession.findOneAndUpdate(
    { _id: id, status: "ACTIVE" },
    { $set: { status: "COMPLETED", completedAt: new Date(), billedBy } },
    { new: true, runValidators: true }
  ).lean();
}

test("ACTIVE to COMPLETED persists Owner, Admin and Staff attribution", async () => {
  for (const authMethod of ["OTP", "PASSCODE", "ADMIN_IMPERSONATION", "STAFF_PASSCODE"]) {
    const bill = await createActiveBill();
    const completed = await completeBill(bill._id, actor(authMethod));

    assert.equal(completed.status, "COMPLETED");
    assert.equal(completed.billedBy.authMethod, authMethod);
    const expectedType = authMethod === "ADMIN_IMPERSONATION"
      ? "ADMIN"
      : authMethod === "STAFF_PASSCODE" ? "STAFF" : "OWNER";
    assert.equal(completed.billedBy.actorType, expectedType);
  }
});

test("repeated completion, cancellation and ordinary updates preserve the original operator", async () => {
  const bill = await createActiveBill();
  const original = actor("OTP");
  const completed = await completeBill(bill._id, original);
  assert.equal(completed.billedBy.actorId, original.actorId);

  const repeated = await completeBill(bill._id, actor("ADMIN_IMPERSONATION"));
  assert.equal(repeated, null);

  await BillingSession.findByIdAndUpdate(bill._id, {
    $set: {
      status: "CANCELLED",
      cancelledAt: new Date(),
      billedBy: actor("ADMIN_IMPERSONATION"),
    },
  });
  await BillingSession.findByIdAndUpdate(bill._id, { $unset: { billedBy: 1 } });

  const documentUpdate = await BillingSession.findById(bill._id);
  documentUpdate.billedBy = actor("ADMIN_IMPERSONATION");
  await documentUpdate.save();

  const afterUpdates = await BillingSession.findById(bill._id).lean();
  assert.equal(afterUpdates.status, "CANCELLED");
  assert.equal(afterUpdates.billedBy.actorId, original.actorId);
  assert.equal(afterUpdates.billedBy.authMethod, "OTP");
});

test("replacement operations cannot modify or remove billedBy", async () => {
  const bill = await createActiveBill();
  await completeBill(bill._id, actor("PASSCODE"));

  await assert.rejects(
    BillingSession.replaceOne(
      { _id: bill._id },
      { vendorId: bill.vendorId, status: "COMPLETED" }
    ),
    (error) => error?.code === "billing_session_replacement_forbidden"
  );
  await assert.rejects(
    BillingSession.findOneAndReplace(
      { _id: bill._id },
      {
        vendorId: bill.vendorId,
        status: "COMPLETED",
        billedBy: actor("ADMIN_IMPERSONATION"),
      }
    ),
    (error) => error?.code === "billing_session_replacement_forbidden"
  );

  const persisted = await BillingSession.findById(bill._id).lean();
  assert.equal(persisted.billedBy.authMethod, "PASSCODE");
});

test("historical bills without billedBy remain valid and unchanged", async () => {
  const historical = await BillingSession.create({
    vendorId: new mongoose.Types.ObjectId(),
    status: "COMPLETED",
  });

  await BillingSession.findByIdAndUpdate(historical._id, {
    $set: { status: "CANCELLED", cancelledAt: new Date() },
  });
  const persisted = await BillingSession.findById(historical._id).lean();
  assert.equal(persisted.status, "CANCELLED");
  assert.equal(persisted.billedBy, undefined);
});
