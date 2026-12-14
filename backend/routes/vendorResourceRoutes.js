const express = require("express");
const router = express.Router();

const {
  getVendorResources,
  createVendorResource,
  updateVendorResource,
  deleteVendorResource,
  getStaffIncentivePlans,
  upsertStaffIncentivePlan,
  getStaffSalesEligibility,
  upsertStaffSalesEligibility,
  configureStaffQuickLoginPasscode,
  removeStaffQuickLoginPasscode,
  getDashboardPermissionRegistry,
  getStaffAccessPermissions,
  updateStaffAccessPermissions,
} = require("../controllers/vendorResourceController");
const VendorResource = require("../models/VendorResource");
const {
  requireVendorBodyWriteAccess,
  requireOwnedDocumentVendorAccess,
  requireVendorAccessFromExistingAuth,
  requireVendorSessionAuthMethod,
  requireOwnerOrAdminVendorSession,
} = require("../utils/vendorWriteAuth");
const { requireCustomerSession } = require("../utils/authMiddleware");

const requireStaffCredentialManager = requireVendorSessionAuthMethod(
  "OTP",
  "ADMIN_IMPERSONATION"
);

router.get(
  "/incentive-settings",
  requireVendorAccessFromExistingAuth((req) => req.query.vendorId),
  getStaffSalesEligibility
);
router.put("/incentive-settings", requireVendorBodyWriteAccess(), upsertStaffSalesEligibility);
router.get("/access-permissions/registry", requireCustomerSession, getDashboardPermissionRegistry);
router.get("/", getVendorResources);
router.post("/", requireVendorBodyWriteAccess(), createVendorResource);
router.get(
  "/:id/access-permissions",
  requireOwnedDocumentVendorAccess(VendorResource),
  requireOwnerOrAdminVendorSession,
  getStaffAccessPermissions
);
router.put(
  "/:id/access-permissions",
  requireOwnedDocumentVendorAccess(VendorResource),
  requireOwnerOrAdminVendorSession,
  updateStaffAccessPermissions
);
router.put(
  "/:id/quick-login-passcode",
  requireOwnedDocumentVendorAccess(VendorResource),
  requireStaffCredentialManager,
  configureStaffQuickLoginPasscode
);
router.delete(
  "/:id/quick-login-passcode",
  requireOwnedDocumentVendorAccess(VendorResource),
  requireStaffCredentialManager,
  removeStaffQuickLoginPasscode
);
router.get(
  "/:id/incentive-plans",
  requireOwnedDocumentVendorAccess(VendorResource),
  getStaffIncentivePlans
);
router.put(
  "/:id/incentive-plans/:month",
  requireOwnedDocumentVendorAccess(VendorResource),
  upsertStaffIncentivePlan
);
router.put("/:id", requireOwnedDocumentVendorAccess(VendorResource), updateVendorResource);
router.delete("/:id", requireOwnedDocumentVendorAccess(VendorResource), deleteVendorResource);
router.put("/:id/activate", requireOwnedDocumentVendorAccess(VendorResource), async (req, res) => {
  try {
    const resource = await VendorResource.findByIdAndUpdate(
      req.params.id,
      { status: "Active" },
      { new: true }
    );

    res.json(resource);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
