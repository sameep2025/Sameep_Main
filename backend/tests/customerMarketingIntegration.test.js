const assert = require("node:assert/strict");
const test = require("node:test");
const mongoose = require("mongoose");
const WhatsappMarketingConsent = require("../models/WhatsappMarketingConsent");
const WhatsappMarketingConsentBulkOperation = require("../models/WhatsappMarketingConsentBulkOperation");
const {
  confirmBulkMarketingConsent,
  previewBulkMarketingConsent,
} = require("../services/whatsappMarketingConsentService");
const {
  resolveCampaignRecipients,
} = require("../services/whatsappMarketingCampaignService");
const {
  processClaimedCampaignRecipient,
} = require("../services/whatsappMarketingCampaignExecutionService");
const {
  _private: directoryPrivate,
} = require("../services/vendorCustomerDirectoryService");

const VENDOR_ID = "692403a24d4d3a1b6a7f0ae5";
const CUSTOMER_A = "692403a24d4d3a1b6a7f0ae6";
const CUSTOMER_B = "692403a24d4d3a1b6a7f0ae7";

function directoryRows() {
  return [
    { associationKey: `customer:${CUSTOMER_A}`, customerId: CUSTOMER_A, phone: "9666060396", name: "Imported Zero Bill", marketingConsentStatus: "OPTED_IN" },
    { associationKey: `customer:${CUSTOMER_B}`, customerId: CUSTOMER_B, phone: "9666060397", name: "Membership Only", marketingConsentStatus: "UNKNOWN" },
    { associationKey: "phone:9666060398", customerId: "", phone: "9666060398", name: "Appointment Only", marketingConsentStatus: "UNKNOWN" },
  ];
}

test("directory selection spans all matching pages, preserves exclusions, and rejects unrelated keys", () => {
  const allRows = Array.from({ length: 45 }, (_, index) => ({
    associationKey: `customer:${String(index + 1).padStart(24, "0")}`,
  }));
  const selected = directoryPrivate.selectDirectoryRows({
    allRows,
    mode: "ALL_MATCHING",
    selected: [],
    excluded: new Set([allRows[21].associationKey]),
    limit: 500,
  });
  assert.equal(selected.rows.length, 44);
  assert.equal(selected.rows.some((row) => row.associationKey === allRows[21].associationKey), false);
  assert.throws(() => directoryPrivate.selectDirectoryRows({
    allRows,
    mode: "EXPLICIT",
    selected: [`customer:${new mongoose.Types.ObjectId()}`],
    excluded: new Set(),
    limit: 500,
  }), (error) => error.code === "directory_customer_not_found" && error.statusCode === 404);
});

test("directory selection survives appointment phone identity materialization", () => {
  const row = {
    associationKey: `customer:${CUSTOMER_A}`,
    customerId: CUSTOMER_A,
    phone: "9666060396",
  };
  const selected = directoryPrivate.selectDirectoryRows({
    allRows: [row],
    mode: "EXPLICIT",
    selected: ["phone:9666060396"],
    excluded: new Set(),
    limit: 500,
  });
  assert.deepEqual(selected.rows, [row]);

  const excluded = directoryPrivate.selectDirectoryRows({
    allRows: [row],
    mode: "ALL_MATCHING",
    selected: [],
    excluded: new Set(["phone:9666060396"]),
    limit: 500,
  });
  assert.equal(excluded.rows.length, 0);
});

test("large directory filtering remains bounded and never silently truncates campaign selection", () => {
  const rows = Array.from({ length: 5000 }, (_, index) => ({
    associationKey: `customer:${String(index + 1).padStart(24, "0")}`,
    name: index < 500 ? `Campaign Match ${index}` : `Other Customer ${index}`,
    phone: String(6000000000 + index),
  }));
  const startedAt = Date.now();
  const matching = directoryPrivate.filterDirectoryItems(rows, "Campaign Match");
  const selected = directoryPrivate.selectDirectoryRows({
    allRows: matching,
    mode: "ALL_MATCHING",
    selected: [],
    excluded: new Set(),
    limit: 500,
  });
  assert.equal(selected.rows.length, 500);
  assert.ok(Date.now() - startedAt < 1000);
  assert.throws(() => directoryPrivate.selectDirectoryRows({
    allRows: rows,
    mode: "ALL_MATCHING",
    selected: [],
    excluded: new Set(),
    limit: 500,
  }), (error) => error.code === "campaign_recipient_limit_exceeded");
});

test("directory campaign resolver supports imported, membership and appointment-only recipients", async () => {
  const result = await resolveCampaignRecipients({
    vendorId: VENDOR_ID,
    selection: {
      mode: "ALL_MATCHING",
      segment: "directory",
      filters: { search: "" },
      selectedRecipientKeys: [],
      excludedRecipientKeys: [],
    },
    dependencies: {
      resolveVendorCustomerDirectorySelection: async () => ({ rows: directoryRows() }),
      WhatsappMarketingConsentModel: {
        find: () => ({ lean: async () => [{ customerId: CUSTOMER_A, status: "OPTED_IN", source: "BULK_VENDOR_RECORDED" }] }),
      },
      DummyVendorModel: { findById: () => ({ select: () => ({ lean: async () => ({ businessName: "Beauty Spot" }) }) }) },
      VendorModel: { findById: () => ({ select: () => ({ lean: async () => null }) }) },
    },
  });
  assert.equal(result.recipients.length, 3);
  assert.equal(result.recipients[0].eligible, true);
  assert.equal(result.recipients[1].eligible, false);
  assert.equal(result.recipients[2].customerId, "");
  assert.equal(result.recipients[2].recipientKey, "phone:9666060398");
});

test("bulk consent preview distinguishes opted-in, unknown, opted-out and invalid recipients", async () => {
  const rows = [
    ...directoryRows(),
    { associationKey: `customer:${new mongoose.Types.ObjectId()}`, customerId: String(new mongoose.Types.ObjectId()), phone: "invalid", marketingConsentStatus: "UNKNOWN" },
  ];
  rows[1].marketingConsentStatus = "OPTED_OUT";
  const result = await previewBulkMarketingConsent({
    vendorId: VENDOR_ID,
    selection: { mode: "ALL_MATCHING", segment: "directory" },
    dependencies: { resolveVendorCustomerDirectorySelection: async () => ({ rows }) },
  });
  assert.deepEqual(result.counts, {
    selected: 4,
    alreadyOptedIn: 1,
    consentNotRecorded: 1,
    optedOut: 1,
    invalid: 1,
    finalEligible: 2,
  });
});

test("bulk confirmation records actor audit, preserves opt-outs, reports partial failures and is idempotent", async () => {
  const operationId = new mongoose.Types.ObjectId();
  let storedOperation = null;
  const mutations = [];
  const operation = {
    _id: operationId,
    status: "PROCESSING",
    counts: {},
    async save() { storedOperation = this; return this; },
  };
  const rows = directoryRows();
  rows[0].marketingConsentStatus = "OPTED_IN";
  rows[1].marketingConsentStatus = "OPTED_OUT";
  const dependencies = {
    resolveVendorCustomerDirectorySelection: async () => ({ rows }),
    materializeDirectoryCustomer: async ({ row }) => ({ ...row, customerId: CUSTOMER_B }),
    ProfileModel: { exists: async () => true },
    BillingSessionModel: { exists: async () => false },
    ConsentModel: {
      findOne: async ({ customerId }) => customerId === CUSTOMER_A ? { status: "OPTED_IN" } : null,
      findOneAndUpdate: async (query, update) => {
        mutations.push({ query, update });
        if (query.customerId === CUSTOMER_B) throw new Error("isolated write failure");
        return { customerId: query.customerId, ...update.$set };
      },
    },
    OperationModel: {
      findOne: async () => storedOperation,
      create: async () => operation,
    },
  };
  const first = await confirmBulkMarketingConsent({
    vendorId: VENDOR_ID,
    selection: { mode: "ALL_MATCHING", segment: "directory" },
    permissionConfirmed: true,
    operationKey: "operation-123456",
    actor: { actorType: "OWNER", actorId: CUSTOMER_A, actorName: "Owner", authMethod: "OTP" },
    dependencies,
  });
  assert.equal(first.operation.status, "PARTIALLY_COMPLETED");
  assert.equal(first.operation.counts.alreadyOptedIn, 1);
  assert.equal(first.operation.counts.optedOut, 1);
  assert.equal(first.operation.counts.failed, 1);
  assert.equal(mutations.length, 1);

  storedOperation = first.operation;
  const replay = await confirmBulkMarketingConsent({
    vendorId: VENDOR_ID,
    selection: { mode: "ALL_MATCHING", segment: "directory" },
    permissionConfirmed: true,
    operationKey: "operation-123456",
    actor: { actorType: "OWNER", actorId: CUSTOMER_A },
    dependencies,
  });
  assert.equal(replay.idempotentReplay, true);
  assert.equal(mutations.length, 1);
});

test("bulk consent requires the explicit confirmation checkbox", async () => {
  await assert.rejects(confirmBulkMarketingConsent({
    vendorId: VENDOR_ID,
    selection: { mode: "EXPLICIT", segment: "directory" },
    permissionConfirmed: false,
    operationKey: "operation-no-confirm",
    actor: { actorType: "OWNER", actorId: CUSTOMER_A },
  }), (error) => error.code === "marketing_consent_confirmation_required");
});

test("successful bulk consent writes the bulk source and immutable actor history", async () => {
  let mutation;
  const operation = { _id: new mongoose.Types.ObjectId(), status: "PROCESSING", counts: {}, async save() { return this; } };
  const result = await confirmBulkMarketingConsent({
    vendorId: VENDOR_ID,
    selection: { mode: "EXPLICIT", segment: "directory", selectedRecipientKeys: [`customer:${CUSTOMER_B}`] },
    permissionConfirmed: true,
    operationKey: "operation-success-1",
    actor: { actorType: "ADMIN", actorId: "admin-1", actorName: "YNOT Admin", authMethod: "ADMIN_IMPERSONATION" },
    dependencies: {
      resolveVendorCustomerDirectorySelection: async () => ({ rows: [directoryRows()[1]] }),
      materializeDirectoryCustomer: async ({ row }) => row,
      ProfileModel: { exists: async () => true },
      BillingSessionModel: { exists: async () => false },
      ConsentModel: {
        findOne: async () => null,
        findOneAndUpdate: async (_query, update) => { mutation = update; return { status: "OPTED_IN", ...update.$set }; },
      },
      OperationModel: { findOne: async () => null, create: async () => operation },
    },
  });
  assert.equal(result.operation.status, "COMPLETED");
  assert.equal(mutation.$set.source, "BULK_VENDOR_RECORDED");
  assert.equal(String(mutation.$set.lastBulkOperationId), String(operation._id));
  assert.deepEqual(mutation.$push.history.actorType, "ADMIN");
  assert.deepEqual(mutation.$push.history.actorId, "admin-1");
});

test("bulk consent classifies concurrent opt-in and opt-out without overwriting either", async () => {
  const operation = { _id: new mongoose.Types.ObjectId(), status: "PROCESSING", counts: {}, async save() { return this; } };
  let writeCalls = 0;
  const result = await confirmBulkMarketingConsent({
    vendorId: VENDOR_ID,
    selection: { mode: "ALL_MATCHING", segment: "directory" },
    permissionConfirmed: true,
    operationKey: "operation-concurrent-1",
    actor: { actorType: "OWNER", actorId: CUSTOMER_A, actorName: "Owner", authMethod: "OTP" },
    dependencies: {
      resolveVendorCustomerDirectorySelection: async () => ({ rows: [
        { ...directoryRows()[0], marketingConsentStatus: "UNKNOWN" },
        { ...directoryRows()[1], marketingConsentStatus: "UNKNOWN" },
      ] }),
      materializeDirectoryCustomer: async ({ row }) => row,
      ConsentModel: {
        findOne: async ({ customerId }) => ({
          status: customerId === CUSTOMER_A ? "OPTED_IN" : "OPTED_OUT",
        }),
        findOneAndUpdate: async () => { writeCalls += 1; },
      },
      OperationModel: { findOne: async () => null, create: async () => operation },
    },
  });

  assert.equal(result.operation.status, "COMPLETED");
  assert.equal(result.operation.counts.alreadyOptedIn, 1);
  assert.equal(result.operation.counts.optedOut, 1);
  assert.equal(result.operation.counts.consentRecorded, 0);
  assert.equal(result.operation.counts.failed, 0);
  assert.equal(result.operation.counts.finalEligible, 1);
  assert.equal(writeCalls, 0);
});

test("atomic consent write cannot overwrite a concurrent opt-in", async () => {
  const concurrentConsent = {
    customerId: CUSTOMER_B,
    status: "OPTED_IN",
    source: "CUSTOMER_OPT_IN",
    capturedAt: new Date("2026-12-12T05:00:00.000Z"),
  };
  let mutationQuery;
  let readCount = 0;
  const { recordVendorMarketingPermission } = require("../services/whatsappMarketingConsentService");
  const result = await recordVendorMarketingPermission({
    vendorId: VENDOR_ID,
    customerId: CUSTOMER_B,
    permissionConfirmed: true,
    actor: { actorType: "OWNER", actorId: CUSTOMER_A },
    dependencies: {
      ProfileModel: { exists: async () => true },
      BillingSessionModel: { exists: async () => false },
      ConsentModel: {
        findOne: async () => {
          readCount += 1;
          return readCount === 1 ? null : concurrentConsent;
        },
        findOneAndUpdate: async (query) => {
          mutationQuery = query;
          const error = new Error("duplicate key");
          error.code = 11000;
          throw error;
        },
      },
    },
  });

  assert.equal(result, concurrentConsent);
  assert.deepEqual(mutationQuery.status, { $nin: ["OPTED_IN", "OPTED_OUT"] });
});

test("atomic consent write preserves a concurrent opt-out", async () => {
  const concurrentOptOut = { customerId: CUSTOMER_B, status: "OPTED_OUT", source: "META_OPT_OUT" };
  let readCount = 0;
  const { recordVendorMarketingPermission } = require("../services/whatsappMarketingConsentService");
  await assert.rejects(recordVendorMarketingPermission({
    vendorId: VENDOR_ID,
    customerId: CUSTOMER_B,
    permissionConfirmed: true,
    actor: { actorType: "OWNER", actorId: CUSTOMER_A },
    dependencies: {
      ProfileModel: { exists: async () => true },
      BillingSessionModel: { exists: async () => false },
      ConsentModel: {
        findOne: async () => {
          readCount += 1;
          return readCount === 1 ? null : concurrentOptOut;
        },
        findOneAndUpdate: async () => {
          const error = new Error("duplicate key");
          error.code = 11000;
          throw error;
        },
      },
    },
  }), (error) => error.code === "marketing_consent_opted_out");
});

test("consent schemas retain vendor isolation, bulk history and operation idempotency", () => {
  assert.ok(WhatsappMarketingConsent.schema.path("source").enumValues.includes("BULK_VENDOR_RECORDED"));
  assert.ok(WhatsappMarketingConsent.schema.path("history"));
  assert.ok(WhatsappMarketingConsentBulkOperation.schema.indexes().some(([keys, options]) => (
    keys.vendorId === 1 && keys.operationKey === 1 && options.unique === true
  )));
});

test("dispatch revalidates vendor association and never contacts Meta after removal", async () => {
  let sendCalls = 0;
  let mutation;
  const recipient = {
    _id: new mongoose.Types.ObjectId(),
    vendorId: VENDOR_ID,
    campaignId: new mongoose.Types.ObjectId(),
    runId: "run-directory",
    customerId: CUSTOMER_A,
    normalizedPhone: "919666060396",
    status: "PROCESSING",
    leaseToken: "lease-directory",
  };
  const result = await processClaimedCampaignRecipient(recipient, {
    dependencies: {
      CampaignModel: { findOne: () => ({ lean: async () => ({ status: "RUNNING", execution: { runId: "run-directory" } }) }) },
      RecipientModel: { updateOne: async (_query, update) => { mutation = update; } },
      getVendorCustomerAssociationSource: async () => "",
      sendMetaTemplateMessage: async () => { sendCalls += 1; },
    },
  });
  assert.equal(result.status, "CANCELLED");
  assert.equal(result.code, "CUSTOMER_NOT_ASSOCIATED");
  assert.equal(mutation.$set.failureCode, "CUSTOMER_NOT_ASSOCIATED");
  assert.equal(sendCalls, 0);
});
