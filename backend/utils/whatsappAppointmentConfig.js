const AppConfig = require("../models/AppConfig");

const APPOINTMENT_TEMPLATE_PROFILE = "appointment_confirmation_v1";
const APPOINTMENT_TEMPLATE_VARIABLES = [
  "customerName",
  "businessName",
  "appointmentServices",
  "appointmentDate",
  "appointmentTime",
  "businessContactNumber",
];

const DEFAULT_APPOINTMENT_TEMPLATE_CONFIG = Object.freeze({
  templateProfile: APPOINTMENT_TEMPLATE_PROFILE,
  templateName: "appointment_confirmation",
  language: "en",
  bodyVariables: APPOINTMENT_TEMPLATE_VARIABLES,
});

function normalizeWhatsAppAppointmentConfig(value, { configured = false } = {}) {
  const config = value && typeof value === "object" ? value : {};
  const bodyVariables = Array.isArray(config.bodyVariables)
    ? config.bodyVariables.map((item) => String(item || "").trim()).filter(Boolean)
    : DEFAULT_APPOINTMENT_TEMPLATE_CONFIG.bodyVariables.slice();

  return {
    configured: configured === true,
    templateProfile: APPOINTMENT_TEMPLATE_PROFILE,
    templateName: typeof config.templateName === "string"
      ? config.templateName.trim()
      : DEFAULT_APPOINTMENT_TEMPLATE_CONFIG.templateName,
    language: typeof config.language === "string"
      ? config.language.trim()
      : DEFAULT_APPOINTMENT_TEMPLATE_CONFIG.language,
    bodyVariables,
  };
}

function validateWhatsAppAppointmentConfig(value) {
  if (!value || typeof value !== "object" || !Array.isArray(value.bodyVariables)) {
    return { ok: false, message: "Six ordered appointment body variables are required" };
  }
  const config = normalizeWhatsAppAppointmentConfig(value, { configured: true });
  if (!/^[a-z0-9_]+$/.test(config.templateName)) {
    return { ok: false, message: "templateName must use lowercase letters, numbers and underscores" };
  }
  if (!/^[A-Za-z]{2,3}(?:_[A-Za-z]{2})?$/.test(config.language)) {
    return { ok: false, message: "language must be a valid Meta language code" };
  }
  if (
    config.bodyVariables.length !== APPOINTMENT_TEMPLATE_VARIABLES.length ||
    new Set(config.bodyVariables).size !== APPOINTMENT_TEMPLATE_VARIABLES.length ||
    config.bodyVariables.some((item) => !APPOINTMENT_TEMPLATE_VARIABLES.includes(item))
  ) {
    return {
      ok: false,
      message: "Appointment template requires each of the six supported body variables exactly once",
    };
  }
  return { ok: true, config };
}

async function getStoredWhatsAppAppointmentConfig() {
  const doc = await AppConfig.findOne({ key: "whatsAppAppointmentConfig" }).lean();
  return normalizeWhatsAppAppointmentConfig(doc?.value, { configured: Boolean(doc) });
}

module.exports = {
  APPOINTMENT_TEMPLATE_PROFILE,
  APPOINTMENT_TEMPLATE_VARIABLES,
  DEFAULT_APPOINTMENT_TEMPLATE_CONFIG,
  getStoredWhatsAppAppointmentConfig,
  normalizeWhatsAppAppointmentConfig,
  validateWhatsAppAppointmentConfig,
};
