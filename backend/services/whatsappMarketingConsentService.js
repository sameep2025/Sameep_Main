const mongoose = require("mongoose");
const BillingSession = require("../models/BillingSession");
const VendorCustomerProfile = require("../models/VendorCustomerProfile");
const WhatsappMarketingConsent = require("../models/WhatsappMarketingConsent");
const WhatsappMarketingConsentBulkOperation = require("../models/WhatsappMarketingConsentBulkOperation");
const { normalizeWhatsappRecipientPhone } = require("../utils/whatsappRecipientPhone");
const {
  getVendorCustomerAssociationSource,
  materializeDirectoryCustomer,
  resolveVendorCustomerDirectorySelection,
} = require("./vendorCustomerDirectoryService");
const {
  WhatsappMarketingCampaignError,
} = require("./whatsappMarketingCampaignService");

function isCanonicalObjectId(value) {
  const id = String(value || "").trim();
  return mongoose.Types.ObjectId.isValid(id) && String(new mongoose.Types.ObjectId(id)) === id;
}

async function assertVendorCustomerRelationship(vendorId, customerId, dependencies = {}) {
  if (!dependencies.ProfileModel && !dependencies.BillingSessionModel) {
    const source = await (dependencies.getVendorCustomerAssociationSource || getVendorCustomerAssociationSource)({
      vendorId,
      customerId,
      phone: dependencies.phone || "",
    });
    if (source) return source;
    throw new WhatsappMarketingCampaignError(
      "Customer is not available to this vendor",
      "marketing_consent_customer_not_found",
      404
    );
  }
  const ProfileModel = dependencies.ProfileModel || VendorCustomerProfile;
  const BillingSessionModel = dependencies.BillingSessionModel || BillingSession;
  const [profile, completedBill] = await Promise.all([
    ProfileModel.exists({ vendorId, customerId }),
    BillingSessionModel.exists({ vendorId, customerId, status: "COMPLETED" }),
  ]);
  if (!profile && !completedBill) {
    throw new WhatsappMarketingCampaignError(
      "Customer is not available to this vendor",
      "marketing_consent_customer_not_found",
      404
    );
  }
  return profile ? "LEGACY" : "BILLING";
}

function optedOutError() {
  return new WhatsappMarketingCampaignError(
    "This customer has opted out of WhatsApp Marketing",
    "marketing_consent_opted_out",
    409
  );
}

async function recordVendorMarketingPermission({
  vendorId,
  customerId,
  permissionConfirmed,
  now = new Date(),
  actor = {},
  source = "VENDOR_RECORDED",
  bulkOperationId = null,
  dependencies = {},
}) {
  if (!isCanonicalObjectId(vendorId) || !isCanonicalObjectId(customerId)) {
    throw new WhatsappMarketingCampaignError(
      "Valid vendor and customer IDs are required",
      "invalid_marketing_consent_target"
    );
  }
  if (permissionConfirmed !== true) {
    throw new WhatsappMarketingCampaignError(
      "Confirm that the customer has already granted WhatsApp marketing permission",
      "marketing_consent_confirmation_required"
    );
  }

  await assertVendorCustomerRelationship(vendorId, customerId, dependencies);
  const ConsentModel = dependencies.ConsentModel || WhatsappMarketingConsent;
  const existing = await ConsentModel.findOne({ vendorId, customerId });
  if (existing?.status === "OPTED_OUT") throw optedOutError();
  if (existing?.status === "OPTED_IN") return existing;

  try {
    const historyEntry = {
      status: "OPTED_IN",
      source,
      actorType: String(actor.actorType || "OWNER"),
      actorId: String(actor.actorId || ""),
      actorName: String(actor.actorName || ""),
      recordedAt: now,
      note: "Previously obtained consent confirmed by the business",
    };
    const consent = await ConsentModel.findOneAndUpdate(
      { vendorId, customerId, status: { $nin: ["OPTED_IN", "OPTED_OUT"] } },
      {
        $set: {
          status: "OPTED_IN",
          source,
          capturedAt: now,
          ...(bulkOperationId ? { lastBulkOperationId: bulkOperationId } : {}),
        },
        $push: { history: historyEntry },
      },
      { new: true, upsert: true, runValidators: true, setDefaultsOnInsert: true }
    );
    if (!consent) throw optedOutError();
    return consent;
  } catch (error) {
    if (error?.code !== 11000) throw error;
    const current = await ConsentModel.findOne({ vendorId, customerId });
    if (current?.status === "OPTED_OUT") throw optedOutError();
    if (current?.status === "OPTED_IN") return current;
    throw error;
  }
}

function normalizeDirectoryConsentSelection(selection = {}) {
  return {
    mode: String(selection.mode || "EXPLICIT").toUpperCase(),
    search: String(selection.filters?.search || selection.search || "").trim().slice(0, 100),
    selectedKeys: selection.selectedRecipientKeys || [],
    excludedKeys: selection.excludedRecipientKeys || [],
    filters: {
      directoryView: selection.filters?.directoryView || "",
      occasionType: selection.filters?.occasionType || "ALL",
      upcomingDays: selection.filters?.upcomingDays || 7,
    },
  };
}

async function previewBulkMarketingConsent({ vendorId, selection, dependencies = {} }) {
  const normalized = normalizeDirectoryConsentSelection(selection);
  const resolveSelection = dependencies.resolveVendorCustomerDirectorySelection || resolveVendorCustomerDirectorySelection;
  const resolved = await resolveSelection({
    vendorId,
    mode: normalized.mode,
    search: normalized.search,
    selectedKeys: normalized.selectedKeys,
    excludedKeys: normalized.excludedKeys,
    filters: normalized.filters,
  });
  const counts = {
    selected: resolved.rows.length,
    alreadyOptedIn: 0,
    consentNotRecorded: 0,
    optedOut: 0,
    invalid: 0,
    finalEligible: 0,
  };
  resolved.rows.forEach((row) => {
    const phone = normalizeWhatsappRecipientPhone(row.phone);
    if (!phone.valid) counts.invalid += 1;
    else if (row.marketingConsentStatus === "OPTED_OUT") counts.optedOut += 1;
    else if (row.marketingConsentStatus === "OPTED_IN") counts.alreadyOptedIn += 1;
    else counts.consentNotRecorded += 1;
  });
  counts.finalEligible = counts.alreadyOptedIn + counts.consentNotRecorded;
  return { selection: normalized, rows: resolved.rows, counts };
}

async function confirmBulkMarketingConsent({
  vendorId,
  selection,
  permissionConfirmed,
  operationKey,
  actor,
  now = new Date(),
  dependencies = {},
}) {
  if (permissionConfirmed !== true) {
    throw new WhatsappMarketingCampaignError(
      "Confirm that the selected customers have already granted WhatsApp marketing permission",
      "marketing_consent_confirmation_required"
    );
  }
  const key = String(operationKey || "").trim();
  if (!/^[A-Za-z0-9_-]{8,100}$/.test(key)) {
    throw new WhatsappMarketingCampaignError("A valid bulk consent operation key is required", "invalid_bulk_consent_operation");
  }
  if (!actor?.actorId || !["OWNER", "ADMIN"].includes(actor.actorType)) {
    throw new WhatsappMarketingCampaignError("Authenticated actor identity is unavailable", "marketing_consent_actor_required", 403);
  }
  const OperationModel = dependencies.OperationModel || WhatsappMarketingConsentBulkOperation;
  const existing = await OperationModel.findOne({ vendorId, operationKey: key });
  if (existing) {
    if (["COMPLETED", "PARTIALLY_COMPLETED"].includes(existing.status)) return { operation: existing, idempotentReplay: true };
    throw new WhatsappMarketingCampaignError("This bulk confirmation is already processing", "bulk_consent_in_progress", 409);
  }

  const preview = await previewBulkMarketingConsent({ vendorId, selection, dependencies });
  let operation;
  try {
    operation = await OperationModel.create({
      vendorId,
      operationKey: key,
      actorType: actor.actorType,
      actorId: actor.actorId,
      actorName: actor.actorName || "",
      authMethod: actor.authMethod || "",
      selectionSummary: { mode: preview.selection.mode, search: preview.selection.search },
      status: "PROCESSING",
      counts: {
        selected: preview.counts.selected,
        alreadyOptedIn: preview.counts.alreadyOptedIn,
        optedOut: preview.counts.optedOut,
        invalid: preview.counts.invalid,
      },
    });
  } catch (error) {
    if (error?.code !== 11000) throw error;
    const replay = await OperationModel.findOne({ vendorId, operationKey: key });
    if (replay && ["COMPLETED", "PARTIALLY_COMPLETED"].includes(replay.status)) {
      return { operation: replay, idempotentReplay: true };
    }
    throw new WhatsappMarketingCampaignError("This bulk confirmation is already processing", "bulk_consent_in_progress", 409);
  }

  const candidates = preview.rows.filter((row) => (
    normalizeWhatsappRecipientPhone(row.phone).valid &&
    row.marketingConsentStatus !== "OPTED_OUT" &&
    row.marketingConsentStatus !== "OPTED_IN"
  ));
  const results = [];
  const ConsentModel = dependencies.ConsentModel || WhatsappMarketingConsent;
  try {
    for (let start = 0; start < candidates.length; start += 20) {
      const chunk = candidates.slice(start, start + 20);
      const chunkResults = await Promise.allSettled(chunk.map(async (row) => {
        const materialize = dependencies.materializeDirectoryCustomer || materializeDirectoryCustomer;
        const identified = await materialize({ vendorId, row });
        const current = await ConsentModel.findOne({ vendorId, customerId: identified.customerId });
        if (current?.status === "OPTED_OUT") return { outcome: "OPTED_OUT" };
        if (current?.status === "OPTED_IN") return { outcome: "ALREADY_OPTED_IN" };
        try {
          await recordVendorMarketingPermission({
            vendorId,
            customerId: identified.customerId,
            permissionConfirmed: true,
            now,
            actor,
            source: "BULK_VENDOR_RECORDED",
            bulkOperationId: operation._id,
            dependencies,
          });
          return { outcome: "RECORDED" };
        } catch (error) {
          if (error?.code === "marketing_consent_opted_out") return { outcome: "OPTED_OUT" };
          throw error;
        }
      }));
      results.push(...chunkResults);
    }
    const outcomeCount = (outcome) => results.filter((result) => (
      result.status === "fulfilled" && result.value?.outcome === outcome
    )).length;
    const consentRecorded = outcomeCount("RECORDED");
    const concurrentOptIns = outcomeCount("ALREADY_OPTED_IN");
    const concurrentOptOuts = outcomeCount("OPTED_OUT");
    const failed = results.filter((result) => result.status === "rejected").length;
    operation.counts = {
      selected: preview.counts.selected,
      alreadyOptedIn: preview.counts.alreadyOptedIn + concurrentOptIns,
      consentRecorded,
      optedOut: preview.counts.optedOut + concurrentOptOuts,
      invalid: preview.counts.invalid,
      failed,
      finalEligible: preview.counts.alreadyOptedIn + concurrentOptIns + consentRecorded,
    };
    operation.status = failed ? "PARTIALLY_COMPLETED" : "COMPLETED";
    operation.completedAt = new Date();
    await operation.save();
    return { operation, idempotentReplay: false };
  } catch (error) {
    operation.status = "FAILED";
    operation.lastError = String(error.message || "Bulk consent confirmation failed").slice(0, 500);
    operation.completedAt = new Date();
    await operation.save().catch(() => {});
    throw error;
  }
}

module.exports = {
  assertVendorCustomerRelationship,
  confirmBulkMarketingConsent,
  isCanonicalObjectId,
  previewBulkMarketingConsent,
  recordVendorMarketingPermission,
};
