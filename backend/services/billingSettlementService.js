const crypto = require("crypto");
const mongoose = require("mongoose");
const BillingSession = require("../models/BillingSession");
const BillingPayment = require("../models/BillingPayment");

const PAYMENT_TRACKING_VERSION = 1;
const PAYMENT_MODES = ["ONLINE", "CASH", "CARD", "SPLIT"];
const MAX_TRANSACTION_ATTEMPTS = 3;

class BillingSettlementError extends Error {
  constructor(message, code = "billing_settlement_invalid", statusCode = 400) {
    super(message);
    this.name = "BillingSettlementError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

function requirePaise(value, label, { allowZero = true } = {}) {
  if (!Number.isSafeInteger(value) || value < (allowZero ? 0 : 1)) {
    throw new BillingSettlementError(
      `${label} must be ${allowZero ? "non-negative" : "positive"} integer paise`,
      "invalid_payment_amount"
    );
  }
  return value;
}

function normalizePaymentMode(value) {
  const mode = String(value || "").trim().toUpperCase();
  return PAYMENT_MODES.includes(mode) ? mode : "";
}

function validatePaymentAllocation({ amountPaise, paymentMode, paymentBreakdown }) {
  const amount = requirePaise(amountPaise, "Payment amount");
  if (amount === 0) {
    if (paymentMode || paymentBreakdown) {
      throw new BillingSettlementError(
        "Zero payment must not include a payment method",
        "zero_payment_method_not_allowed"
      );
    }
    return { amountPaise: 0, paymentMode: null, paymentBreakdown: null };
  }

  const mode = normalizePaymentMode(paymentMode);
  if (!mode) {
    throw new BillingSettlementError("A valid payment method is required", "invalid_payment_mode");
  }

  let cashAmountPaise;
  let onlineAmountPaise;
  let cardAmountPaise;
  if (paymentBreakdown == null && mode !== "SPLIT") {
    cashAmountPaise = mode === "CASH" ? amount : 0;
    onlineAmountPaise = mode === "ONLINE" ? amount : 0;
    cardAmountPaise = mode === "CARD" ? amount : 0;
  } else {
    if (!paymentBreakdown || typeof paymentBreakdown !== "object" || Array.isArray(paymentBreakdown)) {
      throw new BillingSettlementError("Payment breakdown is invalid", "invalid_payment_breakdown");
    }
    cashAmountPaise = requirePaise(paymentBreakdown.cashAmountPaise ?? 0, "Cash amount");
    onlineAmountPaise = requirePaise(paymentBreakdown.onlineAmountPaise ?? 0, "Online amount");
    cardAmountPaise = requirePaise(paymentBreakdown.cardAmountPaise ?? 0, "Card amount");
  }

  if (cashAmountPaise + onlineAmountPaise + cardAmountPaise !== amount) {
    throw new BillingSettlementError(
      "Payment breakdown must equal the payment amount",
      "payment_allocation_mismatch"
    );
  }
  const positiveMethods = [cashAmountPaise, onlineAmountPaise, cardAmountPaise]
    .filter((value) => value > 0).length;
  if (mode === "SPLIT" && positiveMethods < 2) {
    throw new BillingSettlementError(
      "Split payment requires at least two payment methods",
      "split_requires_multiple_methods"
    );
  }
  if (mode !== "SPLIT" && positiveMethods !== 1) {
    throw new BillingSettlementError(
      "Multiple payment methods require Split payment",
      "payment_mode_breakdown_mismatch"
    );
  }
  const expectedMethodAmount = {
    CASH: cashAmountPaise,
    ONLINE: onlineAmountPaise,
    CARD: cardAmountPaise,
  }[mode];
  if (mode !== "SPLIT" && expectedMethodAmount !== amount) {
    throw new BillingSettlementError(
      "Payment method does not match its breakdown",
      "payment_mode_breakdown_mismatch"
    );
  }

  return {
    amountPaise: amount,
    paymentMode: mode,
    paymentBreakdown: { cashAmountPaise, onlineAmountPaise, cardAmountPaise },
  };
}

function calculatePaymentStatus({ payablePaise, receivedPaise, cancelled = false }) {
  const payable = requirePaise(payablePaise, "Payable amount");
  const received = requirePaise(receivedPaise, "Received amount");
  if (received > payable) {
    throw new BillingSettlementError("Payment exceeds the payable amount", "payment_overpay", 409);
  }
  if (cancelled) return "CANCELLED";
  if (received === 0 && payable > 0) return "UNPAID";
  if (received < payable) return "PARTIALLY_PAID";
  return "PAID";
}

function buildInitialSettlement({
  payablePaise,
  receivedPaise = payablePaise,
  paymentMode,
  paymentBreakdown,
  now = new Date(),
}) {
  const payable = requirePaise(payablePaise, "Payable amount");
  const allocation = validatePaymentAllocation({ amountPaise: receivedPaise, paymentMode, paymentBreakdown });
  if (allocation.amountPaise > payable) {
    throw new BillingSettlementError("Payment exceeds the payable amount", "payment_overpay", 409);
  }
  return {
    paymentTrackingVersion: PAYMENT_TRACKING_VERSION,
    payablePaise: payable,
    receivedPaise: allocation.amountPaise,
    outstandingPaise: payable - allocation.amountPaise,
    paymentStatus: calculatePaymentStatus({ payablePaise: payable, receivedPaise: allocation.amountPaise }),
    latestPaymentAt: allocation.amountPaise > 0 ? new Date(now) : null,
    initialPayment: allocation.amountPaise > 0 ? allocation : null,
  };
}

async function createInitialBillingPayment({
  vendorId,
  billingSessionId,
  settlement,
  collectedBy,
  collectedAt,
}, options = {}) {
  if (!settlement?.initialPayment) return null;
  const collector = normalizeCollector(collectedBy);
  const idempotencyKey = `initial:${billingSessionId}`;
  const payment = {
    vendorId,
    billingSessionId,
    ...settlement.initialPayment,
    collectedBy: collector,
    collectedAt: new Date(collectedAt || settlement.latestPaymentAt || Date.now()),
    idempotencyKey,
  };
  const operationHash = operationHashForPayment({
    vendorId: String(vendorId),
    billingSessionId: String(billingSessionId),
    amountPaise: payment.amountPaise,
    paymentMode: payment.paymentMode,
    paymentBreakdown: payment.paymentBreakdown,
    collectedBy: collector,
  });
  const PaymentModel = options.BillingPaymentModel || BillingPayment;
  const existing = await findWithSession(
    PaymentModel,
    { vendorId, billingSessionId, idempotencyKey },
    options.session || null,
    true
  );
  if (existing) return assertReplayMatches(existing, operationHash).payment;
  const [created] = await PaymentModel.create([{ ...payment, operationHash }], {
    ...(options.session ? { session: options.session } : {}),
  });
  return created;
}

function moneyToPaise(value) {
  const amount = Number(value || 0);
  if (!Number.isFinite(amount) || amount < 0) return 0;
  return Math.max(Math.round((amount + Number.EPSILON) * 100), 0);
}

function getSettlementSummary({ bill, transaction = null }) {
  if (Number(bill?.paymentTrackingVersion) === PAYMENT_TRACKING_VERSION) {
    const payablePaise = requirePaise(bill.payablePaise, "Payable amount");
    const receivedPaise = requirePaise(bill.receivedPaise, "Received amount");
    const storedOutstanding = requirePaise(bill.outstandingPaise, "Outstanding amount");
    const cancelled = bill.status === "CANCELLED" || bill.paymentStatus === "CANCELLED";
    if (!cancelled && receivedPaise + storedOutstanding !== payablePaise) {
      throw new BillingSettlementError(
        "Stored settlement totals do not reconcile",
        "settlement_summary_invalid",
        500
      );
    }
    return {
      paymentTrackingVersion: PAYMENT_TRACKING_VERSION,
      payablePaise,
      receivedPaise,
      outstandingPaise: cancelled ? 0 : storedOutstanding,
      paymentStatus: cancelled
        ? "CANCELLED"
        : calculatePaymentStatus({ payablePaise, receivedPaise }),
      latestPaymentAt: bill.latestPaymentAt || null,
      legacy: false,
      prepaid: Boolean(bill.prepaidSettlementSnapshot),
    };
  }

  const prepaid = Boolean(bill?.prepaidSettlementSnapshot || transaction?.prepaidSettlementSnapshot);
  const payablePaise = prepaid
    ? 0
    : moneyToPaise(transaction?.finalPaidAmount ?? Math.max(
        Number(bill?.totalAmount || 0) - Number(bill?.pointsRedeemed || 0),
        0
      ));
  return {
    paymentTrackingVersion: null,
    payablePaise,
    receivedPaise: payablePaise,
    outstandingPaise: 0,
    paymentStatus: bill?.status === "CANCELLED" ? "CANCELLED" : "PAID",
    latestPaymentAt: bill?.completedAt || transaction?.createdAt || bill?.createdAt || null,
    legacy: true,
    prepaid,
  };
}

function stableValue(value) {
  if (Array.isArray(value)) return value.map(stableValue);
  if (value && typeof value === "object") {
    return Object.keys(value).sort().reduce((result, key) => {
      result[key] = stableValue(value[key]);
      return result;
    }, {});
  }
  return value;
}

function operationHashForPayment(input) {
  return crypto.createHash("sha256").update(JSON.stringify(stableValue(input))).digest("hex");
}

function normalizeCollector(value) {
  const actorType = String(value?.actorType || "").trim().toUpperCase();
  const authMethod = String(value?.authMethod || "").trim().toUpperCase();
  const actorId = String(value?.actorId || "").trim();
  const actorName = String(value?.actorName || "").trim();
  if (!["OWNER", "ADMIN", "STAFF"].includes(actorType) || !actorId || !actorName ||
      !["OTP", "PASSCODE", "ADMIN_IMPERSONATION", "STAFF_PASSCODE"].includes(authMethod)) {
    throw new BillingSettlementError(
      "Payment collector identity is invalid",
      "payment_collector_invalid",
      403
    );
  }
  return {
    actorType,
    actorId,
    actorName: actorName.slice(0, 160),
    designation: String(value?.designation || "").trim().slice(0, 100),
    authMethod,
  };
}

async function findWithSession(Model, filter, session, includeHash = false) {
  let query = Model.findOne(filter);
  if (includeHash && typeof query.select === "function") query = query.select("+operationHash");
  if (typeof query.session === "function") query = query.session(session);
  return query;
}

function assertReplayMatches(payment, operationHash) {
  if (payment.operationHash !== operationHash) {
    throw new BillingSettlementError(
      "The idempotency key was already used for a different payment",
      "billing_payment_idempotency_conflict",
      409
    );
  }
  return { payment, idempotentReplay: true };
}

async function executePayment(input, { session, dependencies, now, operationHash }) {
  const BillModel = dependencies.BillingSessionModel || BillingSession;
  const PaymentModel = dependencies.BillingPaymentModel || BillingPayment;
  const replay = await findWithSession(
    PaymentModel,
    {
      vendorId: input.vendorId,
      billingSessionId: input.billingSessionId,
      idempotencyKey: input.idempotencyKey,
    },
    session,
    true
  );
  if (replay) return assertReplayMatches(replay, operationHash);

  const bill = await findWithSession(
    BillModel,
    { _id: input.billingSessionId, vendorId: input.vendorId },
    session
  );
  if (!bill) {
    throw new BillingSettlementError("Bill not found", "billing_session_not_found", 404);
  }
  if (bill.status === "CANCELLED") {
    throw new BillingSettlementError("Cancelled bills cannot receive payments", "billing_payment_cancelled", 409);
  }
  if (bill.status !== "COMPLETED") {
    throw new BillingSettlementError("Bill is not completed", "billing_payment_not_completed", 409);
  }
  const summary = getSettlementSummary({ bill });
  if (summary.legacy || summary.prepaid) {
    throw new BillingSettlementError("This bill is already settled", "billing_payment_already_settled", 409);
  }
  if (input.amountPaise > summary.outstandingPaise) {
    throw new BillingSettlementError("Payment exceeds the outstanding amount", "payment_overpay", 409);
  }

  const remainingPaise = summary.outstandingPaise - input.amountPaise;
  const updatedBill = await BillModel.findOneAndUpdate(
    {
      _id: bill._id,
      vendorId: input.vendorId,
      status: "COMPLETED",
      paymentTrackingVersion: PAYMENT_TRACKING_VERSION,
      outstandingPaise: summary.outstandingPaise,
    },
    {
      $inc: { receivedPaise: input.amountPaise, outstandingPaise: -input.amountPaise },
      $set: {
        paymentStatus: remainingPaise === 0 ? "PAID" : "PARTIALLY_PAID",
        latestPaymentAt: now,
      },
    },
    { new: true, runValidators: true, session }
  );
  if (!updatedBill) {
    throw new BillingSettlementError(
      "Outstanding balance changed concurrently",
      "billing_payment_concurrency_conflict",
      409
    );
  }

  const [payment] = await PaymentModel.create([{
    vendorId: input.vendorId,
    billingSessionId: input.billingSessionId,
    amountPaise: input.amountPaise,
    paymentMode: input.paymentMode,
    paymentBreakdown: input.paymentBreakdown,
    collectedAt: now,
    collectedBy: input.collectedBy,
    idempotencyKey: input.idempotencyKey,
    operationHash,
  }], { session });
  return { payment, bill: updatedBill, idempotentReplay: false };
}

function isRetryable(error) {
  return error?.code === "billing_payment_concurrency_conflict" ||
    Number(error?.code) === 112 || Number(error?.code) === 251 ||
    error?.hasErrorLabel?.("TransientTransactionError") ||
    error?.hasErrorLabel?.("UnknownTransactionCommitResult");
}

async function recordBillingPayment(input, options = {}) {
  const vendorId = String(input?.vendorId || "").trim();
  const billingSessionId = String(input?.billingSessionId || "").trim();
  if (!mongoose.Types.ObjectId.isValid(vendorId) || !mongoose.Types.ObjectId.isValid(billingSessionId)) {
    throw new BillingSettlementError("Vendor or bill identifier is invalid", "billing_payment_scope_invalid");
  }
  const idempotencyKey = String(input?.idempotencyKey || "").trim();
  if (!idempotencyKey || idempotencyKey.length > 180) {
    throw new BillingSettlementError(
      "A valid idempotency key is required",
      "billing_payment_idempotency_required"
    );
  }
  const allocation = validatePaymentAllocation(input);
  if (allocation.amountPaise === 0) {
    throw new BillingSettlementError("Subsequent payment must be positive", "invalid_payment_amount");
  }
  const collectedBy = normalizeCollector(input.collectedBy);
  const normalized = {
    vendorId: new mongoose.Types.ObjectId(vendorId),
    billingSessionId: new mongoose.Types.ObjectId(billingSessionId),
    ...allocation,
    collectedBy,
    idempotencyKey,
  };
  const operationHash = operationHashForPayment({
    vendorId,
    billingSessionId,
    amountPaise: allocation.amountPaise,
    paymentMode: allocation.paymentMode,
    paymentBreakdown: allocation.paymentBreakdown,
    collectedBy,
  });
  const dependencies = options.dependencies || {};
  const PaymentModel = dependencies.BillingPaymentModel || BillingPayment;
  const startSession = dependencies.startSession || (() => mongoose.startSession());

  let lastError;
  for (let attempt = 1; attempt <= MAX_TRANSACTION_ATTEMPTS; attempt += 1) {
    const session = await startSession();
    try {
      let result;
      await session.withTransaction(async () => {
        result = await executePayment(normalized, {
          session,
          dependencies,
          now: options.now ? new Date(options.now) : new Date(),
          operationHash,
        });
      });
      return result;
    } catch (error) {
      lastError = error;
      if (Number(error?.code) === 11000) {
        const replay = await findWithSession(
          PaymentModel,
          {
            vendorId: normalized.vendorId,
            billingSessionId: normalized.billingSessionId,
            idempotencyKey,
          },
          null,
          true
        );
        if (replay) return assertReplayMatches(replay, operationHash);
      }
      if (!isRetryable(error) || attempt === MAX_TRANSACTION_ATTEMPTS) throw error;
    } finally {
      await session.endSession();
    }
  }
  throw lastError;
}

module.exports = {
  BillingSettlementError,
  PAYMENT_TRACKING_VERSION,
  buildInitialSettlement,
  calculatePaymentStatus,
  createInitialBillingPayment,
  getSettlementSummary,
  recordBillingPayment,
  validatePaymentAllocation,
  _private: { operationHashForPayment },
};
