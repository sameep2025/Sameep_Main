const assert = require("node:assert/strict");
const test = require("node:test");
const mongoose = require("mongoose");

const BillingSession = require("../models/BillingSession");
const Customer = require("../models/Customer");
const VendorCustomerProfile = require("../models/VendorCustomerProfile");
const VendorResource = require("../models/VendorResource");
const AdminUser = require("../models/AdminUser");
const controller = require("../controllers/vendorDashboardController");

const VENDOR_ID = "692403a24d4d3a1b6a7f0ae5";

function response() {
  return {
    statusCode: 200,
    payload: null,
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.payload = payload; return this; },
  };
}

test("cancelled bill reporting filters by cancelledAt and keeps complete-period summary across pages", async () => {
  const originals = {
    aggregate: BillingSession.aggregate,
    customerFind: Customer.find,
    profileFind: VendorCustomerProfile.find,
    resourceFind: VendorResource.find,
    adminFind: AdminUser.find,
  };
  const billId = new mongoose.Types.ObjectId("692500000000000000000001");
  let pipeline;
  BillingSession.aggregate = async (value) => {
    pipeline = value;
    return [{
      summary: [{ totalCancelledBills: 3, totalCancelledBillValuePaise: 585000 }],
      items: [
        {
          _id: billId,
          customerNameSnapshot: "Asha",
          customerPhoneSnapshot: "9876543210",
          createdAt: new Date("2026-12-17T06:00:00.000Z"),
          completedAt: new Date("2026-12-17T06:05:00.000Z"),
          cancelledAt: new Date("2026-12-18T07:00:00.000Z"),
          cancellationReason: "DUPLICATE_BILL",
          cancelledBy: new mongoose.Types.ObjectId("692500000000000000000099"),
          reportingPayablePaise: 195000,
          reportingReceivedPaise: 100000,
        },
        {
          _id: new mongoose.Types.ObjectId("692500000000000000000000"),
          cancelledAt: new Date("2026-12-18T06:00:00.000Z"),
          reportingPayablePaise: 0,
          reportingReceivedPaise: 0,
        },
      ],
    }];
  };
  Customer.find = () => ({ select() { return this; }, lean: async () => [] });
  VendorCustomerProfile.find = () => ({ select() { return this; }, lean: async () => [] });
  VendorResource.find = () => ({ select() { return this; }, lean: async () => [] });
  AdminUser.find = () => ({ select() { return this; }, lean: async () => [] });

  try {
    const res = response();
    await controller.getCancelledBills({
      query: {
        vendorId: VENDOR_ID,
        from: "2026-12-17T18:30:00.000Z",
        to: "2026-12-18T18:29:59.999Z",
        limit: "1",
      },
    }, res);

    assert.equal(res.statusCode, 200);
    assert.equal(res.payload.data.length, 1);
    assert.equal(res.payload.summary.totalCancelledBills, 3);
    assert.equal(res.payload.summary.totalCancelledBillValuePaise, 585000);
    assert.equal(res.payload.data[0].finalBillAmountPaise, 195000);
    assert.equal(res.payload.data[0].receivedBeforeCancellationPaise, 100000);
    assert.equal(res.payload.data[0].customerMobile, "9876543210");
    assert.equal(res.payload.pagination.hasMore, true);
    assert.ok(res.payload.pagination.nextCursor);

    assert.equal(String(pipeline[0].$match.vendorId), VENDOR_ID);
    assert.equal(pipeline[0].$match.status, "CANCELLED");
    assert.equal(pipeline[0].$match.cancelledAt.$gte.toISOString(), "2026-12-17T18:30:00.000Z");
    assert.equal(pipeline[0].$match.cancelledAt.$lt.toISOString(), "2026-12-18T18:30:00.000Z");
    assert.equal(pipeline.some((stage) => stage.$match?.createdAt), false);
    assert.equal(pipeline.at(-1).$facet.summary[0].$group.totalCancelledBills.$sum, 1);
  } finally {
    BillingSession.aggregate = originals.aggregate;
    Customer.find = originals.customerFind;
    VendorCustomerProfile.find = originals.profileFind;
    VendorResource.find = originals.resourceFind;
    AdminUser.find = originals.adminFind;
  }
});

test("cancelled bill report requires a bounded valid range", async () => {
  const res = response();
  await controller.getCancelledBills({ query: { vendorId: VENDOR_ID } }, res);
  assert.equal(res.statusCode, 400);
  assert.match(res.payload.message, /from and to/i);
});

test("cancelled bill cursors preserve cancellation timestamp ordering", () => {
  const bill = {
    _id: new mongoose.Types.ObjectId("692500000000000000000001"),
    cancelledAt: new Date("2026-12-18T07:00:00.000Z"),
  };
  const encoded = controller._private.encodeCancelledBillCursor(bill);
  const decoded = controller._private.decodeCancelledBillCursor(encoded);
  assert.equal(decoded.cancelledAt.toISOString(), bill.cancelledAt.toISOString());
  assert.equal(String(decoded.id), String(bill._id));
});
