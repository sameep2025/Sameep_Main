const mongoose = require("mongoose");
const Customer = require("../models/Customer");
const CustomerMembership = require("../models/CustomerMembership");
const DummyVendor = require("../models/DummyVendor");
const Vendor = require("../models/Vendor");
const VendorCustomerProfile = require("../models/VendorCustomerProfile");
const { getMetaWhatsAppConfig } = require("../config/metaWhatsAppConfig");
const {
  getStoredWhatsAppMembershipConfig,
  validateWhatsAppMembershipConfig,
} = require("../utils/whatsappMembershipConfig");
const { getWhatsAppEnquiryConfig } = require("../utils/whatsappEnquiryConfig");
const { normalizeWhatsappRecipientPhone } = require("../utils/whatsappRecipientPhone");
const { decryptMetaAccessToken } = require("./metaTokenStorage");
const { sendMetaTemplateMessage } = require("./metaWhatsAppService");
const {
  isUncertainSendError,
  isVendorMetaBillRoutingEnabled,
  isYnotMetaDefaultBillingEnabled,
} = require("./whatsappBillingRouter");
const {
  deductWhatsAppForMembershipConfirmation,
  hasAvailableWhatsAppBalance,
} = require("./vendorWalletService");

const TEMPLATE_KEY = "MEMBERSHIP_CONFIRMATION";
const MEMBERSHIP_CONFIRMATION_DISPATCH_ACTIVE = true;
const ACCEPTED_STATUSES = new Set(["ACCEPTED", "SENT", "DELIVERED", "READ"]);
const MAX_PARAMETER_LENGTH = 900;
const MAX_SESSION_SERVICES = 3;

function clean(value, maxLength = MAX_PARAMETER_LENGTH) {
  return String(value ?? "")
    .replace(/[\r\n\t\0]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLength);
}

function buildMembershipConfirmationOperationId(membershipId) {
  return `membership:${String(membershipId || "")}:confirmation:v1`;
}

function formatIstDate(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata",
    day: "2-digit",
    month: "short",
    year: "numeric",
  }).format(date);
}

function formatIndianAmount(value) {
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount < 0) return "";
  return new Intl.NumberFormat("en-IN", {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  }).format(amount);
}

function formatPaymentMode(method, amount) {
  if (Number(amount) === 0) return "Not Applicable";
  return ({ CASH: "Cash", UPI: "UPI", CARD: "Card", ONLINE: "Online" })[
    String(method || "").trim().toUpperCase()
  ] || "";
}

function formatDiscountBenefits(membership) {
  const snapshot = membership?.planSnapshot || {};
  const percentage = formatIndianAmount(snapshot.discountPercentage);
  if (!percentage) return "";
  const parts = [`${percentage}% discount on eligible services.`];
  const minimum = Number(snapshot.minimumBillAmount || 0);
  if (minimum > 0) {
    parts.push(`Minimum bill Rs. ${formatIndianAmount(minimum)}.`);
  }
  return parts.join(" ");
}

function formatPrepaidValueBenefits(membership) {
  const snapshot = membership?.prepaidValueSnapshot || {};
  const credited = Number(snapshot.creditedAmountPaise);
  const bonus = Number(snapshot.bonusAmountPaise);
  if (!Number.isSafeInteger(credited) || credited < 0) return "";
  const value = formatIndianAmount(credited / 100);
  if (Number.isSafeInteger(bonus) && bonus > 0) {
    return `Wallet value Rs. ${value}, including Rs. ${formatIndianAmount(bonus / 100)} bonus.`;
  }
  return `Wallet value Rs. ${value}.`;
}

function getSessionSnapshots(membership) {
  const snapshot = membership?.prepaidSessionsSnapshot;
  if (!snapshot) return [];
  return Array.isArray(snapshot) ? snapshot : [snapshot];
}

function formatPrepaidSessionBenefits(membership) {
  const snapshots = getSessionSnapshots(membership);
  if (!snapshots.length) return "";
  const visible = snapshots.slice(0, MAX_SESSION_SERVICES).map((item) => {
    const name = clean(item?.itemName, 140);
    const quantity = Number(item?.creditedQuantity);
    if (!name || !Number.isSafeInteger(quantity) || quantity < 1) return "";
    return `${name}: ${quantity} ${quantity === 1 ? "session" : "sessions"}`;
  }).filter(Boolean);
  if (!visible.length) return "";
  const omitted = snapshots.length - visible.length;
  return `${visible.join("; ")}${omitted > 0 ? `; and ${omitted} more ${omitted === 1 ? "service" : "services"}` : ""}.`;
}

function formatMembershipBenefits(membership) {
  if (membership?.membershipType === "DISCOUNT") return formatDiscountBenefits(membership);
  if (membership?.membershipType === "PREPAID_VALUE") return formatPrepaidValueBenefits(membership);
  if (membership?.membershipType === "PREPAID_SESSIONS") {
    return formatPrepaidSessionBenefits(membership);
  }
  return "";
}

function buildMembershipTemplateData({ membership, customerName, vendor }) {
  const paymentAmount = membership?.payment?.amount;
  return {
    customerName: clean(customerName, 120) || "Customer",
    businessName: clean(vendor?.businessName, 160),
    membershipPlanName: clean(membership?.planSnapshot?.name, 240),
    membershipAmountPaid: formatIndianAmount(paymentAmount),
    membershipPaymentMode: formatPaymentMode(membership?.payment?.method, paymentAmount),
    membershipValidFrom: formatIstDate(membership?.activatedAt),
    membershipValidUntil: formatIstDate(membership?.expiresAt),
    membershipBenefits: clean(formatMembershipBenefits(membership)),
    businessContactNumber: clean(vendor?.phone, 40),
  };
}

function buildBodyParameters(config, data) {
  return config.bodyVariables.map((variable) => clean(data[variable]));
}

function getMembershipTemplateInstance(config = {}) {
  const instances = Array.isArray(config.templateInstances) ? config.templateInstances : [];
  return instances.find((item) => item?.masterTemplateKey === TEMPLATE_KEY) || null;
}

function resolveMembershipSender({ vendor, env = process.env } = {}) {
  const whatsapp = vendor?.whatsappBusiness || {};
  const vendorMetaSelected =
    isVendorMetaBillRoutingEnabled(env) &&
    whatsapp.provider === "meta" &&
    whatsapp.enabled === true;

  if (vendorMetaSelected) {
    const template = getMembershipTemplateInstance(whatsapp);
    const connected = ["connected", "template_pending", "ready"].includes(whatsapp.connectionStatus);
    const registrationReady = whatsapp.connectionMode === "coexistence"
      ? whatsapp.coexistenceReadiness?.ready === true
      : whatsapp.phoneRegistrationStatus === "active";
    const messagingReady = ["available", "limited"].includes(
      String(whatsapp.messagingReadiness?.status || "").trim()
    );
    const displayNameReady = whatsapp.displayNameReadiness?.canSend !== false;
    const testReady = whatsapp.testMessage?.status === "successful";
    const templateReady = template?.status === "approved" && Boolean(template.metaTemplateName);
    if (
      connected && registrationReady && messagingReady && displayNameReady && testReady &&
      templateReady && whatsapp.phoneNumberId && whatsapp.metaAuth?.accessTokenEncrypted
    ) {
      return {
        provider: "vendor_meta",
        senderPhoneNumberId: String(whatsapp.phoneNumberId),
        templateName: template.metaTemplateName,
        language: template.language || "en",
      };
    }
    return { provider: "", reason: "vendor_meta_membership_template_not_ready" };
  }

  if (isYnotMetaDefaultBillingEnabled(env)) return { provider: "ynot_meta" };
  return { provider: "", reason: "meta_sender_unavailable" };
}

async function loadVendor(vendorId, dependencies = {}) {
  const DummyVendorModel = dependencies.DummyVendorModel || DummyVendor;
  const VendorModel = dependencies.VendorModel || Vendor;
  return await DummyVendorModel.findById(vendorId).lean() || await VendorModel.findById(vendorId).lean();
}

async function resolveCustomerName(membership, dependencies = {}) {
  const ProfileModel = dependencies.VendorCustomerProfileModel || VendorCustomerProfile;
  const CustomerModel = dependencies.CustomerModel || Customer;
  const profile = await ProfileModel.findOne({
    vendorId: membership.vendorId,
    customerId: membership.customerId,
  }).select("displayName").lean();
  if (clean(profile?.displayName, 120)) return clean(profile.displayName, 120);
  const customer = await CustomerModel.findById(membership.customerId).select("displayName").lean();
  return clean(customer?.displayName, 120) || "Customer";
}

function notReady(reason, operationId, membership = null) {
  return { ready: false, reason, operationId, membership };
}

async function prepareMembershipConfirmation(membershipId, dependencies = {}) {
  const MembershipModel = dependencies.CustomerMembershipModel || CustomerMembership;
  const getMembershipConfig = dependencies.getMembershipConfig || getStoredWhatsAppMembershipConfig;
  const getCentralConfig = dependencies.getCentralConfig || getWhatsAppEnquiryConfig;
  const hasBalance = dependencies.hasAvailableWhatsAppBalance || hasAvailableWhatsAppBalance;
  const env = dependencies.env || process.env;
  const operationId = buildMembershipConfirmationOperationId(membershipId);
  const membership = await MembershipModel.findById(membershipId).lean();
  if (!membership) return notReady("membership_not_found", operationId);
  if (membership.renewedFromMembershipId) {
    return notReady("membership_renewal_excluded", operationId, membership);
  }

  const [config, centralConfig, vendor, customerName] = await Promise.all([
    getMembershipConfig(),
    getCentralConfig(),
    loadVendor(membership.vendorId, dependencies),
    resolveCustomerName(membership, dependencies),
  ]);
  const configValidation = validateWhatsAppMembershipConfig(config);
  if (!config.configured || !configValidation.ok) {
    return notReady("membership_template_not_configured", operationId, membership);
  }
  if (centralConfig.enabled === false) return notReady("whatsapp_disabled", operationId, membership);
  if (!vendor) return notReady("vendor_not_found", operationId, membership);

  const recipient = normalizeWhatsappRecipientPhone(membership.customerMobileSnapshot, {
    defaultCountry: "IN",
  });
  if (!recipient.valid) return notReady("membership_recipient_invalid", operationId, membership);
  const templateData = buildMembershipTemplateData({ membership, customerName, vendor });
  if (Object.values(templateData).some((value) => !value)) {
    return notReady("membership_template_data_incomplete", operationId, membership);
  }
  if (!(await hasBalance(membership.vendorId))) {
    return notReady("insufficient_whatsapp_balance", operationId, membership);
  }

  const route = (dependencies.resolveSender || resolveMembershipSender)({ vendor, env });
  if (!route.provider) {
    return notReady(route.reason || "meta_sender_unavailable", operationId, membership);
  }
  const metaConfig = dependencies.metaConfig || getMetaWhatsAppConfig();
  const senderPhoneNumberId = route.provider === "vendor_meta"
    ? route.senderPhoneNumberId
    : String(metaConfig.ynotPhoneNumberId || "");
  if (!senderPhoneNumberId || (route.provider === "ynot_meta" && !metaConfig.systemUserAccessToken)) {
    return notReady("meta_sender_credentials_missing", operationId, membership);
  }
  const decryptToken = dependencies.decryptMetaAccessToken || decryptMetaAccessToken;
  let accessToken = metaConfig.systemUserAccessToken;
  if (route.provider === "vendor_meta") {
    try {
      accessToken = decryptToken(vendor.whatsappBusiness?.metaAuth?.accessTokenEncrypted || "");
    } catch (_error) {
      return notReady("meta_sender_credentials_invalid", operationId, membership);
    }
  }
  if (!accessToken) return notReady("meta_sender_credentials_missing", operationId, membership);

  return {
    ready: true,
    operationId,
    membership,
    provider: route.provider,
    senderPhoneNumberId,
    templateName: route.provider === "vendor_meta" ? route.templateName : config.templateName,
    language: route.provider === "vendor_meta" ? route.language : config.language,
    accessToken,
    recipientPhoneNumber: recipient.value,
    templateData,
    bodyParameters: buildBodyParameters(configValidation.config, templateData),
  };
}

async function recordMembershipConfirmationSkip(prepared, dependencies = {}) {
  if (!prepared?.membership?._id || prepared.reason === "membership_renewal_excluded") return null;
  const MembershipModel = dependencies.CustomerMembershipModel || CustomerMembership;
  const createdAt = dependencies.now || new Date();
  return MembershipModel.findOneAndUpdate(
    {
      _id: prepared.membership._id,
      vendorId: prepared.membership.vendorId,
      renewedFromMembershipId: null,
      $or: [
        { whatsappConfirmation: { $exists: false } },
        { "whatsappConfirmation.operationId": { $exists: false } },
      ],
    },
    {
      $set: {
        whatsappConfirmation: {
          operationId: prepared.operationId,
          status: "SKIPPED",
          createdAt,
          skipReason: clean(prepared.reason, 160),
          walletDeductionStatus: "NOT_REQUIRED",
        },
      },
    },
    { new: true }
  ).lean();
}

async function claimMembershipConfirmation(prepared, dependencies = {}) {
  if (!prepared?.ready || !prepared?.membership?._id) return null;
  const MembershipModel = dependencies.CustomerMembershipModel || CustomerMembership;
  const claimedAt = dependencies.now || new Date();
  return MembershipModel.findOneAndUpdate(
    {
      _id: prepared.membership._id,
      vendorId: prepared.membership.vendorId,
      renewedFromMembershipId: null,
      $or: [
        { whatsappConfirmation: { $exists: false } },
        { "whatsappConfirmation.operationId": { $exists: false } },
      ],
    },
    {
      $set: {
        whatsappConfirmation: {
          operationId: prepared.operationId,
          status: "CLAIMED",
          senderType: prepared.provider,
          senderPhoneNumberId: prepared.senderPhoneNumberId,
          createdAt: claimedAt,
          claimedAt,
          walletDeductionStatus: "PENDING",
        },
      },
    },
    { new: true }
  ).lean();
}

async function updateConfirmation(MembershipModel, filter, set) {
  return MembershipModel.updateOne(filter, { $set: set });
}

async function chargeAcceptedMembershipWallet({
  membership,
  operationId,
  MembershipModel,
  deductWallet,
}) {
  try {
    await deductWallet({
      vendorId: membership.vendorId,
      membershipId: membership._id,
      operationId,
    });
    return "deducted";
  } catch (walletError) {
    let persistedWalletState = null;
    try {
      persistedWalletState = await MembershipModel.findById(membership._id)
        .select("whatsappConfirmation.walletDeductionStatus whatsappConfirmation.walletDeductedAt")
        .lean();
    } catch (_readError) {
      persistedWalletState = null;
    }
    if (persistedWalletState?.whatsappConfirmation?.walletDeductedAt) return "deducted";

    const walletOutcomeKnown = persistedWalletState !== null;
    await updateConfirmation(
      MembershipModel,
      {
        _id: membership._id,
        vendorId: membership.vendorId,
        "whatsappConfirmation.operationId": operationId,
        "whatsappConfirmation.status": { $in: ["ACCEPTED", "SENT", "DELIVERED", "READ"] },
      },
      {
        "whatsappConfirmation.walletDeductionStatus": walletOutcomeKnown ? "FAILED" : "PENDING",
        "whatsappConfirmation.walletFailureReason": clean(
          walletError?.code || walletError?.message || "membership_wallet_deduction_failed",
          240
        ),
      }
    ).catch(() => {});
    return walletOutcomeKnown ? "failed" : "unknown";
  }
}

async function sendMembershipConfirmation(membershipId, dependencies = {}) {
  const MembershipModel = dependencies.CustomerMembershipModel || CustomerMembership;
  const deductWallet = dependencies.deductWallet || deductWhatsAppForMembershipConfirmation;
  let prepared;
  try {
    prepared = await prepareMembershipConfirmation(membershipId, dependencies);
  } catch (error) {
    return {
      status: "failed",
      reason: clean(error?.code || "membership_confirmation_preparation_failed", 160),
    };
  }

  if (!prepared.ready) {
    await recordMembershipConfirmationSkip(prepared, dependencies).catch(() => {});
    return { status: "skipped", reason: prepared.reason, operationId: prepared.operationId };
  }

  const claimed = await claimMembershipConfirmation(prepared, dependencies);
  if (!claimed) {
    const existing = await MembershipModel.findById(membershipId).lean();
    const status = existing?.whatsappConfirmation?.status || "";
    let walletStatus = existing?.whatsappConfirmation?.walletDeductedAt ? "deducted" : "";
    if (ACCEPTED_STATUSES.has(status) && !walletStatus) {
      walletStatus = await chargeAcceptedMembershipWallet({
        membership: existing,
        operationId: prepared.operationId,
        MembershipModel,
        deductWallet,
      });
    }
    return {
      status: ACCEPTED_STATUSES.has(status) ? "accepted" : status.toLowerCase() || "skipped",
      duplicate: true,
      operationId: prepared.operationId,
      metaMessageId: existing?.whatsappConfirmation?.metaMessageId || "",
      walletStatus,
    };
  }

  const baseFilter = {
    _id: claimed._id,
    vendorId: claimed.vendorId,
    "whatsappConfirmation.operationId": prepared.operationId,
  };
  const sendMessage = dependencies.sendMetaTemplateMessage || sendMetaTemplateMessage;
  let metaMessageId = "";

  try {
    const response = await sendMessage({
      phoneNumberId: prepared.senderPhoneNumberId,
      accessToken: prepared.accessToken,
      recipientPhoneNumber: prepared.recipientPhoneNumber,
      templateName: prepared.templateName,
      languageCode: prepared.language,
      bodyParameters: prepared.bodyParameters,
    });
    metaMessageId = clean(response?.messages?.[0]?.id, 256);
    if (!metaMessageId) {
      throw Object.assign(new Error("Meta did not return a message identifier"), {
        code: "membership_meta_message_id_missing",
        metaRequestAttempted: true,
        metaOutcomeUnknown: true,
      });
    }

    const acceptedAt = new Date();
    const accepted = await updateConfirmation(
      MembershipModel,
      { ...baseFilter, "whatsappConfirmation.status": "CLAIMED" },
      {
        "whatsappConfirmation.status": "ACCEPTED",
        "whatsappConfirmation.metaMessageId": metaMessageId,
        "whatsappConfirmation.acceptedAt": acceptedAt,
        "whatsappConfirmation.lastStatusAt": acceptedAt,
        "whatsappConfirmation.failureCode": "",
        "whatsappConfirmation.failureReason": "",
      }
    );
    if (accepted?.matchedCount !== 1) {
      throw Object.assign(new Error("Meta acceptance could not be persisted"), {
        code: "membership_meta_acceptance_persist_failed",
        metaRequestAttempted: true,
        metaOutcomeUnknown: true,
        metaMessageId,
      });
    }

    const walletStatus = await chargeAcceptedMembershipWallet({
      membership: claimed,
      operationId: prepared.operationId,
      MembershipModel,
      deductWallet,
    });

    return {
      status: "accepted",
      provider: prepared.provider,
      operationId: prepared.operationId,
      metaMessageId,
      walletStatus,
    };
  } catch (error) {
    const unknown = error?.metaOutcomeUnknown === true || isUncertainSendError(error);
    const status = unknown ? "UNKNOWN" : "FAILED";
    const now = new Date();
    const set = {
      "whatsappConfirmation.status": status,
      "whatsappConfirmation.failedAt": unknown ? null : now,
      "whatsappConfirmation.lastStatusAt": now,
      "whatsappConfirmation.failureCode": clean(
        error?.code || "membership_whatsapp_failed",
        80
      ),
      "whatsappConfirmation.failureReason": unknown
        ? "Meta request outcome is unknown; automatic retry was blocked"
        : clean(error?.message || "Membership confirmation failed", 240),
      "whatsappConfirmation.walletDeductionStatus": unknown ? "PENDING" : "NOT_REQUIRED",
    };
    if (metaMessageId || error?.metaMessageId) {
      set["whatsappConfirmation.metaMessageId"] = clean(metaMessageId || error.metaMessageId, 256);
    }
    await updateConfirmation(
      MembershipModel,
      { ...baseFilter, "whatsappConfirmation.status": "CLAIMED" },
      set
    ).catch(() => {});
    return { status: unknown ? "uncertain" : "failed", operationId: prepared.operationId };
  }
}

function scheduleMembershipConfirmation(membershipId, dependencies) {
  if (!MEMBERSHIP_CONFIRMATION_DISPATCH_ACTIVE) {
    return { scheduled: false, reason: "membership_dispatch_not_active" };
  }
  if (!dependencies && mongoose.connection.readyState === 0) {
    return { scheduled: false, reason: "database_not_connected" };
  }
  setImmediate(() => {
    sendMembershipConfirmation(membershipId, dependencies).catch((error) => {
      console.error("Membership WhatsApp confirmation failed", {
        membershipId: String(membershipId || ""),
        code: clean(error?.code || "membership_whatsapp_failed", 80),
      });
    });
  });
  return { scheduled: true };
}

module.exports = {
  MEMBERSHIP_CONFIRMATION_DISPATCH_ACTIVE,
  TEMPLATE_KEY,
  buildBodyParameters,
  buildMembershipConfirmationOperationId,
  buildMembershipTemplateData,
  claimMembershipConfirmation,
  clean,
  formatIndianAmount,
  formatIstDate,
  formatMembershipBenefits,
  formatPaymentMode,
  getMembershipTemplateInstance,
  prepareMembershipConfirmation,
  recordMembershipConfirmationSkip,
  resolveMembershipSender,
  scheduleMembershipConfirmation,
  sendMembershipConfirmation,
};
