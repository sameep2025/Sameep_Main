const express = require("express");
const mongoose = require("mongoose");
const router = express.Router();

const billingController = require("../controllers/billingController");
const billingSettlementController = require("../controllers/billingSettlementController");
const membershipBillingPreviewController = require("../controllers/membershipBillingPreviewController");
const BillingSession = require("../models/BillingSession");
const {
  requireVendorAccessFromExistingAuth,
} = require("../utils/vendorWriteAuth");
const {
  attachBillingOperator,
} = require("../services/billingOperatorAttributionService");
const { otpRequestLimiter, otpVerifyLimiter } = require("../utils/securityLimiters");

async function resolveBillVendorId(req) {
  const id = req.params.billingSessionId || req.params.id || req.params.billId;
  if (!id || !mongoose.Types.ObjectId.isValid(id)) return "";
  const bill = await BillingSession.findById(id).select("vendorId").lean();
  return bill?.vendorId || "";
}

function resolveVendorQueryId(req) {
  return req.query?.vendorId || "";
}

function resolveVendorBodyOrQueryId(req) {
  return req.body?.vendorId || req.query?.vendorId || "";
}

const UNRESOLVED_BILL_VENDOR_ID = "unresolved-billing-session";

async function resolveBillVendorIdFromBody(req) {
  const id = req.body?.billingId;
  if (!id || !mongoose.Types.ObjectId.isValid(id)) return UNRESOLVED_BILL_VENDOR_ID;
  const bill = await BillingSession.findById(id).select("vendorId").lean();
  return bill?.vendorId || UNRESOLVED_BILL_VENDOR_ID;
}

router.post(
  "/create",
  requireVendorAccessFromExistingAuth((req) => req.body?.vendorId),
  billingController.createBillingSession
);
router.post(
  "/update",
  requireVendorAccessFromExistingAuth(resolveBillVendorIdFromBody),
  billingController.updateBillingCart
);
router.post(
  "/membership-preview",
  requireVendorAccessFromExistingAuth(resolveVendorBodyOrQueryId),
  membershipBillingPreviewController.previewMembershipDiscount
);
router.get("/public/code/:code", billingController.getPublicBillDetailsByCode);
router.get("/public/:id", billingController.getPublicBillDetails);
router.get(
  "/walk-in/recent",
  requireVendorAccessFromExistingAuth(resolveVendorQueryId),
  billingController.getRecentPhoneLessWalkInBills
);
router.get(
  "/outstanding",
  requireVendorAccessFromExistingAuth(resolveVendorQueryId),
  billingSettlementController.listOutstandingBills
);
router.get(
  "/:billingSessionId/settlement",
  requireVendorAccessFromExistingAuth(resolveBillVendorId),
  billingSettlementController.getBillSettlement
);
router.post(
  "/:billingSessionId/payments",
  requireVendorAccessFromExistingAuth(resolveBillVendorId),
  attachBillingOperator,
  billingSettlementController.collectBillPayment
);
router.get(
  "/:billingSessionId/vendor-detail",
  requireVendorAccessFromExistingAuth(resolveBillVendorId),
  billingController.getVendorHistoricalBillDetails
);
router.post(
  "/:billingSessionId/resend-whatsapp",
  requireVendorAccessFromExistingAuth(resolveBillVendorId),
  billingController.resendHistoricalBillWhatsapp
);
router.post(
  "/:billingSessionId/cancel/request-otp",
  requireVendorAccessFromExistingAuth(resolveBillVendorId),
  otpRequestLimiter,
  billingController.requestCancelBillOtp
);
router.post(
  "/:billingSessionId/cancel/vendor-confirm",
  requireVendorAccessFromExistingAuth(resolveBillVendorId),
  billingController.cancelPhoneLessWalkInBillByVendor
);
router.post(
  "/:billingSessionId/cancel/verify-otp",
  requireVendorAccessFromExistingAuth(resolveBillVendorId),
  otpVerifyLimiter,
  billingController.verifyCancelBillOtp
);
router.get(
  "/:id",
  requireVendorAccessFromExistingAuth(resolveBillVendorId),
  billingController.getBillingSession
);

router.post(
  "/request-otp",
  requireVendorAccessFromExistingAuth(resolveBillVendorIdFromBody),
  otpRequestLimiter,
  billingController.requestRedeemOTP
);
router.post(
  "/verify-otp",
  requireVendorAccessFromExistingAuth(resolveBillVendorIdFromBody),
  otpVerifyLimiter,
  billingController.verifyRedeemOTP
);

router.post(
  "/complete",
  requireVendorAccessFromExistingAuth(resolveBillVendorIdFromBody),
  attachBillingOperator,
  billingController.completeBillingSession
);

module.exports = router;
