const express = require("express");
const axios = require("axios");
const jwt = require("jsonwebtoken");
const crypto = require("crypto");
const bcrypt = require("bcrypt");
const mongoose = require("mongoose");
const Customer = require("../models/Customer");
const Session = require("../models/Session");
const LoginHistory = require("../models/LoginHistory");
const DummyVendor = require("../models/DummyVendor");
const Vendor = require("../models/Vendor");
const VendorResource = require("../models/VendorResource");
const { getSessionValidityHours } = require("../utils/sessionConfig");
const { requireCustomerSession, validateCustomerSession } = require("../utils/authMiddleware");
const { requireAdminAuth } = require("../utils/adminAuthMiddleware");
const { requireCustomerSelfOrAdmin } = require("../utils/customerRecordAuth");
const { deductOTP, hasAvailableOTPBalance } = require("../services/vendorWalletService");
const {
  consumeAdminImpersonationHandoff,
} = require("../services/adminImpersonationHandoffService");
const { getJwtSecret } = require("../utils/jwtSecrets");
const { onboardingBypassLimiter, otpRequestLimiter, otpVerifyLimiter } = require("../utils/securityLimiters");
const { logAudit } = require("../utils/auditLogger");
const {
  createOnboardingBypassAuthorization,
  isOnboardingBypassEnabled,
  normalizeOnboardingMobile,
  onboardingMobileFingerprint,
  verifyOnboardingBypassPasscode,
} = require("../services/onboardingBypassService");
const {
  loadAdminCustomersWithBusinesses,
} = require("../services/adminCustomerBusinessLinkService");
const vendorQuickLoginCredentialService = require("../services/vendorQuickLoginCredentialService");
const authenticationThrottleService = require("../services/authenticationThrottleService");
const { createPrincipalSession } = require("../services/vendorPrincipalSessionService");

const router = express.Router();

const MSG91_AUTH = process.env.MSG91_AUTHKEY;
const MSG91_SENDER = process.env.MSG91_SENDER;

if (!MSG91_AUTH) console.warn("MSG91_AUTHKEY not set in .env");
if (!MSG91_SENDER) console.warn("MSG91_SENDER not set in .env");

// helper to build full number
const buildFull = (countryCode, phone) => {
  const cc = String(countryCode || "")
    .replace(/\D/g, "")
    .replace(/^0+/, "");
  const ph = String(phone || "")
    .replace(/\D/g, "")
    .replace(/^0+/, "");
  return `${cc}${ph}`;
};

const LOGIN_OTP_ATTEMPT_SCOPE = "customer_login_otp";
const LOGIN_OTP_WALLET_MESSAGE = "Insufficient OTP balance. Please recharge OTP credits to continue.";
const VENDOR_PASSCODE_AUTH_MESSAGE = "Invalid mobile number or passcode.";
const VENDOR_PASSCODE_MAX_FAILED_ATTEMPTS = 5;
const VENDOR_PASSCODE_ATTEMPT_WINDOW_MS = 15 * 60 * 1000;
const VENDOR_PASSCODE_COOLDOWN_MS = 15 * 60 * 1000;
const vendorPasscodeAttempts = new Map();

function normalizeVendorPasscode(value) {
  return typeof value === "string" ? value.trim() : String(value || "").trim();
}

function isValidVendorPasscode(value) {
  return /^\d{4}$/.test(normalizeVendorPasscode(value));
}

function getRequesterKey(req) {
  return req.ip || req.socket?.remoteAddress || "unknown";
}

function getVendorPasscodeAttemptKey(req, mobile) {
  return `${String(mobile || "unknown")}:${getRequesterKey(req)}`;
}

function isVendorPasscodeRateLimited(key, now = Date.now()) {
  const state = vendorPasscodeAttempts.get(key);
  if (!state) return false;
  if (state.blockedUntil && state.blockedUntil > now) return true;
  if (state.blockedUntil && state.blockedUntil <= now) {
    vendorPasscodeAttempts.delete(key);
    return false;
  }
  return false;
}

function recordVendorPasscodeFailure(key, now = Date.now()) {
  const state = vendorPasscodeAttempts.get(key) || {
    attempts: [],
    blockedUntil: 0,
  };
  state.attempts = state.attempts.filter((attemptTime) => now - attemptTime < VENDOR_PASSCODE_ATTEMPT_WINDOW_MS);
  state.attempts.push(now);
  if (state.attempts.length >= VENDOR_PASSCODE_MAX_FAILED_ATTEMPTS) {
    state.blockedUntil = now + VENDOR_PASSCODE_COOLDOWN_MS;
    state.attempts = [];
  }
  vendorPasscodeAttempts.set(key, state);
}

function clearVendorPasscodeFailures(key) {
  vendorPasscodeAttempts.delete(key);
}

function createLoginOtpAttemptToken({ vendorId, categoryId, mobile }) {
  const jti = crypto.randomUUID();
  return jwt.sign(
    {
      scope: LOGIN_OTP_ATTEMPT_SCOPE,
      vendorId: String(vendorId || ""),
      categoryId: categoryId ? String(categoryId) : "",
      mobile: String(mobile || ""),
      jti,
    },
    getJwtSecret(),
    { expiresIn: "10m" }
  );
}

function verifyLoginOtpAttemptToken({ token, vendorId, categoryId, mobile }) {
  const decoded = jwt.verify(token, getJwtSecret());
  const matchesCategory =
    !categoryId || !decoded.categoryId || String(decoded.categoryId) === String(categoryId);

  if (
    decoded?.scope !== LOGIN_OTP_ATTEMPT_SCOPE ||
    String(decoded.vendorId || "") !== String(vendorId || "") ||
    String(decoded.mobile || "") !== String(mobile || "") ||
    !matchesCategory ||
    !decoded.jti
  ) {
    const error = new Error("Invalid OTP login attempt");
    error.code = "invalid_login_otp_attempt";
    throw error;
  }

  return decoded;
}

async function createVendorSessionForCustomer({
  customer,
  vendorId,
  categoryId,
  deviceInfo,
  authMethod = "PASSCODE",
}) {
  const now = new Date();
  try {
    const activeHist = await LoginHistory.find({ userId: customer._id, status: "active" });
    for (const h of activeHist) {
      if (!h.logoutTime) h.logoutTime = now;
      h.status = "expired";
      await h.save();
    }
  } catch (histErr) {
    console.error("Failed to expire existing owner LoginHistory:", histErr?.message || histErr);
  }

  const result = await createPrincipalSession({
    ownerCustomerId: customer._id,
    vendorId,
    categoryId,
    authMethod,
    principalType: "OWNER",
    principalId: customer._id,
    actorName: String(customer.displayName || "Owner").trim() || "Owner",
    deviceInfo,
  });

  try {
    await LoginHistory.create({
      userId: customer._id,
      loginTime: now,
      expiryTime: result.session.expiryTime,
      logoutTime: null,
      deviceInfo: deviceInfo || "",
      status: "active",
    });
  } catch (lhErr) {
    console.error("Failed to create owner LoginHistory:", lhErr?.message || lhErr);
  }
  return result;
}

// helper: log duration
function logApi(req, res, label) {
  const start = Date.now();
  res.on("finish", () => {
    const duration = Date.now() - start;
    console.log(`[API] ${req.method} ${req.path} - ${res.statusCode} - ${duration}ms ${label || ""}`);
  });
}

/* ---------------- 1) Request OTP ---------------- */
router.post("/request-otp", otpRequestLimiter, async (req, res) => {
  logApi(req, res, "request-otp");
  try {
    const { countryCode, phone, vendorId, categoryId } = req.body;
    if (!countryCode || !phone) {
      return res.status(400).json({ message: "countryCode and phone required" });
    }

    const mobile = buildFull(countryCode, phone);
    const deviceInfo = req.headers["user-agent"] || "";
    let otpAttemptToken = "";

    if (vendorId) {
      const vendor = await DummyVendor.findById(vendorId).select("_id").lean();
      if (!vendor) {
        return res.status(400).json({
          success: false,
          message: "Vendor account not found",
        });
      }

      if (!(await hasAvailableOTPBalance(vendor._id))) {
        return res.status(400).json({
          success: false,
          message: LOGIN_OTP_WALLET_MESSAGE,
        });
      }

      otpAttemptToken = createLoginOtpAttemptToken({
        vendorId: vendor._id,
        categoryId,
        mobile,
      });
    }

    const sendResp = await axios.post(
      "https://control.msg91.com/api/v5/otp",
      {
        mobile,
        otp_length: 6,
        sender: MSG91_SENDER,
        template_id: "63e1e445d6fc0560d933a5e2", // replace with your template id
      },
      {
        headers: { authkey: MSG91_AUTH, "Content-Type": "application/json" },
        timeout: 10000,
      }
    );

    if (sendResp.data.type && sendResp.data.type === "success") {
      return res.json({
        success: true,
        message: "OTP sent",
        ...(otpAttemptToken ? { otpAttemptToken } : {}),
      });
    }

    return res.status(400).json({ message: sendResp.data.message || "Failed to send OTP" });
  } catch (err) {
    console.error("request-otp failed", {
      code: err?.code || "",
      providerStatus: err?.response?.status || null,
    });
    res.status(500).json({ message: "Failed to request OTP" });
  }
});

/* ---------------- 1a) One-time administrator-authorized onboarding ---------------- */
router.post("/onboarding-bypass/authorize", onboardingBypassLimiter, async (req, res) => {
  logApi(req, res, "onboarding-bypass-authorize");
  const { countryCode, phone, passcode } = req.body || {};
  const fingerprint = onboardingMobileFingerprint(countryCode, phone);
  const audit = (action, outcome, reason = "") => logAudit(req, {
    action,
    field: "otpBypass",
    changedBy: "admin",
    entityType: "OnboardingAuthorization",
    entityId: fingerprint,
    meta: { outcome, ...(reason ? { reason } : {}) },
  });

  try {
    if (!isOnboardingBypassEnabled()) {
      await audit("onboarding_otp_bypass_failed", "rejected", "disabled");
      return res.status(403).json({ message: "Administrator onboarding bypass is unavailable" });
    }

    const mobile = normalizeOnboardingMobile(countryCode, phone);
    if (!mobile || !passcode) {
      await audit("onboarding_otp_bypass_failed", "rejected", "invalid_request");
      return res.status(400).json({ message: "Mobile number and admin passcode are required" });
    }

    const credential = await verifyOnboardingBypassPasscode(passcode);
    if (!credential) {
      await audit("onboarding_otp_bypass_failed", "rejected", "invalid_credential");
      return res.status(401).json({ message: "Invalid admin passcode" });
    }

    const cc = String(countryCode || "").replace(/\D/g, "");
    const ph = String(phone || "").replace(/\D/g, "").replace(/^0+/, "");
    let customer = await Customer.findOne({ fullNumber: mobile });
    if (customer) {
      const [dummyVendorExists, vendorExists] = await Promise.all([
        DummyVendor.exists({ customerId: customer._id }),
        Vendor.exists({ customerId: customer._id }),
      ]);
      if (dummyVendorExists || vendorExists) {
        await audit("onboarding_otp_bypass_failed", "rejected", "existing_vendor_account");
        return res.status(409).json({ message: "Existing vendor accounts must use normal login" });
      }
    } else {
      customer = await Customer.findOneAndUpdate(
        { fullNumber: mobile },
        { $setOnInsert: { countryCode: cc, phone: ph, fullNumber: mobile } },
        { new: true, upsert: true }
      );
    }

    const authorization = await createOnboardingBypassAuthorization({
      customerId: customer._id,
      countryCode: cc,
      phone: ph,
      credentialVersion: credential.credentialVersion,
    });
    await audit("onboarding_otp_bypass_authorized", "success");
    return res.json({
      success: true,
      authorization: authorization.authorization,
      expiresAt: authorization.expiresAt,
    });
  } catch (error) {
    await audit("onboarding_otp_bypass_failed", "error", "internal_error");
    console.error("onboarding bypass authorization failed", { code: error?.code || "" });
    return res.status(500).json({ message: "Failed to authorize onboarding bypass" });
  }
});

/* ---------------- 1b) Admin impersonation one-time handoff ---------------- */
router.post("/admin-impersonate", async (req, res) => {
  logApi(req, res, "admin-impersonate");
  try {
    const handoffCode = String(req.body?.handoffCode || "").trim();
    const hours = await getSessionValidityHours(4);
    const now = new Date();
    const expiresAt = new Date(now.getTime() + hours * 60 * 60 * 1000);
    const session = await consumeAdminImpersonationHandoff(handoffCode, {
      sessionExpiresAt: expiresAt,
      now,
    });
    if (!session) {
      return res.status(401).json({ message: "Impersonation handoff is invalid or expired" });
    }

    const customerIdForHistory = session.userId;
    const vendorId = String(session.vendorId || "");
    const categoryId = String(session.categoryId || "");

    // Create a new active LoginHistory row for this admin impersonation
    try {
      await LoginHistory.create({
        userId: customerIdForHistory,
        loginTime: now,
        expiryTime: expiresAt,
        logoutTime: null,
        deviceInfo: `Admin impersonation for vendor ${String(vendorId)}`,
        status: "active",
      });
    } catch (histCreateErr) {
      console.error("Failed to create LoginHistory for admin impersonation:", histCreateErr?.message || histCreateErr);
    }

    let token = null;
    try {
      const payload = {
        customerId: String(customerIdForHistory),
        vendorId: vendorId ? String(vendorId) : "",
        categoryId: categoryId ? String(categoryId) : "",
        sessionId: String(session._id),
        authMethod: "ADMIN_IMPERSONATION",
        principalType: "ADMIN",
        principalId: String(session.principalId || session.actorId || ""),
      };
      token = jwt.sign(payload, getJwtSecret(), { expiresIn: `${hours}h` });
      if (token) {
        await Session.updateOne({ _id: session._id }, { $set: { token } });
      }
    } catch (sessCreateErr) {
      console.error("Failed to create admin session/token:", sessCreateErr?.message || sessCreateErr);
    }

    return res.json({
      message: "ok",
      role: "admin",
      vendorId,
      categoryId,
      expiresAt,
      token,
    });
  } catch (err) {
    console.error("POST /api/customers/admin-impersonate error:", err.message || err);
    res.status(500).json({ message: "Failed to login as admin" });
  }
});

/* ---------------- 1c) Set/reset vendor quick-login passcode ---------------- */
router.post("/vendor-passcode", requireCustomerSession, async (req, res) => {
  logApi(req, res, "vendor-passcode");
  try {
    const customerId = String(req.auth?.customerId || "").trim();
    const vendorId = String(req.auth?.vendorId || "").trim();
    const categoryId = String(req.auth?.categoryId || "").trim();
    const authMethod = String(req.auth?.authMethod || "").trim();
    const passcode = normalizeVendorPasscode(req.body?.passcode);
    const confirmPasscode = normalizeVendorPasscode(req.body?.confirmPasscode);

    if (!customerId || !vendorId || !["OTP", "ADMIN_IMPERSONATION"].includes(authMethod)) {
      return res.status(403).json({ message: "Vendor owner session required" });
    }

    if (!mongoose.Types.ObjectId.isValid(vendorId) || (categoryId && !mongoose.Types.ObjectId.isValid(categoryId))) {
      return res.status(403).json({ message: "Vendor owner session required" });
    }

    if (!isValidVendorPasscode(passcode)) {
      return res.status(400).json({ message: "Passcode must be exactly 4 numeric digits" });
    }

    if (passcode !== confirmPasscode) {
      return res.status(400).json({ message: "Passcode confirmation does not match" });
    }

    const vendorQuery = {
      _id: vendorId,
      customerId,
    };
    if (categoryId) vendorQuery.categoryId = categoryId;

    const dummyVendor = await DummyVendor.findOne(vendorQuery).select("_id").lean();
    if (!dummyVendor) {
      return res.status(403).json({ message: "Vendor owner session required" });
    }

    await vendorQuickLoginCredentialService.configureOwnerPasscode({
      vendorId: dummyVendor._id,
      ownerCustomerId: customerId,
      passcode,
      actor: {
        actorType: authMethod === "ADMIN_IMPERSONATION" ? "ADMIN" : "OWNER",
        actorId: String(req.auth?.actorId || customerId),
      },
    });

    return res.json({
      success: true,
      message: "Vendor passcode updated",
    });
  } catch (err) {
    console.error("POST /api/customers/vendor-passcode error:", err?.message || err);
    if (err instanceof vendorQuickLoginCredentialService.VendorQuickLoginCredentialError) {
      return res.status(err.statusCode || 400).json({
        success: false,
        code: err.code,
        message: err.message,
      });
    }
    res.status(500).json({ message: "Failed to update vendor passcode" });
  }
});

/* ---------------- 1d) Vendor quick-login passcode authentication ---------------- */
router.post("/vendor-passcode-login", otpVerifyLimiter, async (req, res) => {
  logApi(req, res, "vendor-passcode-login");
  try {
    const { countryCode, phone, vendorId, categoryId } = req.body || {};
    const passcode = normalizeVendorPasscode(req.body?.passcode);

    if (!countryCode || !phone || !vendorId || !isValidVendorPasscode(passcode)) {
      const mobile = buildFull(countryCode, phone);
      if (mobile) recordVendorPasscodeFailure(getVendorPasscodeAttemptKey(req, mobile));
      return res.status(401).json({ message: VENDOR_PASSCODE_AUTH_MESSAGE });
    }

    const mobile = buildFull(countryCode, phone);
    const attemptKey = getVendorPasscodeAttemptKey(req, mobile);
    if (isVendorPasscodeRateLimited(attemptKey)) {
      return res.status(429).json({ message: "Too many attempts. Please try again later." });
    }

    if (!mongoose.Types.ObjectId.isValid(vendorId) || (categoryId && !mongoose.Types.ObjectId.isValid(categoryId))) {
      recordVendorPasscodeFailure(attemptKey);
      return res.status(401).json({ message: VENDOR_PASSCODE_AUTH_MESSAGE });
    }

    await authenticationThrottleService.consumeVendorPasscodeAttempt({
      vendorId,
      ipAddress: getRequesterKey(req),
    });

    const [customer, dummyVendor, configuredCredential] = await Promise.all([
      Customer.findOne({ fullNumber: mobile }),
      DummyVendor.findOne({
        _id: vendorId,
        ...(categoryId ? { categoryId } : {}),
      })
        .select("_id customerId categoryId businessName vendorLogin.passcodeUpdatedAt +vendorLogin.passcodeHash")
        .lean(),
      vendorQuickLoginCredentialService.findConfiguredCredential({ vendorId, passcode }),
    ]);

    const passcodeHash = dummyVendor?.vendorLogin?.passcodeHash || "";
    const ownsVendor =
      customer &&
      dummyVendor &&
      dummyVendor.customerId &&
      String(dummyVendor.customerId) === String(customer._id);

    if (!ownsVendor) {
      recordVendorPasscodeFailure(attemptKey);
      return res.status(401).json({ message: VENDOR_PASSCODE_AUTH_MESSAGE });
    }

    const ownerMatches = passcodeHash ? await bcrypt.compare(passcode, passcodeHash) : false;
    let staff = null;
    let staffMatches = false;
    if (configuredCredential?.subjectType === "STAFF" && configuredCredential?.passcodeHash) {
      [staff, staffMatches] = await Promise.all([
        VendorResource.findOne({
          _id: configuredCredential.subjectId,
          vendorId: dummyVendor._id,
          status: "Active",
        }).select("_id name role status dashboardPermissions").lean(),
        bcrypt.compare(passcode, configuredCredential.passcodeHash),
      ]);
    }

    if (!ownerMatches && (!staff || !staffMatches)) {
      recordVendorPasscodeFailure(attemptKey);
      return res.status(401).json({ message: VENDOR_PASSCODE_AUTH_MESSAGE });
    }

    clearVendorPasscodeFailures(attemptKey);

    const deviceInfo = req.headers["user-agent"] || "";
    const isStaff = !ownerMatches;
    const { session, token } = isStaff
      ? await createPrincipalSession({
          ownerCustomerId: customer._id,
          vendorId: dummyVendor._id,
          categoryId: categoryId || dummyVendor.categoryId || "",
          authMethod: "STAFF_PASSCODE",
          principalType: "STAFF",
          principalId: staff._id,
          actorName: staff.name || "Staff",
          actorDesignation: staff.role || "",
          credentialVersion: Number(configuredCredential.credentialVersion || 0),
          deviceInfo,
        })
      : await createVendorSessionForCustomer({
          customer,
          vendorId: dummyVendor._id,
          categoryId: categoryId || dummyVendor.categoryId || "",
          deviceInfo,
        });

    return res.json({
      message: "verified",
      customer: isStaff
        ? { _id: staff._id, displayName: staff.name || "Staff" }
        : customer,
      session: isStaff
        ? {
            _id: session._id,
            vendorId: session.vendorId,
            categoryId: session.categoryId,
            authMethod: session.authMethod,
            principalType: session.principalType,
            principalId: session.principalId,
            actorName: session.actorName,
            actorDesignation: session.actorDesignation,
            loginTime: session.loginTime,
            expiryTime: session.expiryTime,
            isActive: session.isActive,
            token,
          }
        : session,
      token,
      role: isStaff ? "staff" : "vendor",
      displayName: isStaff ? staff.name || "Staff" : dummyVendor.businessName || "Vendor",
      actor: isStaff
        ? { type: "STAFF", id: String(staff._id), name: staff.name || "Staff", designation: staff.role || "" }
        : { type: "OWNER", id: String(customer._id), name: customer.displayName || "Owner" },
      permissions: isStaff && Array.isArray(staff.dashboardPermissions)
        ? staff.dashboardPermissions.map(String)
        : undefined,
    });
  } catch (err) {
    if (err instanceof authenticationThrottleService.AuthenticationRateLimitError) {
      res.set("Retry-After", String(err.retryAfterSeconds));
      return res.status(429).json({
        message: err.message,
        code: err.code,
        retryAfterSeconds: err.retryAfterSeconds,
      });
    }
    console.error("POST /api/customers/vendor-passcode-login error:", err?.message || err);
    res.status(500).json({ message: "Failed to login with vendor passcode" });
  }
});

/* ---------------- 4b) Session status via JWT token ---------------- */
router.post("/session-status-token", async (req, res) => {
  logApi(req, res, "customer-session-status-token");
  try {
    const { token } = req.body || {};
    if (!token) return res.status(400).json({ message: "token required" });

    const result = await validateCustomerSession(token);
    if (result.ok) {
      return res.json({
        status: "active",
        loginTime: result.session.loginTime,
        expiryTime: result.session.expiryTime,
        deviceInfo: result.session.deviceInfo || "",
        principalType: result.principalType,
        permissions: result.principalType === "STAFF" ? result.dashboardPermissions : undefined,
      });
    }
    return res.json({ status: result.code || "no_session" });
  } catch (err) {
    console.error("POST /api/customers/session-status-token error:", err.message);
    res.status(500).json({ message: "Failed to load session status from token" });
  }
});

/* ---------------- 4c) Explicit logout via JWT token ---------------- */
router.post("/logout", async (req, res) => {
  logApi(req, res, "customer-logout-token");
  try {
    const { token } = req.body || {};
    if (!token) return res.status(400).json({ message: "token required" });

    let decoded;
    try {
      decoded = jwt.verify(token, getJwtSecret());
    } catch (e) {
      return res.status(400).json({ message: "Invalid token" });
    }

    const customerId = decoded.customerId;
    const sessionId = decoded.sessionId || null;
    if (!sessionId) return res.status(400).json({ message: "Invalid token payload" });

    const now = new Date();

    // Deactivate session if present
    try {
      if (sessionId) {
        await Session.updateOne({ _id: sessionId }, { $set: { isActive: false, expiryTime: now } });
      }
    } catch (sessErr) {
      console.error("Failed to deactivate session on logout:", sessErr?.message || sessErr);
    }

    // Update latest active LoginHistory for this user
    try {
      const hist = customerId
        ? await LoginHistory.findOne({ userId: customerId, status: "active" }).sort({ loginTime: -1 })
        : null;
      if (hist) {
        hist.logoutTime = now;
        hist.status = "expired";
        await hist.save();
      }
    } catch (histErr) {
      console.error("Failed to update LoginHistory on logout:", histErr?.message || histErr);
    }

    return res.json({ message: "logged_out" });
  } catch (err) {
    console.error("POST /api/customers/logout error:", err.message || err);
    res.status(500).json({ message: "Failed to logout" });
  }
});

/* ---------------- 2) Verify OTP ---------------- */
router.post("/verify-otp", otpVerifyLimiter, async (req, res) => {
  logApi(req, res, "verify-otp");
  try {
    const { countryCode, phone, otp, vendorId, categoryId, otpAttemptToken } = req.body;
    if (!countryCode || !phone || !otp) {
      return res.status(400).json({ message: "countryCode, phone and otp required" });
    }

    const mobile = buildFull(countryCode, phone);
    const deviceInfo = req.headers["user-agent"] || "";

    const verifyResp = await axios.post(
      "https://control.msg91.com/api/v5/otp/verify",
      { mobile, otp },
      {
        headers: { authkey: MSG91_AUTH, "Content-Type": "application/json" },
        timeout: 10000,
      }
    );

    if (verifyResp.data.type && verifyResp.data.type === "success") {
      let loginOtpAttempt = null;
      if (vendorId) {
        if (!otpAttemptToken) {
          return res.status(400).json({
            success: false,
            message: "OTP session expired. Please request a new OTP.",
          });
        }

        try {
          loginOtpAttempt = verifyLoginOtpAttemptToken({
            token: otpAttemptToken,
            vendorId,
            categoryId,
            mobile,
          });
        } catch (attemptErr) {
          return res.status(400).json({
            success: false,
            message: "OTP session expired. Please request a new OTP.",
          });
        }

        try {
          await deductOTP(vendorId, `login-otp:${loginOtpAttempt.jti}`);
        } catch (walletErr) {
          return res.status(400).json({
            success: false,
            message: LOGIN_OTP_WALLET_MESSAGE,
          });
        }
      }

      // create customer if not exists
      const fullNumber = mobile;
      let customer = await Customer.findOne({ fullNumber });
      if (!customer) {
        customer = new Customer({ countryCode, phone, fullNumber });
        await customer.save();
      }

      // Determine role based on DummyVendor linkage (business account),
      // scoped to the current category when available so that a vendor
      // from another category does not appear as vendor here.
      let role = "guest";
      let displayName = "Guest";
      try {
        const vendorQuery = { customerId: customer._id };
        if (categoryId) {
          vendorQuery.categoryId = categoryId;
        }
        const dummyVendor = await DummyVendor.findOne(vendorQuery).lean();
        if (dummyVendor && dummyVendor.businessName) {
          role = "vendor";
          displayName = dummyVendor.businessName;
        }
      } catch (roleErr) {
        console.error(
          "Failed to resolve vendor role for customer",
          customer._id.toString(),
          roleErr?.message || roleErr
        );
      }

      // Session management: create a new session using app-config validity
      try {
        const { session, token } = await createVendorSessionForCustomer({
          customer,
          vendorId,
          categoryId,
          deviceInfo,
          authMethod: "OTP",
        });

        return res.json({ message: "verified", customer, session, token, role, displayName });
      } catch (sessionErr) {
        console.error("Session creation error after OTP verify:", sessionErr?.message || sessionErr);
        // Still return verified customer even if session logic fails
        return res.json({ message: "verified", customer, role, displayName });
      }
    }

    return res.status(400).json({ message: verifyResp.data.message || "OTP verify failed" });
  } catch (err) {
    console.error("verify-otp failed", {
      code: err?.code || "",
      providerStatus: err?.response?.status || null,
    });
    res.status(500).json({ message: "Failed to verify OTP" });
  }
});

router.post("/scope-session", requireCustomerSession, async (req, res) => {
  logApi(req, res, "scope-session");
  try {
    const customerId = String(req.auth?.customerId || "").trim();
    const vendorId = String(req.body?.vendorId || "").trim();
    const categoryId = String(req.body?.categoryId || "").trim();

    if (req.auth?.principalType !== "OWNER") {
      return res.status(403).json({ message: "Vendor owner session required" });
    }

    if (!customerId || !vendorId) {
      return res.status(400).json({ message: "vendorId is required" });
    }

    let ownsVendor = false;
    const vendor = await Vendor.findOne({ _id: vendorId, customerId }).select("_id").lean();
    if (vendor) {
      ownsVendor = true;
    } else {
      const dummyVendor = await DummyVendor.findOne({ _id: vendorId, customerId })
        .select("_id categoryId")
        .lean();
      if (dummyVendor) {
        ownsVendor = true;
      }
    }

    if (!ownsVendor) {
      return res.status(403).json({ message: "Vendor owner session required" });
    }

    const deviceInfo = req.headers["user-agent"] || "";
    const { session, token } = await createPrincipalSession({
      ownerCustomerId: customerId,
      vendorId,
      categoryId,
      authMethod: req.auth?.authMethod || "UNKNOWN",
      principalType: "OWNER",
      principalId: customerId,
      actorName: req.auth?.session?.actorName || "Owner",
      deviceInfo,
    });

    return res.json({
      message: "session_scoped",
      token,
      session: {
        _id: session._id,
        userId: session.userId,
        vendorId: session.vendorId,
        categoryId: session.categoryId,
        loginTime: session.loginTime,
        expiryTime: session.expiryTime,
      },
    });
  } catch (err) {
    console.error("scope-session error:", err?.message || err);
    return res.status(500).json({ message: "Failed to scope session" });
  }
});

router.get("/session-context", requireCustomerSession, async (req, res) => {
  logApi(req, res, "session-context");
  try {
    const customerId = String(req.auth?.customerId || "").trim();
    const scopedVendorId = String(req.auth?.vendorId || "").trim();
    const scopedCategoryId = String(req.auth?.categoryId || "").trim();
    const principalType = String(req.auth?.principalType || "OWNER").trim();
    const principalId = String(req.auth?.principalId || "").trim();

    if (principalType === "STAFF") {
      const [staff, vendor] = await Promise.all([
        VendorResource.findOne({ _id: principalId, vendorId: scopedVendorId, status: "Active" })
          .select("_id name role dashboardPermissions")
          .lean(),
        DummyVendor.findById(scopedVendorId)
          .select("_id businessName categoryId status subdomain customDomain")
          .lean(),
      ]);
      if (!staff || !vendor) return res.status(401).json({ message: "Session invalid or expired" });
      return res.json({
        customer: null,
        role: "staff",
        displayName: staff.name || "Staff",
        actor: {
          type: "STAFF",
          id: String(staff._id),
          name: staff.name || "Staff",
          designation: staff.role || "",
        },
        permissions: Array.isArray(staff.dashboardPermissions)
          ? staff.dashboardPermissions.map(String)
          : [],
        vendor: {
          _id: String(vendor._id),
          businessName: vendor.businessName || "",
          categoryId: vendor.categoryId ? String(vendor.categoryId) : scopedCategoryId,
          status: vendor.status || "",
          subdomain: vendor.subdomain || "",
          customDomain: vendor.customDomain || "",
        },
      });
    }

    if (!customerId) {
      return res.status(400).json({ message: "Invalid customer session" });
    }

    const customer = await Customer.findById(customerId)
      .select("_id countryCode phone fullNumber displayName")
      .lean();

    if (!customer) {
      return res.status(404).json({ message: "Customer not found" });
    }

    let vendor = null;
    if (scopedVendorId) {
      vendor = await DummyVendor.findOne({ _id: scopedVendorId, customerId })
        .select("_id businessName categoryId status subdomain customDomain")
        .lean();
    }

    if (!vendor) {
      vendor = await DummyVendor.findOne({ customerId })
        .sort({ updatedAt: -1, createdAt: -1 })
        .select("_id businessName categoryId status subdomain customDomain")
        .lean();
    }

    const role = vendor ? "vendor" : "guest";
    const displayName = vendor?.businessName || "Guest";
    const session = req.auth?.session || {};
    const actorType = principalType === "ADMIN" ? "ADMIN" : "OWNER";
    const actorName = actorType === "ADMIN"
      ? String(session.actorName || "YNOT Admin").trim() || "YNOT Admin"
      : String(session.actorName || customer.displayName || "Owner").trim() || "Owner";

    return res.json({
      customer,
      role,
      displayName,
      actor: {
        type: actorType,
        id: String(session.actorId || principalId || customerId),
        name: actorName,
        designation: actorType === "ADMIN"
          ? "YNOT Admin"
          : String(session.actorDesignation || "Owner").trim() || "Owner",
      },
      vendor: vendor
        ? {
            _id: String(vendor._id),
            businessName: vendor.businessName || "",
            categoryId: vendor.categoryId ? String(vendor.categoryId) : scopedCategoryId,
            status: vendor.status || "",
            subdomain: vendor.subdomain || "",
            customDomain: vendor.customDomain || "",
          }
        : null,
    });
  } catch (err) {
    console.error("session-context error:", err?.message || err);
    return res.status(500).json({ message: "Failed to load session context" });
  }
});

/* ---------------- 3) List customers ---------------- */
router.get("/", requireAdminAuth, async (req, res) => {
  logApi(req, res, "list-customers");
  try {
    const customers = await loadAdminCustomersWithBusinesses();
    res.json(customers);
  } catch (err) {
    console.error("GET /api/customers error:", err.message);
    res.status(500).json({ message: "Server error" });
  }
});

/* ---------------- 4) Current session status for a customer ---------------- */
router.get("/:id/session-status", requireCustomerSelfOrAdmin(), async (req, res) => {
  logApi(req, res, "customer-session-status");
  try {
    const { id } = req.params;
    const { vendorId, categoryId } = req.query;
    if (!id) return res.status(400).json({ message: "Customer id required" });

    const now = new Date();
    const filter = { userId: id, isActive: true };
    if (vendorId) filter.vendorId = String(vendorId);
    if (categoryId) filter.categoryId = String(categoryId);

    const session = await Session.findOne(filter)
      .sort({ loginTime: -1 })
      .lean();

    if (!session) {
      return res.json({ status: "no_session" });
    }

    if (session.expiryTime && new Date(session.expiryTime) > now) {
      return res.json({
        status: "active",
        loginTime: session.loginTime,
        expiryTime: session.expiryTime,
        deviceInfo: session.deviceInfo || "",
      });
    }

    // Expired session: move to login history if not already recorded, then deactivate
    const existing = await LoginHistory.findOne({
      userId: id,
      loginTime: session.loginTime,
      expiryTime: session.expiryTime,
    }).lean();

    if (!existing) {
      await LoginHistory.create({
        userId: id,
        loginTime: session.loginTime,
        expiryTime: session.expiryTime,
        deviceInfo: session.deviceInfo || "",
        status: "expired",
      });
    }

    await Session.updateOne({ _id: session._id }, { $set: { isActive: false } });
    return res.json({ status: "expired" });
  } catch (err) {
    console.error("GET /api/customers/:id/session-status error:", err.message);
    res.status(500).json({ message: "Failed to load session status" });
  }
});

/* ---------------- 5) Login history for a customer ---------------- */
router.get("/:id/login-history", requireCustomerSelfOrAdmin(), async (req, res) => {
  logApi(req, res, "customer-login-history");
  try {
    const { id } = req.params;
    if (!id) return res.status(400).json({ message: "Customer id required" });

    const now = new Date();

    // Normalize any LoginHistory rows that are still marked active but already past expiry
    try {
      const staleHistory = await LoginHistory.find({
        userId: id,
        status: "active",
      });
      for (const h of staleHistory) {
        if (h.expiryTime && new Date(h.expiryTime) <= now) {
          h.status = "expired";
          if (!h.logoutTime) h.logoutTime = h.expiryTime;
          await h.save();
        }
      }
    } catch (histErr) {
      console.error("Failed to normalize login history rows:", histErr?.message || histErr);
    }

    // Move all expired active sessions for this user into LoginHistory and deactivate them.
    const activeSessions = await Session.find({ userId: id, isActive: true }).lean();

    for (const s of activeSessions) {
      if (s.expiryTime && new Date(s.expiryTime) <= now) {
        const exists = await LoginHistory.findOne({
          userId: id,
          loginTime: s.loginTime,
          expiryTime: s.expiryTime,
        }).lean();

        if (!exists) {
          await LoginHistory.create({
            userId: id,
            loginTime: s.loginTime,
            expiryTime: s.expiryTime,
            logoutTime: s.expiryTime,
            deviceInfo: s.deviceInfo || "",
            status: "expired",
          });
        }

        await Session.updateOne({ _id: s._id }, { $set: { isActive: false } });
      }
    }

    // Reload history after normalizing expired sessions. This already contains
    // both active and expired entries because we create a LoginHistory row on
    // each login and update it on logout/expiry.
    const history = await LoginHistory.find({ userId: id })
      .sort({ loginTime: -1 })
      .lean();

    res.json(history);
  } catch (err) {
    console.error("GET /api/customers/:id/login-history error:", err.message);
    res.status(500).json({ message: "Failed to load login history" });
  }
});

module.exports = router;
