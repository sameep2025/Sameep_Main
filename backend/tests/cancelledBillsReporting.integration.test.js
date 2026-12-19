const assert = require("node:assert/strict");
const test = require("node:test");
const mongoose = require("mongoose");
const { MongoMemoryServer } = require("mongodb-memory-server");

const BillingSession = require("../models/BillingSession");
const Transaction = require("../models/Transaction");
const controller = require("../controllers/vendorDashboardController");

function response() {
  return {
    statusCode: 200,
    payload: null,
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.payload = payload; return this; },
  };
}

test("cancelled report aggregation reconciles settlements, pagination and vendor isolation", async () => {
  const server = await MongoMemoryServer.create();
  await mongoose.connect(server.getUri(), { dbName: "cancelled-bill-reporting" });
  const vendorId = new mongoose.Types.ObjectId();
  const otherVendorId = new mongoose.Types.ObjectId();
  const ids = Array.from({ length: 7 }, () => new mongoose.Types.ObjectId());
  const cancelledAt = [
    "2026-12-18T12:00:00.000Z",
    "2026-12-18T11:00:00.000Z",
    "2026-12-18T10:00:00.000Z",
    "2026-12-18T09:00:00.000Z",
  ].map((value) => new Date(value));

  try {
    await BillingSession.collection.insertMany([
      {
        _id: ids[0], vendorId, status: "CANCELLED", createdAt: new Date("2026-12-18T05:00:00Z"),
        completedAt: new Date("2026-12-18T05:05:00Z"), cancelledAt: cancelledAt[0],
        paymentTrackingVersion: 1, payablePaise: 10000, receivedPaise: 10000,
        outstandingPaise: 0, paymentStatus: "CANCELLED", customerNameSnapshot: "Full",
      },
      {
        _id: ids[1], vendorId, status: "CANCELLED", createdAt: new Date("2026-12-17T05:00:00Z"),
        completedAt: new Date("2026-12-17T05:05:00Z"), cancelledAt: cancelledAt[1],
        paymentTrackingVersion: 1, payablePaise: 20000, receivedPaise: 5000,
        outstandingPaise: 0, paymentStatus: "CANCELLED", customerNameSnapshot: "Partial",
      },
      {
        _id: ids[2], vendorId, status: "CANCELLED", createdAt: new Date("2026-11-30T05:00:00Z"),
        completedAt: new Date("2026-11-30T05:05:00Z"), cancelledAt: cancelledAt[2],
        paymentTrackingVersion: 1, payablePaise: 30000, receivedPaise: 0,
        outstandingPaise: 0, paymentStatus: "CANCELLED", customerNameSnapshot: "Unpaid",
      },
      {
        _id: ids[3], vendorId, status: "CANCELLED", createdAt: new Date("2026-10-01T05:00:00Z"),
        completedAt: new Date("2026-10-01T05:05:00Z"), cancelledAt: cancelledAt[3],
        totalAmount: 40, pointsRedeemed: 0,
      },
      {
        _id: ids[4], vendorId, status: "CANCELLED", createdAt: new Date("2026-12-18T06:00:00Z"),
        paymentTrackingVersion: 1, payablePaise: 99900, receivedPaise: 99900,
      },
      {
        _id: ids[5], otherVendorId, status: "CANCELLED", createdAt: new Date("2026-12-18T06:00:00Z"),
        cancelledAt: cancelledAt[0], paymentTrackingVersion: 1, payablePaise: 99900,
        receivedPaise: 99900, outstandingPaise: 0, paymentStatus: "CANCELLED",
      },
      {
        _id: ids[6], vendorId, status: "CANCELLED", createdAt: new Date("2026-12-17T06:00:00Z"),
        cancelledAt: new Date("2026-12-17T12:00:00Z"), paymentTrackingVersion: 1,
        payablePaise: 88800, receivedPaise: 88800, outstandingPaise: 0, paymentStatus: "CANCELLED",
      },
    ]);
    await Transaction.collection.insertOne({
      vendorId,
      billingSessionId: ids[3],
      finalPaidAmount: 40,
      createdAt: new Date("2026-10-01T05:05:00Z"),
    });

    const first = response();
    await controller.getCancelledBills({ query: {
      vendorId: String(vendorId),
      from: "2026-12-17T18:30:00.000Z",
      to: "2026-12-18T18:29:59.999Z",
      limit: "2",
    } }, first);

    assert.equal(first.statusCode, 200);
    assert.equal(first.payload.summary.totalCancelledBills, 4);
    assert.equal(first.payload.summary.totalCancelledBillValuePaise, 64000);
    assert.equal(first.payload.data.length, 2);
    assert.deepEqual(first.payload.data.map((row) => row.receivedBeforeCancellationPaise), [10000, 5000]);
    assert.equal(first.payload.pagination.hasMore, true);

    const second = response();
    await controller.getCancelledBills({ query: {
      vendorId: String(vendorId),
      from: "2026-12-17T18:30:00.000Z",
      to: "2026-12-18T18:29:59.999Z",
      limit: "2",
      cursor: first.payload.pagination.nextCursor,
    } }, second);

    assert.equal(second.payload.summary.totalCancelledBills, 4);
    assert.equal(second.payload.summary.totalCancelledBillValuePaise, 64000);
    assert.deepEqual(second.payload.data.map((row) => row.finalBillAmountPaise), [30000, 4000]);
    assert.deepEqual(second.payload.data.map((row) => row.receivedBeforeCancellationPaise), [0, 4000]);
    assert.equal(second.payload.pagination.hasMore, false);
  } finally {
    await mongoose.disconnect();
    await server.stop();
  }
});
