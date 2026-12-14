const assert = require("node:assert/strict");
const test = require("node:test");
const mongoose = require("mongoose");

const VendorResource = require("../models/VendorResource");
const controller = require("../controllers/vendorResourceController");

const VENDOR_ID = new mongoose.Types.ObjectId("690000000000000000000001");
const RESOURCE_ID = new mongoose.Types.ObjectId("690000000000000000000011");

function responseRecorder() {
  return {
    statusCode: 200,
    body: undefined,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    },
  };
}

test("VendorResource defaults billing stylist selection to enabled", () => {
  const legacyCompatible = new VendorResource({
    vendorId: VENDOR_ID,
    name: "Existing Staff",
  });
  assert.equal(legacyCompatible.showInBillingStylistSelection, true);
});

test("create persists an explicit billing stylist selection opt-out", async (t) => {
  const originalSave = VendorResource.prototype.save;
  t.after(() => { VendorResource.prototype.save = originalSave; });
  VendorResource.prototype.save = async function save() { return this; };

  const res = responseRecorder();
  await controller.createVendorResource({
    body: {
      vendorId: String(VENDOR_ID),
      name: "Reception",
      role: "Receptionist",
      phone: "9999999999",
      showInBillingStylistSelection: false,
    },
  }, res);

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.showInBillingStylistSelection, false);
});

test("update allowlists the billing selection flag and rejects non-boolean values", async (t) => {
  const originalUpdate = VendorResource.findByIdAndUpdate;
  t.after(() => { VendorResource.findByIdAndUpdate = originalUpdate; });
  let capturedUpdate;
  VendorResource.findByIdAndUpdate = async (id, update) => {
    assert.equal(String(id), String(RESOURCE_ID));
    capturedUpdate = update;
    return { _id: id, ...update };
  };

  const success = responseRecorder();
  await controller.updateVendorResource({
    params: { id: String(RESOURCE_ID) },
    body: { showInBillingStylistSelection: true },
  }, success);
  assert.equal(capturedUpdate.showInBillingStylistSelection, true);

  const rejected = responseRecorder();
  await controller.updateVendorResource({
    params: { id: String(RESOURCE_ID) },
    body: { showInBillingStylistSelection: "false" },
  }, rejected);
  assert.equal(rejected.statusCode, 400);
});

test("public resource responses preserve explicit opt-out and default legacy records to enabled", async (t) => {
  const originalFind = VendorResource.find;
  t.after(() => { VendorResource.find = originalFind; });
  let selectedFields = "";
  const resources = [
    { _id: RESOURCE_ID, name: "Hidden", role: "Receptionist", status: "Active", showInBillingStylistSelection: false },
    { _id: new mongoose.Types.ObjectId(), name: "Legacy", role: "Stylist", status: "Active" },
  ];
  VendorResource.find = (match) => {
    assert.equal(String(match.vendorId), String(VENDOR_ID));
    assert.equal(match.status, "Active");
    return {
      sort() { return this; },
      select(fields) { selectedFields = fields; return this; },
      then(resolve) { return Promise.resolve(resources).then(resolve); },
    };
  };

  const res = responseRecorder();
  await controller.getVendorResources({
    query: { vendorId: String(VENDOR_ID) },
    headers: {},
    body: {},
  }, res);

  assert.match(selectedFields, /showInBillingStylistSelection/);
  assert.equal(res.body[0].showInBillingStylistSelection, false);
  assert.equal(res.body[1].showInBillingStylistSelection, true);
});
