const BillingPayment = require("../models/BillingPayment");
const BillingSession = require("../models/BillingSession");
const mongoose = require("mongoose");
const {
  BillingSettlementError,
  getSettlementSummary,
  recordBillingPayment,
} = require("../services/billingSettlementService");
const { buildInternalBillingOperator } = require("../services/billingOperatorAttributionService");

function escapeRegex(value) {
  return String(value || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function settlementResponse(bill, summary) {
  return {
    billId: String(bill._id),
    status: bill.status,
    completedAt: bill.completedAt || bill.createdAt || null,
    customer: {
      id: bill.customerId ? String(bill.customerId) : "",
      name: bill.customerNameSnapshot || "",
      mobile: bill.customerPhoneSnapshot || "",
    },
    payablePaise: summary.payablePaise,
    receivedPaise: summary.receivedPaise,
    outstandingPaise: summary.outstandingPaise,
    paymentStatus: summary.paymentStatus,
    latestPaymentAt: summary.latestPaymentAt,
    legacy: summary.legacy,
    prepaid: summary.prepaid,
  };
}

function sendError(res, error) {
  const status = error?.statusCode || 500;
  return res.status(status).json({
    success: false,
    ...(error?.code ? { code: error.code } : {}),
    message: status === 500 ? "Payment settlement failed" : error.message,
  });
}

exports.listOutstandingBills = async (req, res) => {
  try {
    const vendorId = String(req.vendorWriteAuth?.vendorId || "");
    const page = Math.max(Number.parseInt(req.query.page, 10) || 1, 1);
    const limit = Math.min(Math.max(Number.parseInt(req.query.limit, 10) || 20, 1), 100);
    const search = String(req.query.search || "").trim();
    const customerId = String(req.query.customerId || "").trim();
    if (!mongoose.Types.ObjectId.isValid(vendorId)) {
      throw new BillingSettlementError("Vendor is invalid", "invalid_vendor_id", 400);
    }
    if (customerId && !mongoose.Types.ObjectId.isValid(customerId)) {
      throw new BillingSettlementError("Customer is invalid", "invalid_customer_id", 400);
    }
    const query = {
      vendorId: new mongoose.Types.ObjectId(vendorId),
      status: "COMPLETED",
      paymentTrackingVersion: 1,
      paymentStatus: { $in: ["UNPAID", "PARTIALLY_PAID"] },
      outstandingPaise: { $gt: 0 },
    };
    if (customerId) query.customerId = new mongoose.Types.ObjectId(customerId);
    if (search) {
      const conditions = [
        {
          $expr: {
            $regexMatch: {
              input: { $toString: "$_id" },
              regex: escapeRegex(search),
              options: "i",
            },
          },
        },
        { customerNameSnapshot: { $regex: escapeRegex(search), $options: "i" } },
        { customerPhoneSnapshot: { $regex: escapeRegex(search), $options: "i" } },
      ];
      query.$or = conditions;
    }
    const [bills, total, summaryRows] = await Promise.all([
      BillingSession.find(query)
        .select("customerId customerNameSnapshot customerPhoneSnapshot completedAt createdAt status payablePaise receivedPaise outstandingPaise paymentStatus latestPaymentAt paymentTrackingVersion")
        .sort({ completedAt: -1, _id: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      BillingSession.countDocuments(query),
      BillingSession.aggregate([
        { $match: query },
        { $group: { _id: null, totalOutstandingPaise: { $sum: "$outstandingPaise" } } },
      ]),
    ]);
    return res.json({
      success: true,
      data: bills.map((bill) => settlementResponse(bill, getSettlementSummary({ bill }))),
      summary: {
        billCount: total,
        totalOutstandingPaise: Number(summaryRows?.[0]?.totalOutstandingPaise || 0),
      },
      pagination: { page, limit, total, pages: Math.ceil(total / limit) },
    });
  } catch (error) {
    return sendError(res, error);
  }
};

exports.getBillSettlement = async (req, res) => {
  try {
    const vendorId = String(req.vendorWriteAuth?.vendorId || "");
    const bill = await BillingSession.findOne({ _id: req.params.billingSessionId, vendorId }).lean();
    if (!bill) throw new BillingSettlementError("Bill not found", "billing_session_not_found", 404);
    const payments = await BillingPayment.find({ vendorId, billingSessionId: bill._id })
      .sort({ collectedAt: 1, _id: 1 })
      .lean();
    return res.json({
      success: true,
      data: {
        ...settlementResponse(bill, getSettlementSummary({ bill })),
        payments: payments.map((payment) => ({
          id: String(payment._id),
          amountPaise: payment.amountPaise,
          paymentMode: payment.paymentMode,
          paymentBreakdown: payment.paymentBreakdown,
          collectedAt: payment.collectedAt,
          collectedBy: buildInternalBillingOperator(payment.collectedBy),
        })),
      },
    });
  } catch (error) {
    return sendError(res, error);
  }
};

exports.collectBillPayment = async (req, res) => {
  try {
    const vendorId = String(req.vendorWriteAuth?.vendorId || "");
    const result = await recordBillingPayment({
      vendorId,
      billingSessionId: req.params.billingSessionId,
      amountPaise: req.body.amountPaise,
      paymentMode: req.body.paymentMode,
      paymentBreakdown: req.body.paymentBreakdown,
      idempotencyKey: req.body.idempotencyKey,
      collectedBy: req.billingOperator,
    });
    const bill = result.bill || await BillingSession.findOne({
      _id: req.params.billingSessionId,
      vendorId,
    }).lean();
    return res.status(result.idempotentReplay ? 200 : 201).json({
      success: true,
      idempotentReplay: result.idempotentReplay,
      data: {
        payment: {
          id: String(result.payment._id),
          amountPaise: result.payment.amountPaise,
          paymentMode: result.payment.paymentMode,
          paymentBreakdown: result.payment.paymentBreakdown,
          collectedAt: result.payment.collectedAt,
          collectedBy: buildInternalBillingOperator(result.payment.collectedBy),
        },
        settlement: settlementResponse(bill, getSettlementSummary({ bill })),
      },
    });
  } catch (error) {
    return sendError(res, error);
  }
};
