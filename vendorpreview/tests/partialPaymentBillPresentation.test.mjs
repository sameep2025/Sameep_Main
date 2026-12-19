import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (relativePath) => fs.readFileSync(path.join(root, relativePath), "utf8");

test("both public bill routes render the restricted shared settlement panel without caching", () => {
  for (const page of ["app/b/[code]/page.jsx", "app/bill/[billingId]/page.jsx"]) {
    const source = read(page);
    assert.match(source, /BillSettlementDetails/);
    assert.match(source, /settlement=\{data\?\.settlement\}/);
    assert.match(source, /cache: "no-store"/);
    assert.match(source, /Cancelled bill/);
  }
});

test("GST and internal bill details render settlement history with collectors only internally", () => {
  const gst = read("app/components/billing/GstInvoiceDetails.jsx");
  const internal = read("app/components/dashboard/CustomerSearch.jsx");
  const component = read("app/components/billing/BillSettlementDetails.jsx");

  assert.match(gst, /BillSettlementDetails settlement=\{data\?\.settlement\}/);
  assert.match(internal, /settlement=\{billDetail\.settlement\}/);
  assert.match(internal, /showCollector/);
  assert.match(component, /showCollector \? <span>Collected By:/);
  assert.doesNotMatch(component, /actorId|authMethod|idempotencyKey|operationHash/);
});

test("customer history shows outstanding status while preserving billed-by and handled-by labels", () => {
  const source = read("app/components/dashboard/CustomerSearch.jsx");
  assert.match(source, /bill\.settlement\.paymentStatus === "PARTIALLY_PAID"/);
  assert.match(source, /Outstanding \$\{formatPaise\(bill\.settlement\.outstandingPaise\)\}/);
  assert.match(source, /Billed By:/);
  assert.match(source, /Handled by/);
});
