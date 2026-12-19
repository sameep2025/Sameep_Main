const assert = require("node:assert/strict");
const test = require("node:test");
const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");

process.env.JWT_SECRET ||= "dev_jwt_secret_change_me";

const BillingPayment = require("../models/BillingPayment");
const BillingSession = require("../models/BillingSession");
const Transaction = require("../models/Transaction");
const Vendor = require("../models/DummyVendor");
const billingController = require("../controllers/billingController");

const BILL_ID = new mongoose.Types.ObjectId();
const VENDOR_ID = new mongoose.Types.ObjectId();
const BILL_LINK_SECRET = process.env.BILL_LINK_SECRET || process.env.JWT_SECRET || "dev_jwt_secret_change_me";

function response() {
  return {
    statusCode: 200,
    headers: {},
    payload: null,
    set(name, value) { this.headers[name] = value; return this; },
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.payload = payload; return this; },
  };
}

function paymentQuery(getPayments) {
  return {
    sort() { return this; },
    async lean() { return getPayments(); },
  };
}

test("both original public bill links return fresh restricted settlement balances", async () => {
  const bill = {
    _id: BILL_ID,
    vendorId: VENDOR_ID,
    customerId: null,
    billingMode: "WALK_IN",
    status: "COMPLETED",
    totalAmount: 100,
    cartItems: [],
    createdAt: new Date("2026-12-18T06:00:00.000Z"),
    paymentTrackingVersion: 1,
    payablePaise: 10000,
    receivedPaise: 4000,
    outstandingPaise: 6000,
    paymentStatus: "PARTIALLY_PAID",
    latestPaymentAt: new Date("2026-12-18T06:00:00.000Z"),
  };
  let payments = [{
    amountPaise: 4000,
    paymentMode: "CASH",
    paymentBreakdown: { cashAmountPaise: 4000, onlineAmountPaise: 0, cardAmountPaise: 0 },
    collectedAt: new Date("2026-12-18T06:00:00.000Z"),
    collectedBy: {
      actorType: "ADMIN",
      actorId: "private-admin-id",
      actorName: "Private Admin",
      designation: "",
      authMethod: "ADMIN_IMPERSONATION",
    },
    idempotencyKey: `initial:${BILL_ID}`,
    operationHash: "private-hash",
  }];
  const originals = {
    billFindById: BillingSession.findById,
    billFindOne: BillingSession.findOne,
    paymentFind: BillingPayment.find,
    transactionFindOne: Transaction.findOne,
    vendorFindById: Vendor.findById,
  };

  try {
    BillingSession.findById = () => ({ lean: async () => bill });
    BillingSession.findOne = () => ({
      select() { return this; },
      lean: async () => ({ _id: BILL_ID }),
    });
    BillingPayment.find = () => paymentQuery(() => payments);
    Transaction.findOne = () => ({ lean: async () => ({ billingSessionId: BILL_ID, finalPaidAmount: 100 }) });
    Vendor.findById = () => ({ lean: async () => ({ _id: VENDOR_ID, businessName: "Test Salon" }) });

    const token = jwt.sign({ scope: "bill_link", billingId: String(BILL_ID) }, BILL_LINK_SECRET);
    const tokenResponse = response();
    await billingController.getPublicBillDetails(
      { params: { id: String(BILL_ID) }, query: { token } },
      tokenResponse
    );
    assert.equal(tokenResponse.statusCode, 200);
    assert.equal(tokenResponse.payload.data.settlement.outstandingPaise, 6000);
    assert.match(tokenResponse.headers["Cache-Control"], /no-store/);

    bill.receivedPaise = 10000;
    bill.outstandingPaise = 0;
    bill.paymentStatus = "PAID";
    payments = [...payments, {
      ...payments[0],
      amountPaise: 6000,
      paymentMode: "ONLINE",
      paymentBreakdown: { cashAmountPaise: 0, onlineAmountPaise: 6000, cardAmountPaise: 0 },
      idempotencyKey: "collection:final",
      collectedAt: new Date("2026-12-18T07:00:00.000Z"),
    }];

    const codeResponse = response();
    await billingController.getPublicBillDetailsByCode(
      { params: { code: "existing-code" }, query: {} },
      codeResponse
    );
    assert.equal(codeResponse.statusCode, 200);
    assert.equal(codeResponse.payload.data.settlement.paymentStatus, "PAID");
    assert.equal(codeResponse.payload.data.settlement.outstandingPaise, 0);
    assert.equal(codeResponse.payload.data.settlement.payments.length, 2);
    assert.match(codeResponse.headers["Cache-Control"], /no-store/);
    const serialized = JSON.stringify(codeResponse.payload.data.settlement);
    assert.equal(serialized.includes("Private Admin"), false);
    assert.equal(serialized.includes("private-admin-id"), false);
    assert.equal(serialized.includes("idempotencyKey"), false);
    assert.equal(serialized.includes("operationHash"), false);

    bill.status = "CANCELLED";
    bill.paymentStatus = "CANCELLED";
    const cancelledResponse = response();
    await billingController.getPublicBillDetails(
      { params: { id: String(BILL_ID) }, query: { token } },
      cancelledResponse
    );
    assert.equal(cancelledResponse.statusCode, 200);
    assert.equal(cancelledResponse.payload.data.status, "CANCELLED");
    assert.equal(cancelledResponse.payload.data.settlement.paymentStatus, "CANCELLED");
    assert.equal(cancelledResponse.payload.data.settlement.outstandingPaise, 0);
  } finally {
    BillingSession.findById = originals.billFindById;
    BillingSession.findOne = originals.billFindOne;
    BillingPayment.find = originals.paymentFind;
    Transaction.findOne = originals.transactionFindOne;
    Vendor.findById = originals.vendorFindById;
  }
});
