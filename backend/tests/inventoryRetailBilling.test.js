const assert = require("node:assert/strict");
const test = require("node:test");
const mongoose = require("mongoose");
const {
  applyPendingInventoryBillingDeduction,
} = require("../services/inventoryBillingConsumptionService");
const {
  withLegacyRetailStaffAllocation,
} = require("../services/inventoryRetailBillingService");

function query(value) {
  return { lean: async () => value, select() { return this; } };
}

function fixture() {
  const billingId = new mongoose.Types.ObjectId();
  const vendorId = new mongoose.Types.ObjectId();
  const productId = new mongoose.Types.ObjectId();
  const transactionId = new mongoose.Types.ObjectId();
  const updates = [];
  return {
    billingId,
    vendorId,
    productId,
    updates,
    dependencies: {
      BillingSessionModel: {
        findOne: () => query({
          _id: billingId,
          vendorId,
          status: "COMPLETED",
          inventoryConsumptionSnapshot: {
            deductionApplied: true,
            deductionStatus: "PENDING",
            aggregatedProducts: [{
              productId,
              mappingIds: [new mongoose.Types.ObjectId()],
              serviceDeductionQuantityBaseUnits: 1,
              retailDeductionQuantityBaseUnits: 2,
            }],
          },
        }),
        updateOne: async (...args) => updates.push(args),
      },
      TransactionModel: {
        findOne: () => query({ _id: transactionId }),
      },
    },
  };
}

test("billing reconciliation posts separate idempotent service and retail movements", async () => {
  const data = fixture();
  const movements = [];
  data.dependencies.postInventoryMovement = async (movement) => movements.push(movement);
  const result = await applyPendingInventoryBillingDeduction({
    billingId: data.billingId,
    vendorId: data.vendorId,
    dependencies: data.dependencies,
  });
  assert.equal(result.status, "APPLIED");
  assert.deepEqual(movements.map((row) => row.movementType), ["SERVICE_CONSUMPTION", "RETAIL_SALE"]);
  assert.deepEqual(movements.map((row) => row.quantityBaseUnits), [1, 2]);
  assert.match(movements[0].idempotencyKey, /service-consumption/);
  assert.match(movements[1].idempotencyKey, /retail-sale/);
  assert.equal(data.updates.at(-1)[1].$set["inventoryConsumptionSnapshot.deductionStatus"], "APPLIED");
});

test("legacy single retail staff attribution normalizes to a 100 percent allocation", () => {
  const staffId = new mongoose.Types.ObjectId();
  const normalized = withLegacyRetailStaffAllocation({ retailStaffId: staffId });
  assert.deepEqual(normalized.stylistAllocations, [{ resourceId: String(staffId), allocationBps: 10000 }]);
  const current = { stylistAllocations: [{ resourceId: String(staffId), allocationBps: 10000 }] };
  assert.equal(withLegacyRetailStaffAllocation(current), current);
});

test("failed stock posting records a retryable failed state without changing the completed bill", async () => {
  const data = fixture();
  const error = new Error("simulated stock write failure");
  error.code = "inventory_stock_version_conflict";
  data.dependencies.postInventoryMovement = async () => { throw error; };
  await assert.rejects(
    applyPendingInventoryBillingDeduction({
      billingId: data.billingId,
      vendorId: data.vendorId,
      dependencies: data.dependencies,
    }),
    /simulated stock write failure/
  );
  const update = data.updates.at(-1)[1];
  assert.equal(update.$set["inventoryConsumptionSnapshot.deductionStatus"], "FAILED");
  assert.equal(update.$set["inventoryConsumptionSnapshot.deductionFailureCode"], "inventory_stock_version_conflict");
  assert.doesNotMatch(JSON.stringify(update), /status":"ACTIVE|status":"CANCELLED/);
});

test("missing completed transaction records a failed reconciliation state", async () => {
  const data = fixture();
  data.dependencies.TransactionModel.findOne = () => query(null);
  await assert.rejects(
    applyPendingInventoryBillingDeduction({
      billingId: data.billingId,
      vendorId: data.vendorId,
      dependencies: data.dependencies,
    }),
    (error) => error.code === "inventory_transaction_snapshot_missing"
  );
  const update = data.updates.at(-1)[1];
  assert.equal(update.$set["inventoryConsumptionSnapshot.deductionStatus"], "FAILED");
  assert.equal(
    update.$set["inventoryConsumptionSnapshot.deductionFailureCode"],
    "inventory_transaction_snapshot_missing"
  );
});
