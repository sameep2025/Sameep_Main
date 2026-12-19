const mongoose = require("mongoose");
const BillingPayment = require("../models/BillingPayment");
const BillingSession = require("../models/BillingSession");
const CustomerMembership = require("../models/CustomerMembership");
const { REPORTING_TIMEZONE } = require("./revenueReportingTimezone");

function dateMatch(field, from, to) {
  if (!from && !to) return {};
  return {
    [field]: {
      ...(from ? { $gte: new Date(from) } : {}),
      ...(to ? { $lt: new Date(to) } : {}),
    },
  };
}

function groupKey(period, field) {
  if (!period) return null;
  return {
    $dateToString: {
      format: period === "day" ? "%Y-%m-%d" : "%Y-%m",
      date: field,
      timezone: REPORTING_TIMEZONE,
    },
  };
}

function emptyPaiseRow(key = null) {
  return {
    _id: key,
    billCollectionsPaise: 0,
    membershipCollectionsPaise: 0,
    upiCollectionsPaise: 0,
    cashCollectionsPaise: 0,
    cardCollectionsPaise: 0,
    notRecordedCollectionsPaise: 0,
  };
}

function mergeRows(rowSets) {
  const merged = new Map();
  for (const rows of rowSets) {
    for (const row of rows || []) {
      const key = row._id == null ? "__summary__" : String(row._id);
      const current = merged.get(key) || emptyPaiseRow(row._id ?? null);
      for (const field of Object.keys(current)) {
        if (field !== "_id") current[field] += Number(row[field] || 0);
      }
      merged.set(key, current);
    }
  }
  return merged;
}

function toPresentation(row = {}) {
  const billCollectionsPaise = Number(row.billCollectionsPaise || 0);
  const membershipCollectionsPaise = Number(row.membershipCollectionsPaise || 0);
  const paymentCollectionsPaise = billCollectionsPaise + membershipCollectionsPaise;
  const toRupees = (value) => Number(value || 0) / 100;
  return {
    paymentCollectionsPaise,
    paymentCollections: toRupees(paymentCollectionsPaise),
    billCollections: toRupees(billCollectionsPaise),
    membershipCollections: toRupees(membershipCollectionsPaise),
    upiCollected: toRupees(row.upiCollectionsPaise),
    onlineCollected: toRupees(row.upiCollectionsPaise),
    cashCollected: toRupees(row.cashCollectionsPaise),
    cardCollected: toRupees(row.cardCollectionsPaise),
    notRecordedCollected: toRupees(row.notRecordedCollectionsPaise),
  };
}

function buildVersionedPipeline({ vendorObjectId, from, to, period }) {
  return [
    { $match: { vendorId: vendorObjectId, ...dateMatch("collectedAt", from, to) } },
    {
      $lookup: {
        from: "billingsessions",
        localField: "billingSessionId",
        foreignField: "_id",
        as: "bill",
      },
    },
    { $unwind: "$bill" },
    {
      $match: {
        "bill.status": "COMPLETED",
        "bill.paymentTrackingVersion": 1,
        "bill.prepaidSettlementSnapshot": { $exists: false },
      },
    },
    {
      $group: {
        _id: groupKey(period, "$collectedAt"),
        billCollectionsPaise: { $sum: "$amountPaise" },
        upiCollectionsPaise: { $sum: "$paymentBreakdown.onlineAmountPaise" },
        cashCollectionsPaise: { $sum: "$paymentBreakdown.cashAmountPaise" },
        cardCollectionsPaise: { $sum: "$paymentBreakdown.cardAmountPaise" },
      },
    },
  ];
}

function buildLegacyPipeline({ vendorObjectId, from, to, period }) {
  const amountPaise = {
    $round: [{
      $multiply: [{
        $ifNull: [
          "$transaction.finalPaidAmount",
          {
            $max: [{
              $subtract: [
                { $ifNull: ["$totalAmount", 0] },
                { $ifNull: ["$transaction.redeemValue", { $ifNull: ["$pointsRedeemed", 0] }] },
              ],
            }, 0],
          },
        ],
      }, 100],
    }, 0],
  };
  const mode = { $ifNull: ["$paymentMode", "$transaction.paymentMode"] };
  const transactionCash = { $ifNull: ["$transaction.paymentBreakdown.cashAmountPaise", 0] };
  const transactionOnline = { $ifNull: ["$transaction.paymentBreakdown.onlineAmountPaise", 0] };
  const transactionCard = { $ifNull: ["$transaction.paymentBreakdown.cardAmountPaise", 0] };
  const splitCash = { $ifNull: ["$paymentBreakdown.cashAmountPaise", transactionCash] };
  const splitOnline = { $ifNull: ["$paymentBreakdown.onlineAmountPaise", transactionOnline] };
  const splitCard = { $ifNull: ["$paymentBreakdown.cardAmountPaise", transactionCard] };
  const validSplit = {
    $and: [
      { $eq: [mode, "SPLIT"] },
      { $eq: [{ $add: [splitCash, splitOnline, splitCard] }, amountPaise] },
    ],
  };
  const methodAmount = (singleMode, splitAmount) => ({
    $cond: [
      { $eq: [mode, singleMode] },
      amountPaise,
      { $cond: [validSplit, splitAmount, 0] },
    ],
  });

  return [
    {
      $match: {
        vendorId: vendorObjectId,
        status: "COMPLETED",
        paymentTrackingVersion: { $ne: 1 },
        prepaidSettlementSnapshot: { $exists: false },
        ...dateMatch("createdAt", from, to),
      },
    },
    {
      $lookup: {
        from: "transactions",
        localField: "_id",
        foreignField: "billingSessionId",
        as: "transactions",
      },
    },
    { $addFields: { transaction: { $arrayElemAt: ["$transactions", 0] } } },
    {
      $group: {
        _id: groupKey(period, "$createdAt"),
        billCollectionsPaise: { $sum: amountPaise },
        upiCollectionsPaise: { $sum: methodAmount("ONLINE", splitOnline) },
        cashCollectionsPaise: { $sum: methodAmount("CASH", splitCash) },
        cardCollectionsPaise: { $sum: methodAmount("CARD", splitCard) },
        recordedCollectionsPaise: {
          $sum: {
            $add: [
              methodAmount("ONLINE", splitOnline),
              methodAmount("CASH", splitCash),
              methodAmount("CARD", splitCard),
            ],
          },
        },
      },
    },
    {
      $addFields: {
        notRecordedCollectionsPaise: {
          $max: [{ $subtract: ["$billCollectionsPaise", "$recordedCollectionsPaise"] }, 0],
        },
      },
    },
  ];
}

function buildMembershipPipeline({ vendorObjectId, from, to, period }) {
  const amountPaise = {
    $round: [{ $multiply: [{ $ifNull: ["$payment.amount", 0] }, 100] }, 0],
  };
  const method = "$payment.method";
  return [
    { $match: { vendorId: vendorObjectId, ...dateMatch("createdAt", from, to) } },
    {
      $group: {
        _id: groupKey(period, "$createdAt"),
        membershipCollectionsPaise: { $sum: amountPaise },
        upiCollectionsPaise: {
          $sum: { $cond: [{ $in: [method, ["UPI", "ONLINE"]] }, amountPaise, 0] },
        },
        cashCollectionsPaise: {
          $sum: { $cond: [{ $eq: [method, "CASH"] }, amountPaise, 0] },
        },
        cardCollectionsPaise: {
          $sum: { $cond: [{ $eq: [method, "CARD"] }, amountPaise, 0] },
        },
        notRecordedCollectionsPaise: {
          $sum: {
            $cond: [
              { $in: [method, ["UPI", "ONLINE", "CASH", "CARD"]] },
              0,
              amountPaise,
            ],
          },
        },
      },
    },
  ];
}

async function getPaymentCollections({
  vendorId,
  from,
  to,
  period = null,
  BillingPaymentModel = BillingPayment,
  BillingSessionModel = BillingSession,
  CustomerMembershipModel = CustomerMembership,
}) {
  const vendorObjectId = new mongoose.Types.ObjectId(vendorId);
  const [versioned, legacy, memberships] = await Promise.all([
    BillingPaymentModel.aggregate(buildVersionedPipeline({ vendorObjectId, from, to, period })),
    BillingSessionModel.aggregate(buildLegacyPipeline({ vendorObjectId, from, to, period })),
    CustomerMembershipModel.aggregate(buildMembershipPipeline({ vendorObjectId, from, to, period })),
  ]);
  const rows = mergeRows([versioned, legacy, memberships]);
  if (!period) return toPresentation(rows.get("__summary__") || emptyPaiseRow());
  return new Map(Array.from(rows, ([key, row]) => [key, toPresentation(row)]));
}

async function getTotalOutstanding({ vendorId, BillingSessionModel = BillingSession }) {
  const rows = await BillingSessionModel.aggregate([
    {
      $match: {
        vendorId: new mongoose.Types.ObjectId(vendorId),
        status: "COMPLETED",
        paymentTrackingVersion: 1,
        paymentStatus: { $in: ["UNPAID", "PARTIALLY_PAID"] },
        outstandingPaise: { $gt: 0 },
        prepaidSettlementSnapshot: { $exists: false },
      },
    },
    { $group: { _id: null, totalOutstandingPaise: { $sum: "$outstandingPaise" } } },
  ]);
  const totalOutstandingPaise = Number(rows?.[0]?.totalOutstandingPaise || 0);
  return { totalOutstandingPaise, totalOutstanding: totalOutstandingPaise / 100 };
}

module.exports = {
  getPaymentCollections,
  getTotalOutstanding,
  _private: {
    buildLegacyPipeline,
    buildMembershipPipeline,
    buildVersionedPipeline,
    mergeRows,
    toPresentation,
  },
};
