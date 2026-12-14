const mongoose = require("mongoose");
const DummyVendor = require("../models/DummyVendor");
const Vendor = require("../models/Vendor");
const WhatsappMarketingConsent = require("../models/WhatsappMarketingConsent");
const WhatsappMarketingTemplate = require("../models/WhatsappMarketingTemplate");
const { normalizeWhatsappRecipientPhone } = require("../utils/whatsappRecipientPhone");
const {
  resolveCustomerAnalyticsSegment,
} = require("../controllers/customerAnalyticsController");
const {
  materializeDirectoryCustomer,
  resolveVendorCustomerDirectorySelection,
} = require("./vendorCustomerDirectoryService");

const MAX_CAMPAIGN_RECIPIENTS = 500;
const SEGMENTS = new Set(["top_spenders", "repeat", "inactive", "threshold", "directory"]);

class WhatsappMarketingCampaignError extends Error {
  constructor(message, code, statusCode = 400) {
    super(message);
    this.name = "WhatsappMarketingCampaignError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

function normalizeObjectIdList(values, fieldName) {
  if (!Array.isArray(values)) return [];
  if (values.length > MAX_CAMPAIGN_RECIPIENTS) {
    throw new WhatsappMarketingCampaignError(
      `${fieldName} list exceeds the ${MAX_CAMPAIGN_RECIPIENTS}-recipient limit`,
      "campaign_recipient_limit_exceeded",
      409
    );
  }
  const result = [];
  const seen = new Set();
  for (const value of values) {
    const id = String(value || "").trim();
    if (!mongoose.Types.ObjectId.isValid(id)) {
      throw new WhatsappMarketingCampaignError(
        `Invalid ${fieldName}`,
        "invalid_campaign_customer_selection"
      );
    }
    if (!seen.has(id)) {
      seen.add(id);
      result.push(id);
    }
  }
  return result;
}

function normalizeRecipientKeyList(values, fieldName) {
  if (!Array.isArray(values)) return [];
  if (values.length > MAX_CAMPAIGN_RECIPIENTS) {
    throw new WhatsappMarketingCampaignError(
      `${fieldName} list exceeds the ${MAX_CAMPAIGN_RECIPIENTS}-recipient limit`,
      "campaign_recipient_limit_exceeded",
      409
    );
  }
  const result = [];
  const seen = new Set();
  for (const value of values) {
    const key = String(value || "").trim().toLowerCase();
    if (!/^customer:[a-f\d]{24}$/.test(key) && !/^phone:[6-9]\d{9}$/.test(key)) {
      throw new WhatsappMarketingCampaignError("Invalid directory customer selection", "invalid_campaign_customer_selection");
    }
    if (!seen.has(key)) {
      seen.add(key);
      result.push(key);
    }
  }
  return result;
}

function normalizeSelectionInput(body = {}) {
  const selection = body.selection || body;
  const mode = String(selection.mode || "EXPLICIT").trim().toUpperCase();
  const segment = String(selection.segment || body.segment || "top_spenders").trim();
  if (!["EXPLICIT", "ALL_MATCHING"].includes(mode)) {
    throw new WhatsappMarketingCampaignError("Invalid campaign selection mode", "invalid_selection_mode");
  }
  if (!SEGMENTS.has(segment)) {
    throw new WhatsappMarketingCampaignError("Invalid customer segment", "invalid_campaign_segment");
  }
  const selectedCustomerIds = normalizeObjectIdList(
    selection.selectedCustomerIds,
    "selected customer"
  );
  const excludedCustomerIds = normalizeObjectIdList(
    selection.excludedCustomerIds,
    "excluded customer"
  );
  const selectedRecipientKeys = normalizeRecipientKeyList(
    selection.selectedRecipientKeys,
    "selected directory customer"
  );
  const excludedRecipientKeys = normalizeRecipientKeyList(
    selection.excludedRecipientKeys,
    "excluded directory customer"
  );
  const normalized = {
    mode,
    segment,
    filters: {
      inactiveDays: Number(selection.filters?.inactiveDays || body.filters?.inactiveDays || 30),
      spendingThreshold: Number(
        selection.filters?.spendingThreshold || body.filters?.spendingThreshold || 500
      ),
    },
    selectedCustomerIds,
    excludedCustomerIds,
  };
  if (segment === "directory") {
    normalized.filters.search = String(selection.filters?.search || body.filters?.search || "").trim().slice(0, 100);
    normalized.filters.directoryView = String(selection.filters?.directoryView || body.filters?.directoryView || "").trim().toLowerCase();
    normalized.filters.occasionType = String(selection.filters?.occasionType || body.filters?.occasionType || "ALL").trim().toUpperCase();
    normalized.filters.upcomingDays = selection.filters?.upcomingDays ?? body.filters?.upcomingDays ?? 7;
    normalized.selectedRecipientKeys = selectedRecipientKeys;
    normalized.excludedRecipientKeys = excludedRecipientKeys;
  }
  return normalized;
}

async function loadVendorDisplay(vendorId, dependencies = {}) {
  const DummyVendorModel = dependencies.DummyVendorModel || DummyVendor;
  const VendorModel = dependencies.VendorModel || Vendor;
  let vendor = await DummyVendorModel.findById(vendorId).select("businessName").lean();
  if (!vendor) vendor = await VendorModel.findById(vendorId).select("businessName").lean();
  if (!vendor) {
    throw new WhatsappMarketingCampaignError("Vendor not found", "vendor_not_found", 404);
  }
  return { businessName: String(vendor.businessName || "").trim() };
}

async function resolveCampaignRecipients({
  vendorId,
  selection,
  template = null,
  offerDetails = "",
  materializeIdentities = false,
  dependencies = {},
}) {
  const normalized = normalizeSelectionInput({ selection });
  const explicitCount = normalized.segment === "directory"
    ? normalized.selectedRecipientKeys.length
    : normalized.selectedCustomerIds.length;
  if (normalized.mode === "EXPLICIT" && !explicitCount) {
    return { selection: normalized, recipients: [], counts: { selected: 0, eligible: 0, ineligible: 0, excluded: 0 } };
  }
  const queryLimit = MAX_CAMPAIGN_RECIPIENTS + 1;
  let rows;
  if (normalized.segment === "directory") {
    const resolveDirectory = dependencies.resolveVendorCustomerDirectorySelection || resolveVendorCustomerDirectorySelection;
    const resolved = await resolveDirectory({
      vendorId,
      mode: normalized.mode,
      search: normalized.filters.search,
      selectedKeys: normalized.selectedRecipientKeys,
      excludedKeys: normalized.excludedRecipientKeys,
      filters: normalized.filters,
      limit: queryLimit,
    });
    rows = resolved.rows;
    if (materializeIdentities) {
      const materialize = dependencies.materializeDirectoryCustomer || materializeDirectoryCustomer;
      const identified = [];
      for (let start = 0; start < rows.length; start += 20) {
        identified.push(...await Promise.all(rows.slice(start, start + 20).map((row) => materialize({ vendorId, row }))));
      }
      rows = identified;
    }
  } else {
    const resolveSegment = dependencies.resolveCustomerAnalyticsSegment || resolveCustomerAnalyticsSegment;
    rows = await resolveSegment({
      vendorId,
      segment: normalized.segment,
      days: normalized.filters.inactiveDays,
      threshold: normalized.filters.spendingThreshold,
      customerIds: normalized.mode === "EXPLICIT" ? normalized.selectedCustomerIds : [],
      limit: queryLimit,
    });
  }
  if (rows.length > MAX_CAMPAIGN_RECIPIENTS) {
    throw new WhatsappMarketingCampaignError(
      `This segment exceeds the ${MAX_CAMPAIGN_RECIPIENTS}-recipient draft limit`,
      "campaign_recipient_limit_exceeded",
      409
    );
  }

  const excluded = new Set(normalized.excludedCustomerIds);
  const excludedKeys = new Set(normalized.excludedRecipientKeys);
  const selectedRows = rows.filter((row) => (
    !excluded.has(String(row.customerId)) &&
    !excludedKeys.has(String(row.associationKey || "").toLowerCase())
  ));
  const ConsentModel = dependencies.WhatsappMarketingConsentModel || WhatsappMarketingConsent;
  const consents = selectedRows.length
    ? await ConsentModel.find({
        vendorId,
        customerId: { $in: selectedRows.map((row) => row.customerId).filter(Boolean) },
      }).lean()
    : [];
  const consentMap = new Map(consents.map((entry) => [String(entry.customerId), entry]));
  const vendor = await loadVendorDisplay(vendorId, dependencies);
  const variableOrder = Array.isArray(template?.submittedSnapshot?.variableOrder)
    ? template.submittedSnapshot.variableOrder
    : [];
  const requiresCustomerName = variableOrder.includes("customer_name");
  const seenPhones = new Set();
  const recipients = selectedRows.map((row) => {
    const phone = normalizeWhatsappRecipientPhone(row.phone);
    const consent = consentMap.get(String(row.customerId));
    const consentStatus = String(consent?.status || "UNKNOWN");
    const exclusionReasons = [];
    if (!phone.valid) exclusionReasons.push("INVALID_PHONE");
    if (phone.valid && seenPhones.has(phone.value)) exclusionReasons.push("DUPLICATE_PHONE");
    if (phone.valid) seenPhones.add(phone.value);
    if (consentStatus === "OPTED_OUT") exclusionReasons.push("MARKETING_OPT_OUT");
    else if (consentStatus !== "OPTED_IN") exclusionReasons.push("MARKETING_CONSENT_REQUIRED");
    const storedCustomerName = String(row.name || "").trim();
    const resolvedCustomerName = storedCustomerName || (requiresCustomerName ? "Customer" : "");
    const personalization = {
      customer_name: resolvedCustomerName,
      salon_name: vendor.businessName,
      offer_details: String(offerDetails || "").trim(),
    };
    for (const variable of new Set(variableOrder)) {
      if (!personalization[variable]) exclusionReasons.push(`MISSING_${variable.toUpperCase()}`);
    }
    return {
      customerId: row.customerId || "",
      recipientKey: row.associationKey || `customer:${row.customerId}`,
      normalizedPhone: phone.valid ? phone.value : "",
      displayName: resolvedCustomerName,
      consentStatus,
      consentSource: String(consent?.source || "UNKNOWN"),
      eligible: exclusionReasons.length === 0,
      exclusionReasons: [...new Set(exclusionReasons)],
      personalization,
    };
  });
  const eligible = recipients.filter((recipient) => recipient.eligible).length;
  return {
    selection: normalized,
    recipients,
    counts: {
      selected: recipients.length,
      eligible,
      ineligible: recipients.length - eligible,
      excluded: normalized.segment === "directory"
        ? normalized.excludedRecipientKeys.length
        : normalized.excludedCustomerIds.length,
    },
  };
}

async function getApprovedMarketingTemplate(vendorId, templateId, dependencies = {}) {
  if (!mongoose.Types.ObjectId.isValid(String(templateId || ""))) {
    throw new WhatsappMarketingCampaignError("Select an approved template", "invalid_campaign_template");
  }
  const TemplateModel = dependencies.WhatsappMarketingTemplateModel || WhatsappMarketingTemplate;
  const template = await TemplateModel.findOne({
    _id: templateId,
    vendorId,
    status: "APPROVED",
    "metaTemplate.status": "APPROVED",
  }).lean();
  if (!template?.submittedSnapshot || !template?.metaTemplate?.templateId) {
    throw new WhatsappMarketingCampaignError(
      "The selected template is not approved for campaign use",
      "campaign_template_not_approved",
      409
    );
  }
  return template;
}

function buildCampaignTemplateSnapshot(template) {
  const snapshot = template.submittedSnapshot;
  return {
    metaTemplateId: template.metaTemplate.templateId,
    metaTemplateName: template.metaTemplate.templateName,
    language: template.metaTemplate.language || snapshot.language || "en",
    draftVersion: Number(snapshot.draftVersion || template.draftVersion || 1),
    messageBody: snapshot.messageBody,
    metaBody: snapshot.metaBody,
    variableOrder: snapshot.variableOrder || [],
    headerType: snapshot.headerType || "NONE",
    primaryMedia: snapshot.primaryMedia || null,
  };
}

function renderRecipientPreview(templateSnapshot, personalization) {
  let body = String(templateSnapshot?.messageBody || "");
  for (const [key, value] of Object.entries(personalization || {})) {
    body = body.split(`{{${key}}}`).join(String(value || ""));
  }
  return body;
}

module.exports = {
  MAX_CAMPAIGN_RECIPIENTS,
  WhatsappMarketingCampaignError,
  buildCampaignTemplateSnapshot,
  getApprovedMarketingTemplate,
  loadVendorDisplay,
  normalizeSelectionInput,
  renderRecipientPreview,
  resolveCampaignRecipients,
};

