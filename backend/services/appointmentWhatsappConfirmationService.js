const Enquiry = require("../models/Enquiry");
const DummyVendor = require("../models/DummyVendor");
const Vendor = require("../models/Vendor");
const { getMetaWhatsAppConfig } = require("../config/metaWhatsAppConfig");
const { getStoredWhatsAppAppointmentConfig } = require("../utils/whatsappAppointmentConfig");
const { getWhatsAppEnquiryConfig } = require("../utils/whatsappEnquiryConfig");
const { normalizeWhatsappRecipientPhone } = require("../utils/whatsappRecipientPhone");
const { decryptMetaAccessToken } = require("./metaTokenStorage");
const {
  getCoexistencePhoneReadiness,
  getPhoneNumberReadinessWithSystemUserToken,
  sendMetaTemplateMessage,
} = require("./metaWhatsAppService");
const { applyMetaPhoneReadinessSnapshot } = require("./metaWhatsAppReadiness");
const {
  isVendorMetaBillRoutingEnabled,
  isYnotMetaDefaultBillingEnabled,
  isUncertainSendError,
} = require("./whatsappBillingRouter");
const {
  deductWhatsAppForAppointmentConfirmation,
  hasAvailableWhatsAppBalance,
} = require("./vendorWalletService");

const TEMPLATE_KEY = "APPOINTMENT_CONFIRMATION";
const ACCEPTED_STATUSES = new Set(["ACCEPTED", "SENT", "DELIVERED", "READ"]);

function clean(value, maxLength = 240) {
  return String(value ?? "").replace(/[\r\n\t\0]+/g, " ").replace(/\s+/g, " ").trim().slice(0, maxLength);
}

function buildAppointmentConfirmationOperationId(enquiryId) {
  return `appointment:${String(enquiryId || "")}:confirmation:v1`;
}

function formatAppointmentDateTime(startAt) {
  const date = new Date(startAt);
  if (Number.isNaN(date.getTime())) return { date: "", time: "" };
  return {
    date: new Intl.DateTimeFormat("en-IN", {
      timeZone: "Asia/Kolkata",
      day: "2-digit",
      month: "short",
      year: "numeric",
    }).format(date),
    time: new Intl.DateTimeFormat("en-IN", {
      timeZone: "Asia/Kolkata",
      hour: "numeric",
      minute: "2-digit",
      hour12: true,
    }).format(date),
  };
}

function getAppointmentTemplateInstance(config = {}) {
  const instances = Array.isArray(config.templateInstances) ? config.templateInstances : [];
  return instances.find((item) => item?.masterTemplateKey === TEMPLATE_KEY) || null;
}

function resolveAppointmentSender({ vendor, env = process.env } = {}) {
  const whatsapp = vendor?.whatsappBusiness || {};
  const vendorMetaSelected =
    isVendorMetaBillRoutingEnabled(env) &&
    whatsapp.provider === "meta" &&
    whatsapp.enabled === true;

  if (vendorMetaSelected) {
    const template = getAppointmentTemplateInstance(whatsapp);
    const connected = ["connected", "template_pending", "ready"].includes(whatsapp.connectionStatus);
    const registrationReady = whatsapp.connectionMode === "coexistence"
      ? whatsapp.coexistenceReadiness?.ready === true
      : whatsapp.phoneRegistrationStatus === "active";
    const messagingStatus = String(whatsapp.messagingReadiness?.status || "").trim();
    const messagingReady = ["available", "limited"].includes(messagingStatus);
    const displayNameReady = whatsapp.displayNameReadiness?.canSend !== false;
    const testReady = whatsapp.testMessage?.status === "successful";
    const templateReady = template?.status === "approved" && Boolean(template.metaTemplateName);
    if (
      connected && registrationReady && messagingReady && displayNameReady &&
      testReady && templateReady && whatsapp.phoneNumberId && whatsapp.metaAuth?.accessTokenEncrypted
    ) {
      return { provider: "vendor_meta", template };
    }
    return { provider: "", reason: "vendor_meta_appointment_template_not_ready" };
  }

  if (isYnotMetaDefaultBillingEnabled(env)) return { provider: "ynot_meta" };
  return { provider: "", reason: "meta_sender_unavailable" };
}

async function refreshVendorMetaReadiness(vendor, dependencies = {}) {
  const whatsapp = vendor?.whatsappBusiness || {};
  if (
    !isVendorMetaBillRoutingEnabled(dependencies.env || process.env) ||
    whatsapp.provider !== "meta" ||
    whatsapp.enabled !== true ||
    !whatsapp.phoneNumberId
  ) {
    return vendor;
  }
  const readCoexistence = dependencies.getCoexistencePhoneReadiness || getCoexistencePhoneReadiness;
  const readStandard = dependencies.getPhoneNumberReadinessWithSystemUserToken || getPhoneNumberReadinessWithSystemUserToken;
  try {
    const phoneStatus = whatsapp.connectionMode === "coexistence"
      ? await readCoexistence({
          phoneNumberId: whatsapp.phoneNumberId,
          accessToken: decryptMetaAccessToken(whatsapp.metaAuth?.accessTokenEncrypted || ""),
        })
      : await readStandard({ phoneNumberId: whatsapp.phoneNumberId });
    const snapshot = applyMetaPhoneReadinessSnapshot({ config: whatsapp, phoneStatus });
    return { ...vendor, whatsappBusiness: snapshot.config };
  } catch (error) {
    const snapshot = applyMetaPhoneReadinessSnapshot({ config: whatsapp, phoneStatus: null });
    return { ...vendor, whatsappBusiness: snapshot.config };
  }
}

function buildTemplateData({ appointment, vendor }) {
  const formatted = formatAppointmentDateTime(appointment?.appointment?.startAt);
  const services = Array.isArray(appointment?.appointment?.services)
    ? appointment.appointment.services
      .map((item) => {
        const name = clean(item?.name, 160);
        const quantity = Math.max(1, Number(item?.quantity) || 1);
        return name ? `${name}${quantity > 1 ? ` x${quantity}` : ""}` : "";
      })
      .filter(Boolean)
      .join(", ")
    : "";
  return {
    customerName: clean(appointment?.appointment?.customerName, 120) || "Customer",
    businessName: clean(vendor?.businessName, 160),
    appointmentServices: services || clean(appointment?.serviceName, 500),
    appointmentDate: formatted.date,
    appointmentTime: formatted.time,
    businessContactNumber: clean(vendor?.phone, 40),
  };
}

function buildBodyParameters(config, data) {
  return config.bodyVariables.map((variable) => clean(data[variable], 500));
}

async function loadVendor(vendorId, dependencies = {}) {
  const DummyVendorModel = dependencies.DummyVendorModel || DummyVendor;
  const VendorModel = dependencies.VendorModel || Vendor;
  return await DummyVendorModel.findById(vendorId).lean() || await VendorModel.findById(vendorId).lean();
}

async function markDelivery(EnquiryModel, filter, set) {
  await EnquiryModel.updateOne(filter, { $set: set }).catch(() => {});
}

async function sendAppointmentConfirmation(enquiryId, dependencies = {}) {
  const EnquiryModel = dependencies.EnquiryModel || Enquiry;
  const getAppointmentConfig = dependencies.getAppointmentConfig || getStoredWhatsAppAppointmentConfig;
  const getCentralConfig = dependencies.getCentralConfig || getWhatsAppEnquiryConfig;
  const hasBalance = dependencies.hasAvailableWhatsAppBalance || hasAvailableWhatsAppBalance;
  const sendMessage = dependencies.sendMetaTemplateMessage || sendMetaTemplateMessage;
  const deductWallet = dependencies.deductWallet || deductWhatsAppForAppointmentConfirmation;
  const env = dependencies.env || process.env;
  const operationId = buildAppointmentConfirmationOperationId(enquiryId);
  const attemptedAt = new Date();

  const claimed = await EnquiryModel.findOneAndUpdate(
    {
      _id: enquiryId,
      "appointment.status": "CONFIRMED",
      $or: [
        { "meta.appointmentConfirmationWhatsappOperationId": { $exists: false } },
        { "meta.appointmentConfirmationWhatsappOperationId": "" },
      ],
    },
    {
      $set: {
        "meta.appointmentConfirmationWhatsappOperationId": operationId,
        "meta.appointmentConfirmationWhatsappStatus": "pending",
        "meta.appointmentConfirmationWhatsappDeliveryStatus": "SUBMITTING",
        "meta.appointmentConfirmationWhatsappAttemptedAt": attemptedAt,
        "meta.appointmentConfirmationWhatsappLastStatusAt": attemptedAt,
      },
    },
    { new: true }
  ).lean();
  if (!claimed) {
    const existing = await EnquiryModel.findById(enquiryId).lean();
    const status = existing?.meta?.appointmentConfirmationWhatsappDeliveryStatus || "";
    return { status: ACCEPTED_STATUSES.has(status) ? "accepted" : "skipped", duplicate: true, operationId };
  }

  const baseFilter = { _id: claimed._id, "meta.appointmentConfirmationWhatsappOperationId": operationId };
  try {
    const [config, centralConfig, loadedVendor] = await Promise.all([
      getAppointmentConfig(),
      getCentralConfig(),
      loadVendor(claimed.vendorId, dependencies),
    ]);
    if (!config.configured || !config.templateName || config.bodyVariables?.length !== 6) {
      await markDelivery(EnquiryModel, baseFilter, {
        "meta.appointmentConfirmationWhatsappStatus": "skipped",
        "meta.appointmentConfirmationWhatsappDeliveryStatus": "SKIPPED",
        "meta.appointmentConfirmationWhatsappErrorCode": "appointment_template_not_configured",
      });
      return { status: "skipped", reason: "appointment_template_not_configured", operationId };
    }
    if (centralConfig.enabled === false) {
      await markDelivery(EnquiryModel, baseFilter, {
        "meta.appointmentConfirmationWhatsappStatus": "skipped",
        "meta.appointmentConfirmationWhatsappDeliveryStatus": "SKIPPED",
        "meta.appointmentConfirmationWhatsappErrorCode": "whatsapp_disabled",
      });
      return { status: "skipped", reason: "whatsapp_disabled", operationId };
    }
    if (!loadedVendor) throw Object.assign(new Error("Vendor not found"), { code: "vendor_not_found" });
    const vendor = await refreshVendorMetaReadiness(loadedVendor, { ...dependencies, env });

    const recipient = normalizeWhatsappRecipientPhone(claimed.phone, { defaultCountry: "IN" });
    const templateData = buildTemplateData({ appointment: claimed, vendor });
    if (!recipient.valid || Object.values(templateData).some((value) => !value)) {
      throw Object.assign(new Error("Appointment confirmation data is incomplete"), {
        code: !recipient.valid ? "appointment_recipient_invalid" : "appointment_template_data_incomplete",
        metaRequestAttempted: false,
      });
    }
    if (!(await hasBalance(claimed.vendorId))) {
      await markDelivery(EnquiryModel, baseFilter, {
        "meta.appointmentConfirmationWhatsappStatus": "skipped",
        "meta.appointmentConfirmationWhatsappDeliveryStatus": "SKIPPED",
        "meta.appointmentConfirmationWhatsappErrorCode": "insufficient_whatsapp_balance",
      });
      return { status: "skipped", reason: "insufficient_whatsapp_balance", operationId };
    }

    const route = (dependencies.resolveSender || resolveAppointmentSender)({ vendor, env });
    if (!route.provider) {
      await markDelivery(EnquiryModel, baseFilter, {
        "meta.appointmentConfirmationWhatsappStatus": "skipped",
        "meta.appointmentConfirmationWhatsappDeliveryStatus": "SKIPPED",
        "meta.appointmentConfirmationWhatsappErrorCode": route.reason || "meta_sender_unavailable",
      });
      return { status: "skipped", reason: route.reason, operationId };
    }

    const ynotConfig = dependencies.metaConfig || getMetaWhatsAppConfig();
    const senderPhoneNumberId = route.provider === "vendor_meta"
      ? String(vendor.whatsappBusiness.phoneNumberId || "")
      : String(ynotConfig.ynotPhoneNumberId || "");
    const accessToken = route.provider === "vendor_meta"
      ? decryptMetaAccessToken(vendor.whatsappBusiness.metaAuth?.accessTokenEncrypted || "")
      : ynotConfig.systemUserAccessToken;
    const templateName = route.provider === "vendor_meta"
      ? route.template.metaTemplateName
      : config.templateName;
    const language = route.provider === "vendor_meta"
      ? route.template.language || config.language
      : config.language;

    await markDelivery(EnquiryModel, baseFilter, {
      "meta.appointmentConfirmationWhatsappProvider": route.provider,
      "meta.appointmentConfirmationWhatsappSenderPhoneNumberId": senderPhoneNumberId,
      "meta.appointmentConfirmationWhatsappTemplate": templateName,
      "meta.appointmentConfirmationWhatsappTemplateLanguage": language,
      "meta.appointmentConfirmationWhatsappRecipient": recipient.value,
    });

    const response = await sendMessage({
      phoneNumberId: senderPhoneNumberId,
      accessToken,
      recipientPhoneNumber: recipient.value,
      templateName,
      languageCode: language,
      bodyParameters: buildBodyParameters(config, templateData),
    });
    const metaMessageId = clean(response?.messages?.[0]?.id, 256);
    if (!metaMessageId) {
      throw Object.assign(new Error("Meta did not return a message identifier"), {
        code: "appointment_meta_message_id_missing",
        metaRequestAttempted: true,
        metaOutcomeUnknown: true,
      });
    }

    const acceptedAt = new Date();
    const accepted = await EnquiryModel.updateOne(
      { ...baseFilter, "meta.appointmentConfirmationWhatsappDeliveryStatus": "SUBMITTING" },
      { $set: {
        "meta.appointmentConfirmationWhatsappStatus": "sent",
        "meta.appointmentConfirmationWhatsappDeliveryStatus": "ACCEPTED",
        "meta.appointmentConfirmationWhatsappMessageId": metaMessageId,
        "meta.appointmentConfirmationWhatsappAcceptedAt": acceptedAt,
        "meta.appointmentConfirmationWhatsappLastStatusAt": acceptedAt,
        "meta.appointmentConfirmationWhatsappErrorCode": "",
        "meta.appointmentConfirmationWhatsappError": "",
      } }
    );
    if (accepted?.matchedCount !== 1) {
      throw Object.assign(new Error("Meta acceptance could not be persisted"), {
        code: "appointment_meta_acceptance_persist_failed",
        metaRequestAttempted: true,
        metaOutcomeUnknown: true,
        metaMessageId,
      });
    }

    try {
      await deductWallet({ vendorId: claimed.vendorId, enquiryId: claimed._id, operationId });
    } catch (walletError) {
      await markDelivery(EnquiryModel, baseFilter, {
        "meta.appointmentConfirmationWhatsappWalletError": clean(walletError?.code || walletError?.message, 160),
      });
    }
    return { status: "accepted", provider: route.provider, operationId, metaMessageId };
  } catch (error) {
    const unknown = error?.metaOutcomeUnknown === true || isUncertainSendError(error);
    const metaError = error?.metaError || {};
    const now = new Date();
    const failureFields = {
      "meta.appointmentConfirmationWhatsappStatus": unknown ? "pending" : "failed",
      "meta.appointmentConfirmationWhatsappDeliveryStatus": unknown ? "UNKNOWN" : "FAILED",
      "meta.appointmentConfirmationWhatsappLastStatusAt": now,
      "meta.appointmentConfirmationWhatsappFailedAt": unknown ? null : now,
      "meta.appointmentConfirmationWhatsappOutcomeUnknown": unknown,
      "meta.appointmentConfirmationWhatsappErrorCode": clean(error?.code || "appointment_whatsapp_failed", 80),
      "meta.appointmentConfirmationWhatsappError": unknown
        ? "Meta request outcome is unknown; automatic retry was blocked"
        : clean(error?.message || "Appointment confirmation failed", 240),
      "meta.appointmentConfirmationWhatsappHttpStatus": Number(metaError.status) || null,
      "meta.appointmentConfirmationWhatsappMetaCode": clean(metaError.code, 80),
      "meta.appointmentConfirmationWhatsappMetaSubcode": clean(metaError.subcode, 80),
      "meta.appointmentConfirmationWhatsappMetaTraceId": clean(metaError.fbtraceId, 160),
    };
    if (error?.metaMessageId) {
      failureFields["meta.appointmentConfirmationWhatsappMessageId"] = clean(error.metaMessageId, 256);
    }
    await markDelivery(EnquiryModel, baseFilter, failureFields);
    return { status: unknown ? "uncertain" : "failed", operationId };
  }
}

function scheduleAppointmentConfirmation(enquiryId, dependencies) {
  setImmediate(() => {
    sendAppointmentConfirmation(enquiryId, dependencies).catch((error) => {
      console.error("Appointment WhatsApp confirmation failed", {
        appointmentId: String(enquiryId || ""),
        code: clean(error?.code || "appointment_whatsapp_failed", 80),
      });
    });
  });
}

module.exports = {
  TEMPLATE_KEY,
  buildAppointmentConfirmationOperationId,
  buildTemplateData,
  formatAppointmentDateTime,
  getAppointmentTemplateInstance,
  resolveAppointmentSender,
  refreshVendorMetaReadiness,
  scheduleAppointmentConfirmation,
  sendAppointmentConfirmation,
};
