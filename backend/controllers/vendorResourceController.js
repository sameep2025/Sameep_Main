const mongoose = require("mongoose");
const VendorResource = require("../models/VendorResource");
const StaffIncentivePlan = require("../models/StaffIncentivePlan");
const StaffSalesEligibilityPlan = require("../models/StaffSalesEligibilityPlan");
const { getTokenFromRequest } = require("../utils/authMiddleware");
const { validateVendorRequestFromExistingAuth } = require("../utils/vendorWriteAuth");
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
  };
}

exports.getVendorResources = async (req, res) => {
  try {
    const vendorId = String(req.query?.vendorId || "").trim();
    if (!mongoose.Types.ObjectId.isValid(vendorId)) {
      return res.status(400).json({ message: "Valid vendorId required" });
    }

    const hasAuthToken = Boolean(getTokenFromRequest(req));
    if (hasAuthToken) {
      const access = await validateVendorRequestFromExistingAuth(req, vendorId);
      if (!access.ok) {
        return res.status(access.status || 403).json({ message: access.message || "Vendor access denied" });
      }
    }

    const match = { vendorId };
    if (!hasAuthToken) match.status = "Active";
    const query = VendorResource.find(match).sort({ createdAt: -1 });
    if (!hasAuthToken) query.select("name role status");
    const resources = await query;

    if (hasAuthToken) {
      const currentMonth = getCurrentIstMonthKey();
      const plans = await StaffIncentivePlan.find({ vendorId })
        .sort({ effectiveMonth: -1, updatedAt: -1 })
        .lean();
      const currentPlans = firstApplicableByResource(
        plans.filter((plan) => plan.effectiveMonth <= currentMonth)
      );
      const upcomingPlans = firstUpcomingByResource(plans, currentMonth);
      return res.json(resources.map((resource) => ({
        ...(typeof resource?.toObject === "function" ? resource.toObject() : resource),
        incentivePlan: serializePlan(currentPlans.get(String(resource._id)) || null),
        upcomingIncentivePlan: serializePlan(upcomingPlans.get(String(resource._id)) || null),
        effectiveMonth: currentMonth,
      })));
    }

    res.json(resources.map(toPublicResource));
  } catch (err) {
    res.status(500).json({ message: err.message });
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

    const resource = new VendorResource({
      vendorId,
      name,
      role,
      phone,
    });

    await resource.save();

    res.json(resource);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

exports.updateVendorResource = async (req, res) => {
  try {
    const { id } = req.params;
    const safeUpdates = {};
    for (const field of ["name", "role", "phone", "status"]) {
      if (req.body?.[field] !== undefined) safeUpdates[field] = req.body[field];
    }

    const resource = await VendorResource.findByIdAndUpdate(id, safeUpdates, {
      new: true,
      runValidators: true,
    });

    res.json(resource);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

exports.deleteVendorResource = async (req, res) => {
  try {
    const { id } = req.params;

    await VendorResource.findByIdAndDelete(id);

    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};
