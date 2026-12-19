const assert = require("node:assert/strict");
const { after, before, beforeEach, test } = require("node:test");
const mongoose = require("mongoose");
const { MongoMemoryReplSet } = require("mongodb-memory-server");

const BillingPayment = require("../models/BillingPayment");
const BillingSession = require("../models/BillingSession");
const billingSettlementController = require("../controllers/billingSettlementController");
const {
  buildInitialSettlement,
  createInitialBillingPayment,
  recordBillingPayment,
} = require("../services/billingSettlementService");

let replSet;

const actor = {
  actorType: "STAFF",
  actorId: "staff-1",
  actorName: "Raju",
  designation: "Manager",
  authMethod: "STAFF_PASSCODE",
};

async function createBill({ vendorId = new mongoose.Types.ObjectId(), outstandingPaise = 1000, status = "COMPLETED" } = {}) {
  return BillingSession.create({
    vendorId,
    status,
    completedAt: new Date(),
    totalAmount: 10,
    paymentTrackingVersion: 1,
    payablePaise: 1000,
    receivedPaise: 1000 - outstandingPaise,
    outstandingPaise,
    paymentStatus: outstandingPaise === 0 ? "PAID" : outstandingPaise === 1000 ? "UNPAID" : "PARTIALLY_PAID",
  });
}

function paymentInput(bill, overrides = {}) {
  return {
    vendorId: String(bill.vendorId),
    billingSessionId: String(bill._id),
    amountPaise: 400,
    paymentMode: "CASH",
    paymentBreakdown: { cashAmountPaise: 400, onlineAmountPaise: 0, cardAmountPaise: 0 },
    collectedBy: actor,
    idempotencyKey: "payment-1",
    ...overrides,
  };
}

function mockResponse() {
  return {
    statusCode: 200,
    body: null,
    status(value) { this.statusCode = value; return this; },
    json(value) { this.body = value; return this; },
  };
}

before(async () => {
  replSet = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: "wiredTiger" } });
  await mongoose.connect(replSet.getUri("ynot_billing_settlement_test"), {
    dbName: "ynot_billing_settlement_test",
    autoIndex: false,
  });
  await BillingSession.createCollection();
  await BillingPayment.createCollection();
  await BillingSession.createIndexes();
  await BillingPayment.createIndexes();
});

beforeEach(async () => {
  await BillingPayment.collection.deleteMany({});
  await BillingSession.collection.deleteMany({});
});

after(async () => {
  if (mongoose.connection.readyState) {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  }
  if (replSet) await replSet.stop();
});

test("records payments atomically and replays matching idempotency keys", async () => {
  const bill = await createBill();
  const first = await recordBillingPayment(paymentInput(bill));
  assert.equal(first.idempotentReplay, false);
  const replay = await recordBillingPayment(paymentInput(bill));
  assert.equal(replay.idempotentReplay, true);

  const storedBill = await BillingSession.findById(bill._id).lean();
  assert.equal(storedBill.receivedPaise, 400);
  assert.equal(storedBill.outstandingPaise, 600);
  assert.equal(storedBill.paymentStatus, "PARTIALLY_PAID");
  assert.equal(await BillingPayment.countDocuments({ billingSessionId: bill._id }), 1);

  await assert.rejects(
    recordBillingPayment(paymentInput(bill, {
      amountPaise: 300,
      paymentBreakdown: { cashAmountPaise: 300, onlineAmountPaise: 0, cardAmountPaise: 0 },
    })),
    (error) => error.code === "billing_payment_idempotency_conflict"
  );
});

test("initial full, partial and zero settlements persist atomically without duplicate ledger rows", async () => {
  for (const [receivedPaise, expectedPayments] of [[1000, 1], [400, 1], [0, 0]]) {
    const bill = await BillingSession.create({ vendorId: new mongoose.Types.ObjectId(), status: "ACTIVE" });
    const session = await mongoose.startSession();
    await session.withTransaction(async () => {
      const settlement = buildInitialSettlement({
        payablePaise: 1000,
        receivedPaise,
        ...(receivedPaise > 0 ? { paymentMode: "CASH" } : {}),
      });
      await BillingSession.findOneAndUpdate(
        { _id: bill._id, status: "ACTIVE" },
        { $set: { status: "COMPLETED", completedAt: new Date(), ...settlement, initialPayment: undefined } },
        { session, new: true }
      );
      await createInitialBillingPayment({
        vendorId: bill.vendorId,
        billingSessionId: bill._id,
        settlement,
        collectedBy: actor,
      }, { session });
      await createInitialBillingPayment({
        vendorId: bill.vendorId,
        billingSessionId: bill._id,
        settlement,
        collectedBy: actor,
      }, { session });
    });
    await session.endSession();
    const stored = await BillingSession.findById(bill._id).lean();
    assert.equal(stored.receivedPaise, receivedPaise);
    assert.equal(stored.outstandingPaise, 1000 - receivedPaise);
    assert.equal(await BillingPayment.countDocuments({ billingSessionId: bill._id }), expectedPayments);
  }
});

test("initial ledger failure rolls back the completed settlement transition", async () => {
  const bill = await BillingSession.create({ vendorId: new mongoose.Types.ObjectId(), status: "ACTIVE" });
  const settlement = buildInitialSettlement({ payablePaise: 1000, receivedPaise: 400, paymentMode: "CASH" });
  const session = await mongoose.startSession();
  await assert.rejects(session.withTransaction(async () => {
    await BillingSession.findOneAndUpdate(
      { _id: bill._id, status: "ACTIVE" },
      { $set: { status: "COMPLETED", ...settlement, initialPayment: undefined } },
      { session }
    );
    await createInitialBillingPayment({
      vendorId: bill.vendorId,
      billingSessionId: bill._id,
      settlement,
      collectedBy: actor,
    }, {
      session,
      BillingPaymentModel: {
        findOne: (...args) => BillingPayment.findOne(...args),
        create: async () => { throw new Error("initial ledger failure"); },
      },
    });
  }), /initial ledger failure/);
  await session.endSession();
  const stored = await BillingSession.findById(bill._id).lean();
  assert.equal(stored.status, "ACTIVE");
  assert.equal(stored.paymentTrackingVersion, undefined);
});

test("concurrent payments cannot over-collect", async () => {
  const bill = await createBill();
  const attempts = await Promise.allSettled([
    recordBillingPayment(paymentInput(bill, {
      amountPaise: 700,
      paymentBreakdown: { cashAmountPaise: 700, onlineAmountPaise: 0, cardAmountPaise: 0 },
      idempotencyKey: "concurrent-a",
    })),
    recordBillingPayment(paymentInput(bill, {
      amountPaise: 700,
      paymentBreakdown: { cashAmountPaise: 700, onlineAmountPaise: 0, cardAmountPaise: 0 },
      idempotencyKey: "concurrent-b",
    })),
  ]);
  assert.equal(attempts.filter((result) => result.status === "fulfilled").length, 1);
  assert.equal(attempts.filter((result) => result.status === "rejected").length, 1);
  const storedBill = await BillingSession.findById(bill._id).lean();
  assert.equal(storedBill.receivedPaise, 700);
  assert.equal(storedBill.outstandingPaise, 300);
  assert.equal(await BillingPayment.countDocuments({ billingSessionId: bill._id }), 1);
});

test("concurrent matching idempotency keys create one payment", async () => {
  const bill = await createBill();
  const [first, second] = await Promise.all([
    recordBillingPayment(paymentInput(bill, { idempotencyKey: "concurrent-replay" })),
    recordBillingPayment(paymentInput(bill, { idempotencyKey: "concurrent-replay" })),
  ]);
  assert.equal([first, second].filter((result) => result.idempotentReplay).length, 1);
  assert.equal(await BillingPayment.countDocuments({ billingSessionId: bill._id }), 1);
  const storedBill = await BillingSession.findById(bill._id).lean();
  assert.equal(storedBill.receivedPaise, 400);
  assert.equal(storedBill.outstandingPaise, 600);
});

test("ledger insertion failure rolls back the settlement summary", async () => {
  const bill = await createBill();
  const failingPaymentModel = {
    findOne: (...args) => BillingPayment.findOne(...args),
    create: async () => { throw new Error("injected ledger failure"); },
  };
  await assert.rejects(
    recordBillingPayment(paymentInput(bill), {
      dependencies: { BillingPaymentModel: failingPaymentModel },
    }),
    /injected ledger failure/
  );
  const storedBill = await BillingSession.findById(bill._id).lean();
  assert.equal(storedBill.receivedPaise, 0);
  assert.equal(storedBill.outstandingPaise, 1000);
});

test("rejects cancelled bills, overpayment and cross-vendor access", async () => {
  const cancelled = await createBill({ status: "CANCELLED" });
  await assert.rejects(
    recordBillingPayment(paymentInput(cancelled)),
    (error) => error.code === "billing_payment_cancelled"
  );

  const active = await createBill();
  await assert.rejects(
    recordBillingPayment(paymentInput(active, {
      amountPaise: 1001,
      paymentBreakdown: { cashAmountPaise: 1001, onlineAmountPaise: 0, cardAmountPaise: 0 },
    })),
    (error) => error.code === "payment_overpay"
  );
  await assert.rejects(
    recordBillingPayment(paymentInput(active, { vendorId: String(new mongoose.Types.ObjectId()) })),
    (error) => error.code === "billing_session_not_found"
  );
  assert.equal(await BillingPayment.countDocuments({}), 0);
});

test("identical idempotency keys remain isolated by bill", async () => {
  const firstBill = await createBill();
  const secondBill = await createBill({ vendorId: new mongoose.Types.ObjectId() });
  await recordBillingPayment(paymentInput(firstBill, { idempotencyKey: "shared-key" }));
  await recordBillingPayment(paymentInput(secondBill, { idempotencyKey: "shared-key" }));
  assert.equal(await BillingPayment.countDocuments({}), 2);
});

test("payment ledger rejects document, query update and delete mutations", async () => {
  const bill = await createBill();
  const result = await recordBillingPayment(paymentInput(bill));
  result.payment.amountPaise = 1;
  await assert.rejects(
    result.payment.save(),
    (error) => error.code === "billing_payment_immutable"
  );
  await assert.rejects(
    BillingPayment.updateOne({ _id: result.payment._id }, { $set: { amountPaise: 1 } }),
    (error) => error.code === "billing_payment_immutable"
  );
  await assert.rejects(
    BillingPayment.deleteOne({ _id: result.payment._id }),
    (error) => error.code === "billing_payment_immutable"
  );
  assert.equal(await BillingPayment.countDocuments({}), 1);
});

test("outstanding APIs list, search, show history and collect with authenticated identity", async () => {
  const bill = await createBill();
  await BillingSession.findByIdAndUpdate(bill._id, {
    $set: { customerNameSnapshot: "Test Customer", customerPhoneSnapshot: "919999999999" },
  });

  const listResponse = mockResponse();
  await billingSettlementController.listOutstandingBills({
    vendorWriteAuth: { vendorId: String(bill.vendorId) },
    query: { search: String(bill._id).slice(-8), page: "1", limit: "10" },
  }, listResponse);
  assert.equal(listResponse.body.success, true);
  assert.equal(listResponse.body.data.length, 1);
  assert.equal(listResponse.body.data[0].outstandingPaise, 1000);

  const collectResponse = mockResponse();
  await billingSettlementController.collectBillPayment({
    vendorWriteAuth: { vendorId: String(bill.vendorId) },
    billingOperator: actor,
    params: { billingSessionId: String(bill._id) },
    body: {
      amountPaise: 250,
      paymentMode: "ONLINE",
      paymentBreakdown: { cashAmountPaise: 0, onlineAmountPaise: 250, cardAmountPaise: 0 },
      idempotencyKey: "api-payment-1",
    },
  }, collectResponse);
  assert.equal(collectResponse.statusCode, 201);
  assert.equal(collectResponse.body.data.settlement.outstandingPaise, 750);
  assert.equal(collectResponse.body.data.payment.collectedBy.actorName, "Raju");

  const detailResponse = mockResponse();
  await billingSettlementController.getBillSettlement({
    vendorWriteAuth: { vendorId: String(bill.vendorId) },
    params: { billingSessionId: String(bill._id) },
  }, detailResponse);
  assert.equal(detailResponse.body.data.payments.length, 1);
  assert.equal(detailResponse.body.data.payments[0].amountPaise, 250);
  assert.equal(detailResponse.body.data.paymentStatus, "PARTIALLY_PAID");
});
