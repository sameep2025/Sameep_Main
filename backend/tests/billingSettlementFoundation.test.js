const assert = require("node:assert/strict");
const test = require("node:test");
const mongoose = require("mongoose");

const BillingPayment = require("../models/BillingPayment");
const BillingSession = require("../models/BillingSession");
const {
  buildInitialSettlement,
  calculatePaymentStatus,
  getSettlementSummary,
  validatePaymentAllocation,
} = require("../services/billingSettlementService");

test("initial settlement supports full, partial and zero payment in integer paise", () => {
  const full = buildInitialSettlement({ payablePaise: 1950000, receivedPaise: 1950000, paymentMode: "ONLINE" });
  assert.equal(full.paymentStatus, "PAID");
  assert.equal(full.outstandingPaise, 0);
  assert.equal(full.initialPayment.paymentBreakdown.onlineAmountPaise, 1950000);

  const partial = buildInitialSettlement({
    payablePaise: 10000,
    receivedPaise: 4000,
    paymentMode: "SPLIT",
    paymentBreakdown: { cashAmountPaise: 1500, onlineAmountPaise: 2500, cardAmountPaise: 0 },
  });
  assert.equal(partial.paymentStatus, "PARTIALLY_PAID");
  assert.equal(partial.outstandingPaise, 6000);

  const zero = buildInitialSettlement({ payablePaise: 10000, receivedPaise: 0 });
  assert.equal(zero.paymentStatus, "UNPAID");
  assert.equal(zero.initialPayment, null);
  assert.equal(zero.latestPaymentAt, null);
});

test("payment allocation rejects invalid paise, mismatched splits and zero-payment methods", () => {
  assert.throws(
    () => validatePaymentAllocation({ amountPaise: 10.5, paymentMode: "CASH" }),
    (error) => error.code === "invalid_payment_amount"
  );
  assert.throws(
    () => validatePaymentAllocation({
      amountPaise: 100,
      paymentMode: "SPLIT",
      paymentBreakdown: { cashAmountPaise: 30, onlineAmountPaise: 60, cardAmountPaise: 0 },
    }),
    (error) => error.code === "payment_allocation_mismatch"
  );
  assert.throws(
    () => validatePaymentAllocation({ amountPaise: 0, paymentMode: "CASH" }),
    (error) => error.code === "zero_payment_method_not_allowed"
  );
  assert.throws(
    () => calculatePaymentStatus({ payablePaise: 100, receivedPaise: 101 }),
    (error) => error.code === "payment_overpay"
  );
});

test("payment status transitions are deterministic", () => {
  assert.equal(calculatePaymentStatus({ payablePaise: 100, receivedPaise: 0 }), "UNPAID");
  assert.equal(calculatePaymentStatus({ payablePaise: 100, receivedPaise: 1 }), "PARTIALLY_PAID");
  assert.equal(calculatePaymentStatus({ payablePaise: 100, receivedPaise: 100 }), "PAID");
  assert.equal(calculatePaymentStatus({ payablePaise: 100, receivedPaise: 50, cancelled: true }), "CANCELLED");
  assert.equal(calculatePaymentStatus({ payablePaise: 0, receivedPaise: 0 }), "PAID");
});

test("legacy bills remain paid while prepaid redemption is not fresh collection", () => {
  const legacy = getSettlementSummary({
    bill: { totalAmount: 500, pointsRedeemed: 100, status: "COMPLETED" },
    transaction: { finalPaidAmount: 400 },
  });
  assert.deepEqual(
    { payablePaise: legacy.payablePaise, receivedPaise: legacy.receivedPaise, outstandingPaise: legacy.outstandingPaise },
    { payablePaise: 40000, receivedPaise: 40000, outstandingPaise: 0 }
  );
  assert.equal(legacy.legacy, true);

  const prepaid = getSettlementSummary({
    bill: { totalAmount: 500, status: "COMPLETED", prepaidSettlementSnapshot: { paymentMode: "PREPAID_VALUE" } },
  });
  assert.equal(prepaid.paymentStatus, "PAID");
  assert.equal(prepaid.receivedPaise, 0);
  assert.equal(prepaid.outstandingPaise, 0);
  assert.equal(prepaid.prepaid, true);

  const cancelled = getSettlementSummary({
    bill: {
      paymentTrackingVersion: 1,
      payablePaise: 10000,
      receivedPaise: 4000,
      outstandingPaise: 0,
      paymentStatus: "CANCELLED",
      status: "CANCELLED",
    },
  });
  assert.equal(cancelled.paymentStatus, "CANCELLED");
  assert.equal(cancelled.outstandingPaise, 0);
});

test("billing payment and outstanding indexes are declared", () => {
  const paymentIndexes = BillingPayment.schema.indexes();
  assert.ok(paymentIndexes.some(([fields, options]) =>
    fields.billingSessionId === 1 && fields.idempotencyKey === 1 && options.unique === true));
  assert.ok(paymentIndexes.some(([fields]) => fields.vendorId === 1 && fields.collectedAt === -1));
  assert.ok(paymentIndexes.some(([fields]) => fields.billingSessionId === 1 && fields.collectedAt === 1));

  const billIndexes = BillingSession.schema.indexes();
  assert.ok(billIndexes.some(([fields, options]) =>
    fields.vendorId === 1 && fields.paymentStatus === 1 &&
    options.name === "billing_outstanding_vendor_status_date"));
  assert.equal(typeof BillingSession.schema.path("payablePaise").options.immutable, "function");
  assert.equal(typeof BillingSession.schema.path("paymentTrackingVersion").options.immutable, "function");
  const payment = new BillingPayment({
    vendorId: new mongoose.Types.ObjectId(),
    billingSessionId: new mongoose.Types.ObjectId(),
    amountPaise: 100,
    paymentMode: "CASH",
    paymentBreakdown: { cashAmountPaise: 100, onlineAmountPaise: 0, cardAmountPaise: 0 },
    collectedBy: {
      actorType: "OWNER", actorId: "owner-1", actorName: "Owner", authMethod: "OTP",
    },
    idempotencyKey: "test",
    operationHash: "hash",
  });
  assert.equal(payment.validateSync(), undefined);
});
