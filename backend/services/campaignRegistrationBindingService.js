const crypto = require("crypto");
const { normalizeIndianMobile } = require("./adminCustomerBusinessLinkService");
const { validateOptionalCustomerMonthDay } = require("../utils/customerOccasionDate");
const { validateOptionalCustomerName } = require("../utils/customerName");

const REGISTRATION_FIELDS = new Set([
  "customerName",
  "mobile",
  "birthdayMonthDay",
  "anniversaryMonthDay",
  "consent",
  "whatsappConfirmationConsent",
]);
const CONSENT_FIELDS = new Set(["accepted", "version", "consentedAt", "evidence"]);
const CONSENT_EVIDENCE_FIELDS = new Set(["consentTextHash", "ipHash", "userAgent"]);

class CampaignRegistrationBindingError extends Error {
  constructor(message, code = "campaign_registration_invalid", statusCode = 400, details = undefined) {
    super(message);
    this.name = "CampaignRegistrationBindingError";
    this.code = code;
    this.statusCode = statusCode;
    this.details = details;
  }
}

function rejectUnexpectedFields(value, allowed, label) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new CampaignRegistrationBindingError(`${label} must be an object`);
  }
  const unexpected = Object.keys(value).filter((field) => !allowed.has(field));
  if (unexpected.length) {
    throw new CampaignRegistrationBindingError(
      `${label} contains unsupported fields`,
      "campaign_registration_fields_forbidden",
      400,
      { fields: unexpected }
    );
  }
}

function boundedText(value, label, maximum, { required = true } = {}) {
  const text = String(value || "").normalize("NFKC").trim();
  if (required && !text) throw new CampaignRegistrationBindingError(`${label} is required`);
  if (text.length > maximum) throw new CampaignRegistrationBindingError(`${label} is too long`);
  return text;
}

function normalizedDate(value, label) {
  const date = value instanceof Date ? new Date(value.getTime()) : new Date(value);
  if (Number.isNaN(date.getTime())) throw new CampaignRegistrationBindingError(`${label} is invalid`);
  return date;
}

function normalizeCampaignRegistrationData(input) {
  rejectUnexpectedFields(input, REGISTRATION_FIELDS, "Campaign registration");
  rejectUnexpectedFields(input.consent, CONSENT_FIELDS, "Campaign consent");
  rejectUnexpectedFields(input.consent.evidence, CONSENT_EVIDENCE_FIELDS, "Campaign consent evidence");

  const name = validateOptionalCustomerName(input.customerName, { allowEmpty: false });
  const birthday = validateOptionalCustomerMonthDay(input.birthdayMonthDay, "Birthday");
  const anniversary = validateOptionalCustomerMonthDay(input.anniversaryMonthDay, "Anniversary");
  const mobile = normalizeIndianMobile(input.mobile);
  if (!name.ok || !birthday.ok || !anniversary.ok) {
    throw new CampaignRegistrationBindingError(name.message || birthday.message || anniversary.message);
  }
  if (!mobile) throw new CampaignRegistrationBindingError("Mobile number is invalid");
  if (input.consent.accepted !== true) {
    throw new CampaignRegistrationBindingError("Campaign registration consent is required");
  }
  if (input.whatsappConfirmationConsent !== undefined &&
      typeof input.whatsappConfirmationConsent !== "boolean") {
    throw new CampaignRegistrationBindingError("WhatsApp confirmation consent must be boolean");
  }

  const normalized = {
    customerName: name.value,
    normalizedMobile: `91${mobile}`,
    birthdayMonthDay: birthday.value || "",
    anniversaryMonthDay: anniversary.value || "",
    consent: {
      accepted: true,
      version: boundedText(input.consent.version, "Consent version", 40),
      consentedAt: normalizedDate(input.consent.consentedAt, "Consent timestamp").toISOString(),
      evidence: {
        consentTextHash: boundedText(input.consent.evidence.consentTextHash, "Consent text hash", 128),
        ipHash: boundedText(input.consent.evidence.ipHash, "Consent IP evidence", 128, { required: false }),
        userAgent: boundedText(input.consent.evidence.userAgent, "Consent user agent", 500, { required: false }),
      },
    },
    whatsappConfirmationConsent: input.whatsappConfirmationConsent === true,
  };
  return normalized;
}

function canonicalRegistrationData(normalized) {
  return JSON.stringify({
    customerName: normalized.customerName,
    normalizedMobile: normalized.normalizedMobile,
    birthdayMonthDay: normalized.birthdayMonthDay,
    anniversaryMonthDay: normalized.anniversaryMonthDay,
    consent: {
      accepted: normalized.consent.accepted,
      version: normalized.consent.version,
      consentedAt: normalized.consent.consentedAt,
      evidence: {
        consentTextHash: normalized.consent.evidence.consentTextHash,
        ipHash: normalized.consent.evidence.ipHash,
        userAgent: normalized.consent.evidence.userAgent,
      },
    },
    whatsappConfirmationConsent: normalized.whatsappConfirmationConsent,
  });
}

function campaignRegistrationDataDigest(normalized) {
  return crypto.createHash("sha256").update(canonicalRegistrationData(normalized)).digest("hex");
}

module.exports = {
  CampaignRegistrationBindingError,
  campaignRegistrationDataDigest,
  canonicalRegistrationData,
  normalizeCampaignRegistrationData,
  rejectUnexpectedFields,
};
