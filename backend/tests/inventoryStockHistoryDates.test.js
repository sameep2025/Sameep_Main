const assert = require("node:assert/strict");
const test = require("node:test");
const mongoose = require("mongoose");

const InventoryStockLedger = require("../models/InventoryStockLedger");
const inventoryController = require("../controllers/vendorInventoryController");

const { dateFilter } = inventoryController._private;

function includesInstant(filter, value) {
  const instant = new Date(value);
  return (!filter.$gte || instant >= filter.$gte) && (!filter.$lt || instant < filter.$lt);
}

test("stock history uses inclusive Asia Kolkata calendar dates", () => {
  const filter = dateFilter({ from: "2026-12-01", to: "2026-12-06" });
  assert.equal(filter.$gte.toISOString(), "2026-11-30T18:30:00.000Z");
  assert.equal(filter.$lt.toISOString(), "2026-12-06T18:30:00.000Z");

  assert.equal(includesInstant(filter, "2026-11-30T18:30:00.000Z"), true);
  assert.equal(includesInstant(filter, "2026-12-06T05:58:00.000Z"), true);
  assert.equal(includesInstant(filter, "2026-12-06T06:22:00.000Z"), true);
  assert.equal(includesInstant(filter, "2026-12-06T18:30:00.000Z"), false);
});

test("same-day, from-only and to-only stock history ranges use IST boundaries", () => {
  const sameDay = dateFilter({ from: "2026-12-06", to: "2026-12-06" });
  assert.equal(sameDay.$gte.toISOString(), "2026-12-05T18:30:00.000Z");
  assert.equal(sameDay.$lt.toISOString(), "2026-12-06T18:30:00.000Z");

  const fromOnly = dateFilter({ from: "2026-12-01" });
  assert.deepEqual(Object.keys(fromOnly), ["$gte"]);
  assert.equal(fromOnly.$gte.toISOString(), "2026-11-30T18:30:00.000Z");

  const toOnly = dateFilter({ to: "2026-12-06" });
  assert.deepEqual(Object.keys(toOnly), ["$lt"]);
  assert.equal(toOnly.$lt.toISOString(), "2026-12-06T18:30:00.000Z");
  assert.equal(dateFilter({}), null);
});

test("stock history rejects malformed, impossible and reversed dates", () => {
  assert.throws(
    () => dateFilter({ from: "06/12/2026" }),
    (error) => error.code === "invalid_from_date"
  );
  assert.throws(
    () => dateFilter({ to: "2026-02-30" }),
    (error) => error.code === "invalid_to_date"
  );
  assert.throws(
    () => dateFilter({ from: "2026-12-07", to: "2026-12-06" }),
    (error) => error.code === "invalid_date_range"
  );
});

test("stock history date conversion is independent of the server timezone", () => {
  const originalTimezone = process.env.TZ;
  try {
    const boundaries = ["UTC", "America/New_York", "Asia/Kolkata"].map((timezone) => {
      process.env.TZ = timezone;
      const filter = dateFilter({ from: "2026-12-01", to: "2026-12-06" });
      return [filter.$gte.toISOString(), filter.$lt.toISOString()];
    });
    assert.deepEqual(boundaries, [boundaries[0], boundaries[0], boundaries[0]]);
  } finally {
    if (originalTimezone === undefined) delete process.env.TZ;
    else process.env.TZ = originalTimezone;
  }
});

test("stock history composes product and movement filters with postedAt dates", async () => {
  const vendorId = new mongoose.Types.ObjectId();
  const productId = new mongoose.Types.ObjectId();
  const originalFind = InventoryStockLedger.find;
  const originalCountDocuments = InventoryStockLedger.countDocuments;
  const observedFilters = [];

  InventoryStockLedger.find = (filter) => {
    observedFilters.push(filter);
    return {
      sort() { return this; },
      skip() { return this; },
      limit() { return this; },
      populate() { return this; },
      lean() { return Promise.resolve([]); },
    };
  };
  InventoryStockLedger.countDocuments = (filter) => {
    observedFilters.push(filter);
    return Promise.resolve(0);
  };

  const response = {
    statusCode: 200,
    payload: null,
    status(value) { this.statusCode = value; return this; },
    json(value) { this.payload = value; return value; },
  };

  try {
    await inventoryController.getVendorHistory({
      vendorWriteAuth: { vendorId: String(vendorId) },
      params: {},
      query: {
        productId: String(productId),
        movementType: "SERVICE_CONSUMPTION",
        from: "2026-12-01",
        to: "2026-12-06",
      },
    }, response);

    assert.equal(response.statusCode, 200);
    assert.equal(response.payload.success, true);
    assert.equal(String(observedFilters[0].vendorId), String(vendorId));
    assert.equal(String(observedFilters[0].productId), String(productId));
    assert.equal(observedFilters[0].movementType, "SERVICE_CONSUMPTION");
    assert.equal(observedFilters[0].postedAt.$gte.toISOString(), "2026-11-30T18:30:00.000Z");
    assert.equal(observedFilters[0].postedAt.$lt.toISOString(), "2026-12-06T18:30:00.000Z");

    observedFilters.length = 0;
    await inventoryController.getVendorHistory({
      vendorWriteAuth: { vendorId: String(vendorId) },
      params: {},
      query: {},
    }, response);
    assert.equal(Object.hasOwn(observedFilters[0], "postedAt"), false);
  } finally {
    InventoryStockLedger.find = originalFind;
    InventoryStockLedger.countDocuments = originalCountDocuments;
  }
});
