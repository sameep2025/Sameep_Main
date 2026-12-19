const assert = require("node:assert/strict");
const test = require("node:test");
const mongoose = require("mongoose");

const {
  buildBillingSettlementPresentation,
} = require("../services/billingSettlementPresentationService");

function paymentQuery(payments) {
  return {
    sort() { return this; },
    async lean() { return payments; },
  };
}

function trackedBill(overrides = {}) {
  return {
    _id: new mongoose.Types.ObjectId(),
    vendorId: new mongoose.Types.ObjectId(),
    status: "COMPLETED",
    paymentTrackingVersion: 1,
    payablePaise: 10000,
    receivedPaise: 10000,
    outstandingPaise: 0,
    paymentStatus: "PAID",
    latestPaymentAt: new Date("2026-12-18T06:30:00.000Z"),
    ...overrides,
  };
}

function payment(overrides = {}) {
  return {
    amountPaise: 10000,
    paymentMode: "ONLINE",
    paymentBreakdown: { cashAmountPaise: 0, onlineAmountPaise: 10000, cardAmountPaise: 0 },
    collectedAt: new Date("2026-12-18T06:30:00.000Z"),
    collectedBy: {
      actorType: "STAFF",
      actorId: "staff-secret-id",
      actorName: "Raju",
      designation: "Manager",
      authMethod: "STAFF_PASSCODE",
    },
    idempotencyKey: "initial:bill-id",
    operationHash: "secret-operation-hash",
    ...overrides,
  };
}

test("ordinary one-step full payment keeps the simple bill presentation", async () => {
  const result = await buildBillingSettlementPresentation({
    bill: trackedBill(),
    BillingPaymentModel: { find: () => paymentQuery([payment()]) },
  });
  assert.equal(result, null);
});

test("partial and zero-payment bills expose current settlement without inventing payments", async () => {
  const partial = await buildBillingSettlementPresentation({
    bill: trackedBill({ receivedPaise: 4000, outstandingPaise: 6000, paymentStatus: "PARTIALLY_PAID" }),
    BillingPaymentModel: { find: () => paymentQuery([payment({ amountPaise: 4000 })]) },
  });
  assert.equal(partial.receivedPaise, 4000);
  assert.equal(partial.outstandingPaise, 6000);
  assert.equal(partial.payments.length, 1);
  assert.equal(partial.payments[0].collectedBy, undefined);

  const unpaid = await buildBillingSettlementPresentation({
    bill: trackedBill({ receivedPaise: 0, outstandingPaise: 10000, paymentStatus: "UNPAID", latestPaymentAt: null }),
    BillingPaymentModel: { find: () => paymentQuery([]) },
  });
  assert.equal(unpaid.paymentStatus, "UNPAID");
  assert.deepEqual(unpaid.payments, []);
});

test("settled installments retain history while the public shape excludes collector metadata", async () => {
  const payments = [
    payment({ amountPaise: 4000 }),
    payment({
      amountPaise: 6000,
      idempotencyKey: "collection:second",
      collectedAt: new Date("2026-12-18T07:30:00.000Z"),
      paymentMode: "SPLIT",
      paymentBreakdown: { cashAmountPaise: 2000, onlineAmountPaise: 3000, cardAmountPaise: 1000 },
    }),
  ];
  const publicResult = await buildBillingSettlementPresentation({
    bill: trackedBill(),
    BillingPaymentModel: { find: () => paymentQuery(payments) },
  });
  assert.equal(publicResult.paymentStatus, "PAID");
  assert.equal(publicResult.payments.length, 2);
  assert.equal(publicResult.payments[1].collectedBy, undefined);
  assert.equal(JSON.stringify(publicResult).includes("staff-secret-id"), false);
  assert.equal(JSON.stringify(publicResult).includes("operationHash"), false);
  assert.equal(JSON.stringify(publicResult).includes("idempotencyKey"), false);

  const internalResult = await buildBillingSettlementPresentation({
    bill: trackedBill(),
    includeCollector: true,
    BillingPaymentModel: { find: () => paymentQuery(payments) },
  });
  assert.equal(internalResult.payments[0].collectedBy.actorName, "Raju");
  assert.equal(internalResult.payments[0].collectedBy.designation, "Manager");
});

test("subsequent full collection after zero initial payment remains visible", async () => {
  const result = await buildBillingSettlementPresentation({
    bill: trackedBill(),
    BillingPaymentModel: {
      find: () => paymentQuery([payment({ idempotencyKey: "collection:after-unpaid" })]),
    },
  });
  assert.equal(result.paymentStatus, "PAID");
  assert.equal(result.payments.length, 1);
});

test("cancelled tracked bills preserve collection history with no active outstanding", async () => {
  const result = await buildBillingSettlementPresentation({
    bill: trackedBill({
      status: "CANCELLED",
      receivedPaise: 4000,
      outstandingPaise: 0,
      paymentStatus: "CANCELLED",
    }),
    BillingPaymentModel: { find: () => paymentQuery([payment({ amountPaise: 4000 })]) },
  });
  assert.equal(result.paymentStatus, "CANCELLED");
  assert.equal(result.outstandingPaise, 0);
  assert.equal(result.payments.length, 1);
});

test("legacy and prepaid bills do not expose fresh-money settlement history", async () => {
  let queries = 0;
  const BillingPaymentModel = { find: () => { queries += 1; return paymentQuery([]); } };
  assert.equal(await buildBillingSettlementPresentation({
    bill: { totalAmount: 100, status: "COMPLETED" },
    BillingPaymentModel,
  }), null);
  assert.equal(await buildBillingSettlementPresentation({
    bill: {
      totalAmount: 100,
      status: "COMPLETED",
      prepaidSettlementSnapshot: { paymentMode: "PREPAID_VALUE" },
    },
    BillingPaymentModel,
  }), null);
  assert.equal(queries, 0);
});
