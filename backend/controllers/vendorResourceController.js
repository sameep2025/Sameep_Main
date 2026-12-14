const mongoose = require("mongoose");
const VendorResource = require("../models/VendorResource");
const StaffIncentivePlan = require("../models/StaffIncentivePlan");
const StaffSalesEligibilityPlan = require("../models/StaffSalesEligibilityPlan");
const { getTokenFromRequest } = require("../utils/authMiddleware");
const { validateVendorRequestFromExistingAuth } = require("../utils/vendorWriteAuth");
const {
  VendorQuickLoginCredentialError,
  configureStaffPasscode,
  configuredStaffResourceIds,
  removeStaffPasscode,
} = require("../services/vendorQuickLoginCredentialService");
const { revokePrincipalSessions } = require("../services/vendorPrincipalSessionService");
const {
  publicPermissionRegistry,
  validatePermissionIds,
} = require("../services/dashboardPermissionRegistry");
const {
  StaffIncentiveValidationError,
  firstApplicableByResource,
  firstUpcomingByResource,
  firstUpcomingPlan,
  getCurrentIstMonthKey,
  moneyToPaise,
  percentageToBps,
  serializeEligibility,
  serializePlan,
  validateCurrentEffectiveMonth,
} = require("../services/staffIncentiveService");

function toPublicResource(resource) {
  const row = typeof resource?.toObject === "function" ? resource.toObject() : resource || {};
  return {
    _id: row._id,
    name: row.name || "",
    role: row.role || "",
    status: row.status || "Active",
    showInBillingStylistSelection: row.showInBillingStylistSelection !== false,
  };
}

function readBillingStylistSelection(value) {
  if (value === undefined) return undefined;
  if (typeof value !== "boolean") {
    const error = new Error("Show in Billing & Appointments must be true or false");
    error.statusCode = 400;
    throw error;
  }
  return value;
}

exports.getVendorResources = async (req, res) => {
  try {
    const vendorId = String(req.query?.vendorId || "").trim();
    if (!mongoose.Types.ObjectId.isValid(vendorId)) {
      return res.status(400).json({ message: "Valid vendorId required" });
    }

    const hasAuthToken = Boolean(getTokenFromRequest(req));
    let access = null;
    if (hasAuthToken) {
      access = await validateVendorRequestFromExistingAuth(req, vendorId);
      if (!access.ok) {
        return res.status(access.status || 403).json({ message: access.message || "Vendor access denied" });
      }
    }

    const match = { vendorId };
    if (!hasAuthToken) match.status = "Active";
    const query = VendorResource.find(match).sort({ createdAt: -1 });
    if (!hasAuthToken) query.select("name role status showInBillingStylistSelection");
    const resources = await query;

    if (hasAuthToken) {
      if (access?.authType === "staff" && access.permissionId !== "staff") {
        return res.json(resources.map(toPublicResource));
      }
      const currentMonth = getCurrentIstMonthKey();
      const plans = await StaffIncentivePlan.find({ vendorId })
        .sort({ effectiveMonth: -1, updatedAt: -1 })
        .lean();
      const currentPlans = firstApplicableByResource(
        plans.filter((plan) => plan.effectiveMonth <= currentMonth)
      );
      const upcomingPlans = firstUpcomingByResource(plans, currentMonth);
      const configuredResourceIds = await configuredStaffResourceIds(vendorId);
      return res.json(resources.map((resource) => {
        const row = {
          ...(typeof resource?.toObject === "function" ? resource.toObject() : resource),
          quickLoginPasscodeConfigured: configuredResourceIds.has(String(resource._id)),
          incentivePlan: serializePlan(currentPlans.get(String(resource._id)) || null),
          upcomingIncentivePlan: serializePlan(upcomingPlans.get(String(resource._id)) || null),
          effectiveMonth: currentMonth,
        };
        if (access?.authType === "staff") {
          delete row.dashboardPermissions;
          delete row.quickLoginPasscodeConfigured;
        }
        return row;
      }));
    }

    res.json(resources.map(toPublicResource));
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

exports.getDashboardPermissionRegistry = async (_req, res) => {
  return res.json({ groups: publicPermissionRegistry() });
};

exports.getStaffAccessPermissions = async (req, res) => {
  try {
    const resource = await VendorResource.findOne({
      _id: req.params.id,
      vendorId: req.vendorWriteAuth.vendorId,
    }).select("_id name role status dashboardPermissions").lean();
    if (!resource) return res.status(404).json({ message: "Staff member not found" });
    const { permissions } = validatePermissionIds(resource.dashboardPermissions);
    return res.json({
      staff: {
        id: String(resource._id),
        name: resource.name || "",
        designation: resource.role || "",
        status: resource.status || "Inactive",
      },
      permissions,
    });
  } catch (error) {
    return res.status(500).json({ message: "Failed to load staff access" });
  }
};

exports.updateStaffAccessPermissions = async (req, res) => {
  try {
    if (!Array.isArray(req.body?.permissions)) {
      return res.status(400).json({ message: "permissions must be an array" });
    }
    const { permissions, invalid } = validatePermissionIds(req.body.permissions);
    if (invalid.length) {
      return res.status(400).json({
        message: "One or more screen permissions are invalid",
        code: "invalid_dashboard_permissions",
        invalid,
      });
    }
    const resource = await VendorResource.findOneAndUpdate(
      { _id: req.params.id, vendorId: req.vendorWriteAuth.vendorId },
      { $set: { dashboardPermissions: permissions } },
      { new: true, runValidators: true }
    ).select("_id name role status dashboardPermissions").lean();
    if (!resource) return res.status(404).json({ message: "Staff member not found" });
    return res.json({
      staff: {
        id: String(resource._id),
        name: resource.name || "",
        designation: resource.role || "",
        status: resource.status || "Inactive",
      },
      permissions: resource.dashboardPermissions || [],
    });
  } catch (error) {
    return res.status(500).json({ message: "Failed to update staff access" });
  }
};

function sendIncentiveError(res, error) {
  if (error instanceof StaffIncentiveValidationError) {
    return res.status(error.statusCode || 400).json({ message: error.message, code: error.code });
  }
  if (error?.code === 11000) {
    return res.status(409).json({ message: "An incentive configuration already exists for this month" });
  }
  console.error("Staff incentive configuration error:", error);
  return res.status(500).json({ message: "Failed to save staff incentive configuration" });
}

function credentialActor(req) {
  const session = req.vendorSessionAuth?.session || {};
  const authMethod = String(req.vendorSessionAuth?.authMethod || session.authMethod || "").trim();
  if (authMethod === "ADMIN_IMPERSONATION") {
    return {
      actorType: "ADMIN",
      actorId: String(session.actorId || "").trim(),
    };
  }
  return {
    actorType: "OWNER",
    actorId: String(req.vendorSessionAuth?.customerId || session.actorId || "").trim(),
  };
}

function sendCredentialError(res, error) {
  if (error instanceof VendorQuickLoginCredentialError) {
    return res.status(error.statusCode || 400).json({
      success: false,
      code: error.code,
      message: error.message,
    });
  }
  console.error("Staff quick-login credential error:", error?.message || error);
  return res.status(500).json({
    success: false,
    code: "staff_credential_save_failed",
    message: "Failed to update staff Quick Login passcode",
  });
}

exports.configureStaffQuickLoginPasscode = async (req, res) => {
  try {
    const resource = req.vendorOwnedDocument;
    if (!resource) return res.status(404).json({ message: "Staff member not found" });
    const result = await configureStaffPasscode({
      vendorId: resource.vendorId,
      resourceId: resource._id,
      passcode: req.body?.passcode,
      actor: credentialActor(req),
    });
    return res.json({ success: true, quickLoginPasscodeConfigured: result.configured });
  } catch (error) {
    return sendCredentialError(res, error);
  }
};

exports.removeStaffQuickLoginPasscode = async (req, res) => {
  try {
    const resource = req.vendorOwnedDocument;
    if (!resource) return res.status(404).json({ message: "Staff member not found" });
    await removeStaffPasscode({
      vendorId: resource.vendorId,
      resourceId: resource._id,
      actor: credentialActor(req),
    });
    return res.json({ success: true, quickLoginPasscodeConfigured: false });
  } catch (error) {
    return sendCredentialError(res, error);
  }
};

exports.getStaffIncentivePlans = async (req, res) => {
  try {
    const resource = req.vendorOwnedDocument;
    if (!resource) return res.status(404).json({ message: "Staff member not found" });
    const plans = await StaffIncentivePlan.find({
      vendorId: resource.vendorId,
      resourceId: req.params.id,
    }).sort({ effectiveMonth: -1 }).lean();
    return res.json({
      plans: plans.map(serializePlan),
      effectiveMonth: getCurrentIstMonthKey(),
    });
  } catch (error) {
    return sendIncentiveError(res, error);
  }
};

exports.upsertStaffIncentivePlan = async (req, res) => {
  try {
    const resource = req.vendorOwnedDocument;
    if (!resource) return res.status(404).json({ message: "Staff member not found" });
    const effectiveMonth = validateCurrentEffectiveMonth(req.params.month);
    const update = {
      monthlySalaryPaise: moneyToPaise(req.body?.monthlySalary, "monthlySalary"),
      monthlySalesTargetPaise: moneyToPaise(req.body?.monthlySalesTarget, "monthlySalesTarget"),
      incentiveRateBps: percentageToBps(req.body?.incentivePercentage),
    };
    const plan = await StaffIncentivePlan.findOneAndUpdate(
      { vendorId: resource.vendorId, resourceId: req.params.id, effectiveMonth },
      { $set: update },
      { new: true, upsert: true, runValidators: true, setDefaultsOnInsert: true }
    );
    return res.json({ plan: serializePlan(plan), effectiveMonth: getCurrentIstMonthKey() });
  } catch (error) {
    return sendIncentiveError(res, error);
  }
};

exports.getStaffSalesEligibility = async (req, res) => {
  try {
    const vendorId = req.vendorWriteAuth.vendorId;
    const currentMonth = getCurrentIstMonthKey();
    const plans = await StaffSalesEligibilityPlan.find({ vendorId })
      .sort({ effectiveMonth: -1, updatedAt: -1 })
      .lean();
    const current = plans.find((plan) => plan.effectiveMonth <= currentMonth) || null;
    const upcoming = firstUpcomingPlan(plans, currentMonth);
    return res.json({
      current: serializeEligibility(current, currentMonth),
      upcoming: upcoming ? serializeEligibility(upcoming) : null,
      effectiveMonth: currentMonth,
    });
  } catch (error) {
    return sendIncentiveError(res, error);
  }
};

exports.upsertStaffSalesEligibility = async (req, res) => {
  try {
    const vendorId = req.vendorWriteAuth.vendorId;
    const effectiveMonth = validateCurrentEffectiveMonth(req.body?.effectiveMonth);
    if (typeof req.body?.includeServiceSales !== "boolean" ||
        typeof req.body?.includeRetailProductSales !== "boolean") {
      throw new StaffIncentiveValidationError(
        "Both eligible-sales settings must be true or false",
        "invalid_sales_eligibility"
      );
    }
    const plan = await StaffSalesEligibilityPlan.findOneAndUpdate(
      { vendorId, effectiveMonth },
      {
        $set: {
          includeServiceSales: req.body.includeServiceSales,
          includeRetailProductSales: req.body.includeRetailProductSales,
        },
      },
      { new: true, upsert: true, runValidators: true, setDefaultsOnInsert: true }
    );
    return res.json({ plan: serializeEligibility(plan), effectiveMonth: getCurrentIstMonthKey() });
  } catch (error) {
    return sendIncentiveError(res, error);
  }
};

exports.createVendorResource = async (req, res) => {
  try {
    const { vendorId, name, role, phone } = req.body;
    const showInBillingStylistSelection = readBillingStylistSelection(
      req.body?.showInBillingStylistSelection
    );

    const resource = new VendorResource({
      vendorId,
      name,
      role,
      phone,
      ...(showInBillingStylistSelection === undefined
        ? {}
        : { showInBillingStylistSelection }),
    });

    await resource.save();

    res.json(resource);
  } catch (err) {
    res.status(err.statusCode || 500).json({ message: err.message });
  }
};

exports.updateVendorResource = async (req, res) => {
  try {
    const { id } = req.params;
    const safeUpdates = {};
    for (const field of ["name", "role", "phone", "status"]) {
      if (req.body?.[field] !== undefined) safeUpdates[field] = req.body[field];
    }
    const showInBillingStylistSelection = readBillingStylistSelection(
      req.body?.showInBillingStylistSelection
    );
    if (showInBillingStylistSelection !== undefined) {
      safeUpdates.showInBillingStylistSelection = showInBillingStylistSelection;
    }

    const resource = await VendorResource.findByIdAndUpdate(id, safeUpdates, {
      new: true,
      runValidators: true,
    });

    if (resource && resource.status === "Inactive") {
      await revokePrincipalSessions({
        vendorId: resource.vendorId,
        principalType: "STAFF",
        principalId: resource._id,
      });
    }

    res.json(resource);
  } catch (err) {
    res.status(err.statusCode || 500).json({ message: err.message });
  }
};

exports.deleteVendorResource = async (req, res) => {
  try {
    const { id } = req.params;

    const resource = await VendorResource.findByIdAndDelete(id);
    if (resource) {
      await revokePrincipalSessions({
        vendorId: resource.vendorId,
        principalType: "STAFF",
        principalId: resource._id,
      });
    }

    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};
