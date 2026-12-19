import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  createPaymentIdempotencyKey,
  formatPaise,
  parseMoneyInputToPaise,
  paymentStatusLabel,
  resolvePartialPayment,
} from "../app/_Explore/partialPaymentUi.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (relativePath) => fs.readFileSync(path.join(root, relativePath), "utf8");
const explore = read("app/_Explore/Explore.jsx");
const outstanding = read("app/components/dashboard/OutstandingPayments.jsx");
const outstandingCss = read("app/components/dashboard/OutstandingPayments.css");

test("money input uses exact integer paise and rejects invalid precision", () => {
  assert.deepEqual(parseMoneyInputToPaise("19500"), { valid: true, paise: 1950000 });
  assert.deepEqual(parseMoneyInputToPaise(" 12.3 "), { valid: true, paise: 1230 });
  assert.deepEqual(parseMoneyInputToPaise("0.05"), { valid: true, paise: 5 });
  assert.equal(parseMoneyInputToPaise("-1").valid, false);
  assert.equal(parseMoneyInputToPaise("1.001").valid, false);
  assert.equal(parseMoneyInputToPaise("").valid, false);
  assert.equal(formatPaise(1230), "12.30");
});

test("full, partial and zero initial settlements resolve without inventing payment", () => {
  assert.deepEqual(resolvePartialPayment({ enabled: false, amountInput: "", payablePaise: 20000 }), {
    valid: true,
    amountReceivedPaise: 20000,
    outstandingPaise: 0,
    paymentStatus: "PAID",
  });
  assert.deepEqual(resolvePartialPayment({ enabled: true, amountInput: "50.25", payablePaise: 20000 }), {
    valid: true,
    amountReceivedPaise: 5025,
    outstandingPaise: 14975,
    paymentStatus: "PARTIALLY_PAID",
  });
  assert.deepEqual(resolvePartialPayment({ enabled: true, amountInput: "0", payablePaise: 20000 }), {
    valid: true,
    amountReceivedPaise: 0,
    outstandingPaise: 20000,
    paymentStatus: "UNPAID",
  });
  assert.equal(resolvePartialPayment({ enabled: true, amountInput: "200.01", payablePaise: 20000 }).valid, false);
  assert.equal(paymentStatusLabel("PARTIALLY_PAID"), "Partially Paid");
});

test("Quick Billing keeps partial payment opt-in and preserves the ordinary request contract", () => {
  assert.match(explore, /const \[partialPaymentEnabled, setPartialPaymentEnabled\] = useState\(false\)/);
  assert.match(explore, /Partial Payment \/ Pay Later/);
  assert.match(explore, /const partialFields = partialPaymentEnabled \? \{ amountReceivedPaise \} : \{\}/);
  assert.match(explore, /if \(partialPaymentEnabled && amountReceivedPaise === 0\)[\s\S]*return \{ amountReceivedPaise: 0 \}/);
  assert.match(explore, /paymentAllocationTargetPaise[\s\S]*partialPaymentState\.amountReceivedPaise/);
  assert.match(explore, /selectedPaymentMode === "STANDARD" && paymentAllocationTargetPaise > 0/);
  assert.match(explore, /\(!partialPaymentEnabled \|\| partialPaymentState\.valid\)/);
});

test("partial payments require a valid captured customer mobile without affecting walk-in full payment", () => {
  assert.match(explore, /const hasValidPartialPaymentMobile = \/\^\\d\{10\}\$\/.test\(customerMobile\)/);
  assert.match(explore, /disabled=\{!hasValidPartialPaymentMobile\}/);
  assert.match(explore, /Enter customer mobile number to enable partial payments\./);
  assert.match(explore, /if \(partialPaymentEnabled && !hasValidPartialPaymentMobile\)[\s\S]*return null/);
  assert.match(explore, /\(!partialPaymentEnabled \|\| hasValidPartialPaymentMobile\)/);
  assert.match(explore, /const partialFields = partialPaymentEnabled \? \{ amountReceivedPaise \} : \{\}/);
});

test("partial payment resets across new bill, customer and preserved-customer cart clearing", () => {
  const resetCount = (explore.match(/setPartialPaymentEnabled\(false\)/g) || []).length;
  assert.ok(resetCount >= 5, `expected all reset paths, found ${resetCount}`);
  assert.match(explore, /const clearCart = \(\) => \{[\s\S]*setSelectedPaymentMode\("STANDARD"\);[\s\S]*setPartialPaymentEnabled\(false\)/);
  assert.match(explore, /const resetBillingState = [\s\S]*setPartialPaymentEnabled\(false\)/);
  assert.match(explore, /const handleBillingCustomerInputChange = [\s\S]*setPartialPaymentEnabled\(false\)/);
  assert.match(explore, /parsed\.paise > paymentFinalPayablePaise[\s\S]*setAmountReceivedInput\(formatPaymentPaiseInput\(paymentFinalPayablePaise\)\)/);
});

test("discount memberships remain compatible while prepaid settlement disables partial payment", () => {
  assert.match(explore, /discountMembershipId: selectedDiscountMembershipId \|\| undefined,[\s\S]*\.\.\.paymentSubmission/);
  assert.match(explore, /if \(selectedPaymentMode === "STANDARD"\) return;[\s\S]*setPartialPaymentEnabled\(false\)/);
  assert.match(explore, /setSelectedPaymentMode\(wallet\.walletType\);[\s\S]*setPartialPaymentEnabled\(false\)/);
});

test("Outstanding Payments integrates server pagination, search, collection and history", () => {
  assert.match(outstanding, /\/api\/billing\/outstanding\?\$\{params\}/);
  assert.match(outstanding, /params\.set\("search", nextSearch\)/);
  assert.match(outstanding, /\/api\/billing\/\$\{bill\.billId\}\/settlement/);
  assert.match(outstanding, /\/api\/billing\/\$\{detail\.billId\}\/payments/);
  assert.match(outstanding, /amountPaise,[\s\S]*paymentMode: method,[\s\S]*paymentBreakdown,[\s\S]*idempotencyKey/);
  assert.match(outstanding, /collectedBy\?\.actorName \|\| "Not recorded"/);
  assert.match(outstanding, /Anonymous walk-in/);
  assert.match(outstanding, /disabled=\{collecting\}/);
  assert.match(outstanding, /Promise\.all\(\[[\s\S]*loadList\(page, search\)[\s\S]*loadDetail/);
  assert.match(outstanding, /Refresh Balance/);
  assert.match(outstanding, /requestId !== detailRequestRef\.current/);
  assert.match(outstanding, /params\.set\("customerId", customerFilter\.id\)/);
});

test("selected customers receive a stale-safe outstanding alert and filtered collection action", () => {
  assert.match(explore, /customerOutstandingRequestRef\.current !== requestId/);
  assert.match(explore, /customerId: selectedCustomerId,[\s\S]*limit: "1"/);
  assert.match(explore, /Previous outstanding ₹/);
  assert.match(explore, /outstanding bill/);
  assert.match(explore, /View &amp; Collect/);
  assert.match(explore, /openOutstandingPayments\(\{[\s\S]*id: String\(customerId\)/);
  assert.match(explore, /setOutstandingRefreshVersion\(\(value\) => value \+ 1\)/);
});

test("collection retries reuse an intent key until inputs change or success is confirmed", () => {
  const first = createPaymentIdempotencyKey("bill-1");
  const second = createPaymentIdempotencyKey("bill-1");
  assert.match(first, /^collection:bill-1:/);
  assert.notEqual(first, second);
  assert.match(outstanding, /paymentIntentRef\.current\.signature !== signature/);
  assert.match(outstanding, /key: createPaymentIdempotencyKey\(detail\.billId\)/);
  assert.match(outstanding, /if \(!response\.ok \|\| !body\?\.success\) throw/);
  assert.match(outstanding, /paymentIntentRef\.current = \{ signature: "", key: "" \};[\s\S]*const updated = body\.data\.settlement/);
});

test("Outstanding Payments remains compact and responsive", () => {
  assert.match(outstandingCss, /grid-template-columns:\s*minmax\(0, 1\.05fr\) minmax\(320px, 0\.95fr\)/);
  assert.match(outstandingCss, /@media \(max-width: 760px\)[\s\S]*grid-template-columns:\s*1fr/);
  assert.match(outstandingCss, /env\(safe-area-inset-bottom\)/);
  assert.match(outstandingCss, /min-height:\s*44px/);
});
