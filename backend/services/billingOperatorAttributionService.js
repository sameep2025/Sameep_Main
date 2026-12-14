const Customer = require("../models/Customer");

class BillingOperatorAttributionError extends Error {
  constructor(message = "Billing operator identity is unavailable") {
    super(message);
    this.name = "BillingOperatorAttributionError";
    this.code = "billing_operator_unavailable";
    this.statusCode = 403;
  }
}

function cleanText(value, maxLength = 160) {
  return String(value || "").trim().slice(0, maxLength);
}

function legacyAdminId(session = {}) {
  const match = cleanText(session.deviceInfo, 500).match(/^Admin handoff created by (.+)$/);
  return cleanText(match?.[1]);
}

function buildInternalBillingOperator(billedBy) {
  if (!billedBy) return null;
  return {
    actorType: cleanText(billedBy.actorType, 20),
    actorId: cleanText(billedBy.actorId),
    actorName: cleanText(billedBy.actorName),
    designation: cleanText(billedBy.designation, 100),
    authMethod: cleanText(billedBy.authMethod, 40),
  };
}

async function resolveBillingOperatorSnapshot({
  vendorWriteAuth = {},
  vendorSessionAuth = {},
  CustomerModel = Customer,
} = {}) {
  if (vendorWriteAuth.authType === "admin") {
    const actorId = cleanText(vendorWriteAuth.admin?.id || vendorWriteAuth.admin?._id);
    if (!actorId) throw new BillingOperatorAttributionError();
    return {
      actorType: "ADMIN",
      actorId,
      actorName: cleanText(vendorWriteAuth.admin?.email) || "YNOT Admin",
      designation: "",
      authMethod: "ADMIN_IMPERSONATION",
    };
  }

  const session = vendorSessionAuth.session || {};
  const authMethod = cleanText(session.authMethod || vendorSessionAuth.authMethod, 40);
  if (authMethod === "ADMIN_IMPERSONATION") {
    const actorId = cleanText(session.actorId) || legacyAdminId(session);
    if (!actorId) throw new BillingOperatorAttributionError();
    return {
      actorType: "ADMIN",
      actorId,
      actorName: cleanText(session.actorName) || "YNOT Admin",
      designation: cleanText(session.actorDesignation, 100),
      authMethod,
    };
  }

  if (authMethod === "STAFF_PASSCODE" && session.principalType === "STAFF") {
    const actorId = cleanText(session.principalId || session.actorId);
    const actorName = cleanText(session.actorName);
    if (!actorId || !actorName) throw new BillingOperatorAttributionError();
    return {
      actorType: "STAFF",
      actorId,
      actorName,
      designation: cleanText(session.actorDesignation, 100),
      authMethod,
    };
  }

  if (["OTP", "PASSCODE"].includes(authMethod)) {
    const actorId = cleanText(
      session.actorId || vendorSessionAuth.customerId || vendorWriteAuth.customerId
    );
    if (!actorId) throw new BillingOperatorAttributionError();

    let actorName = cleanText(session.actorName);
    if (!actorName && CustomerModel?.findById) {
      const customer = await CustomerModel.findById(actorId).lean();
      actorName = cleanText(customer?.displayName);
    }
    return {
      actorType: "OWNER",
      actorId,
      actorName: actorName || "Owner",
      designation: cleanText(session.actorDesignation, 100),
      authMethod,
    };
  }

  throw new BillingOperatorAttributionError();
}

async function attachBillingOperator(req, res, next) {
  try {
    req.billingOperator = await resolveBillingOperatorSnapshot({
      vendorWriteAuth: req.vendorWriteAuth,
      vendorSessionAuth: req.vendorSessionAuth,
    });
    return next();
  } catch (error) {
    return res.status(error.statusCode || 403).json({
      success: false,
      code: error.code || "billing_operator_unavailable",
      message: "Billing operator identity could not be verified. Please sign in again.",
    });
  }
}

module.exports = {
  BillingOperatorAttributionError,
  attachBillingOperator,
  buildInternalBillingOperator,
  resolveBillingOperatorSnapshot,
};
