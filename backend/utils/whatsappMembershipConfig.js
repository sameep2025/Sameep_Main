const AppConfig = require("../models/AppConfig");

const MEMBERSHIP_TEMPLATE_PROFILE = "membership_confirmation_v1";
const MEMBERSHIP_TEMPLATE_VARIABLES = [
  "customerName",
  "businessName",
  "membershipPlanName",
  "membershipAmountPaid",
  "membershipPaymentMode",
  "membershipValidFrom",
  "membershipValidUntil",
  "membershipBenefits",
  "businessContactNumber",
];

const DEFAULT_MEMBERSHIP_TEMPLATE_CONFIG = Object.freeze({
  templateProfile: MEMBERSHIP_TEMPLATE_PROFILE,
  templateName: "membership_confirmation",
  language: "en",
  bodyVariables: MEMBERSHIP_TEMPLATE_VARIABLES,
});

function normalizeWhatsAppMembershipConfig(value, { configured = false } = {}) {
  const config = value && typeof value === "object" ? value : {};
  const bodyVariables = Array.isArray(config.bodyVariables)
    ? config.bodyVariables.map((item) => String(item || "").trim()).filter(Boolean)
    : DEFAULT_MEMBERSHIP_TEMPLATE_CONFIG.bodyVariables.slice();

  return {
    configured: configured === true,
    templateProfile: MEMBERSHIP_TEMPLATE_PROFILE,
    templateName: typeof config.templateName === "string"
      ? config.templateName.trim()
      : DEFAULT_MEMBERSHIP_TEMPLATE_CONFIG.templateName,
    language: typeof config.language === "string"
      ? config.language.trim()
      : DEFAULT_MEMBERSHIP_TEMPLATE_CONFIG.language,
    bodyVariables,
  };
}

function validateWhatsAppMembershipConfig(value) {
  if (!value || typeof value !== "object" || !Array.isArray(value.bodyVariables)) {
    return { ok: false, message: "Nine ordered membership body variables are required" };
  }
  const config = normalizeWhatsAppMembershipConfig(value, { configured: true });
  if (config.templateName !== DEFAULT_MEMBERSHIP_TEMPLATE_CONFIG.templateName) {
    return { ok: false, message: "Membership template name must be membership_confirmation" };
  }
  if (config.language !== DEFAULT_MEMBERSHIP_TEMPLATE_CONFIG.language) {
    return { ok: false, message: "Membership template language must be en" };
  }
  if (
    config.bodyVariables.length !== MEMBERSHIP_TEMPLATE_VARIABLES.length ||
    config.bodyVariables.some((item, index) => item !== MEMBERSHIP_TEMPLATE_VARIABLES[index])
  ) {
    return {
      ok: false,
      message: "Membership template requires the nine supported body variables in the approved order",
    };
  }
  return { ok: true, config };
}

async function getStoredWhatsAppMembershipConfig() {
  const doc = await AppConfig.findOne({ key: "whatsAppMembershipConfig" }).lean();
  return normalizeWhatsAppMembershipConfig(doc?.value, { configured: Boolean(doc) });
}

module.exports = {
  DEFAULT_MEMBERSHIP_TEMPLATE_CONFIG,
  MEMBERSHIP_TEMPLATE_PROFILE,
  MEMBERSHIP_TEMPLATE_VARIABLES,
  getStoredWhatsAppMembershipConfig,
  normalizeWhatsAppMembershipConfig,
  validateWhatsAppMembershipConfig,
};
