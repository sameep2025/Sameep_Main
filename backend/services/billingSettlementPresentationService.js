const BillingPayment = require("../models/BillingPayment");
const { buildInternalBillingOperator } = require("./billingOperatorAttributionService");
const { getSettlementSummary } = require("./billingSettlementService");

function shouldPresentSettlement({ bill, summary, payments }) {
  if (summary.legacy || summary.prepaid) return false;
  if (bill?.status === "CANCELLED" || summary.paymentStatus !== "PAID") return true;
  if (payments.length > 1) return true;
  return payments.some((payment) => !String(payment.idempotencyKey || "").startsWith("initial:"));
}

function serializePayment(payment, { includeCollector }) {
  const breakdown = payment.paymentBreakdown || {};
  return {
    amountPaise: payment.amountPaise,
    paymentMode: payment.paymentMode,
    paymentBreakdown: {
      cashAmountPaise: breakdown.cashAmountPaise,
      onlineAmountPaise: breakdown.onlineAmountPaise,
      cardAmountPaise: breakdown.cardAmountPaise,
    },
    collectedAt: payment.collectedAt,
    ...(includeCollector
      ? { collectedBy: buildInternalBillingOperator(payment.collectedBy) }
      : {}),
  };
}

async function buildBillingSettlementPresentation({
  bill,
  transaction = null,
  includeCollector = false,
  BillingPaymentModel = BillingPayment,
}) {
  const summary = getSettlementSummary({ bill, transaction });
  if (summary.legacy || summary.prepaid) return null;

  const payments = await BillingPaymentModel.find({
    vendorId: bill.vendorId,
    billingSessionId: bill._id,
  })
    .sort({ collectedAt: 1, _id: 1 })
    .lean();

  if (!shouldPresentSettlement({ bill, summary, payments })) return null;

  return {
    payablePaise: summary.payablePaise,
    receivedPaise: summary.receivedPaise,
    outstandingPaise: summary.outstandingPaise,
    paymentStatus: summary.paymentStatus,
    latestPaymentAt: summary.latestPaymentAt,
    payments: payments.map((payment) => serializePayment(payment, { includeCollector })),
  };
}

module.exports = {
  buildBillingSettlementPresentation,
  _private: { serializePayment, shouldPresentSettlement },
};
