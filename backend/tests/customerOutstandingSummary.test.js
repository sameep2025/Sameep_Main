const assert = require("node:assert/strict");
const test = require("node:test");
const mongoose = require("mongoose");

const BillingSession = require("../models/BillingSession");
const controller = require("../controllers/billingSettlementController");

const VENDOR_ID = "692403a24d4d3a1b6a7f0ae5";
const CUSTOMER_ID = "690d8bf7a6dc67fbf8757115";

function response() {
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

test("customer-filtered outstanding list returns exact bill count and total", async () => {
  const originals = {
    find: BillingSession.find,
    countDocuments: BillingSession.countDocuments,
    aggregate: BillingSession.aggregate,
  };
  const captured = {};
  const bill = {
    _id: new mongoose.Types.ObjectId(),
    customerId: new mongoose.Types.ObjectId(CUSTOMER_ID),
    customerNameSnapshot: "Anita",
    customerPhoneSnapshot: "9876543210",
    status: "COMPLETED",
    paymentTrackingVersion: 1,
    payablePaise: 10000,
    receivedPaise: 4000,
    outstandingPaise: 6000,
    paymentStatus: "PARTIALLY_PAID",
    completedAt: new Date("2026-12-19T06:30:00.000Z"),
  };

  BillingSession.find = (query) => {
    captured.find = query;
    return {
      select() { return this; },
      sort() { return this; },
      skip() { return this; },
      limit() { return this; },
      lean: async () => [bill],
    };
  };
  BillingSession.countDocuments = async (query) => {
    captured.count = query;
    return 2;
  };
  BillingSession.aggregate = async (pipeline) => {
    captured.aggregate = pipeline;
    return [{ totalOutstandingPaise: 8500 }];
  };

  try {
    const res = response();
    await controller.listOutstandingBills({
      vendorWriteAuth: { vendorId: VENDOR_ID },
      query: { customerId: CUSTOMER_ID, page: "1", limit: "1" },
    }, res);

    assert.equal(res.statusCode, 200);
    assert.equal(String(captured.find.customerId), CUSTOMER_ID);
    assert.equal(String(captured.count.customerId), CUSTOMER_ID);
    assert.equal(String(captured.aggregate[0].$match.customerId), CUSTOMER_ID);
    assert.deepEqual(res.payload.summary, {
      billCount: 2,
      totalOutstandingPaise: 8500,
    });
    assert.equal(res.payload.data[0].outstandingPaise, 6000);
  } finally {
    BillingSession.find = originals.find;
    BillingSession.countDocuments = originals.countDocuments;
    BillingSession.aggregate = originals.aggregate;
  }
});

test("invalid customer filters are rejected before querying", async () => {
  const originalFind = BillingSession.find;
  let queried = false;
  BillingSession.find = () => {
    queried = true;
    throw new Error("unexpected query");
  };
  try {
    const res = response();
    await controller.listOutstandingBills({
      vendorWriteAuth: { vendorId: VENDOR_ID },
      query: { customerId: "not-an-object-id" },
    }, res);
    assert.equal(res.statusCode, 400);
    assert.equal(res.payload.code, "invalid_customer_id");
    assert.equal(queried, false);
  } finally {
    BillingSession.find = originalFind;
  }
});
