const {
  WhatsappMarketingCampaignError,
} = require("../services/whatsappMarketingCampaignService");
const {
  confirmBulkMarketingConsent,
  previewBulkMarketingConsent,
  recordVendorMarketingPermission,
} = require("../services/whatsappMarketingConsentService");
const {
  resolveBillingOperatorSnapshot,
} = require("../services/billingOperatorAttributionService");

function serializeConsent(consent) {
  const source = typeof consent?.toObject === "function" ? consent.toObject() : consent;
  return {
    customerId: String(source.customerId),
    status: source.status,
    source: source.source,
    capturedAt: source.capturedAt || null,
  };
}

async function recordMarketingPermission(req, res) {
  try {
    const actor = await resolveBillingOperatorSnapshot({
      vendorWriteAuth: req.vendorWriteAuth,
      vendorSessionAuth: req.vendorSessionAuth,
    });
    const consent = await recordVendorMarketingPermission({
      vendorId: String(req.vendorWriteAuth?.vendorId || req.params.vendorId || "").trim(),
      customerId: req.params.customerId,
      permissionConfirmed: req.body?.permissionConfirmed === true,
      actor,
    });
    return res.json({
      success: true,
      message: "WhatsApp marketing permission recorded",
      data: { consent: serializeConsent(consent) },
    });
  } catch (error) {
    if (error instanceof WhatsappMarketingCampaignError || error?.statusCode) {
      return res.status(error.statusCode || 400).json({
        success: false,
        message: error.message,
        code: error.code || "whatsapp_marketing_consent_error",
      });
    }
    console.error("Unable to record WhatsApp marketing permission", {
      code: error?.code || "whatsapp_marketing_consent_failed",
    });
    return res.status(500).json({
      success: false,
      message: "Unable to record WhatsApp marketing permission",
    });
  }
}

function serializeBulkOperation(operation) {
  const source = typeof operation?.toObject === "function" ? operation.toObject() : operation;
  return {
    id: String(source?._id || ""),
    status: source?.status || "FAILED",
    counts: source?.counts || {},
    completedAt: source?.completedAt || null,
  };
}

async function previewBulkMarketingPermissions(req, res) {
  try {
    const data = await previewBulkMarketingConsent({
      vendorId: String(req.vendorWriteAuth?.vendorId || req.params.vendorId || "").trim(),
      selection: req.body?.selection,
    });
    return res.json({ success: true, data: { counts: data.counts } });
  } catch (error) {
    return sendConsentError(res, error, "Unable to review marketing consent");
  }
}

async function confirmBulkMarketingPermissions(req, res) {
  try {
    const actor = await resolveBillingOperatorSnapshot({
      vendorWriteAuth: req.vendorWriteAuth,
      vendorSessionAuth: req.vendorSessionAuth,
    });
    const result = await confirmBulkMarketingConsent({
      vendorId: String(req.vendorWriteAuth?.vendorId || req.params.vendorId || "").trim(),
      selection: req.body?.selection,
      permissionConfirmed: req.body?.permissionConfirmed === true,
      operationKey: req.body?.operationKey,
      actor,
    });
    return res.json({
      success: true,
      message: result.idempotentReplay ? "Bulk consent confirmation already completed" : "Bulk consent confirmation completed",
      data: {
        operation: serializeBulkOperation(result.operation),
        idempotentReplay: result.idempotentReplay,
      },
    });
  } catch (error) {
    return sendConsentError(res, error, "Unable to confirm marketing consent");
  }
}

function sendConsentError(res, error, fallback) {
  if (error instanceof WhatsappMarketingCampaignError || error?.statusCode) {
    return res.status(error.statusCode || 400).json({
      success: false,
      message: error.message,
      code: error.code || "whatsapp_marketing_consent_error",
    });
  }
  console.error(fallback, { code: error?.code || "whatsapp_marketing_consent_failed" });
  return res.status(500).json({ success: false, message: fallback });
}

module.exports = {
  confirmBulkMarketingPermissions,
  previewBulkMarketingPermissions,
  recordMarketingPermission,
  serializeConsent,
};
