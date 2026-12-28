const crypto = require("crypto");
const DummyVendor = require("../models/DummyVendor");
const Vendor = require("../models/Vendor");
const MetaWhatsappCoexistenceEvent = require("../models/MetaWhatsappCoexistenceEvent");
const WhatsappMarketingTemplate = require("../models/WhatsappMarketingTemplate");
const WhatsappMarketingTestSend = require("../models/WhatsappMarketingTestSend");
const WhatsappMarketingCampaignRecipient = require("../models/WhatsappMarketingCampaignRecipient");
const WhatsappBillingDelivery = require("../models/WhatsappBillingDelivery");
const Enquiry = require("../models/Enquiry");
const CustomerMembership = require("../models/CustomerMembership");
const { getMetaWhatsAppConfig } = require("../config/metaWhatsAppConfig");
const { mapMetaMarketingStatus } = require("./whatsappMarketingMetaService");
const {
  mapMarketingTestDeliveryStatus,
} = require("./whatsappMarketingTestSendService");
const {
  refreshCampaignDeliverySummary,
} = require("./whatsappMarketingCampaignExecutionService");

const COEXISTENCE_EVENT_FIELDS = new Set([
  "history",
  "smb_app_state_sync",
  "smb_message_echoes",
]);
const MARKETING_TEMPLATE_STATUS_FIELD = "message_template_status_update";
const PHONE_IDENTIFIER_KEYS = new Set(["phone_number_id", "phoneNumberId"]);
const WABA_IDENTIFIER_KEYS = new Set([
  "waba_id",
  "wabaId",
  "whatsapp_business_account_id",
  "whatsappBusinessAccountId",
]);

function verifyWebhookSignature({ rawBody, signature }) {
  const { appSecret } = getMetaWhatsAppConfig();
  const header = String(signature || "");

  if (!appSecret || !header) {
    return { verified: false, enforceable: false };
  }

  const expected = `sha256=${crypto
    .createHmac("sha256", appSecret)
    .update(rawBody || "")
    .digest("hex")}`;

  const expectedBuffer = Buffer.from(expected);
  const actualBuffer = Buffer.from(header);
  if (expectedBuffer.length !== actualBuffer.length) {
    return { verified: false, enforceable: true };
  }

  return {
    verified: crypto.timingSafeEqual(expectedBuffer, actualBuffer),
    enforceable: true,
  };
}

function extractWebhookMetadata(payload) {
  const entries = Array.isArray(payload?.entry) ? payload.entry : [];
  const metadata = [];

  for (const entry of entries) {
    const changes = Array.isArray(entry?.changes) ? entry.changes : [];
    for (const change of changes) {
      const value = change?.value || {};
      metadata.push({
        object: payload?.object || "",
        entryId: entry?.id || "",
        field: change?.field || "",
        wabaId: entry?.id || "",
        phoneNumberId: value?.metadata?.phone_number_id || "",
        statusCount: Array.isArray(value?.statuses) ? value.statuses.length : 0,
        messageCount: Array.isArray(value?.messages) ? value.messages.length : 0,
        value,
      });
    }
  }

  return metadata;
}

function hasCoexistenceWebhookEvents(payload) {
  return extractWebhookMetadata(payload).some((item) =>
    COEXISTENCE_EVENT_FIELDS.has(item.field)
  );
}

function sanitizeWebhookLogValue(value, maxLength = 200) {
  return String(value ?? "")
    .replace(/[\r\n\t\0]/g, " ")
    .trim()
    .slice(0, maxLength);
}

function extractDeliveryStatusLogs(item) {
  const statuses = Array.isArray(item?.value?.statuses) ? item.value.statuses : [];
  return statuses.map((status) => {
    const normalizedStatus = sanitizeWebhookLogValue(status?.status, 32).toLowerCase();
    const entry = {
      wamid: sanitizeWebhookLogValue(status?.id, 256),
      status: normalizedStatus,
      phoneNumberId: sanitizeWebhookLogValue(item?.phoneNumberId, 64),
    };

    if (normalizedStatus === "failed") {
      const error = Array.isArray(status?.errors) ? status.errors[0] : null;
      entry.errorCode = sanitizeWebhookLogValue(error?.code, 64);
      entry.errorTitle = sanitizeWebhookLogValue(error?.title, 200);
    }

    return entry;
  });
}

function collectIdentifiers(value, phoneIds, wabaIds, depth = 0) {
  if (!value || typeof value !== "object" || depth > 8) return;

  if (Array.isArray(value)) {
    for (const item of value) collectIdentifiers(item, phoneIds, wabaIds, depth + 1);
    return;
  }

  for (const [key, nestedValue] of Object.entries(value)) {
    if (PHONE_IDENTIFIER_KEYS.has(key) && nestedValue != null) {
      const id = String(nestedValue).trim();
      if (id) phoneIds.add(id);
    }
    if (WABA_IDENTIFIER_KEYS.has(key) && nestedValue != null) {
      const id = String(nestedValue).trim();
      if (id) wabaIds.add(id);
    }
    collectIdentifiers(nestedValue, phoneIds, wabaIds, depth + 1);
  }
}

function extractCoexistenceIdentity(item) {
  const phoneIds = new Set();
  const wabaIds = new Set();
  const entryWabaId = String(item?.wabaId || item?.entryId || "").trim();
  if (entryWabaId) wabaIds.add(entryWabaId);
  collectIdentifiers(item?.value, phoneIds, wabaIds);

  return {
    wabaIds: [...wabaIds],
    phoneNumberIds: [...phoneIds],
  };
}

function canonicalize(value) {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (!value || typeof value !== "object") return value;

  return Object.keys(value)
    .sort()
    .reduce((result, key) => {
      result[key] = canonicalize(value[key]);
      return result;
    }, {});
}

function buildCoexistenceDeduplicationKey({ item, wabaId, phoneNumberId, secret }) {
  const hmacSecret = String(secret || "");
  if (!hmacSecret) {
    const error = new Error("Meta app secret is required for Coexistence event deduplication");
    error.code = "meta_webhook_signature_secret_missing";
    throw error;
  }

  const canonicalPayload = JSON.stringify(
    canonicalize({
      field: item.field,
      wabaId,
      phoneNumberId,
      value: item.value || {},
    })
  );
  return crypto.createHmac("sha256", hmacSecret).update(canonicalPayload).digest("hex");
}

function buildVerifiedCoexistenceQuery({ wabaId, phoneNumberId }) {
  return {
    "whatsappBusiness.connectionMode": "coexistence",
    "whatsappBusiness.wabaId": wabaId,
    "whatsappBusiness.coexistenceEvidence.wabaId": wabaId,
    "whatsappBusiness.coexistenceEvidence.isOnBizApp": true,
    "whatsappBusiness.coexistenceEvidence.appSubscriptionVerified": true,
    ...(phoneNumberId
      ? {
          "whatsappBusiness.phoneNumberId": phoneNumberId,
          "whatsappBusiness.coexistenceEvidence.phoneNumberId": phoneNumberId,
        }
      : {}),
  };
}

async function loadCoexistenceCandidates({ wabaId, phoneNumberId }) {
  const query = buildVerifiedCoexistenceQuery({ wabaId, phoneNumberId });
  const projection = "_id whatsappBusiness.wabaId whatsappBusiness.phoneNumberId";
  const [dummyVendors, vendors] = await Promise.all([
    DummyVendor.find(query).select(projection).limit(2).lean(),
    Vendor.find(query).select(projection).limit(2).lean(),
  ]);

  return [
    ...dummyVendors.map((vendor) => ({ vendor, collection: "DummyVendor" })),
    ...vendors.map((vendor) => ({ vendor, collection: "Vendor" })),
  ];
}

async function resolveVerifiedCoexistenceVendor(identity, dependencies = {}) {
  const loadCandidates = dependencies.loadCandidates || loadCoexistenceCandidates;
  if (identity.wabaIds.length !== 1 || identity.phoneNumberIds.length > 1) {
    return { matched: false, reason: "meta_coexistence_identity_ambiguous" };
  }

  const wabaId = identity.wabaIds[0];
  const phoneNumberId = identity.phoneNumberIds[0] || "";
  const candidates = await loadCandidates({ wabaId, phoneNumberId });
  if (candidates.length !== 1) {
    return {
      matched: false,
      reason:
        candidates.length > 1
          ? "meta_coexistence_vendor_ambiguous"
          : "meta_coexistence_vendor_not_found",
    };
  }

  const match = candidates[0];
  const configuredPhoneNumberId = String(
    match.vendor?.whatsappBusiness?.phoneNumberId || ""
  ).trim();
  if (!configuredPhoneNumberId || (phoneNumberId && configuredPhoneNumberId !== phoneNumberId)) {
    return { matched: false, reason: "meta_coexistence_phone_mismatch" };
  }

  return {
    matched: true,
    vendor: match.vendor,
    collection: match.collection,
    wabaId,
    phoneNumberId: configuredPhoneNumberId,
  };
}

async function recordCoexistenceEvent(event, dependencies = {}) {
  const EventModel = dependencies.EventModel || MetaWhatsappCoexistenceEvent;
  try {
    const result = await EventModel.updateOne(
      { deduplicationKey: event.deduplicationKey },
      { $setOnInsert: event },
      { upsert: true }
    );
    return { duplicate: result?.upsertedCount !== 1 };
  } catch (error) {
    if (error?.code === 11000) return { duplicate: true };
    throw error;
  }
}

async function processCoexistenceWebhookItem(item, dependencies = {}) {
  const now = dependencies.now || (() => new Date());
  const config = dependencies.config || getMetaWhatsAppConfig();
  const identity = extractCoexistenceIdentity(item);
  const match = await resolveVerifiedCoexistenceVendor(identity, dependencies);
  if (!match.matched) return { processed: false, reason: match.reason };

  const timestamp = now();
  const deduplicationKey = buildCoexistenceDeduplicationKey({
    item,
    wabaId: match.wabaId,
    phoneNumberId: match.phoneNumberId,
    secret: config.appSecret,
  });
  const result = await recordCoexistenceEvent(
    {
      vendorId: match.vendor._id,
      vendorCollection: match.collection,
      wabaId: match.wabaId,
      phoneNumberId: match.phoneNumberId,
      eventType: item.field,
      deduplicationKey,
      processingStatus: "synchronization_deferred",
      receivedAt: timestamp,
      processedAt: timestamp,
    },
    dependencies
  );

  return {
    processed: !result.duplicate,
    duplicate: result.duplicate,
    reason: result.duplicate ? "duplicate" : "recorded",
  };
}

async function findVendorByMetaIdentifiers({ wabaId, phoneNumberId }) {
  const query = {
    $or: [
      ...(wabaId ? [{ "whatsappBusiness.wabaId": String(wabaId) }] : []),
      ...(phoneNumberId ? [{ "whatsappBusiness.phoneNumberId": String(phoneNumberId) }] : []),
    ],
  };

  if (!query.$or.length) return null;

  const dummyVendor = await DummyVendor.findOne(query).select("_id businessName").lean();
  if (dummyVendor) return { collection: "DummyVendor", vendor: dummyVendor };

  const vendor = await Vendor.findOne(query).select("_id businessName").lean();
  if (vendor) return { collection: "Vendor", vendor };

  return null;
}

async function processMarketingTemplateStatusUpdate(item, dependencies = {}) {
  if (item?.field !== MARKETING_TEMPLATE_STATUS_FIELD) {
    return { processed: false, reason: "not_marketing_template_status" };
  }
  const findVendor = dependencies.findStandardVendor || findVendorByMetaIdentifiers;
  const TemplateModel = dependencies.WhatsappMarketingTemplateModel || WhatsappMarketingTemplate;
  const vendorMatch = await findVendor({
    wabaId: item.wabaId,
    phoneNumberId: item.phoneNumberId,
  });
  if (!vendorMatch) return { processed: false, reason: "vendor_not_found" };

  const value = item.value || {};
  const status = mapMetaMarketingStatus(value.event || value.status, "");
  if (!status) return { processed: false, reason: "unsupported_template_status" };
  const templateId = String(value.message_template_id || value.id || "").trim();
  const templateName = String(value.message_template_name || value.name || "").trim();
  const language = String(value.message_template_language || value.language || "").trim();
  if (!templateId && !templateName) {
    return { processed: false, reason: "template_identity_missing" };
  }
  const reason = String(value.reason || value.rejected_reason || "").trim().slice(0, 1000);
  const recordedAt = new Date();
  const result = await TemplateModel.updateOne(
    {
      vendorId: vendorMatch.vendor._id,
      $or: [
        ...(templateId ? [{ "metaTemplate.templateId": templateId }] : []),
        ...(templateName ? [{ "metaTemplate.templateName": templateName }] : []),
      ],
    },
    {
      $set: {
        status,
        "metaTemplate.status": status,
        "metaTemplate.lastSyncedAt": recordedAt,
        "metaTemplate.rejectionReason": reason,
        ...(["APPROVED", "REJECTED"].includes(status)
          ? { "metaTemplate.reviewedAt": recordedAt }
          : {}),
        ...(templateId ? { "metaTemplate.templateId": templateId } : {}),
        ...(templateName ? { "metaTemplate.templateName": templateName } : {}),
        ...(language ? { "metaTemplate.language": language } : {}),
      },
      $push: {
        approvalHistory: {
          status,
          metaTemplateId: templateId,
          metaTemplateName: templateName,
          reason,
          recordedAt,
        },
      },
    },
    { runValidators: true }
  );
  return {
    processed: result?.matchedCount === 1,
    reason: result?.matchedCount === 1 ? "status_updated" : "template_not_found",
    status,
  };
}

async function processMarketingTestDeliveryStatuses(item, vendorId, dependencies = {}) {
  const TestSendModel = dependencies.WhatsappMarketingTestSendModel || WhatsappMarketingTestSend;
  const statuses = Array.isArray(item?.value?.statuses) ? item.value.statuses : [];
  const results = [];

  for (const statusEvent of statuses) {
    const metaMessageId = sanitizeWebhookLogValue(statusEvent?.id, 256);
    const status = mapMarketingTestDeliveryStatus(statusEvent?.status);
    if (!metaMessageId || !status) continue;
    const error = Array.isArray(statusEvent?.errors) ? statusEvent.errors[0] : null;
    const recordedAt = new Date();
    const allowedCurrentStatuses = {
      SENT: ["ACCEPTED", "SENT"],
      DELIVERED: ["ACCEPTED", "SENT", "DELIVERED"],
      READ: ["ACCEPTED", "SENT", "DELIVERED", "READ"],
      FAILED: ["SUBMITTING", "ACCEPTED", "SENT", "FAILED"],
    }[status];
    const result = await TestSendModel.updateOne(
      { vendorId, metaMessageId, status: { $in: allowedCurrentStatuses } },
      {
        $set: {
          status,
          lastStatusAt: recordedAt,
          failureCode: status === "FAILED" ? sanitizeWebhookLogValue(error?.code, 80) : "",
          failureMessage: status === "FAILED"
            ? sanitizeWebhookLogValue(error?.title || error?.message, 240)
            : "",
        },
      },
      { runValidators: true }
    );
    results.push({
      metaMessageId,
      status,
      updated: result?.matchedCount === 1,
    });
  }

  return results;
}

async function processMarketingCampaignDeliveryStatuses(item, vendorId, dependencies = {}) {
  const RecipientModel = dependencies.WhatsappMarketingCampaignRecipientModel || WhatsappMarketingCampaignRecipient;
  const statuses = Array.isArray(item?.value?.statuses) ? item.value.statuses : [];
  const results = [];
  const affectedCampaigns = new Set();

  for (const statusEvent of statuses) {
    const metaMessageId = sanitizeWebhookLogValue(statusEvent?.id, 256);
    const status = mapMarketingTestDeliveryStatus(statusEvent?.status);
    if (!metaMessageId || !status) continue;
    const error = Array.isArray(statusEvent?.errors) ? statusEvent.errors[0] : null;
    const allowedCurrentStatuses = {
      SENT: ["UNKNOWN", "ACCEPTED", "SENT"],
      DELIVERED: ["UNKNOWN", "ACCEPTED", "SENT", "DELIVERED"],
      READ: ["UNKNOWN", "ACCEPTED", "SENT", "DELIVERED", "READ"],
      FAILED: ["UNKNOWN", "ACCEPTED", "SENT", "FAILED"],
    }[status];
    const recipient = await RecipientModel.findOneAndUpdate(
      { vendorId, metaMessageId, status: { $in: allowedCurrentStatuses } },
      {
        $set: {
          status,
          lastStatusAt: new Date(),
          failureCode: status === "FAILED" ? sanitizeWebhookLogValue(error?.code, 80) : "",
          failureMessage: status === "FAILED"
            ? sanitizeWebhookLogValue(error?.title || error?.message, 240)
            : "",
        },
      },
      { new: true, runValidators: true }
    ).select("campaignId");
    if (recipient?.campaignId) affectedCampaigns.add(String(recipient.campaignId));
    results.push({ metaMessageId, status, updated: Boolean(recipient) });
  }

  const refresh = dependencies.refreshCampaignDeliverySummary || refreshCampaignDeliverySummary;
  for (const campaignId of affectedCampaigns) await refresh(campaignId, dependencies);
  return results;
}

async function processYnotBillingDeliveryStatuses(item, dependencies = {}) {
  const DeliveryModel = dependencies.WhatsappBillingDeliveryModel || WhatsappBillingDelivery;
  const config = dependencies.config || getMetaWhatsAppConfig();
  const senderPhoneNumberId = String(config.ynotPhoneNumberId || "").trim();
  if (!senderPhoneNumberId || String(item?.phoneNumberId || "") !== senderPhoneNumberId) {
    return [];
  }
  const statuses = Array.isArray(item?.value?.statuses) ? item.value.statuses : [];
  const results = [];
  for (const statusEvent of statuses) {
    const metaMessageId = sanitizeWebhookLogValue(statusEvent?.id, 256);
    const status = mapMarketingTestDeliveryStatus(statusEvent?.status);
    if (!metaMessageId || !status) continue;
    const error = Array.isArray(statusEvent?.errors) ? statusEvent.errors[0] : null;
    const allowedCurrentStatuses = {
      SENT: ["UNKNOWN", "ACCEPTED", "SENT"],
      DELIVERED: ["UNKNOWN", "ACCEPTED", "SENT", "DELIVERED"],
      READ: ["UNKNOWN", "ACCEPTED", "SENT", "DELIVERED", "READ"],
      FAILED: ["UNKNOWN", "ACCEPTED", "SENT", "FAILED"],
    }[status];
    const result = await DeliveryModel.updateOne(
      {
        provider: "ynot_meta",
        senderPhoneNumberId,
        metaMessageId,
        status: { $in: allowedCurrentStatuses },
      },
      {
        $set: {
          status,
          lastStatusAt: new Date(),
          failureCode: status === "FAILED" ? sanitizeWebhookLogValue(error?.code, 80) : "",
          failureMessage: status === "FAILED"
            ? sanitizeWebhookLogValue(error?.title || error?.message, 240)
            : "",
        },
      },
      { runValidators: true }
    );
    results.push({
      metaMessageId,
      status,
      updated: result?.matchedCount === 1,
    });
  }
  return results;
}

async function processYnotEnquiryDeliveryStatuses(item, dependencies = {}) {
  const EnquiryModel = dependencies.EnquiryModel || Enquiry;
  const config = dependencies.config || getMetaWhatsAppConfig();
  const senderPhoneNumberId = String(config.ynotPhoneNumberId || "").trim();
  if (!senderPhoneNumberId || String(item?.phoneNumberId || "") !== senderPhoneNumberId) {
    return [];
  }
  const statuses = Array.isArray(item?.value?.statuses) ? item.value.statuses : [];
  const results = [];
  for (const statusEvent of statuses) {
    const metaMessageId = sanitizeWebhookLogValue(statusEvent?.id, 256);
    const status = mapMarketingTestDeliveryStatus(statusEvent?.status);
    if (!metaMessageId || !status) continue;
    const error = Array.isArray(statusEvent?.errors) ? statusEvent.errors[0] : null;
    const allowedCurrentStatuses = {
      SENT: ["UNKNOWN", "ACCEPTED"],
      DELIVERED: ["UNKNOWN", "ACCEPTED", "SENT"],
      READ: ["UNKNOWN", "ACCEPTED", "SENT", "DELIVERED"],
      FAILED: ["UNKNOWN", "ACCEPTED", "SENT"],
    }[status];
    const now = new Date();
    const set = {
      "meta.vendorWhatsappStatus": status === "FAILED" ? "failed" : "sent",
      "meta.vendorWhatsappDeliveryStatus": status,
      "meta.vendorWhatsappLastStatusAt": now,
      "meta.vendorWhatsappOutcomeUnknown": false,
      "meta.vendorWhatsappErrorCode": status === "FAILED"
        ? sanitizeWebhookLogValue(error?.code, 80)
        : "",
      "meta.vendorWhatsappError": status === "FAILED"
        ? sanitizeWebhookLogValue(error?.title || error?.message, 240)
        : "",
    };
    if (status === "SENT") set["meta.vendorWhatsappSentAt"] = now;
    if (status === "DELIVERED") set["meta.vendorWhatsappDeliveredAt"] = now;
    if (status === "READ") set["meta.vendorWhatsappReadAt"] = now;
    if (status === "FAILED") set["meta.vendorWhatsappFailedAt"] = now;
    const result = await EnquiryModel.updateOne(
      {
        "meta.vendorWhatsappProvider": "ynot_meta",
        "meta.vendorWhatsappSenderPhoneNumberId": senderPhoneNumberId,
        "meta.vendorWhatsappMessageId": metaMessageId,
        "meta.vendorWhatsappDeliveryStatus": { $in: allowedCurrentStatuses },
      },
      { $set: set }
    );
    results.push({
      metaMessageId,
      status,
      updated: result?.matchedCount === 1,
    });
  }
  return results;
}

async function processAppointmentConfirmationDeliveryStatuses(item, dependencies = {}) {
  const EnquiryModel = dependencies.AppointmentEnquiryModel || dependencies.EnquiryModel || Enquiry;
  const senderPhoneNumberId = String(item?.phoneNumberId || "").trim();
  if (!senderPhoneNumberId) return [];
  const statuses = Array.isArray(item?.value?.statuses) ? item.value.statuses : [];
  const results = [];
  for (const statusEvent of statuses) {
    const metaMessageId = sanitizeWebhookLogValue(statusEvent?.id, 256);
    const status = mapMarketingTestDeliveryStatus(statusEvent?.status);
    if (!metaMessageId || !status) continue;
    const error = Array.isArray(statusEvent?.errors) ? statusEvent.errors[0] : null;
    const allowedCurrentStatuses = {
      SENT: ["UNKNOWN", "ACCEPTED", "SENT"],
      DELIVERED: ["UNKNOWN", "ACCEPTED", "SENT", "DELIVERED"],
      READ: ["UNKNOWN", "ACCEPTED", "SENT", "DELIVERED", "READ"],
      FAILED: ["UNKNOWN", "ACCEPTED", "SENT", "FAILED"],
    }[status];
    const now = new Date();
    const set = {
      "meta.appointmentConfirmationWhatsappStatus": status === "FAILED" ? "failed" : "sent",
      "meta.appointmentConfirmationWhatsappDeliveryStatus": status,
      "meta.appointmentConfirmationWhatsappLastStatusAt": now,
      "meta.appointmentConfirmationWhatsappOutcomeUnknown": false,
      "meta.appointmentConfirmationWhatsappErrorCode": status === "FAILED"
        ? sanitizeWebhookLogValue(error?.code, 80)
        : "",
      "meta.appointmentConfirmationWhatsappError": status === "FAILED"
        ? sanitizeWebhookLogValue(error?.title || error?.message, 240)
        : "",
    };
    if (status === "SENT") set["meta.appointmentConfirmationWhatsappSentAt"] = now;
    if (status === "DELIVERED") set["meta.appointmentConfirmationWhatsappDeliveredAt"] = now;
    if (status === "READ") set["meta.appointmentConfirmationWhatsappReadAt"] = now;
    if (status === "FAILED") set["meta.appointmentConfirmationWhatsappFailedAt"] = now;
    const result = await EnquiryModel.updateOne(
      {
        "meta.appointmentConfirmationWhatsappSenderPhoneNumberId": senderPhoneNumberId,
        "meta.appointmentConfirmationWhatsappMessageId": metaMessageId,
        "meta.appointmentConfirmationWhatsappDeliveryStatus": { $in: allowedCurrentStatuses },
      },
      { $set: set }
    );
    results.push({ metaMessageId, status, updated: result?.matchedCount === 1 });
  }
  return results;
}

async function processMembershipConfirmationDeliveryStatuses(item, dependencies = {}) {
  const MembershipModel = dependencies.CustomerMembershipModel || CustomerMembership;
  const senderPhoneNumberId = String(item?.phoneNumberId || "").trim();
  if (!senderPhoneNumberId) return [];
  const statuses = Array.isArray(item?.value?.statuses) ? item.value.statuses : [];
  const results = [];

  for (const statusEvent of statuses) {
    const metaMessageId = sanitizeWebhookLogValue(statusEvent?.id, 256);
    const status = mapMarketingTestDeliveryStatus(statusEvent?.status);
    if (!metaMessageId || !status) continue;
    const error = Array.isArray(statusEvent?.errors) ? statusEvent.errors[0] : null;
    const allowedCurrentStatuses = {
      SENT: ["UNKNOWN", "ACCEPTED"],
      DELIVERED: ["UNKNOWN", "ACCEPTED", "SENT"],
      READ: ["UNKNOWN", "ACCEPTED", "SENT", "DELIVERED"],
      FAILED: ["UNKNOWN", "ACCEPTED", "SENT"],
    }[status];
    const now = new Date();
    const set = {
      "whatsappConfirmation.status": status,
      "whatsappConfirmation.lastStatusAt": now,
      "whatsappConfirmation.failureCode": status === "FAILED"
        ? sanitizeWebhookLogValue(error?.code, 80)
        : "",
      "whatsappConfirmation.failureReason": status === "FAILED"
        ? sanitizeWebhookLogValue(error?.title || error?.message, 240)
        : "",
    };
    if (status === "SENT") set["whatsappConfirmation.sentAt"] = now;
    if (status === "DELIVERED") set["whatsappConfirmation.deliveredAt"] = now;
    if (status === "READ") set["whatsappConfirmation.readAt"] = now;
    if (status === "FAILED") set["whatsappConfirmation.failedAt"] = now;

    const result = await MembershipModel.updateOne(
      {
        "whatsappConfirmation.senderPhoneNumberId": senderPhoneNumberId,
        "whatsappConfirmation.metaMessageId": metaMessageId,
        "whatsappConfirmation.status": { $in: allowedCurrentStatuses },
      },
      { $set: set }
    );
    results.push({ metaMessageId, status, updated: result?.matchedCount === 1 });
  }
  return results;
}

async function processMetaWhatsappWebhook(payload, options = {}) {
  const metadata = extractWebhookMetadata(payload);
  const logger = options.logger || console;
  const findStandardVendor = options.findStandardVendor || findVendorByMetaIdentifiers;
  const results = [];
  const marketing = [];
  const billing = [];
  const enquiries = [];
  const appointments = [];
  const memberships = [];

  for (const item of metadata) {
    if (item.field === MARKETING_TEMPLATE_STATUS_FIELD) {
      if (options.signatureVerified !== true) {
        marketing.push({ field: item.field, processed: false, reason: "signature_unverified" });
      } else {
        marketing.push({
          field: item.field,
          ...(await processMarketingTemplateStatusUpdate(item, options)),
        });
      }
      continue;
    }
    if (COEXISTENCE_EVENT_FIELDS.has(item.field)) {
      if (options.signatureVerified !== true) {
        results.push({ field: item.field, processed: false, reason: "signature_unverified" });
        continue;
      }
      results.push({
        field: item.field,
        ...(await processCoexistenceWebhookItem(item, options)),
      });
      continue;
    }

    let billingUpdates = [];
    let enquiryUpdates = [];
    let appointmentUpdates = [];
    let membershipUpdates = [];
    if (options.signatureVerified === true) {
      try {
        billingUpdates = await processYnotBillingDeliveryStatuses(item, options);
        billing.push(...billingUpdates);
      } catch (error) {
        logger.warn("YNOT Meta billing delivery status update failed", {
          code: sanitizeWebhookLogValue(error?.code || "billing_status_update_failed", 80),
        });
      }
      try {
        enquiryUpdates = await processYnotEnquiryDeliveryStatuses(item, options);
        enquiries.push(...enquiryUpdates);
      } catch (error) {
        logger.warn("YNOT Meta enquiry delivery status update failed", {
          code: sanitizeWebhookLogValue(error?.code || "enquiry_status_update_failed", 80),
        });
      }
      try {
        appointmentUpdates = await processAppointmentConfirmationDeliveryStatuses(item, options);
        appointments.push(...appointmentUpdates);
      } catch (error) {
        logger.warn("Appointment confirmation delivery status update failed", {
          code: sanitizeWebhookLogValue(error?.code || "appointment_status_update_failed", 80),
        });
      }
      try {
        membershipUpdates = await processMembershipConfirmationDeliveryStatuses(item, options);
        memberships.push(...membershipUpdates);
      } catch (error) {
        logger.warn("Membership confirmation delivery status update failed", {
          code: sanitizeWebhookLogValue(error?.code || "membership_status_update_failed", 80),
        });
      }
    }

    const vendorMatch = await findStandardVendor({
      wabaId: item.wabaId,
      phoneNumberId: item.phoneNumberId,
    });
    if (!vendorMatch) {
      if (
        !billingUpdates.some((entry) => entry.updated) &&
        !enquiryUpdates.some((entry) => entry.updated) &&
        !appointmentUpdates.some((entry) => entry.updated) &&
        !membershipUpdates.some((entry) => entry.updated)
      ) {
        logger.warn("Meta WhatsApp webhook has no vendor match", {
          wabaId: item.wabaId,
          phoneNumberId: item.phoneNumberId,
          field: item.field,
        });
      }
      continue;
    }

    for (const deliveryStatus of extractDeliveryStatusLogs(item)) {
      logger.info("Meta WhatsApp delivery status", deliveryStatus);
    }
    if (options.signatureVerified === true) {
      try {
        await processMarketingCampaignDeliveryStatuses(item, vendorMatch.vendor._id, options);
        await processMarketingTestDeliveryStatuses(item, vendorMatch.vendor._id, options);
      } catch (error) {
        logger.warn("WhatsApp Marketing delivery status update failed", {
          code: sanitizeWebhookLogValue(error?.code || "marketing_status_update_failed", 80),
        });
      }
    }

    if (process.env.NODE_ENV !== "production") {
      logger.info("Meta WhatsApp webhook received", {
        vendorId: String(vendorMatch.vendor._id),
        collection: vendorMatch.collection,
        field: item.field,
        statusCount: item.statusCount,
        messageCount: item.messageCount,
      });
    }
  }

  return {
    processed: metadata.length,
    coexistence: results,
    marketing,
    billing,
    enquiries,
    appointments,
    memberships,
  };
}

module.exports = {
  COEXISTENCE_EVENT_FIELDS,
  MARKETING_TEMPLATE_STATUS_FIELD,
  buildCoexistenceDeduplicationKey,
  extractCoexistenceIdentity,
  extractDeliveryStatusLogs,
  extractWebhookMetadata,
  findVendorByMetaIdentifiers,
  hasCoexistenceWebhookEvents,
  processCoexistenceWebhookItem,
  processMetaWhatsappWebhook,
  processMarketingTemplateStatusUpdate,
  processMarketingCampaignDeliveryStatuses,
  processMarketingTestDeliveryStatuses,
  processAppointmentConfirmationDeliveryStatuses,
  processMembershipConfirmationDeliveryStatuses,
  processYnotBillingDeliveryStatuses,
  processYnotEnquiryDeliveryStatuses,
  recordCoexistenceEvent,
  resolveVerifiedCoexistenceVendor,
  verifyWebhookSignature,
};
