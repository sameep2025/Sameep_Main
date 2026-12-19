const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const mongoose = require("mongoose");

const BillingSession = require("../models/BillingSession");
const BillingPayment = require("../models/BillingPayment");
const Customer = require("../models/Customer");
const CustomerMembership = require("../models/CustomerMembership");
const LoyaltyLedger = require("../models/LoyaltyLedger");
const InventoryStockLedger = require("../models/InventoryStockLedger");
const Transaction = require("../models/Transaction");
const Vendor = require("../models/DummyVendor");
const VendorCustomerProfile = require("../models/VendorCustomerProfile");
const VendorLoyaltyRule = require("../models/VendorLoyaltyRule");
const billingController = require("../controllers/billingController");
const vendorDashboardController = require("../controllers/vendorDashboardController");
const vendorBillingController = require("../controllers/vendorBillingController");

const VENDOR_ID = "692403a24d4d3a1b6a7f0ae5";
const CUSTOMER_ID = "690d8bf7a6dc67fbf8757115";
const ACTIVE_BILL_ID = "6aacc880dac53725ac8225bb";
const COMPLETED_BILL_ID = "6aacc888dac53725ac8225c4";
const OUT_OF_RANGE_BILL_ID = "6aacc96cdac53725ac8225f2";
const ONLINE_BILL_ID = "6aacc9acdac53725ac822601";

function buildBill({
  id,
  status,
  totalAmount,
  createdAt,
  grossAmount,
  discountAmount,
  pointsEarned = 0,
  pointsRedeemed = 0,
  customerId = CUSTOMER_ID,
  whatsappStatus = "skipped",
  paymentMode,
  ...extraFields
}) {
  return {
    _id: new mongoose.Types.ObjectId(id),
    vendorId: new mongoose.Types.ObjectId(VENDOR_ID),
    customerId: customerId ? new mongoose.Types.ObjectId(customerId) : null,
    status,
    totalAmount,
    ...(grossAmount !== undefined ? { grossAmount } : {}),
    ...(discountAmount !== undefined ? { discountAmount } : {}),
    pointsEarned,
    pointsRedeemed,
    ...(paymentMode !== undefined ? { paymentMode } : {}),
    ...extraFields,
    createdAt: new Date(createdAt),
    whatsappStatus,
    cartItems: extraFields.cartItems || [
      {
        name: "Premium / Luxury",
        qty: 1,
        price: totalAmount,
        total: totalAmount,
        resourceName: "Riya",
      },
    ],
  };
}

const sampleBills = [
  buildBill({
    id: ACTIVE_BILL_ID,
    status: "ACTIVE",
    totalAmount: 60000,
    createdAt: "2026-09-18T05:13:36.230Z",
  }),
  buildBill({
    id: COMPLETED_BILL_ID,
    status: "COMPLETED",
    totalAmount: 800,
    grossAmount: 1000,
    discountAmount: 200,
    pointsEarned: 1200,
    pointsRedeemed: 300,
    paymentMode: "CASH",
    billedBy: {
      actorType: "ADMIN",
      actorId: "690000000000000000000002",
      actorName: "admin@ynot.co.in",
      authMethod: "ADMIN_IMPERSONATION",
    },
    createdAt: "2026-09-18T05:13:44.771Z",
    whatsappStatus: "insufficient_balance",
  }),
  buildBill({
    id: OUT_OF_RANGE_BILL_ID,
    status: "COMPLETED",
    totalAmount: 1500,
    pointsEarned: 30,
    createdAt: "2026-09-17T05:17:32.714Z",
  }),
  buildBill({
    id: ONLINE_BILL_ID,
    status: "COMPLETED",
    totalAmount: 700,
    grossAmount: 1000,
    discountAmount: 300,
    pointsEarned: 14,
    paymentMode: "ONLINE",
    createdAt: "2026-09-16T05:17:32.714Z",
  }),
];

const sampleTransactions = [
  {
    _id: new mongoose.Types.ObjectId("6aacc888dac53725ac8225c5"),
    billingSessionId: new mongoose.Types.ObjectId(COMPLETED_BILL_ID),
    totalAmount: 800,
    grossAmount: 1000,
    discountAmount: 200,
    redeemedPoints: 300,
    redeemValue: 300,
    finalPaidAmount: 500,
  },
  {
    _id: new mongoose.Types.ObjectId("6aacc96cdac53725ac8225f3"),
    billingSessionId: new mongoose.Types.ObjectId(OUT_OF_RANGE_BILL_ID),
    totalAmount: 1500,
    redeemedPoints: 0,
    redeemValue: 0,
    finalPaidAmount: 1500,
    paymentMode: "CASH",
  },
  {
    _id: new mongoose.Types.ObjectId("6aacc9acdac53725ac822602"),
    billingSessionId: new mongoose.Types.ObjectId(ONLINE_BILL_ID),
    totalAmount: 700,
    grossAmount: 1000,
    discountAmount: 300,
    redeemedPoints: 0,
    redeemValue: 0,
    finalPaidAmount: 700,
    paymentMode: "CARD",
  },
];

function mockCustomerFind(rows = [{ _id: new mongoose.Types.ObjectId(CUSTOMER_ID), phone: "6309719521", fullNumber: "916309719521" }]) {
  Customer.find = () => ({
    select() {
      return this;
    },
    lean: async () => rows,
  });
}

function mockVendorCustomerProfileFind(rows = []) {
  VendorCustomerProfile.find = () => ({
    select() {
      return this;
    },
    lean: async () => rows,
  });
}

function dateMatches(value, range = {}) {
  const date = new Date(value);
  if (range.$gte && date < range.$gte) return false;
  if (range.$lte && date > range.$lte) return false;
  if (range.$lt && date >= range.$lt) return false;
  return true;
}

function buildFindResult(query, state) {
  let rows = sampleBills.filter((bill) => {
    if (query.status && bill.status !== query.status) return false;
    if (query.vendorId && String(bill.vendorId) !== String(query.vendorId)) return false;
    if (query.createdAt && !dateMatches(bill.createdAt, query.createdAt)) return false;
    return true;
  });

  return {
    sort(sortSpec) {
      state.sortSpec = sortSpec;
      return this;
    },
    limit(limitValue) {
      state.limitValue = limitValue;
      rows = rows.slice(0, Number(limitValue));
      return this;
    },
    lean: async () => rows,
  };
}

async function callController(handler, queryOverrides = {}) {
  const req = {
    vendorWriteAuth: { vendorId: VENDOR_ID },
    query: {
      vendorId: VENDOR_ID,
      from: "2026-09-18T00:00:00.000Z",
      to: "2026-09-18T23:59:59.999Z",
      ...queryOverrides,
    },
  };
  const res = {
    statusCode: 200,
    payload: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.payload = payload;
      return this;
    },
  };

  await handler(req, res);
  return res;
}

function withMockedBillingSessionFind(fn) {
  return async () => {
    const originals = {
      find: BillingSession.find,
      customerFind: Customer.find,
      customerFindById: Customer.findById,
      transactionFind: Transaction.find,
      vendorCustomerProfileFind: VendorCustomerProfile.find,
    };
    const state = {
      queries: [],
      sortSpec: null,
      limitValue: null,
    };

    BillingSession.find = (query) => {
      state.queries.push(query);
      return buildFindResult(query, state);
    };

    Customer.find = () => ({
      select() {
        return this;
      },
      lean: async () => [
        {
          _id: new mongoose.Types.ObjectId(CUSTOMER_ID),
          phone: "6309719521",
          fullNumber: "916309719521",
        },
      ],
    });
    Customer.findById = () => ({
      lean: async () => ({
        _id: new mongoose.Types.ObjectId(CUSTOMER_ID),
        phone: "6309719521",
        fullNumber: "916309719521",
      }),
    });

    VendorCustomerProfile.find = () => ({
      select() {
        return this;
      },
      lean: async () => [],
    });

    Transaction.find = (query) => {
      const ids = (query?.billingSessionId?.$in || []).map((id) => String(id));
      const rows = sampleTransactions.filter((transaction) =>
        ids.includes(String(transaction.billingSessionId))
      );

      return {
        lean: async () => rows,
      };
    };

    try {
      await fn(state);
    } finally {
      BillingSession.find = originals.find;
      Customer.find = originals.customerFind;
      Customer.findById = originals.customerFindById;
      Transaction.find = originals.transactionFind;
      VendorCustomerProfile.find = originals.vendorCustomerProfileFind;
    }
  };
}

test(
  "vendor revenue drilldown excludes ACTIVE BillingSessions and keeps response shape",
  withMockedBillingSessionFind(async (state) => {
    const res = await callController(vendorDashboardController.getBillsDrilldown);

    assert.equal(res.statusCode, 200);
    assert.equal(state.queries.length, 1);
    assert.equal(state.queries[0].status, "COMPLETED");
    assert.equal(state.limitValue, 101);
    assert.deepEqual(state.sortSpec, { createdAt: -1, _id: -1 });

    const bills = res.payload.data;
    assert.equal(bills.length, 1);
    assert.equal(String(bills[0].billId), COMPLETED_BILL_ID);
    assert.equal(bills[0].total, 800);
    assert.equal(bills[0].grossAmount, 1000);
    assert.equal(bills[0].discountAmount, 200);
    assert.equal(bills[0].billValue, 1000);
    assert.equal(bills[0].netBillValue, 800);
    assert.equal(bills[0].rewardsRedeemedValue, 300);
    assert.equal(bills[0].netCollected, 500);
    assert.equal(bills[0].financialSnapshotAvailable, true);
    assert.equal(bills[0].transactionMissing, false);
    assert.equal(bills[0].earned, 1200);
    assert.equal(bills[0].redeemed, 300);
    assert.equal(bills[0].paymentMode, "CASH");
    assert.equal(bills[0].paymentModeLabel, "Cash");
    assert.equal(bills[0].billedBy.actorType, "ADMIN");
    assert.equal(bills[0].billedBy.actorName, "admin@ynot.co.in");
    assert.equal(bills[0].items[0].resourceName, "Riya");
    assert.equal(typeof bills[0].phone, "string");
  })
);

test(
  "vendor revenue bill labels prefer snapshot, then vendor profile, then phone",
  withMockedBillingSessionFind(async () => {
    const completedBill = sampleBills.find((bill) => String(bill._id) === COMPLETED_BILL_ID);
    const originalSnapshot = completedBill.customerNameSnapshot;
    let profileQuery = null;

    try {
      completedBill.customerNameSnapshot = "";
      VendorCustomerProfile.find = (query) => {
        profileQuery = query;
        return {
          select() {
            return this;
          },
          lean: async () => [
            {
              customerId: new mongoose.Types.ObjectId(CUSTOMER_ID),
              displayName: "Vendor Profile Name",
            },
          ],
        };
      };
      let res = await callController(vendorDashboardController.getBillsDrilldown);
      assert.equal(String(profileQuery.vendorId), VENDOR_ID);
      assert.equal(res.payload.data[0].customerName, "Vendor Profile Name");
      assert.equal(res.payload.data[0].customerLabel, "Vendor Profile Name (6309719521)");

      completedBill.customerNameSnapshot = "Snapshot Name";
      res = await callController(vendorDashboardController.getBillsDrilldown);
      assert.equal(res.payload.data[0].customerName, "Snapshot Name");
      assert.equal(res.payload.data[0].customerLabel, "Snapshot Name (6309719521)");

      completedBill.customerNameSnapshot = "";
      mockVendorCustomerProfileFind([]);
      res = await callController(vendorDashboardController.getBillsDrilldown);
      assert.equal(res.payload.data[0].customerName, "");
      assert.equal(res.payload.data[0].customerLabel, "6309719521");
    } finally {
      completedBill.customerNameSnapshot = originalSnapshot;
    }
  })
);

test("vendor revenue drilldown exposes persisted membership discount breakdown", async () => {
  const originals = {
    find: BillingSession.find,
    customerFind: Customer.find,
    transactionFind: Transaction.find,
    vendorCustomerProfileFind: VendorCustomerProfile.find,
  };
  const billId = new mongoose.Types.ObjectId("6abdc888dac53725ac8225c4");
  const membershipSnapshot = {
    planName: "Silver Plan",
    discountPercentage: 10,
    membershipPlanId: new mongoose.Types.ObjectId(),
    customerMembershipId: new mongoose.Types.ObjectId(),
  };

  BillingSession.find = () => ({
    sort() {
      return this;
    },
    limit() {
      return this;
    },
    lean: async () => [
      {
        _id: billId,
        vendorId: new mongoose.Types.ObjectId(VENDOR_ID),
        customerId: new mongoose.Types.ObjectId(CUSTOMER_ID),
        status: "COMPLETED",
        totalAmount: 988,
        grossAmount: 1100,
        discountAmount: 112,
        membershipDiscountAmount: 60,
        additionalManualDiscountAmount: 52,
        manualDiscountMode: "percent",
        manualDiscountPercent: 5,
        membershipBillingSnapshot: membershipSnapshot,
        pointsEarned: 49,
        pointsRedeemed: 0,
        paymentMode: "CASH",
        createdAt: new Date("2026-10-13T05:00:00.000Z"),
        cartItems: [
          {
            name: "Hair Spa",
            qty: 1,
            price: 600,
            total: 600,
            finalLineAmount: 540,
            membershipDiscountAmount: 60,
            manualDiscountAmount: 0,
            membershipDiscountApplied: true,
          },
          {
            name: "Hair Cut",
            qty: 1,
            price: 500,
            total: 500,
            finalLineAmount: 448,
            membershipDiscountAmount: 0,
            manualDiscountAmount: 52,
            membershipDiscountApplied: false,
          },
        ],
      },
    ],
  });
    mockCustomerFind();
    Customer.findById = () => ({
      lean: async () => ({
        _id: new mongoose.Types.ObjectId(CUSTOMER_ID),
        phone: "6309719521",
        fullNumber: "916309719521",
      }),
    });
  mockVendorCustomerProfileFind();
  Transaction.find = () => ({
    lean: async () => [
      {
        billingSessionId: billId,
        totalAmount: 988,
        grossAmount: 1100,
        discountAmount: 112,
        membershipDiscountAmount: 60,
        additionalManualDiscountAmount: 52,
        membershipBillingSnapshot: membershipSnapshot,
        redeemedPoints: 0,
        redeemValue: 0,
        finalPaidAmount: 988,
      },
    ],
  });

  try {
    const res = await callController(vendorDashboardController.getBillsDrilldown);
    const bill = res.payload.data[0];

    assert.equal(res.statusCode, 200);
    assert.equal(bill.grossAmount, 1100);
    assert.equal(bill.discountAmount, 112);
    assert.equal(bill.membershipDiscountAmount, 60);
    assert.equal(bill.additionalManualDiscountAmount, 52);
    assert.equal(bill.totalSavings, 112);
    assert.equal(bill.manualDiscountPercent, 5);
    assert.equal(bill.membership.planName, "Silver Plan");
    assert.equal(bill.membership.discountPercentage, 10);
    assert.equal(bill.netCollected, 988);
  } finally {
      BillingSession.find = originals.find;
      Customer.find = originals.customerFind;
      Customer.findById = originals.customerFindById;
      Transaction.find = originals.transactionFind;
      VendorCustomerProfile.find = originals.vendorCustomerProfileFind;
    }
});

test("vendor revenue drilldown derives membership breakdown from item allocations", async () => {
  const originals = {
    find: BillingSession.find,
    customerFind: Customer.find,
    transactionFind: Transaction.find,
    vendorCustomerProfileFind: VendorCustomerProfile.find,
  };
  const billId = new mongoose.Types.ObjectId("6abdc888dac53725ac8225c5");
  const membershipSnapshot = {
    planName: "Silver Plan",
    discountPercentage: 10,
  };

  BillingSession.find = () => ({
    sort() {
      return this;
    },
    limit() {
      return this;
    },
    lean: async () => [
      {
        _id: billId,
        vendorId: new mongoose.Types.ObjectId(VENDOR_ID),
        customerId: new mongoose.Types.ObjectId(CUSTOMER_ID),
        status: "COMPLETED",
        totalAmount: 988,
        grossAmount: 1100,
        discountAmount: 112,
        manualDiscountMode: "percent",
        manualDiscountPercent: 5,
        membershipBillingSnapshot: membershipSnapshot,
        pointsEarned: 49,
        pointsRedeemed: 0,
        createdAt: new Date("2026-10-13T05:00:00.000Z"),
        cartItems: [
          {
            name: "Hair Spa",
            qty: 1,
            price: 600,
            total: 600,
            membershipDiscountAmount: 60,
            manualDiscountAmount: 27,
          },
          {
            name: "Hair Cut",
            qty: 1,
            price: 500,
            total: 500,
            membershipDiscountAmount: 0,
            manualDiscountAmount: 25,
          },
        ],
      },
    ],
  });
  mockCustomerFind([{ _id: new mongoose.Types.ObjectId(CUSTOMER_ID), phone: "6309719521" }]);
  mockVendorCustomerProfileFind();
  Transaction.find = () => ({
    lean: async () => [
      {
        billingSessionId: billId,
        redeemValue: 0,
        finalPaidAmount: 988,
      },
    ],
  });

  try {
    const res = await callController(vendorDashboardController.getBillsDrilldown);
    const bill = res.payload.data[0];

    assert.equal(res.statusCode, 200);
    assert.equal(bill.membershipDiscountAmount, 60);
    assert.equal(bill.additionalManualDiscountAmount, 52);
    assert.equal(bill.totalSavings, 112);
    assert.equal(bill.membership.planName, "Silver Plan");
  } finally {
    BillingSession.find = originals.find;
    Customer.find = originals.customerFind;
    Transaction.find = originals.transactionFind;
    VendorCustomerProfile.find = originals.vendorCustomerProfileFind;
  }
});

test(
  "vendor revenue drilldown preserves date filtering with COMPLETED status",
  withMockedBillingSessionFind(async (state) => {
    const res = await callController(vendorDashboardController.getBillsDrilldown, {
      from: "2026-09-17T00:00:00.000Z",
      to: "2026-09-17T23:59:59.999Z",
    });

    assert.equal(state.queries[0].status, "COMPLETED");
    assert.ok(state.queries[0].createdAt.$gte instanceof Date);
    assert.ok(state.queries[0].createdAt.$lt instanceof Date);
    assert.equal(
      state.queries[0].createdAt.$lt.toISOString(),
      "2026-09-18T00:00:00.000Z"
    );
    assert.equal(res.payload.data.length, 1);
    assert.equal(String(res.payload.data[0].billId), OUT_OF_RANGE_BILL_ID);
    assert.equal(res.payload.data[0].grossAmount, null);
    assert.equal(res.payload.data[0].discountAmount, null);
    assert.equal(res.payload.data[0].billValue, 1500);
    assert.equal(res.payload.data[0].netBillValue, 1500);
    assert.equal(res.payload.data[0].rewardsRedeemedValue, 0);
    assert.equal(res.payload.data[0].netCollected, 1500);
    assert.equal(res.payload.data[0].membershipDiscountAmount, 0);
    assert.equal(res.payload.data[0].additionalManualDiscountAmount, 0);
    assert.equal(res.payload.data[0].membership, null);
    assert.equal(res.payload.data[0].financialSnapshotAvailable, false);
    assert.equal(res.payload.data[0].transactionMissing, false);
    assert.equal(res.payload.data[0].paymentMode, null);
    assert.equal(res.payload.data[0].paymentModeLabel, "Not Recorded");
  })
);

test(
  "vendor revenue drilldown returns ONLINE payment labels from BillingSession only",
  withMockedBillingSessionFind(async () => {
    const res = await callController(vendorDashboardController.getBillsDrilldown, {
      from: "2026-09-16T00:00:00.000Z",
      to: "2026-09-16T23:59:59.999Z",
    });

    assert.equal(res.statusCode, 200);
    assert.equal(res.payload.data.length, 1);
    assert.equal(String(res.payload.data[0].billId), ONLINE_BILL_ID);
    assert.equal(res.payload.data[0].paymentMode, "ONLINE");
    assert.equal(res.payload.data[0].paymentModeLabel, "Online");
    assert.equal(res.payload.data[0].netCollected, 700);
  })
);

test(
  "failed OTP redemption ACTIVE session cannot appear through revenue endpoint",
  withMockedBillingSessionFind(async () => {
    const res = await callController(vendorDashboardController.getBillsDrilldown, {
      from: "2026-09-18T05:13:30.000Z",
      to: "2026-09-18T05:13:40.000Z",
    });

    assert.equal(res.payload.data.length, 0);
  })
);

test(
  "completed bill remains returned even when WhatsApp delivery did not send",
  withMockedBillingSessionFind(async () => {
    const res = await callController(vendorDashboardController.getBillsDrilldown);

    assert.equal(res.payload.data.length, 1);
    assert.equal(String(res.payload.data[0].billId), COMPLETED_BILL_ID);
    assert.equal(res.payload.data[0].total, 800);
  })
);

test("vendor revenue bill summary aggregates all completed bills beyond drilldown limit", async () => {
  const originalAggregate = BillingSession.aggregate;
  const originalPaymentAggregate = BillingPayment.aggregate;
  const originalMembershipAggregate = CustomerMembership.aggregate;
  const originalReadyState = mongoose.connection.readyState;
  const aggregatePipelines = [];
  const completedBillCount = 142;
  const netCollectedPerBill = 890;
  const onlineBills = 50;
  const cashBills = 60;
  const notRecordedBills = completedBillCount - onlineBills - cashBills;

  BillingSession.aggregate = async (pipeline) => {
    aggregatePipelines.push(pipeline);
    if (pipeline[0]?.$match?.paymentTrackingVersion?.$ne === 1) {
      return [{
        billCollectionsPaise: completedBillCount * netCollectedPerBill * 100,
        upiCollectionsPaise: onlineBills * netCollectedPerBill * 100,
        cashCollectionsPaise: cashBills * netCollectedPerBill * 100,
        notRecordedCollectionsPaise: notRecordedBills * netCollectedPerBill * 100,
      }];
    }
    if (pipeline[0]?.$match?.paymentTrackingVersion === 1 || pipeline[0]?.$match?.status?.$in) {
      return [];
    }
    return [
      {
        billValue: completedBillCount * 1000,
        netBillValue: completedBillCount * 900,
        discountsGiven: completedBillCount * 100,
        rewardsRedeemed: completedBillCount * 10,
        netCollected: completedBillCount * netCollectedPerBill,
        onlineCollected: onlineBills * netCollectedPerBill,
        cashCollected: cashBills * netCollectedPerBill,
        notRecordedCollected: notRecordedBills * netCollectedPerBill,
        pointsDistributed: completedBillCount * 5,
        totalBills: completedBillCount,
        orders: completedBillCount,
      },
    ];
  };
  BillingPayment.aggregate = async () => [];
  CustomerMembership.aggregate = async () => [];
  mongoose.connection.readyState = 1;

  try {
    const res = await callController(vendorDashboardController.getBillsSummary, {
      from: "2026-09-01T00:00:00.000Z",
      to: "2026-09-30T23:59:59.999Z",
    });

    assert.equal(res.statusCode, 200);
    assert.equal(res.payload.success, true);
    assert.equal(res.payload.data.totalBills, 142);
    assert.equal(res.payload.data.billValue, 142000);
    assert.equal(res.payload.data.discountsGiven, 14200);
    assert.equal(res.payload.data.rewardsRedeemed, 1420);
    assert.equal(res.payload.data.netCollected, 126380);
    assert.equal(res.payload.data.pointsDistributed, 710);
    assert.equal(
      res.payload.data.onlineCollected +
        res.payload.data.cashCollected +
        res.payload.data.notRecordedCollected,
      res.payload.data.netCollected
    );

    const pipeline = aggregatePipelines[0];
    assert.equal(pipeline[0].$match.status, "COMPLETED");
    assert.ok(pipeline[0].$match.createdAt.$gte instanceof Date);
    assert.ok(pipeline[0].$match.createdAt.$lt instanceof Date);
    assert.equal(
      pipeline[0].$match.createdAt.$lt.toISOString(),
      "2026-10-01T00:00:00.000Z"
    );
    assert.equal(JSON.stringify(pipeline).includes("$limit"), false);
  } finally {
    BillingSession.aggregate = originalAggregate;
    BillingPayment.aggregate = originalPaymentAggregate;
    CustomerMembership.aggregate = originalMembershipAggregate;
    mongoose.connection.readyState = originalReadyState;
  }
});

test("historical month bill summary does not truncate beyond 250 bills", async () => {
  const originalAggregate = BillingSession.aggregate;
  const originalPaymentAggregate = BillingPayment.aggregate;
  const originalMembershipAggregate = CustomerMembership.aggregate;
  const originalReadyState = mongoose.connection.readyState;
  const completedBillCount = 300;

  BillingSession.aggregate = async (pipeline) => {
    if (pipeline[0]?.$match?.paymentTrackingVersion?.$ne === 1) {
      return [{
        billCollectionsPaise: completedBillCount * 500 * 100,
        upiCollectionsPaise: completedBillCount * 500 * 100,
      }];
    }
    if (pipeline[0]?.$match?.paymentTrackingVersion === 1 || pipeline[0]?.$match?.status?.$in) {
      return [];
    }
    return [{
      billValue: completedBillCount * 500,
      netBillValue: completedBillCount * 500,
      discountsGiven: 0,
      rewardsRedeemed: 0,
      netCollected: completedBillCount * 500,
      onlineCollected: completedBillCount * 500,
      cashCollected: 0,
      notRecordedCollected: 0,
      pointsDistributed: completedBillCount * 2,
      totalBills: completedBillCount,
      orders: completedBillCount,
    }];
  };
  BillingPayment.aggregate = async () => [];
  CustomerMembership.aggregate = async () => [];
  mongoose.connection.readyState = 1;

  try {
    const res = await callController(vendorDashboardController.getBillsSummary, {
      from: "2026-08-01T00:00:00.000Z",
      to: "2026-09-01T00:00:00.000Z",
    });

    assert.equal(res.statusCode, 200);
    assert.equal(res.payload.data.totalBills, 300);
    assert.equal(res.payload.data.billValue, 150000);
    assert.equal(res.payload.data.netCollected, 150000);
    assert.equal(res.payload.data.pointsDistributed, 600);
  } finally {
    BillingSession.aggregate = originalAggregate;
    BillingPayment.aggregate = originalPaymentAggregate;
    CustomerMembership.aggregate = originalMembershipAggregate;
    mongoose.connection.readyState = originalReadyState;
  }
});

test(
  "legacy vendor bill-list endpoint also requires COMPLETED status",
  withMockedBillingSessionFind(async (state) => {
    const res = await callController(vendorBillingController.getVendorBills);

    assert.equal(res.statusCode, 200);
    assert.equal(state.queries[0].status, "COMPLETED");
    assert.equal(res.payload.data.length, 1);
    assert.equal(res.payload.data[0].billedBy.actorType, "ADMIN");
    assert.equal(String(res.payload.data[0].billId), COMPLETED_BILL_ID);
    assert.equal(res.payload.data[0].billValue, 1000);
    assert.equal(res.payload.data[0].netBillValue, 800);
    assert.equal(res.payload.data[0].rewardsRedeemedValue, 300);
    assert.equal(res.payload.data[0].netCollected, 500);
  })
);

test(
  "revenue response safely falls back when historical Transaction is missing",
  withMockedBillingSessionFind(async () => {
    const originalTransactionFind = Transaction.find;
    Transaction.find = () => ({ lean: async () => [] });

    try {
      const res = await callController(vendorDashboardController.getBillsDrilldown);
      const bill = res.payload.data[0];

      assert.equal(bill.transactionMissing, true);
      assert.equal(bill.rewardsRedeemedValue, 300);
      assert.equal(bill.netCollected, 500);
    } finally {
      Transaction.find = originalTransactionFind;
    }
  })
);

test(
  "discount plus full redemption reports collected amount as zero",
  withMockedBillingSessionFind(async () => {
    const originalTransactionFind = Transaction.find;
    Transaction.find = (query) => {
      const ids = (query?.billingSessionId?.$in || []).map((id) => String(id));
      const rows = ids.includes(COMPLETED_BILL_ID)
        ? [
            {
              billingSessionId: new mongoose.Types.ObjectId(COMPLETED_BILL_ID),
              totalAmount: 800,
              grossAmount: 1000,
              discountAmount: 200,
              redeemedPoints: 800,
              redeemValue: 800,
              finalPaidAmount: 0,
            },
          ]
        : [];

      return { lean: async () => rows };
    };

    try {
      const res = await callController(vendorDashboardController.getBillsDrilldown);
      const bill = res.payload.data[0];

      assert.equal(bill.grossAmount, 1000);
      assert.equal(bill.discountAmount, 200);
      assert.equal(bill.billValue, 1000);
      assert.equal(bill.netBillValue, 800);
      assert.equal(bill.rewardsRedeemedValue, 800);
      assert.equal(bill.netCollected, 0);
    } finally {
      Transaction.find = originalTransactionFind;
    }
  })
);

test(
  "discount without rewards reports gross bill value and collected net bill value",
  withMockedBillingSessionFind(async () => {
    const originalTransactionFind = Transaction.find;
    Transaction.find = (query) => {
      const ids = (query?.billingSessionId?.$in || []).map((id) => String(id));
      const rows = ids.includes(COMPLETED_BILL_ID)
        ? [
            {
              billingSessionId: new mongoose.Types.ObjectId(COMPLETED_BILL_ID),
              totalAmount: 800,
              grossAmount: 1000,
              discountAmount: 200,
              redeemedPoints: 0,
              redeemValue: 0,
              finalPaidAmount: 800,
            },
          ]
        : [];

      return { lean: async () => rows };
    };

    try {
      const res = await callController(vendorDashboardController.getBillsDrilldown);
      const bill = res.payload.data[0];

      assert.equal(bill.billValue, 1000);
      assert.equal(bill.discountAmount, 200);
      assert.equal(bill.rewardsRedeemedValue, 0);
      assert.equal(bill.netCollected, 800);
    } finally {
      Transaction.find = originalTransactionFind;
    }
  })
);

test("billing cart update stores valid financial snapshot", async () => {
  const originals = {
    findByIdAndUpdate: BillingSession.findByIdAndUpdate,
  };
  let updatePayload = null;

  BillingSession.findByIdAndUpdate = async (_id, update) => {
    updatePayload = update;
    return { _id, ...update };
  };

  const req = {
    body: {
      billingId: COMPLETED_BILL_ID,
      grossAmount: 1000,
      discountAmount: 200,
      cartItems: [
        {
          name: "Professional Hair Styling",
          price: 1000,
          qty: 1,
        },
      ],
    },
  };
  const res = {
    statusCode: 200,
    payload: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.payload = payload;
      return this;
    },
  };

  try {
    await billingController.updateBillingCart(req, res);
  } finally {
    BillingSession.findByIdAndUpdate = originals.findByIdAndUpdate;
  }

  assert.equal(res.statusCode, 200);
  assert.equal(updatePayload.totalAmount, 800);
  assert.equal(updatePayload.grossAmount, 1000);
  assert.equal(updatePayload.discountAmount, 200);
});

test("billing cart update stores no-discount financial snapshot", async () => {
  const originalFindByIdAndUpdate = BillingSession.findByIdAndUpdate;
  let updatePayload = null;

  BillingSession.findByIdAndUpdate = async (_id, update) => {
    updatePayload = update;
    return { _id, ...update };
  };

  const req = {
    body: {
      billingId: COMPLETED_BILL_ID,
      grossAmount: 1000,
      discountAmount: 0,
      cartItems: [
        {
          name: "Professional Hair Styling",
          price: 1000,
          qty: 1,
        },
      ],
    },
  };
  const res = {
    statusCode: 200,
    payload: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.payload = payload;
      return this;
    },
  };

  try {
    await billingController.updateBillingCart(req, res);
  } finally {
    BillingSession.findByIdAndUpdate = originalFindByIdAndUpdate;
  }

  assert.equal(res.statusCode, 200);
  assert.equal(updatePayload.totalAmount, 1000);
  assert.equal(updatePayload.grossAmount, 1000);
  assert.equal(updatePayload.discountAmount, 0);
});

test("billing cart update normalizes serialized quantity 1", async () => {
  const originalFindByIdAndUpdate = BillingSession.findByIdAndUpdate;
  let updatePayload = null;
  BillingSession.findByIdAndUpdate = async (_id, update) => {
    updatePayload = update;
    return { _id, ...update };
  };
  const req = {
    body: {
      billingId: COMPLETED_BILL_ID,
      grossAmount: 500,
      discountAmount: 0,
      cartItems: [{ name: "Hair Spa", price: 500, qty: "1" }],
    },
  };
  const res = {
    statusCode: 200,
    payload: null,
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.payload = payload; return this; },
  };
  try {
    await billingController.updateBillingCart(req, res);
  } finally {
    BillingSession.findByIdAndUpdate = originalFindByIdAndUpdate;
  }
  assert.equal(res.statusCode, 200);
  assert.equal(updatePayload.cartItems[0].qty, 1);
  assert.equal(updatePayload.cartItems[0].total, 500);
});

test("billing cart update rejects invalid quantities before persistence", async () => {
  const originalFindByIdAndUpdate = BillingSession.findByIdAndUpdate;
  let updateCalled = false;
  BillingSession.findByIdAndUpdate = async () => {
    updateCalled = true;
  };
  const req = {
    body: {
      billingId: COMPLETED_BILL_ID,
      cartItems: [{ name: "Hair Spa", price: 500, qty: 0 }],
    },
  };
  const res = {
    statusCode: 200,
    payload: null,
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.payload = payload; return this; },
  };
  try {
    await billingController.updateBillingCart(req, res);
  } finally {
    BillingSession.findByIdAndUpdate = originalFindByIdAndUpdate;
  }
  assert.equal(res.statusCode, 400);
  assert.equal(updateCalled, false);
});

test("billing cart update stores manual discount percent metadata", async () => {
  const originalFindByIdAndUpdate = BillingSession.findByIdAndUpdate;
  let updatePayload = null;

  BillingSession.findByIdAndUpdate = async (_id, update) => {
    updatePayload = update;
    return { _id, ...update };
  };

  const req = {
    body: {
      billingId: COMPLETED_BILL_ID,
      grossAmount: 100,
      discountAmount: 5,
      manualDiscountMode: "percent",
      manualDiscountPercent: 5,
      cartItems: [
        {
          name: "Service A",
          price: 50,
          qty: 1,
        },
        {
          name: "Service B",
          price: 50,
          qty: 1,
        },
      ],
    },
  };
  const res = {
    statusCode: 200,
    payload: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.payload = payload;
      return this;
    },
  };

  try {
    await billingController.updateBillingCart(req, res);
  } finally {
    BillingSession.findByIdAndUpdate = originalFindByIdAndUpdate;
  }

  assert.equal(res.statusCode, 200);
  assert.equal(updatePayload.totalAmount, 95);
  assert.equal(updatePayload.grossAmount, 100);
  assert.equal(updatePayload.discountAmount, 5);
  assert.equal(updatePayload.manualDiscountMode, "percent");
  assert.equal(updatePayload.manualDiscountPercent, 5);
});

test("billing cart update rejects inconsistent financial snapshot", async () => {
  const req = {
    body: {
      billingId: COMPLETED_BILL_ID,
      grossAmount: 1000,
      discountAmount: 50,
      cartItems: [
        {
          name: "Professional Hair Styling",
          price: 900,
          qty: 1,
        },
      ],
    },
  };
  const res = {
    statusCode: 200,
    payload: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.payload = payload;
      return this;
    },
  };

  await billingController.updateBillingCart(req, res);

  assert.equal(res.statusCode, 400);
  assert.equal(res.payload.success, false);
});

test("vendor revenue period summary and chart aggregations require COMPLETED status", () => {
  const source = fs.readFileSync(
    path.join(__dirname, "../controllers/vendorDashboardController.js"),
    "utf8"
  );

  const itemNetRevenueSection = source.slice(
    source.indexOf("function getCartItemNetRevenueExpression"),
    source.indexOf("function getFinancialAccumulatorStage")
  );
  const summarySection = source.slice(
    source.indexOf("exports.getDashboardSummary"),
    source.indexOf("exports.getFinancialYearMonthly")
  );
  const monthlySection = source.slice(
    source.indexOf("exports.getFinancialYearMonthly"),
    source.indexOf("exports.getTopServices")
  );
  const dailyTrendSection = source.slice(
    source.indexOf("exports.getDailyTrend"),
    source.indexOf("exports.getBillsDrilldown")
  );
  const stylistSection = source.slice(source.indexOf("exports.getStylistPerformance"));
  const topServicesSection = source.slice(
    source.indexOf("exports.getTopServices"),
    source.indexOf("exports.getDailyTrend")
  );

  assert.match(summarySection, /status:\s*"COMPLETED"/);
  assert.match(summarySection, /todayBillValue/);
  assert.match(summarySection, /monthBillValue/);
  assert.match(monthlySection, /status:\s*"COMPLETED"/);
  assert.match(monthlySection, /billValue/);
  assert.match(monthlySection, /getIstRollingMonthWindow/);
  assert.match(monthlySection, /timezone:\s*REPORTING_TIMEZONE/);
  assert.match(monthlySection, /\$sort:\s*\{\s*_id:\s*1\s*\}/);
  assert.match(dailyTrendSection, /status:\s*"COMPLETED"/);
  assert.match(stylistSection, /status:\s*"COMPLETED"/);
  assert.match(itemNetRevenueSection, /cartItems\.finalLineAmount/);
  assert.match(itemNetRevenueSection, /cartItems\.membershipDiscountAmount/);
  assert.match(itemNetRevenueSection, /cartItems\.manualDiscountAmount/);
  assert.match(topServicesSection, /getCartItemNetRevenueExpression\(\)/);
  assert.match(stylistSection, /BillingSession\.find/);
  assert.match(stylistSection, /getTransactionsForBills/);
  assert.match(stylistSection, /CustomerMembership\.find/);
  assert.match(stylistSection, /buildReportItemBreakdown/);
});

test("stylist performance uses persisted net item revenue with allocation fallback", async () => {
  const originals = {
    billingFind: BillingSession.find,
    membershipFind: CustomerMembership.find,
    transactionFind: Transaction.find,
  };
  const membershipId = new mongoose.Types.ObjectId("6acdc56ed47dc604dcd13384");
  const relaxItemId = new mongoose.Types.ObjectId("69e7342c717a6defb0c40947");
  const omegaItemId = new mongoose.Types.ObjectId("69e7342c717a6defb0c4094a");

  BillingSession.find = (query) => {
    assert.equal(query.status, "COMPLETED");
    assert.ok(query.createdAt.$gte instanceof Date);
    return {
      select() {
        return this;
      },
      lean: async () => [
        {
          _id: new mongoose.Types.ObjectId("6aceeba96be139f321d43cb1"),
          vendorId: new mongoose.Types.ObjectId(VENDOR_ID),
          status: "COMPLETED",
          totalAmount: 988,
          grossAmount: 1100,
          discountAmount: 112,
          membershipDiscountAmount: 60,
          additionalManualDiscountAmount: 52,
          manualDiscountMode: "percent",
          manualDiscountPercent: 5,
          membershipBillingSnapshot: {
            customerMembershipId: membershipId,
            planName: "Silver Plan",
            discountPercentage: 10,
            minimumBillAmount: 500,
            allowAdditionalDiscountOnMembershipItems: true,
            allowRewardsOnMembershipItems: true,
          },
          cartItems: [
            {
              itemId: relaxItemId,
              name: "Relax",
              price: 600,
              qty: 1,
              total: 600,
              resourceId: new mongoose.Types.ObjectId("652000000000000000000011"),
              resourceName: "Ravi",
            },
            {
              itemId: omegaItemId,
              name: "Hair Fall Treat (Omega)",
              price: 500,
              qty: 1,
              total: 500,
              resourceId: new mongoose.Types.ObjectId("652000000000000000000012"),
              resourceName: "Veena",
            },
          ],
        },
      ],
    };
  };
  CustomerMembership.find = () => ({
    lean: async () => [
      {
        _id: membershipId,
        serviceEligibilityOverride: {
          eligibleMenuItemIds: [relaxItemId],
        },
        benefitRulesOverride: {
          allowAdditionalDiscountOnMembershipItems: true,
          allowRewardsOnMembershipItems: true,
        },
        planSnapshot: {
          eligibleMenuItemIds: [relaxItemId],
          discountPercentage: 10,
          minimumBillAmount: 500,
        },
      },
    ],
  });
  Transaction.find = () => ({ lean: async () => [] });

  const req = {
    query: {
      vendorId: VENDOR_ID,
      range: "today",
    },
  };
  const res = {
    statusCode: 200,
    payload: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.payload = payload;
      return this;
    },
  };

  try {
    await vendorDashboardController.getStylistPerformance(req, res);
  } finally {
    BillingSession.find = originals.billingFind;
    CustomerMembership.find = originals.membershipFind;
    Transaction.find = originals.transactionFind;
  }

  assert.equal(res.statusCode, 200);
  assert.equal(res.payload.reconciliation.complete, true);
  assert.equal(res.payload.data[0].stylist, "Ravi");
  assert.equal(res.payload.data[0].grossRevenue, 600);
  assert.equal(res.payload.data[0].allocatedDiscounts, 87);
  assert.equal(res.payload.data[0].netRevenue, 513);
  assert.equal(res.payload.data[0].revenue, 513);
  assert.equal(res.payload.data[1].stylist, "Veena");
  assert.equal(res.payload.data[1].grossRevenue, 500);
  assert.equal(res.payload.data[1].allocatedDiscounts, 25);
  assert.equal(res.payload.data[1].netRevenue, 475);
  assert.equal(res.payload.data[1].revenue, 475);
});

test("stylist performance counts identified customers and anonymous bill visits per stylist", async () => {
  const originalFind = BillingSession.find;
  const originalTransactionFind = Transaction.find;
  const raviId = new mongoose.Types.ObjectId("652000000000000000000011");
  const veenaId = new mongoose.Types.ObjectId("652000000000000000000012");
  const customerId = new mongoose.Types.ObjectId("690d8bf7a6dc67fbf8757115");
  const makeItem = (name, resourceId, resourceName, quantity = 1) => ({
    itemId: new mongoose.Types.ObjectId(),
    name,
    price: 100,
    qty: quantity,
    total: 100 * quantity,
    finalLineAmount: 100 * quantity,
    resourceId,
    resourceName,
  });
  const bills = [
    {
      _id: new mongoose.Types.ObjectId(),
      customerId,
      customerPhoneSnapshot: "919876543210",
      cartItems: [
        makeItem("Hair Cut", raviId, "Ravi"),
        makeItem("Shave", raviId, "Ravi"),
        makeItem("Facial", veenaId, "Veena"),
      ],
    },
    {
      _id: new mongoose.Types.ObjectId(),
      customerId,
      customerPhoneSnapshot: "9876543210",
      cartItems: [makeItem("Hair Spa", raviId, "Ravi", 2)],
    },
    {
      _id: new mongoose.Types.ObjectId(),
      customerId: null,
      customerPhoneSnapshot: "+91 98765 43210",
      cartItems: [makeItem("Legacy phone-only visit", raviId, "Ravi")],
    },
    {
      _id: new mongoose.Types.ObjectId(),
      customerId: null,
      customerPhoneSnapshot: "+91 99887 76655",
      cartItems: [
        makeItem("Trim", raviId, "Ravi"),
        makeItem("Colour", veenaId, "Veena"),
      ],
    },
    {
      _id: new mongoose.Types.ObjectId(),
      customerId: null,
      customerPhoneSnapshot: "9988776655",
      cartItems: [makeItem("Wash", raviId, "Ravi")],
    },
    {
      _id: new mongoose.Types.ObjectId(),
      customerId: null,
      customerPhoneSnapshot: "",
      cartItems: [
        makeItem("Unknown customer service", raviId, "Ravi"),
        makeItem("Unassigned service", null, ""),
      ],
    },
    {
      _id: new mongoose.Types.ObjectId(),
      customerId: null,
      customerPhoneSnapshot: "",
      cartItems: [
        makeItem("Anonymous haircut", raviId, "Ravi"),
        makeItem("Anonymous shave", raviId, "Ravi"),
      ],
    },
  ];

  BillingSession.find = (query) => {
    assert.equal(query.status, "COMPLETED");
    return {
      select(fields) {
        assert.equal(fields.customerId, 1);
        assert.equal(fields.customerPhoneSnapshot, 1);
        return this;
      },
      lean: async () => bills,
    };
  };
  Transaction.find = () => ({ lean: async () => [] });

  const req = { query: { vendorId: VENDOR_ID, range: "today" } };
  const res = {
    statusCode: 200,
    payload: null,
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.payload = payload; return this; },
  };

  try {
    await vendorDashboardController.getStylistPerformance(req, res);
  } finally {
    BillingSession.find = originalFind;
    Transaction.find = originalTransactionFind;
  }

  const ravi = res.payload.data.find((row) => row.stylist === "Ravi");
  const veena = res.payload.data.find((row) => row.stylist === "Veena");
  const unassigned = res.payload.data.find((row) => row.stylist === "No Stylist Selected");

  assert.equal(ravi.services, 10);
  assert.equal(ravi.customersAttended, 4);
  assert.equal(ravi.unidentifiedCustomerBills, 2);
  assert.equal(veena.customersAttended, 2);
  assert.equal(veena.unidentifiedCustomerBills, 0);
  assert.equal(unassigned.customersAttended, 1);
  assert.equal(unassigned.unidentifiedCustomerBills, 1);
});

test("stylist performance uses Transaction discount snapshots when legacy bills are sparse", async () => {
  const originalBillingFind = BillingSession.find;
  const originalTransactionFind = Transaction.find;
  const billId = new mongoose.Types.ObjectId("6aceeba96be139f321d43cb2");

  BillingSession.find = () => ({
    select() { return this; },
    lean: async () => [{
      _id: billId,
      cartItems: [{
        name: "Legacy service",
        qty: 1,
        total: 1000,
        resourceName: "Ravi",
      }],
    }],
  });
  Transaction.find = () => ({
    lean: async () => [{ billingSessionId: billId, discountAmount: 100 }],
  });

  const req = { query: { vendorId: VENDOR_ID, range: "today" } };
  const res = {
    statusCode: 200,
    payload: null,
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.payload = payload; return this; },
  };

  try {
    await vendorDashboardController.getStylistPerformance(req, res);
  } finally {
    BillingSession.find = originalBillingFind;
    Transaction.find = originalTransactionFind;
  }

  assert.equal(res.statusCode, 200);
  assert.equal(res.payload.data[0].grossRevenue, 1000);
  assert.equal(res.payload.data[0].allocatedDiscounts, 100);
  assert.equal(res.payload.data[0].netRevenue, 900);
  assert.equal(res.payload.data[0].revenue, 900);
});

test("vendor revenue payment breakdown reconciles legacy and split BillingSession payments", () => {
  const source = fs.readFileSync(
    path.join(__dirname, "../controllers/vendorDashboardController.js"),
    "utf8"
  );
  const accumulatorSection = source.slice(
    source.indexOf("function getFinancialAccumulatorStage"),
    source.indexOf("function getFinancialGroupStage")
  );
  const drilldownSection = source.slice(
    source.indexOf("exports.getBillsDrilldown"),
    source.indexOf("exports.getStylistPerformance")
  );

  assert.match(accumulatorSection, /onlineCollected/);
  assert.match(accumulatorSection, /cashCollected/);
  assert.match(accumulatorSection, /notRecordedCollected/);
  assert.match(accumulatorSection, /\$eq:\s*\[\s*"\$paymentMode",\s*"ONLINE"\s*\]/);
  assert.match(accumulatorSection, /\$eq:\s*\[\s*"\$paymentMode",\s*"CASH"\s*\]/);
  assert.match(accumulatorSection, /paymentBreakdown\.cashAmountPaise/);
  assert.match(accumulatorSection, /paymentBreakdown\.onlineAmountPaise/);
  assert.match(accumulatorSection, /\$divide/);
  assert.match(accumulatorSection, /netCollectedExpression/);
  assert.match(accumulatorSection, /transaction\.finalPaidAmount/);
  assert.equal(accumulatorSection.includes("transaction.paymentMode"), false);
  assert.match(drilldownSection, /getStoredPaymentAllocation/);
  assert.match(drilldownSection, /paymentBreakdown:\s*paymentAllocation\.paymentBreakdown/);
  assert.equal(drilldownSection.includes("transaction.paymentMode"), false);
});

function buildCompletionResponse() {
  return {
    statusCode: 200,
    payload: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.payload = payload;
      return this;
    },
  };
}

function buildCompletionBilling(overrides = {}) {
  return {
    _id: new mongoose.Types.ObjectId(COMPLETED_BILL_ID),
    vendorId: new mongoose.Types.ObjectId(VENDOR_ID),
    customerId: null,
    billingMode: "WALK_IN",
    status: "ACTIVE",
    totalAmount: 800,
    grossAmount: 1000,
    discountAmount: 200,
    pointsEarned: 0,
    pointsRedeemed: 0,
    otpVerified: false,
    saveCalled: false,
    async save() {
      this.saveCalled = true;
      return this;
    },
    ...overrides,
  };
}

function buildMockEarn(remainingPoints, overrides = {}) {
  return {
    remainingPoints,
    saveCalled: 0,
    async save() {
      this.saveCalled += 1;
      return this;
    },
    ...overrides,
  };
}

function buildCustomerMembership(overrides = {}) {
  const membershipId = new mongoose.Types.ObjectId();
  const planId = new mongoose.Types.ObjectId();
  return {
    _id: membershipId,
    vendorId: new mongoose.Types.ObjectId(VENDOR_ID),
    customerId: new mongoose.Types.ObjectId(CUSTOMER_ID),
    membershipPlanId: planId,
    membershipType: "DISCOUNT",
    status: "ACTIVE",
    activatedAt: new Date("2026-10-01T00:00:00.000Z"),
    expiresAt: new Date("2026-11-01T00:00:00.000Z"),
    planSnapshot: {
      planId,
      name: "Silver Plan",
      duration: "MONTHLY",
      sellingPrice: 999,
      discountPercentage: 10,
      minimumBillAmount: 500,
      eligibleMenuItemIds: [new mongoose.Types.ObjectId("652000000000000000000001")],
      allowAdditionalDiscountOnMembershipItems: true,
      allowRewardsOnMembershipItems: true,
      benefitSemanticsVersion: "MEMBERSHIP_ITEM_FLAGS_V1",
    },
    ...overrides,
  };
}

async function withMockedCompletionFlow(billing, fn, options = {}) {
  const originals = {
    findById: BillingSession.findById,
    findOneAndUpdate: BillingSession.findOneAndUpdate,
    customerMembershipFind: CustomerMembership.find,
    transactionCreate: Transaction.create,
    loyaltyFind: LoyaltyLedger.find,
    loyaltyCreate: LoyaltyLedger.create,
    loyaltyRuleFindOne: VendorLoyaltyRule.findOne,
    customerFindById: Customer.findById,
    vendorFindById: Vendor.findById,
    setImmediate: global.setImmediate,
  };
  const state = {
    transactionPayload: null,
    closeUpdate: null,
    ledgerCreates: [],
    loyaltyFindCalls: 0,
    immediatePromises: [],
    loyaltyEarns:
      options.loyaltyEarns ||
      [
        {
          remainingPoints: 500,
          saveCalled: 0,
          async save() {
            this.saveCalled += 1;
            return this;
          },
        },
      ],
  };

  BillingSession.findById = async () => billing;
  CustomerMembership.find = () => ({
    sort() {
      return this;
    },
    session() {
      return this;
    },
    lean: async () => options.memberships || [],
  });
  BillingSession.findOneAndUpdate = async (_query, update) => {
    const appliedUpdate = update.$set || update;
    state.closeUpdate = appliedUpdate;
    Object.assign(billing, appliedUpdate);
    if (options.closeReturnsNull) return null;
    return { ...billing, ...appliedUpdate, customerId: options.closedCustomerId ?? null };
  };
  Transaction.create = async (payload) => {
    state.transactionPayload = payload;
    return {
      _id: new mongoose.Types.ObjectId("6aacc888dac53725ac8225c5"),
      ...payload,
    };
  };
  LoyaltyLedger.find = () => {
    state.loyaltyFindCalls += 1;
    return {
      sort: async () => state.loyaltyEarns,
    };
  };
  LoyaltyLedger.create = async (payload) => {
    state.ledgerCreates.push(payload);
    return payload;
  };
  VendorLoyaltyRule.findOne = async () => options.loyaltyRule || null;
  Customer.findById = () => ({
    lean: async () => options.customer || {
      _id: new mongoose.Types.ObjectId(CUSTOMER_ID),
      fullNumber: "919381520396",
      phone: "9381520396",
      name: "Customer",
    },
  });
  Vendor.findById = () => {
    const vendor = options.vendor || { whatsappBusiness: {} };
    return {
      select: () => ({
        lean: async () => vendor,
      }),
      lean: async () => vendor,
    };
  };
  global.setImmediate = (callback) => {
    if (!options.runImmediate) return undefined;
    const promise = Promise.resolve().then(callback);
    state.immediatePromises.push(promise);
    return promise;
  };

  try {
    await fn(state);
    await Promise.all(state.immediatePromises);
  } finally {
    BillingSession.findById = originals.findById;
    BillingSession.findOneAndUpdate = originals.findOneAndUpdate;
    CustomerMembership.find = originals.customerMembershipFind;
    Transaction.create = originals.transactionCreate;
    LoyaltyLedger.find = originals.loyaltyFind;
    LoyaltyLedger.create = originals.loyaltyCreate;
    VendorLoyaltyRule.findOne = originals.loyaltyRuleFindOne;
    Customer.findById = originals.customerFindById;
    Vendor.findById = originals.vendorFindById;
    global.setImmediate = originals.setImmediate;
  }
}

test("billing completion defaults missing paymentMode to ONLINE and stores it", async () => {
  const billing = buildCompletionBilling();

  await withMockedCompletionFlow(billing, async (state) => {
    const res = buildCompletionResponse();
    await billingController.completeBillingSession(
      { body: { billingId: COMPLETED_BILL_ID } },
      res
    );

    assert.equal(res.statusCode, 200);
    assert.equal(state.transactionPayload.paymentMode, "ONLINE");
    assert.equal(state.closeUpdate.paymentMode, "ONLINE");
    assert.equal(state.closeUpdate.status, "COMPLETED");
    assert.ok(state.closeUpdate.completedAt instanceof Date);
    assert.equal(billing.paymentMode, "ONLINE");
    assert.equal(billing.status, "COMPLETED");
    assert.ok(billing.completedAt instanceof Date);
    assert.equal(state.transactionPayload.totalAmount, 800);
    assert.equal(state.transactionPayload.grossAmount, 1000);
    assert.equal(state.transactionPayload.discountAmount, 200);
    assert.equal(state.transactionPayload.finalPaidAmount, 800);
    assert.equal(state.transactionPayload.status, "COMPLETED");
  });
});

test("billing completion atomically stores the authenticated operator independently of performers", async () => {
  const performerId = new mongoose.Types.ObjectId("690000000000000000000021");
  const billing = buildCompletionBilling({
    cartItems: [{
      name: "Haircut",
      resourceId: performerId,
      resourceName: "Service Performer",
    }],
  });
  const authenticatedOperator = {
    actorType: "OWNER",
    actorId: CUSTOMER_ID,
    actorName: "Owner",
    designation: "",
    authMethod: "OTP",
  };

  await withMockedCompletionFlow(billing, async (state) => {
    const res = buildCompletionResponse();
    await billingController.completeBillingSession(
      {
        body: {
          billingId: COMPLETED_BILL_ID,
          billedBy: { actorType: "ADMIN", actorId: "forged" },
        },
        billingOperator: authenticatedOperator,
      },
      res
    );

    assert.equal(res.statusCode, 200);
    assert.deepEqual(state.closeUpdate.billedBy, authenticatedOperator);
    assert.equal(String(state.closeUpdate.cartItems[0].resourceId), String(performerId));
    assert.notEqual(state.closeUpdate.billedBy.actorId, String(performerId));
  });
});

test("billing completion snapshots the normalized customer phone for completed customer bills", async () => {
  const billing = buildCompletionBilling({
    customerId: new mongoose.Types.ObjectId(CUSTOMER_ID),
    billingMode: "CUSTOMER",
  });

  await withMockedCompletionFlow(billing, async (state) => {
    const res = buildCompletionResponse();
    await billingController.completeBillingSession(
      { body: { billingId: COMPLETED_BILL_ID, paymentMode: "ONLINE" } },
      res
    );

    assert.equal(res.statusCode, 200);
    assert.equal(state.closeUpdate.customerPhoneSnapshot, "919381520396");
    assert.equal(billing.customerPhoneSnapshot, "919381520396");
    assert.equal(state.transactionPayload.customerId, billing.customerId);
  });
});

test("billing completion won by another request creates no duplicate side effects", async () => {
  const billing = buildCompletionBilling();

  await withMockedCompletionFlow(
    billing,
    async (state) => {
      const res = buildCompletionResponse();
      await billingController.completeBillingSession(
        { body: { billingId: COMPLETED_BILL_ID, paymentMode: "ONLINE" } },
        res
      );

      assert.equal(res.statusCode, 400);
      assert.equal(res.payload.success, false);
      assert.match(res.payload.message, /Billing already completed or locked/);
      assert.equal(state.transactionPayload, null);
      assert.equal(state.ledgerCreates.length, 0);
    },
    { closeReturnsNull: true }
  );
});

test("billing completion rejects already completed bill before side effects", async () => {
  const billing = buildCompletionBilling({ status: "COMPLETED" });

  await withMockedCompletionFlow(billing, async (state) => {
    const res = buildCompletionResponse();
    await billingController.completeBillingSession(
      { body: { billingId: COMPLETED_BILL_ID, paymentMode: "ONLINE" } },
      res
    );

    assert.equal(res.statusCode, 400);
    assert.equal(res.payload.success, false);
    assert.match(res.payload.message, /Invalid billing session/);
    assert.equal(state.transactionPayload, null);
    assert.equal(state.closeUpdate, null);
    assert.equal(state.ledgerCreates.length, 0);
  });
});

test("billing completion accepts ONLINE paymentMode without changing financials", async () => {
  const billing = buildCompletionBilling();

  await withMockedCompletionFlow(billing, async (state) => {
    const res = buildCompletionResponse();
    await billingController.completeBillingSession(
      { body: { billingId: COMPLETED_BILL_ID, paymentMode: "ONLINE" } },
      res
    );

    assert.equal(res.statusCode, 200);
    assert.equal(state.transactionPayload.paymentMode, "ONLINE");
    assert.equal(state.closeUpdate.paymentMode, "ONLINE");
    assert.equal(state.transactionPayload.totalAmount, 800);
    assert.equal(state.transactionPayload.finalPaidAmount, 800);
  });
});

test("billing completion persists CARD independently from Online and Cash", async () => {
  const billing = buildCompletionBilling();

  await withMockedCompletionFlow(billing, async (state) => {
    const res = buildCompletionResponse();
    await billingController.completeBillingSession(
      {
        body: {
          billingId: COMPLETED_BILL_ID,
          paymentMode: "CARD",
          paymentBreakdown: {
            cashAmountPaise: 0,
            onlineAmountPaise: 0,
            cardAmountPaise: 80000,
          },
        },
      },
      res
    );

    assert.equal(res.statusCode, 200);
    assert.equal(state.closeUpdate.paymentMode, "CARD");
    assert.deepEqual(state.closeUpdate.paymentBreakdown, {
      cashAmountPaise: 0,
      onlineAmountPaise: 0,
      cardAmountPaise: 80000,
    });
    assert.equal(state.transactionPayload.paymentMode, "CARD");
    assert.deepEqual(state.transactionPayload.paymentBreakdown, state.closeUpdate.paymentBreakdown);
  });
});

test("billing completion derives SPLIT and persists the same allocation atomically", async () => {
  const billing = buildCompletionBilling();

  await withMockedCompletionFlow(billing, async (state) => {
    const res = buildCompletionResponse();
    await billingController.completeBillingSession(
      {
        body: {
          billingId: COMPLETED_BILL_ID,
          paymentBreakdown: { cashAmountPaise: 30000, onlineAmountPaise: 50000 },
        },
      },
      res
    );

    assert.equal(res.statusCode, 200);
    assert.equal(state.closeUpdate.paymentMode, "SPLIT");
    assert.deepEqual(state.closeUpdate.paymentBreakdown, {
      cashAmountPaise: 30000,
      onlineAmountPaise: 50000,
    });
    assert.deepEqual(state.transactionPayload.paymentBreakdown, state.closeUpdate.paymentBreakdown);
    assert.equal(state.transactionPayload.paymentMode, "SPLIT");
  });
});

test("billing completion persists Cash, Online and Card split allocations atomically", async () => {
  const billing = buildCompletionBilling();

  await withMockedCompletionFlow(billing, async (state) => {
    const res = buildCompletionResponse();
    await billingController.completeBillingSession(
      {
        body: {
          billingId: COMPLETED_BILL_ID,
          paymentMode: "SPLIT",
          paymentBreakdown: {
            cashAmountPaise: 30000,
            onlineAmountPaise: 20000,
            cardAmountPaise: 30000,
          },
        },
      },
      res
    );

    assert.equal(res.statusCode, 200);
    assert.equal(state.closeUpdate.paymentMode, "SPLIT");
    assert.deepEqual(state.closeUpdate.paymentBreakdown, {
      cashAmountPaise: 30000,
      onlineAmountPaise: 20000,
      cardAmountPaise: 30000,
    });
    assert.equal(state.transactionPayload.paymentMode, "SPLIT");
    assert.deepEqual(state.transactionPayload.paymentBreakdown, state.closeUpdate.paymentBreakdown);
  });
});

test("billing completion rejects a stale payment allocation before closing the bill", async () => {
  const billing = buildCompletionBilling();

  await withMockedCompletionFlow(billing, async (state) => {
    const res = buildCompletionResponse();
    await billingController.completeBillingSession(
      {
        body: {
          billingId: COMPLETED_BILL_ID,
          paymentBreakdown: { cashAmountPaise: 30000, onlineAmountPaise: 49999 },
        },
      },
      res
    );

    assert.equal(res.statusCode, 400);
    assert.match(res.payload.message, /current final payable amount/);
    assert.equal(state.closeUpdate, null);
    assert.equal(state.transactionPayload, null);
  });
});

test("billing completion ignores stale redeemed points for walk-in bills", async () => {
  const billing = buildCompletionBilling({
    pointsRedeemed: 50,
  });

  await withMockedCompletionFlow(billing, async (state) => {
    const res = buildCompletionResponse();
    await billingController.completeBillingSession(
      { body: { billingId: COMPLETED_BILL_ID, paymentMode: "CASH" } },
      res
    );

    assert.equal(res.statusCode, 200);
    assert.equal(state.transactionPayload.paymentMode, "CASH");
    assert.equal(state.closeUpdate.paymentMode, "CASH");
    assert.equal(billing.paymentMode, "CASH");
    assert.equal(state.closeUpdate.pointsRedeemed, 0);
    assert.equal(billing.pointsRedeemed, 0);
    assert.equal(state.transactionPayload.totalAmount, 800);
    assert.equal(state.transactionPayload.grossAmount, 1000);
    assert.equal(state.transactionPayload.discountAmount, 200);
    assert.equal(state.transactionPayload.redeemedPoints, 0);
    assert.equal(state.transactionPayload.redeemValue, 0);
    assert.equal(state.transactionPayload.finalPaidAmount, 800);
    assert.equal(res.payload.transaction.redeemedPoints, 0);
    assert.equal(res.payload.transaction.redeemValue, 0);
    assert.equal(res.payload.transaction.finalPaidAmount, 800);
    assert.equal(state.ledgerCreates.length, 0);
    assert.equal(state.loyaltyFindCalls, 0);
  });
});

test("billing completion redemption below available points deducts FIFO and records exact REDEEM", async () => {
  const firstEarn = buildMockEarn(100);
  const secondEarn = buildMockEarn(100);
  const billing = buildCompletionBilling({
    customerId: new mongoose.Types.ObjectId(CUSTOMER_ID),
    billingMode: "CUSTOMER",
    pointsRedeemed: 80,
    otpVerified: true,
  });

  await withMockedCompletionFlow(
    billing,
    async (state) => {
      const res = buildCompletionResponse();
      await billingController.completeBillingSession(
        { body: { billingId: COMPLETED_BILL_ID, paymentMode: "ONLINE" } },
        res
      );

      assert.equal(res.statusCode, 200);
      assert.equal(firstEarn.remainingPoints, 20);
      assert.equal(secondEarn.remainingPoints, 100);
      assert.equal(firstEarn.saveCalled, 1);
      assert.equal(secondEarn.saveCalled, 0);
      assert.equal(state.ledgerCreates.length, 1);
      assert.equal(state.ledgerCreates[0].type, "REDEEM");
      assert.equal(String(state.ledgerCreates[0].vendorId), String(billing.vendorId));
      assert.equal(String(state.ledgerCreates[0].customerId), String(billing.customerId));
      assert.equal(String(state.ledgerCreates[0].transactionId), "6aacc888dac53725ac8225c5");
      assert.equal(state.ledgerCreates[0].points, -80);
      assert.equal(state.transactionPayload.redeemValue, 80);
      assert.equal(state.transactionPayload.finalPaidAmount, 720);
    },
    { loyaltyEarns: [firstEarn, secondEarn] }
  );
});

test("billing completion redemption equal to available points deducts all points and records exact REDEEM", async () => {
  const firstEarn = buildMockEarn(40);
  const secondEarn = buildMockEarn(60);
  const billing = buildCompletionBilling({
    customerId: new mongoose.Types.ObjectId(CUSTOMER_ID),
    billingMode: "CUSTOMER",
    pointsRedeemed: 100,
    otpVerified: true,
  });

  await withMockedCompletionFlow(
    billing,
    async (state) => {
      const res = buildCompletionResponse();
      await billingController.completeBillingSession(
        { body: { billingId: COMPLETED_BILL_ID, paymentMode: "ONLINE" } },
        res
      );

      assert.equal(res.statusCode, 200);
      assert.equal(firstEarn.remainingPoints, 0);
      assert.equal(secondEarn.remainingPoints, 0);
      assert.equal(firstEarn.saveCalled, 1);
      assert.equal(secondEarn.saveCalled, 1);
      assert.equal(state.ledgerCreates.length, 1);
      assert.equal(state.ledgerCreates[0].points, -100);
      assert.equal(state.transactionPayload.redeemValue, 100);
      assert.equal(state.transactionPayload.finalPaidAmount, 700);
    },
    { loyaltyEarns: [firstEarn, secondEarn] }
  );
});

test("non-membership completion awards zero rewards after full redemption", async () => {
  const redeemEarn = buildMockEarn(800);
  const billing = buildCompletionBilling({
    customerId: new mongoose.Types.ObjectId(CUSTOMER_ID),
    billingMode: "CUSTOMER",
    pointsRedeemed: 800,
    otpVerified: true,
  });

  await withMockedCompletionFlow(
    billing,
    async (state) => {
      const res = buildCompletionResponse();
      await billingController.completeBillingSession(
        { body: { billingId: COMPLETED_BILL_ID, paymentMode: "ONLINE" } },
        res
      );

      assert.equal(res.statusCode, 200);
      assert.equal(state.closeUpdate.pointsEarned, 0);
      assert.equal(state.transactionPayload.redeemValue, 800);
      assert.equal(state.transactionPayload.finalPaidAmount, 0);
      assert.equal(state.ledgerCreates.length, 1);
      assert.equal(state.ledgerCreates[0].type, "REDEEM");
      assert.equal(state.ledgerCreates[0].points, -800);
    },
    {
      loyaltyRule: { earn: { percentPer100: 5 }, expiry: { expiryDays: 30 } },
      loyaltyEarns: [redeemEarn],
    }
  );
});

test("billing completion rejects redemption above authoritative available points before any mutation", async () => {
  const firstEarn = buildMockEarn(50);
  const secondEarn = buildMockEarn(100);
  const billing = buildCompletionBilling({
    customerId: new mongoose.Types.ObjectId(CUSTOMER_ID),
    billingMode: "CUSTOMER",
    pointsRedeemed: 199,
    otpVerified: true,
  });

  await withMockedCompletionFlow(
    billing,
    async (state) => {
      const res = buildCompletionResponse();
      await billingController.completeBillingSession(
        { body: { billingId: COMPLETED_BILL_ID, paymentMode: "ONLINE" } },
        res
      );

      assert.equal(res.statusCode, 400);
      assert.equal(res.payload.success, false);
      assert.match(res.payload.message, /Insufficient reward points/);
      assert.equal(firstEarn.remainingPoints, 50);
      assert.equal(secondEarn.remainingPoints, 100);
      assert.equal(firstEarn.saveCalled, 0);
      assert.equal(secondEarn.saveCalled, 0);
      assert.equal(state.transactionPayload, null);
      assert.equal(state.closeUpdate, null);
      assert.equal(state.ledgerCreates.length, 0);
    },
    { loyaltyEarns: [firstEarn, secondEarn] }
  );
});

test("billing completion does not let expired points satisfy redemption", async () => {
  const billing = buildCompletionBilling({
    customerId: new mongoose.Types.ObjectId(CUSTOMER_ID),
    billingMode: "CUSTOMER",
    pointsRedeemed: 1,
    otpVerified: true,
  });

  await withMockedCompletionFlow(
    billing,
    async (state) => {
      const res = buildCompletionResponse();
      await billingController.completeBillingSession(
        { body: { billingId: COMPLETED_BILL_ID, paymentMode: "ONLINE" } },
        res
      );

      assert.equal(res.statusCode, 400);
      assert.match(res.payload.message, /Insufficient reward points/);
      assert.equal(state.transactionPayload, null);
      assert.equal(state.ledgerCreates.length, 0);
    },
    { loyaltyEarns: [] }
  );
});

test("billing completion with zero-point redemption does not create REDEEM ledger", async () => {
  const billing = buildCompletionBilling({
    customerId: new mongoose.Types.ObjectId(CUSTOMER_ID),
    billingMode: "CUSTOMER",
    pointsRedeemed: 0,
    otpVerified: false,
  });

  await withMockedCompletionFlow(billing, async (state) => {
    const res = buildCompletionResponse();
    await billingController.completeBillingSession(
      { body: { billingId: COMPLETED_BILL_ID, paymentMode: "ONLINE" } },
      res
    );

    assert.equal(res.statusCode, 200);
    assert.equal(state.loyaltyFindCalls, 0);
    assert.equal(state.ledgerCreates.length, 0);
    assert.equal(state.transactionPayload.redeemValue, 0);
    assert.equal(state.transactionPayload.finalPaidAmount, 800);
  });
});

test("billing completion applies active membership discounts and reward rules authoritatively", async () => {
  const eligibleId = "652000000000000000000001";
  const ineligibleId = "652000000000000000000002";
  const billing = buildCompletionBilling({
    customerId: new mongoose.Types.ObjectId(CUSTOMER_ID),
    billingMode: "LOYALTY",
    grossAmount: 1100,
    discountAmount: 55,
    manualDiscountMode: "percent",
    manualDiscountPercent: 5,
    totalAmount: 1045,
    cartItems: [
      {
        itemId: new mongoose.Types.ObjectId(eligibleId),
        name: "Hair Spa Relax",
        price: 600,
        qty: 1,
        total: 600,
      },
      {
        itemId: new mongoose.Types.ObjectId(ineligibleId),
        name: "Hair Fall Treatment",
        price: 500,
        qty: 1,
        total: 500,
      },
    ],
  });
  const membership = buildCustomerMembership({
    planSnapshot: {
      ...buildCustomerMembership().planSnapshot,
      eligibleMenuItemIds: [new mongoose.Types.ObjectId(eligibleId)],
      allowAdditionalDiscountOnMembershipItems: true,
      allowRewardsOnMembershipItems: true,
    },
  });

  await withMockedCompletionFlow(
    billing,
    async (state) => {
      const res = buildCompletionResponse();
      await billingController.completeBillingSession(
        { body: { billingId: COMPLETED_BILL_ID, paymentMode: "ONLINE" } },
        res
      );

      assert.equal(res.statusCode, 200);
      assert.equal(state.closeUpdate.totalAmount, 988);
      assert.equal(state.closeUpdate.grossAmount, 1100);
      assert.equal(state.closeUpdate.membershipDiscountAmount, 60);
      assert.equal(state.closeUpdate.additionalManualDiscountAmount, 52);
      assert.equal(state.closeUpdate.discountAmount, 112);
      assert.equal(state.closeUpdate.pointsEarned, 49);
      assert.equal(state.closeUpdate.cartItems[0].membershipDiscountAmount, 60);
      assert.equal(state.closeUpdate.cartItems[0].manualDiscountAmount, 27);
      assert.equal(state.closeUpdate.cartItems[1].manualDiscountAmount, 25);
      assert.equal(state.transactionPayload.totalAmount, 988);
      assert.equal(state.transactionPayload.finalPaidAmount, 988);
      assert.equal(state.transactionPayload.discountAmount, 112);
      assert.equal(state.transactionPayload.membershipDiscountAmount, 60);
      assert.equal(state.transactionPayload.additionalManualDiscountAmount, 52);
      assert.equal(state.transactionPayload.membershipBillingSnapshot.planName, "Silver Plan");
      assert.equal(
        String(state.transactionPayload.membershipBillingSnapshot.customerMembershipId),
        String(membership._id)
      );
      assert.equal(state.ledgerCreates.length, 1);
      assert.equal(state.ledgerCreates[0].type, "EARN");
      assert.equal(state.ledgerCreates[0].points, 49);
    },
    {
      memberships: [membership],
      loyaltyRule: { earn: { percentPer100: 5 }, expiry: { expiryDays: 30 } },
    }
  );
});

test("billing completion allows an active membership bill below its minimum without a membership discount", async () => {
  const eligibleId = "652000000000000000000001";
  const billing = buildCompletionBilling({
    customerId: new mongoose.Types.ObjectId(CUSTOMER_ID),
    billingMode: "LOYALTY",
    grossAmount: 250,
    discountAmount: 0,
    totalAmount: 250,
    cartItems: [
      {
        itemId: new mongoose.Types.ObjectId(eligibleId),
        name: "Hair Cut",
        price: 250,
        qty: 1,
        total: 250,
      },
    ],
  });
  const membership = buildCustomerMembership({
    planSnapshot: {
      ...buildCustomerMembership().planSnapshot,
      minimumBillAmount: 500,
      eligibleMenuItemIds: [new mongoose.Types.ObjectId(eligibleId)],
    },
  });

  await withMockedCompletionFlow(
    billing,
    async (state) => {
      const res = buildCompletionResponse();
      await billingController.completeBillingSession(
        { body: { billingId: COMPLETED_BILL_ID, paymentMode: "ONLINE" } },
        res
      );

      assert.equal(res.statusCode, 200);
      assert.equal(state.closeUpdate.totalAmount, 250);
      assert.equal(state.closeUpdate.membershipDiscountAmount, 0);
      assert.equal(state.closeUpdate.discountAmount, 0);
      assert.equal(state.closeUpdate.pointsEarned, 12);
      assert.equal(state.closeUpdate.cartItems[0].membershipDiscountAmount, 0);
      assert.equal(state.closeUpdate.cartItems[0].finalLineAmount, 250);
      assert.equal(state.transactionPayload.finalPaidAmount, 250);
      assert.equal(state.transactionPayload.membershipDiscountAmount, 0);
      assert.equal(state.ledgerCreates.length, 1);
      assert.equal(state.ledgerCreates[0].type, "EARN");
      assert.equal(state.ledgerCreates[0].points, 12);
    },
    {
      memberships: [membership],
      loyaltyRule: { earn: { percentPer100: 5 }, expiry: { expiryDays: 30 } },
    }
  );
});

test("billing completion calculates membership rewards after partial redemption below minimum", async () => {
  const eligibleId = "652000000000000000000001";
  const redeemEarn = buildMockEarn(100);
  const billing = buildCompletionBilling({
    customerId: new mongoose.Types.ObjectId(CUSTOMER_ID),
    billingMode: "LOYALTY",
    grossAmount: 250,
    discountAmount: 0,
    totalAmount: 250,
    pointsRedeemed: 100,
    otpVerified: true,
    cartItems: [
      {
        itemId: new mongoose.Types.ObjectId(eligibleId),
        name: "Hair Cut",
        price: 250,
        qty: 1,
        total: 250,
      },
    ],
  });
  const activeMembership = buildCustomerMembership({
    planSnapshot: {
      ...buildCustomerMembership().planSnapshot,
      minimumBillAmount: 500,
      eligibleMenuItemIds: [new mongoose.Types.ObjectId(eligibleId)],
    },
  });

  await withMockedCompletionFlow(
    billing,
    async (state) => {
      const res = buildCompletionResponse();
      await billingController.completeBillingSession(
        { body: { billingId: COMPLETED_BILL_ID, paymentMode: "ONLINE" } },
        res
      );

      assert.equal(res.statusCode, 200);
      assert.equal(state.closeUpdate.membershipDiscountAmount, 0);
      assert.equal(state.closeUpdate.pointsEarned, 7);
      assert.equal(state.transactionPayload.redeemValue, 100);
      assert.equal(state.transactionPayload.finalPaidAmount, 150);
      assert.deepEqual(state.ledgerCreates.map((entry) => entry.type), ["REDEEM", "EARN"]);
      assert.equal(state.ledgerCreates[1].points, 7);
    },
    {
      memberships: [activeMembership],
      loyaltyRule: { earn: { percentPer100: 5 }, expiry: { expiryDays: 30 } },
      loyaltyEarns: [redeemEarn],
    }
  );
});

test("billing completion awards zero membership rewards after full redemption below minimum", async () => {
  const eligibleId = "652000000000000000000001";
  const redeemEarn = buildMockEarn(250);
  const billing = buildCompletionBilling({
    customerId: new mongoose.Types.ObjectId(CUSTOMER_ID),
    billingMode: "LOYALTY",
    grossAmount: 250,
    discountAmount: 0,
    totalAmount: 250,
    pointsRedeemed: 250,
    otpVerified: true,
    cartItems: [
      {
        itemId: new mongoose.Types.ObjectId(eligibleId),
        name: "Hair Cut",
        price: 250,
        qty: 1,
        total: 250,
      },
    ],
  });
  const activeMembership = buildCustomerMembership({
    planSnapshot: {
      ...buildCustomerMembership().planSnapshot,
      minimumBillAmount: 500,
      eligibleMenuItemIds: [new mongoose.Types.ObjectId(eligibleId)],
    },
  });

  await withMockedCompletionFlow(
    billing,
    async (state) => {
      const res = buildCompletionResponse();
      await billingController.completeBillingSession(
        { body: { billingId: COMPLETED_BILL_ID, paymentMode: "CASH" } },
        res
      );

      assert.equal(res.statusCode, 200);
      assert.equal(state.closeUpdate.membershipDiscountAmount, 0);
      assert.equal(state.closeUpdate.pointsEarned, 0);
      assert.equal(state.transactionPayload.redeemValue, 250);
      assert.equal(state.transactionPayload.finalPaidAmount, 0);
      assert.equal(state.ledgerCreates.length, 1);
      assert.equal(state.ledgerCreates[0].type, "REDEEM");
      assert.equal(state.ledgerCreates[0].points, -250);
    },
    {
      memberships: [activeMembership],
      loyaltyRule: { earn: { percentPer100: 5 }, expiry: { expiryDays: 30 } },
      loyaltyEarns: [redeemEarn],
    }
  );
});

test("billing completion ignores future scheduled and expired memberships", async () => {
  const billing = buildCompletionBilling({
    customerId: new mongoose.Types.ObjectId(CUSTOMER_ID),
    billingMode: "LOYALTY",
    grossAmount: 600,
    discountAmount: 0,
    totalAmount: 600,
    cartItems: [
      {
        itemId: new mongoose.Types.ObjectId("652000000000000000000001"),
        name: "Hair Cut",
        price: 600,
        qty: 1,
        total: 600,
      },
    ],
  });

  await withMockedCompletionFlow(
    billing,
    async (state) => {
      const res = buildCompletionResponse();
      await billingController.completeBillingSession(
        { body: { billingId: COMPLETED_BILL_ID, paymentMode: "ONLINE" } },
        res
      );

      assert.equal(res.statusCode, 200);
      assert.equal(state.transactionPayload.totalAmount, 600);
      assert.equal(state.transactionPayload.membershipDiscountAmount, 0);
      assert.equal(state.transactionPayload.membershipBillingSnapshot, undefined);
      assert.equal(state.ledgerCreates.length, 1);
      assert.equal(state.ledgerCreates[0].points, 30);
    },
    {
      memberships: [],
      loyaltyRule: { earn: { percentPer100: 5 }, expiry: { expiryDays: 30 } },
    }
  );
});

test("sendWhatsAppBill false completes bill and reports intentional WhatsApp skip", async () => {
  const billing = buildCompletionBilling({
    customerId: new mongoose.Types.ObjectId(CUSTOMER_ID),
    billingMode: "CUSTOMER",
  });

  await withMockedCompletionFlow(
    billing,
    async (state) => {
      const res = buildCompletionResponse();
      await billingController.completeBillingSession(
        { body: { billingId: COMPLETED_BILL_ID, paymentMode: "ONLINE" } },
        res
      );

      assert.equal(res.statusCode, 200);
      assert.equal(state.transactionPayload.billingSessionId, billing._id);
      assert.equal(state.closeUpdate.status, "COMPLETED");
      assert.deepEqual(res.payload.whatsapp, {
        provider: "disabled",
        sendExpected: false,
        reason: "vendor_disabled",
      });
      assert.equal(state.ledgerCreates.length, 0);
    },
    {
      closedCustomerId: new mongoose.Types.ObjectId(CUSTOMER_ID),
      runImmediate: true,
      vendor: {
        billingPreferences: { sendWhatsAppBill: false },
        whatsappBusiness: {
          provider: "msg91",
          enabled: false,
        },
      },
    }
  );
});

test("sendWhatsAppBill false does not block loyalty earning", async () => {
  const billing = buildCompletionBilling({
    customerId: new mongoose.Types.ObjectId(CUSTOMER_ID),
    billingMode: "CUSTOMER",
  });

  await withMockedCompletionFlow(
    billing,
    async (state) => {
      const res = buildCompletionResponse();
      await billingController.completeBillingSession(
        { body: { billingId: COMPLETED_BILL_ID, paymentMode: "CASH" } },
        res
      );

      assert.equal(res.statusCode, 200);
      assert.equal(billing.pointsEarned, 80);
      assert.equal(state.ledgerCreates.length, 1);
      assert.equal(state.ledgerCreates[0].type, "EARN");
      assert.equal(state.ledgerCreates[0].points, 80);
      assert.equal(state.transactionPayload.paymentMode, "CASH");
      assert.equal(state.closeUpdate.status, "COMPLETED");
    },
    {
      closedCustomerId: new mongoose.Types.ObjectId(CUSTOMER_ID),
      runImmediate: true,
      vendor: {
        billingPreferences: { sendWhatsAppBill: false },
        whatsappBusiness: {},
      },
      loyaltyRule: {
        earn: { percentPer100: 10 },
        expiry: { expiryDays: 30 },
      },
    }
  );
});

test("sendWhatsAppBill false does not block reward redemption", async () => {
  const firstEarn = buildMockEarn(100);
  const billing = buildCompletionBilling({
    customerId: new mongoose.Types.ObjectId(CUSTOMER_ID),
    billingMode: "CUSTOMER",
    pointsRedeemed: 80,
    otpVerified: true,
  });

  await withMockedCompletionFlow(
    billing,
    async (state) => {
      const res = buildCompletionResponse();
      await billingController.completeBillingSession(
        { body: { billingId: COMPLETED_BILL_ID, paymentMode: "ONLINE" } },
        res
      );

      assert.equal(res.statusCode, 200);
      assert.equal(firstEarn.remainingPoints, 20);
      assert.equal(state.ledgerCreates.length, 1);
      assert.equal(state.ledgerCreates[0].type, "REDEEM");
      assert.equal(state.ledgerCreates[0].points, -80);
      assert.equal(state.transactionPayload.finalPaidAmount, 720);
      assert.equal(state.closeUpdate.status, "COMPLETED");
    },
    {
      closedCustomerId: new mongoose.Types.ObjectId(CUSTOMER_ID),
      runImmediate: true,
      loyaltyEarns: [firstEarn],
      vendor: {
        billingPreferences: { sendWhatsAppBill: false },
        whatsappBusiness: {},
      },
    }
  );
});

test("billing completion consumes multiple EARN batches FIFO for redemption", async () => {
  const firstEarn = buildMockEarn(30);
  const secondEarn = buildMockEarn(50);
  const thirdEarn = buildMockEarn(100);
  const billing = buildCompletionBilling({
    customerId: new mongoose.Types.ObjectId(CUSTOMER_ID),
    billingMode: "CUSTOMER",
    pointsRedeemed: 120,
    otpVerified: true,
  });

  await withMockedCompletionFlow(
    billing,
    async (state) => {
      const res = buildCompletionResponse();
      await billingController.completeBillingSession(
        { body: { billingId: COMPLETED_BILL_ID, paymentMode: "CASH" } },
        res
      );

      assert.equal(res.statusCode, 200);
      assert.equal(firstEarn.remainingPoints, 0);
      assert.equal(secondEarn.remainingPoints, 0);
      assert.equal(thirdEarn.remainingPoints, 60);
      assert.equal(firstEarn.saveCalled, 1);
      assert.equal(secondEarn.saveCalled, 1);
      assert.equal(thirdEarn.saveCalled, 1);
      assert.equal(state.ledgerCreates.length, 1);
      assert.equal(state.ledgerCreates[0].points, -120);
      assert.equal(state.transactionPayload.redeemValue, 120);
      assert.equal(state.transactionPayload.finalPaidAmount, 680);
    },
    { loyaltyEarns: [firstEarn, secondEarn, thirdEarn] }
  );
});

test("billing completion rejects invalid paymentMode", async () => {
  const billing = buildCompletionBilling();

  await withMockedCompletionFlow(billing, async (state) => {
    const res = buildCompletionResponse();
    await billingController.completeBillingSession(
      { body: { billingId: COMPLETED_BILL_ID, paymentMode: "UPI" } },
      res
    );

    assert.equal(res.statusCode, 400);
    assert.equal(res.payload.success, false);
    assert.match(res.payload.message, /Invalid payment mode/);
    assert.equal(state.transactionPayload, null);
    assert.equal(state.closeUpdate, null);
  });
});

test("billing and transaction paymentMode schemas remain backward compatible", () => {
  assert.equal(new BillingSession({ vendorId: VENDOR_ID }).validateSync(), undefined);
  assert.equal(
    new BillingSession({
      vendorId: VENDOR_ID,
      customerPhoneSnapshot: "919381520396",
    }).validateSync(),
    undefined
  );
  assert.equal(new BillingSession({ vendorId: VENDOR_ID, paymentMode: "ONLINE" }).validateSync(), undefined);
  assert.equal(new BillingSession({ vendorId: VENDOR_ID, paymentMode: "CASH" }).validateSync(), undefined);
  assert.equal(
    new BillingSession({
      vendorId: VENDOR_ID,
      paymentMode: "SPLIT",
      paymentBreakdown: { cashAmountPaise: 2500, onlineAmountPaise: 7500 },
    }).validateSync(),
    undefined
  );
  assert.equal(new BillingSession({ vendorId: VENDOR_ID, status: "SUPERSEDED" }).validateSync(), undefined);
  assert.equal(
    new BillingSession({
      vendorId: VENDOR_ID,
      status: "COMPLETED",
      completedAt: new Date(),
      cancelledAt: new Date(),
      cancellationReason: "Customer requested correction",
      supersededAt: new Date(),
      supersededByBillingSessionId: COMPLETED_BILL_ID,
      originalBillingSessionId: COMPLETED_BILL_ID,
      replacementBillingSessionId: OUT_OF_RANGE_BILL_ID,
    }).validateSync(),
    undefined
  );

  for (const paymentMode of ["CASH", "UPI", "CARD", "ONLINE", "SPLIT"]) {
    const transaction = new Transaction({
      vendorId: VENDOR_ID,
      paymentMode,
      status: "COMPLETED",
    });
    assert.equal(transaction.validateSync(), undefined);
  }

  assert.equal(
    new Transaction({
      vendorId: VENDOR_ID,
      status: "SUPERSEDED",
      billingSessionId: COMPLETED_BILL_ID,
      originalTransactionId: new mongoose.Types.ObjectId(),
      replacementTransactionId: new mongoose.Types.ObjectId(),
      supersededAt: new Date(),
    }).validateSync(),
    undefined
  );
});

test("vendor historical bill detail returns persisted bill data without side effects", async () => {
  const originals = {
    billingFindById: BillingSession.findById,
    billingCreate: BillingSession.create,
    transactionFindOne: Transaction.findOne,
    transactionCreate: Transaction.create,
    loyaltyCreate: LoyaltyLedger.create,
    customerFindById: Customer.findById,
    vendorFindById: Vendor.findById,
    inventoryLedgerFind: InventoryStockLedger.find,
  };
  const state = {
    billingCreates: 0,
    transactionCreates: 0,
    ledgerCreates: 0,
  };
  const bill = {
    _id: new mongoose.Types.ObjectId(COMPLETED_BILL_ID),
    vendorId: new mongoose.Types.ObjectId(VENDOR_ID),
    customerId: new mongoose.Types.ObjectId(CUSTOMER_ID),
    status: "COMPLETED",
    billingMode: "LOYALTY",
    customerPhoneSnapshot: "",
    totalAmount: 900,
    grossAmount: 1000,
    discountAmount: 100,
    membershipDiscountAmount: 60,
    additionalManualDiscountAmount: 40,
    manualDiscountMode: "percent",
    manualDiscountPercent: 5,
    membershipBillingSnapshot: {
      planName: "Silver Plan",
      discountPercentage: 10,
      membershipPlanId: new mongoose.Types.ObjectId(),
      customerMembershipId: new mongoose.Types.ObjectId(),
    },
    pointsEarned: 45,
    pointsRedeemed: 50,
    paymentMode: "CASH",
    createdAt: new Date("2026-09-29T10:00:00.000Z"),
    cartItems: [
      {
        name: "Hair Spa",
        qty: 1,
        price: 900,
        total: 900,
        finalLineAmount: 800,
        membershipDiscountAmount: 60,
        manualDiscountAmount: 40,
        membershipEligible: true,
        membershipDiscountApplied: true,
        resourceName: "Sameep",
      },
      {
        name: "Unmapped Consultation",
        itemType: "SERVICE",
        qty: 1,
        price: 0,
        total: 0,
        finalLineAmount: 0,
      },
    ],
    inventoryConsumptionSnapshot: {
      version: "INVENTORY_BILL_V1",
      settingsStatus: "ACTIVE",
      deductionApplied: true,
      deductionStatus: "APPLIED",
      roundingPolicy: "WHOLE_BASE_UNITS",
      lines: [{
        lineIndex: 0,
        lineKey: "hair-spa",
        serviceName: "Hair Spa",
        serviceQuantity: 1,
        consumptions: [{
          productId: new mongoose.Types.ObjectId("690000000000000000000099"),
          productName: "Spa Cream",
          baseUnit: "ml",
          finalConsumptionBaseUnits: 20,
        }],
      }],
      aggregatedProducts: [{
        productId: new mongoose.Types.ObjectId("690000000000000000000099"),
        productName: "Spa Cream",
        baseUnit: "ml",
        deductionQuantityBaseUnits: 20,
        serviceDeductionQuantityBaseUnits: 20,
        retailDeductionQuantityBaseUnits: 0,
      }],
    },
  };

  BillingSession.findById = () => ({
    lean: async () => bill,
  });
  BillingSession.create = async () => {
    state.billingCreates += 1;
    throw new Error("must not create billing session");
  };
  Transaction.findOne = () => ({
    lean: async () => ({
      billingSessionId: bill._id,
      membershipDiscountAmount: 60,
      additionalManualDiscountAmount: 40,
      membershipBillingSnapshot: bill.membershipBillingSnapshot,
      redeemValue: 50,
      finalPaidAmount: 850,
      paymentMode: "CASH",
    }),
  });
  Transaction.create = async () => {
    state.transactionCreates += 1;
    throw new Error("must not create transaction");
  };
  LoyaltyLedger.create = async () => {
    state.ledgerCreates += 1;
    throw new Error("must not create ledger");
  };
  Customer.findById = () => ({
    lean: async () => ({
      _id: new mongoose.Types.ObjectId(CUSTOMER_ID),
      fullNumber: "919999999999",
      phone: "9999999999",
    }),
  });
  Vendor.findById = () => ({
    lean: async () => ({
      _id: new mongoose.Types.ObjectId(VENDOR_ID),
      businessName: "Test Salon",
      phone: "918888888888",
      location: { address: "Test Address" },
    }),
  });
  InventoryStockLedger.find = () => ({
    sort() { return this; },
    populate() { return this; },
    lean: async () => [{
      _id: new mongoose.Types.ObjectId(),
      vendorId: bill.vendorId,
      productId: {
        _id: new mongoose.Types.ObjectId("690000000000000000000099"),
        name: "Current name must not replace snapshot",
        baseUnit: "ml",
      },
      movementType: "SERVICE_CONSUMPTION",
      quantityDeltaBaseUnits: -20,
      quantityBeforeBaseUnits: 100,
      quantityAfterBaseUnits: 80,
      knownMovementCostPaise: 1200,
    }],
  });

  try {
    const res = buildCompletionResponse();
    await billingController.getVendorHistoricalBillDetails(
      {
        params: { billingSessionId: COMPLETED_BILL_ID },
        query: { includeInventoryMovements: "true" },
        vendorWriteAuth: { vendorId: VENDOR_ID },
      },
      res
    );

    assert.equal(res.statusCode, 200);
    assert.equal(res.payload.success, true);
    assert.equal(res.payload.data.customer.label, "+919999999999");
    assert.equal(res.payload.data.vendor.businessName, "Test Salon");
    assert.equal(res.payload.data.items[0].name, "Hair Spa");
    assert.equal(res.payload.data.items[1].name, "Unmapped Consultation");
    assert.equal(res.payload.data.inventoryMovements.length, 1);
    assert.equal(res.payload.data.inventoryMovements[0].product.name, "Spa Cream");
    assert.equal(res.payload.data.inventoryMovements[0].breakdown[0].serviceName, "Hair Spa");
    assert.equal(res.payload.data.totals.billValue, 1000);
    assert.equal(res.payload.data.totals.discountAmount, 100);
    assert.equal(res.payload.data.totals.membershipDiscountAmount, 60);
    assert.equal(res.payload.data.totals.additionalManualDiscountAmount, 40);
    assert.equal(res.payload.data.totals.manualDiscountPercent, 5);
    assert.equal(res.payload.data.totals.totalSavings, 100);
    assert.equal(res.payload.data.totals.rewardsRedeemed, 50);
    assert.equal(res.payload.data.totals.netCollected, 850);
    assert.equal(res.payload.data.membership.planName, "Silver Plan");
    assert.equal(res.payload.data.items[0].membershipDiscountAmount, 60);
    assert.equal(res.payload.data.items[0].manualDiscountAmount, 40);
    assert.equal(res.payload.data.items[0].finalLineAmount, 800);
    assert.equal(state.billingCreates, 0);
    assert.equal(state.transactionCreates, 0);
    assert.equal(state.ledgerCreates, 0);
  } finally {
    BillingSession.findById = originals.billingFindById;
    BillingSession.create = originals.billingCreate;
    Transaction.findOne = originals.transactionFindOne;
    Transaction.create = originals.transactionCreate;
    LoyaltyLedger.create = originals.loyaltyCreate;
    Customer.findById = originals.customerFindById;
    Vendor.findById = originals.vendorFindById;
    InventoryStockLedger.find = originals.inventoryLedgerFind;
  }
});

test("bill-management routes are vendor-authenticated and resend does not call completion", () => {
  const routeSource = fs.readFileSync(
    path.join(__dirname, "../routes/billingRoutes.js"),
    "utf8"
  );
  const controllerSource = fs.readFileSync(
    path.join(__dirname, "../controllers/billingController.js"),
    "utf8"
  );
  const helperSource = fs.readFileSync(
    path.join(__dirname, "../services/billingWhatsappSender.js"),
    "utf8"
  );

  assert.match(routeSource, /\/:billingSessionId\/vendor-detail/);
  assert.match(routeSource, /\/:billingSessionId\/resend-whatsapp/);
  assert.match(routeSource, /requireVendorAccessFromExistingAuth\(resolveBillVendorId\)/);
  assert.match(controllerSource, /sendCompletedBillWhatsApp/);
  assert.match(controllerSource, /referencePrefix:\s*"billing-resend"/);
  assert.doesNotMatch(
    controllerSource.slice(
      controllerSource.indexOf("exports.resendHistoricalBillWhatsapp"),
      controllerSource.indexOf("// 🔐 Request OTP")
    ),
    /completeBillingSession|Transaction\.create|LoyaltyLedger\.create|BillingSession\.create/
  );
  assert.match(helperSource, /customerPhoneSnapshot/);
  assert.match(helperSource, /deductWhatsApp\(billing\.vendorId,\s*`\$\{referencePrefix\}:\$\{billing\._id\}`\)/);
});
