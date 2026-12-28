const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const mongoose = require("mongoose");

const CustomerMembership = require("../models/CustomerMembership");
const membershipController = require("../controllers/vendorCustomerMembershipController");
const {
  MEMBERSHIP_CONFIRMATION_DISPATCH_ACTIVE,
  buildMembershipConfirmationOperationId,
  buildMembershipTemplateData,
  claimMembershipConfirmation,
  formatMembershipBenefits,
  prepareMembershipConfirmation,
  resolveMembershipSender,
  scheduleMembershipConfirmation,
  sendMembershipConfirmation,
} = require("../services/membershipWhatsappConfirmationService");
const {
  processMembershipConfirmationDeliveryStatuses,
} = require("../services/metaWhatsappWebhookService");
const { MEMBERSHIP_TEMPLATE_VARIABLES } = require("../utils/whatsappMembershipConfig");

const vendorId = new mongoose.Types.ObjectId("690000000000000000000001");
const customerId = new mongoose.Types.ObjectId("690000000000000000000002");
const membershipId = new mongoose.Types.ObjectId("690000000000000000000003");

function query(result) {
  return {
    select() { return this; },
    lean: async () => result,
  };
}

function setDotted(target, values) {
  for (const [key, value] of Object.entries(values || {})) {
    const parts = key.split(".");
    let cursor = target;
    for (const part of parts.slice(0, -1)) {
      cursor[part] = cursor[part] || {};
      cursor = cursor[part];
    }
    cursor[parts.at(-1)] = value;
  }
}

function membership(overrides = {}) {
  return {
    _id: membershipId,
    vendorId,
    customerId,
    customerMobileSnapshot: "919876543210",
    membershipType: "DISCOUNT",
    renewedFromMembershipId: null,
    planSnapshot: {
      name: "Premium Membership",
      discountPercentage: 20,
      minimumBillAmount: 500,
    },
    sellingPriceAtPurchase: 6000,
    activatedAt: new Date("2026-12-26T18:30:00.000Z"),
    expiresAt: new Date("2027-12-25T18:30:00.000Z"),
    payment: { method: "UPI", amount: 5000 },
    ...overrides,
  };
}

function vendor(overrides = {}) {
  return {
    _id: vendorId,
    businessName: "Elegance Salon",
    phone: "+91 9876543210",
    whatsappBusiness: {},
    ...overrides,
  };
}

function configuredMembershipTemplate() {
  return {
    configured: true,
    templateProfile: "membership_confirmation_v1",
    templateName: "membership_confirmation",
    language: "en",
    bodyVariables: MEMBERSHIP_TEMPLATE_VARIABLES.slice(),
  };
}

function prepareDependencies({
  membershipRecord = membership(),
  vendorRecord = vendor(),
  customerName = "Priya Sharma",
  config = configuredMembershipTemplate(),
  centralEnabled = true,
  balance = true,
  route = {
    provider: "ynot_meta",
  },
} = {}) {
  return {
    CustomerMembershipModel: { findById: () => query(membershipRecord) },
    DummyVendorModel: { findById: () => query(vendorRecord) },
    VendorModel: { findById: () => query(null) },
    VendorCustomerProfileModel: {
      findOne(filter) {
        assert.equal(String(filter.vendorId), String(membershipRecord.vendorId));
        assert.equal(String(filter.customerId), String(membershipRecord.customerId));
        return query(customerName ? { displayName: customerName } : null);
      },
    },
    CustomerModel: { findById: () => query(null) },
    getMembershipConfig: async () => config,
    getCentralConfig: async () => ({ enabled: centralEnabled }),
    hasAvailableWhatsAppBalance: async () => balance,
    resolveSender: () => route,
    metaConfig: {
      ynotPhoneNumberId: "ynot-phone-id",
      systemUserAccessToken: "mock-token",
    },
    decryptMetaAccessToken: () => "mock-vendor-token",
  };
}

function dispatchHarness(options = {}) {
  const record = membership(options.membershipRecord || {});
  const Model = {
    findById: () => query(record),
    findOneAndUpdate(filter, update) {
      if (record.whatsappConfirmation) return query(null);
      setDotted(record, update.$set);
      return query(record);
    },
    async updateOne(filter, update) {
      const expected = filter["whatsappConfirmation.status"];
      const current = record.whatsappConfirmation?.status;
      const matches = typeof expected === "string"
        ? current === expected
        : !expected?.$in || expected.$in.includes(current);
      if (!matches || (options.rejectAcceptancePersistence && update.$set["whatsappConfirmation.status"] === "ACCEPTED")) {
        return { matchedCount: 0 };
      }
      setDotted(record, update.$set);
      return { matchedCount: 1 };
    },
  };
  return {
    record,
    Model,
    dependencies: {
      ...prepareDependencies(),
      CustomerMembershipModel: Model,
    },
  };
}

test("membership confirmation schema is optional and has the partial webhook lookup index", async () => {
  const legacy = new CustomerMembership({
    ...membership(),
    membershipPlanId: new mongoose.Types.ObjectId(),
    planSnapshot: {
      planId: new mongoose.Types.ObjectId(),
      name: "Legacy plan",
      duration: "ANNUAL",
      sellingPrice: 5000,
      discountPercentage: 20,
    },
    sellingPriceAtPurchase: 5000,
  });
  await legacy.validate();
  assert.equal(legacy.whatsappConfirmation, undefined);
  assert.ok(CustomerMembership.schema.path("whatsappConfirmation.operationId"));
  assert.ok(CustomerMembership.schema.path("whatsappConfirmation.walletDeductionStatus"));
  const webhookIndex = CustomerMembership.schema.indexes().find(([, options]) => (
    options?.name === "membership_whatsapp_webhook_lookup"
  ));
  assert.deepEqual(webhookIndex[0], {
    "whatsappConfirmation.senderPhoneNumberId": 1,
    "whatsappConfirmation.metaMessageId": 1,
  });
  assert.deepEqual(webhookIndex[1].partialFilterExpression, {
    "whatsappConfirmation.senderPhoneNumberId": { $type: "string" },
    "whatsappConfirmation.metaMessageId": { $type: "string" },
  });
});

test("discount confirmation uses actual payment, readable mode, IST dates and minimum bill snapshot", () => {
  const data = buildMembershipTemplateData({
    membership: membership(),
    customerName: "Priya\nSharma",
    vendor: vendor(),
  });
  assert.deepEqual(data, {
    customerName: "Priya Sharma",
    businessName: "Elegance Salon",
    membershipPlanName: "Premium Membership",
    membershipAmountPaid: "5,000",
    membershipPaymentMode: "UPI",
    membershipValidFrom: "27 Dec 2026",
    membershipValidUntil: "26 Dec 2027",
    membershipBenefits: "20% discount on eligible services. Minimum bill Rs. 500.",
    businessContactNumber: "+91 9876543210",
  });
});

test("zero-price discount membership uses zero and Not Applicable", () => {
  const data = buildMembershipTemplateData({
    membership: membership({ payment: { method: "CASH", amount: 0 } }),
    customerName: "",
    vendor: vendor(),
  });
  assert.equal(data.customerName, "Customer");
  assert.equal(data.membershipAmountPaid, "0");
  assert.equal(data.membershipPaymentMode, "Not Applicable");
});

test("persisted payment modes are converted to stable customer-readable labels", () => {
  const expected = { CASH: "Cash", UPI: "UPI", CARD: "Card", ONLINE: "Online" };
  for (const [method, label] of Object.entries(expected)) {
    const data = buildMembershipTemplateData({
      membership: membership({ payment: { method, amount: 1250 } }),
      customerName: "Customer",
      vendor: vendor(),
    });
    assert.equal(data.membershipPaymentMode, label);
    assert.equal(data.membershipAmountPaid, "1,250");
  }
});

test("prepaid value benefits use original credited value and snapshot bonus, not a remaining balance", () => {
  assert.equal(formatMembershipBenefits(membership({
    membershipType: "PREPAID_VALUE",
    prepaidValueSnapshot: {
      paidAmountPaise: 1000000,
      creditedAmountPaise: 1200000,
      bonusAmountPaise: 200000,
    },
    remainingAmountPaise: 450000,
  })), "Wallet value Rs. 12,000, including Rs. 2,000 bonus.");
  assert.equal(formatMembershipBenefits(membership({
    membershipType: "PREPAID_VALUE",
    prepaidValueSnapshot: {
      paidAmountPaise: 1000000,
      creditedAmountPaise: 1000000,
      bonusAmountPaise: 0,
    },
  })), "Wallet value Rs. 10,000.");
});

test("prepaid session benefits use original quantities and bound large package summaries", () => {
  const snapshots = ["Hair Spa", "Haircut", "Facial", "Manicure", "Pedicure"].map((itemName, index) => ({
    itemName,
    creditedQuantity: index + 1,
  }));
  assert.equal(formatMembershipBenefits(membership({
    membershipType: "PREPAID_SESSIONS",
    prepaidSessionsSnapshot: snapshots,
  })), "Hair Spa: 1 session; Haircut: 2 sessions; Facial: 3 sessions; and 2 more services.");
});

test("preparation uses vendor-scoped customer name and exact nine parameters for common YNOT sender", async () => {
  const prepared = await prepareMembershipConfirmation(membershipId, prepareDependencies());
  assert.equal(prepared.ready, true);
  assert.equal(prepared.provider, "ynot_meta");
  assert.equal(prepared.senderPhoneNumberId, "ynot-phone-id");
  assert.equal(prepared.templateName, "membership_confirmation");
  assert.equal(prepared.bodyParameters.length, 9);
  assert.equal(prepared.bodyParameters[0], "Priya Sharma");
  assert.equal(prepared.bodyParameters[7], "20% discount on eligible services. Minimum bill Rs. 500.");
  assert.equal(prepared.operationId, `membership:${membershipId}:confirmation:v1`);
});

test("preparation falls back to Customer and supports an approved own-WABA template", async () => {
  const ownRoute = {
    provider: "vendor_meta",
    senderPhoneNumberId: "vendor-phone-id",
    templateName: "membership_confirmation",
    language: "en",
  };
  const prepared = await prepareMembershipConfirmation(membershipId, prepareDependencies({
    customerName: "",
    route: ownRoute,
  }));
  assert.equal(prepared.ready, true);
  assert.equal(prepared.bodyParameters[0], "Customer");
  assert.equal(prepared.provider, "vendor_meta");
  assert.equal(prepared.senderPhoneNumberId, "vendor-phone-id");
});

test("own WABA readiness never falls back to common YNOT sender", () => {
  const result = resolveMembershipSender({
    vendor: vendor({
      whatsappBusiness: {
        provider: "meta",
        enabled: true,
        connectionStatus: "connected",
        connectionMode: "coexistence",
        coexistenceReadiness: { ready: false },
      },
    }),
    env: {
      WHATSAPP_VENDOR_META_BILL_ROUTING_ENABLED: "true",
      YNOT_META_DEFAULT_BILLING_ENABLED: "true",
    },
  });
  assert.deepEqual(result, {
    provider: "",
    reason: "vendor_meta_membership_template_not_ready",
  });
});

test("disabled central messaging and missing or invalid template configuration fail safely", async () => {
  assert.equal((await prepareMembershipConfirmation(membershipId, prepareDependencies({
    centralEnabled: false,
  }))).reason, "whatsapp_disabled");
  assert.equal((await prepareMembershipConfirmation(membershipId, prepareDependencies({
    config: { ...configuredMembershipTemplate(), configured: false },
  }))).reason, "membership_template_not_configured");
  assert.equal((await prepareMembershipConfirmation(membershipId, prepareDependencies({
    config: { ...configuredMembershipTemplate(), bodyVariables: ["customerName"] },
  }))).reason, "membership_template_not_configured");
});

test("missing required snapshot parameters and renewals fail before claiming", async () => {
  assert.equal((await prepareMembershipConfirmation(membershipId, prepareDependencies({
    membershipRecord: membership({ planSnapshot: { name: "", discountPercentage: 20 } }),
  }))).reason, "membership_template_data_incomplete");
  assert.equal((await prepareMembershipConfirmation(membershipId, prepareDependencies({
    membershipRecord: membership({ renewedFromMembershipId: new mongoose.Types.ObjectId() }),
  }))).reason, "membership_renewal_excluded");
});

test("atomic claim permits only one concurrent processor", async () => {
  const prepared = await prepareMembershipConfirmation(membershipId, prepareDependencies());
  let stored = null;
  const MembershipModel = {
    findOneAndUpdate(filter, update) {
      const canClaim = !stored && String(filter.vendorId) === String(vendorId);
      if (canClaim) stored = { ...prepared.membership, ...update.$set };
      return query(canClaim ? stored : null);
    },
  };
  const now = new Date("2026-12-27T10:00:00.000Z");
  const [first, second] = await Promise.all([
    claimMembershipConfirmation(prepared, { CustomerMembershipModel: MembershipModel, now }),
    claimMembershipConfirmation(prepared, { CustomerMembershipModel: MembershipModel, now }),
  ]);
  assert.equal([first, second].filter(Boolean).length, 1);
  assert.equal(stored.whatsappConfirmation.status, "CLAIMED");
  assert.equal(stored.whatsappConfirmation.operationId, buildMembershipConfirmationOperationId(membershipId));
});

test("independent purchases receive independent deterministic operation IDs", () => {
  const anotherMembershipId = new mongoose.Types.ObjectId("690000000000000000000004");
  assert.notEqual(
    buildMembershipConfirmationOperationId(membershipId),
    buildMembershipConfirmationOperationId(anotherMembershipId)
  );
});

test("post-commit scheduling excludes replay and isolates scheduler failures", () => {
  const { scheduleNewMembershipConfirmation } = membershipController._private;
  let calls = 0;
  assert.equal(scheduleNewMembershipConfirmation({
    membershipId,
    replayed: false,
    schedule: () => { calls += 1; },
  }), true);
  assert.equal(scheduleNewMembershipConfirmation({
    membershipId,
    replayed: true,
    schedule: () => { calls += 1; },
  }), false);
  const originalError = console.error;
  console.error = () => {};
  try {
    assert.equal(scheduleNewMembershipConfirmation({
      membershipId,
      replayed: false,
      schedule: () => { throw new Error("scheduler failed"); },
    }), false);
  } finally {
    console.error = originalError;
  }
  assert.equal(calls, 1);
});

test("MS-P3 dispatch boundary is active and uses asynchronous scheduling", () => {
  assert.equal(MEMBERSHIP_CONFIRMATION_DISPATCH_ACTIVE, true);
  const source = fs.readFileSync(
    path.resolve(__dirname, "../services/membershipWhatsappConfirmationService.js"),
    "utf8"
  );
  assert.match(source, /setImmediate/);
  assert.match(source, /sendMetaTemplateMessage/);
  assert.match(source, /deductWhatsAppForMembershipConfirmation/);
});

test("common WABA dispatch sends exact nine parameters, accepts once and charges once", async () => {
  const harness = dispatchHarness();
  let sends = 0;
  let deductions = 0;
  let request;
  const dependencies = {
    ...harness.dependencies,
    sendMetaTemplateMessage: async (payload) => {
      sends += 1;
      request = payload;
      return { messages: [{ id: "wamid.membership.1" }] };
    },
    deductWallet: async () => {
      deductions += 1;
      harness.record.whatsappConfirmation.walletDeductionStatus = "DEDUCTED";
      harness.record.whatsappConfirmation.walletDeductedAt = new Date();
    },
  };
  const first = await sendMembershipConfirmation(membershipId, dependencies);
  const duplicate = await sendMembershipConfirmation(membershipId, dependencies);
  assert.equal(first.status, "accepted");
  assert.equal(first.walletStatus, "deducted");
  assert.equal(duplicate.duplicate, true);
  assert.equal(sends, 1);
  assert.equal(deductions, 1);
  assert.equal(request.phoneNumberId, "ynot-phone-id");
  assert.equal(request.templateName, "membership_confirmation");
  assert.equal(request.languageCode, "en");
  assert.deepEqual(request.bodyParameters, [
    "Priya Sharma",
    "Elegance Salon",
    "Premium Membership",
    "5,000",
    "UPI",
    "27 Dec 2026",
    "26 Dec 2027",
    "20% discount on eligible services. Minimum bill Rs. 500.",
    "+91 9876543210",
  ]);
  assert.equal(harness.record.whatsappConfirmation.status, "ACCEPTED");
  assert.equal(harness.record.whatsappConfirmation.metaMessageId, "wamid.membership.1");
});

test("accepted duplicate recovers a pending wallet charge without resending", async () => {
  const harness = dispatchHarness();
  harness.record.whatsappConfirmation = {
    operationId: buildMembershipConfirmationOperationId(membershipId),
    status: "ACCEPTED",
    senderType: "ynot_meta",
    senderPhoneNumberId: "ynot-phone-id",
    metaMessageId: "wamid.accepted.before-crash",
    walletDeductionStatus: "PENDING",
  };
  let sends = 0;
  let deductions = 0;
  const result = await sendMembershipConfirmation(membershipId, {
    ...harness.dependencies,
    sendMetaTemplateMessage: async () => {
      sends += 1;
      return { messages: [{ id: "unexpected" }] };
    },
    deductWallet: async () => {
      deductions += 1;
      harness.record.whatsappConfirmation.walletDeductionStatus = "DEDUCTED";
      harness.record.whatsappConfirmation.walletDeductedAt = new Date();
    },
  });
  assert.equal(result.status, "accepted");
  assert.equal(result.duplicate, true);
  assert.equal(result.walletStatus, "deducted");
  assert.equal(sends, 0);
  assert.equal(deductions, 1);
});

test("vendor own WABA dispatch uses its sender and token without common fallback", async () => {
  const ownVendor = vendor({
    whatsappBusiness: {
      metaAuth: { accessTokenEncrypted: "encrypted-token" },
    },
  });
  const harness = dispatchHarness();
  let request;
  const result = await sendMembershipConfirmation(membershipId, {
    ...harness.dependencies,
    DummyVendorModel: { findById: () => query(ownVendor) },
    resolveSender: () => ({
      provider: "vendor_meta",
      senderPhoneNumberId: "vendor-phone-id",
      templateName: "membership_confirmation",
      language: "en",
    }),
    decryptMetaAccessToken: () => "vendor-access-token",
    sendMetaTemplateMessage: async (payload) => {
      request = payload;
      return { messages: [{ id: "wamid.vendor.membership" }] };
    },
    deductWallet: async () => {},
  });
  assert.equal(result.provider, "vendor_meta");
  assert.equal(request.phoneNumberId, "vendor-phone-id");
  assert.equal(request.accessToken, "vendor-access-token");
});

test("dispatch accepts all supported membership types including zero-price discount", async () => {
  const variants = [
    { membershipType: "DISCOUNT", payment: { method: "CASH", amount: 0 } },
    {
      membershipType: "PREPAID_VALUE",
      prepaidValueSnapshot: {
        paidAmountPaise: 1000000,
        creditedAmountPaise: 1200000,
        bonusAmountPaise: 200000,
      },
    },
    {
      membershipType: "PREPAID_SESSIONS",
      prepaidSessionsSnapshot: { itemName: "Hair Spa", creditedQuantity: 6 },
    },
  ];
  for (const membershipRecord of variants) {
    const harness = dispatchHarness({ membershipRecord });
    let request;
    const result = await sendMembershipConfirmation(membershipId, {
      ...harness.dependencies,
      sendMetaTemplateMessage: async (payload) => {
        request = payload;
        return { messages: [{ id: `wamid.${membershipRecord.membershipType}` }] };
      },
      deductWallet: async () => {},
    });
    assert.equal(result.status, "accepted");
    assert.equal(request.bodyParameters.length, 9);
    if (membershipRecord.membershipType === "DISCOUNT") {
      assert.equal(request.bodyParameters[3], "0");
      assert.equal(request.bodyParameters[4], "Not Applicable");
    }
  }
});

test("readiness failures persist one skip and never call Meta or wallet deduction", async () => {
  for (const scenario of ["disabled", "unconfigured", "balance", "sender"]) {
    const harness = dispatchHarness();
    let sends = 0;
    let deductions = 0;
    const result = await sendMembershipConfirmation(membershipId, {
      ...harness.dependencies,
      getCentralConfig: async () => ({ enabled: scenario !== "disabled" }),
      getMembershipConfig: async () => scenario === "unconfigured"
        ? { ...configuredMembershipTemplate(), configured: false }
        : configuredMembershipTemplate(),
      hasAvailableWhatsAppBalance: async () => scenario !== "balance",
      resolveSender: () => scenario === "sender"
        ? { provider: "", reason: "vendor_meta_membership_template_not_ready" }
        : { provider: "ynot_meta" },
      sendMetaTemplateMessage: async () => { sends += 1; },
      deductWallet: async () => { deductions += 1; },
    });
    assert.equal(result.status, "skipped");
    assert.equal(harness.record.whatsappConfirmation.status, "SKIPPED");
    assert.equal(harness.record.whatsappConfirmation.walletDeductionStatus, "NOT_REQUIRED");
    assert.equal(sends, 0);
    assert.equal(deductions, 0);
  }
});

test("definitive Meta rejection is FAILED while timeout is UNKNOWN and neither is charged", async () => {
  for (const uncertain of [false, true]) {
    const harness = dispatchHarness();
    let deductions = 0;
    const error = new Error(uncertain ? "network timeout" : "Meta rejected template");
    if (uncertain) {
      error.code = "ETIMEDOUT";
      error.metaOutcomeUnknown = true;
    } else {
      error.response = { status: 400 };
      error.code = "meta_template_rejected";
    }
    const result = await sendMembershipConfirmation(membershipId, {
      ...harness.dependencies,
      sendMetaTemplateMessage: async () => { throw error; },
      deductWallet: async () => { deductions += 1; },
    });
    assert.equal(result.status, uncertain ? "uncertain" : "failed");
    assert.equal(harness.record.whatsappConfirmation.status, uncertain ? "UNKNOWN" : "FAILED");
    assert.equal(
      harness.record.whatsappConfirmation.walletDeductionStatus,
      uncertain ? "PENDING" : "NOT_REQUIRED"
    );
    assert.equal(deductions, 0);
  }
});

test("accepted notification retains durable evidence when wallet deduction fails", async () => {
  const harness = dispatchHarness();
  const result = await sendMembershipConfirmation(membershipId, {
    ...harness.dependencies,
    sendMetaTemplateMessage: async () => ({ messages: [{ id: "wamid.wallet.failure" }] }),
    deductWallet: async () => { throw new Error("wallet unavailable"); },
  });
  assert.equal(result.status, "accepted");
  assert.equal(result.walletStatus, "failed");
  assert.equal(harness.record.whatsappConfirmation.status, "ACCEPTED");
  assert.equal(harness.record.whatsappConfirmation.metaMessageId, "wamid.wallet.failure");
  assert.equal(harness.record.whatsappConfirmation.walletDeductionStatus, "FAILED");
  assert.equal(harness.record.whatsappConfirmation.walletFailureReason, "wallet unavailable");
});

test("ambiguous wallet response preserves committed deduction evidence", async () => {
  const harness = dispatchHarness();
  const result = await sendMembershipConfirmation(membershipId, {
    ...harness.dependencies,
    sendMetaTemplateMessage: async () => ({ messages: [{ id: "wamid.wallet.committed" }] }),
    deductWallet: async () => {
      harness.record.whatsappConfirmation.walletDeductionStatus = "DEDUCTED";
      harness.record.whatsappConfirmation.walletDeductedAt = new Date();
      throw new Error("response lost after commit");
    },
  });
  assert.equal(result.walletStatus, "deducted");
  assert.equal(harness.record.whatsappConfirmation.walletDeductionStatus, "DEDUCTED");
  assert.ok(harness.record.whatsappConfirmation.walletDeductedAt);
});

test("Meta acceptance persistence failure becomes UNKNOWN and is never charged or resent", async () => {
  const harness = dispatchHarness({ rejectAcceptancePersistence: true });
  let deductions = 0;
  const first = await sendMembershipConfirmation(membershipId, {
    ...harness.dependencies,
    sendMetaTemplateMessage: async () => ({ messages: [{ id: "wamid.persist.failure" }] }),
    deductWallet: async () => { deductions += 1; },
  });
  const duplicate = await sendMembershipConfirmation(membershipId, harness.dependencies);
  assert.equal(first.status, "uncertain");
  assert.equal(duplicate.duplicate, true);
  assert.equal(deductions, 0);
});

test("membership webhook is idempotent, sender-scoped and does not regress out-of-order states", async () => {
  const record = {
    whatsappConfirmation: {
      senderPhoneNumberId: "sender-1",
      metaMessageId: "wamid.webhook",
      status: "ACCEPTED",
      walletDeductionStatus: "DEDUCTED",
      walletFailureReason: "",
    },
  };
  const Model = {
    async updateOne(filter, update) {
      if (
        filter["whatsappConfirmation.senderPhoneNumberId"] !== record.whatsappConfirmation.senderPhoneNumberId ||
        filter["whatsappConfirmation.metaMessageId"] !== record.whatsappConfirmation.metaMessageId ||
        !filter["whatsappConfirmation.status"].$in.includes(record.whatsappConfirmation.status)
      ) return { matchedCount: 0 };
      setDotted(record, update.$set);
      return { matchedCount: 1 };
    },
  };
  const event = (status, phoneNumberId = "sender-1") => ({
    phoneNumberId,
    value: { statuses: [{ id: "wamid.webhook", status }] },
  });
  assert.equal((await processMembershipConfirmationDeliveryStatuses(event("delivered"), {
    CustomerMembershipModel: Model,
  }))[0].updated, true);
  const deliveredAt = record.whatsappConfirmation.deliveredAt;
  assert.equal((await processMembershipConfirmationDeliveryStatuses(event("delivered"), {
    CustomerMembershipModel: Model,
  }))[0].updated, false);
  assert.equal(record.whatsappConfirmation.deliveredAt, deliveredAt);
  assert.equal((await processMembershipConfirmationDeliveryStatuses(event("sent"), {
    CustomerMembershipModel: Model,
  }))[0].updated, false);
  assert.equal(record.whatsappConfirmation.status, "DELIVERED");
  assert.equal((await processMembershipConfirmationDeliveryStatuses(event("read"), {
    CustomerMembershipModel: Model,
  }))[0].updated, true);
  assert.equal(record.whatsappConfirmation.status, "READ");
  assert.equal(record.whatsappConfirmation.walletDeductionStatus, "DEDUCTED");
  assert.equal(record.whatsappConfirmation.walletFailureReason, "");
  assert.equal((await processMembershipConfirmationDeliveryStatuses(event("failed", "wrong-sender"), {
    CustomerMembershipModel: Model,
  }))[0].updated, false);
});

test("webhook arriving before Meta message ID persistence is safely unmatched", async () => {
  let updates = 0;
  const results = await processMembershipConfirmationDeliveryStatuses({
    phoneNumberId: "sender-1",
    value: { statuses: [{ id: "wamid.early", status: "sent" }] },
  }, {
    CustomerMembershipModel: {
      async updateOne() {
        updates += 1;
        return { matchedCount: 0 };
      },
    },
  });
  assert.equal(updates, 1);
  assert.deepEqual(results, [{ metaMessageId: "wamid.early", status: "SENT", updated: false }]);
});

test("activation hook is after the transaction and renewal flow has no notification trigger", () => {
  const source = fs.readFileSync(
    path.resolve(__dirname, "../controllers/vendorCustomerMembershipController.js"),
    "utf8"
  );
  const transactionEnd = source.indexOf("const membershipObject", source.indexOf("async function activateMembership"));
  const trigger = source.indexOf("scheduleNewMembershipConfirmation({", transactionEnd);
  const renewal = source.slice(
    source.indexOf("async function renewMembership"),
    source.indexOf("module.exports")
  );
  assert.ok(transactionEnd > source.indexOf("session.withTransaction", source.indexOf("async function activateMembership")));
  assert.ok(trigger > transactionEnd);
  assert.doesNotMatch(renewal, /scheduleNewMembershipConfirmation|scheduleMembershipConfirmation/);
});
