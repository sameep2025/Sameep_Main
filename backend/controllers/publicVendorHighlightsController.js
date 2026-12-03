const mongoose = require("mongoose");
const DummyVendor = require("../models/DummyVendor");
const LoyaltyLedger = require("../models/LoyaltyLedger");
const MembershipPlan = require("../models/MembershipPlan");
const VendorCustomPackage = require("../models/VendorCustomPackage");
const VendorLoyaltyRule = require("../models/VendorLoyaltyRule");
const VendorMenuNode = require("../models/VendorMenuNode");
const VendorPriceNode = require("../models/VendorPriceNode");
const { isPrepaidMembershipWalletEnabled } = require("../services/prepaidMembershipCapability");
const { isOfferCurrentlyValid } = require("../utils/offerValidity");

const HIGHLIGHTS_CACHE_TTL_MS = 60 * 1000;
const MAX_OFFERS = 12;
const highlightsCache = new Map();
const PUBLIC_PLAN_TYPES = ["DISCOUNT", "PREPAID_VALUE", "PREPAID_SESSIONS"];
const PLAN_TYPE_LABELS = {
  DISCOUNT: "Discount Membership",
  PREPAID_VALUE: "Prepaid Wallet",
  PREPAID_SESSIONS: "Prepaid Package",
};
const VALIDITY_LABELS = {
  MONTHLY: "1 month",
  QUARTERLY: "3 months",
  HALF_YEARLY: "6 months",
  ANNUAL: "1 year",
};

function isValidObjectId(value) {
  return mongoose.Types.ObjectId.isValid(String(value || ""));
}

function normalizeText(value) {
  return String(value || "").trim();
}

function formatCurrency(value) {
  const amount = Number(value || 0);
  return `₹${amount.toLocaleString("en-IN", {
    maximumFractionDigits: Number.isInteger(amount) ? 0 : 2,
  })}`;
}

function buildPublicMembershipBenefits(plan) {
  if (plan.planType === "DISCOUNT") {
    const benefits = [`${Number(plan.discountPercentage || 0)}% discount on eligible services`];
    if (Number(plan.minimumBillAmount || 0) > 0) {
      benefits.push(`Valid on bills of ${formatCurrency(plan.minimumBillAmount)} or more`);
    }
    return benefits;
  }

  if (plan.planType === "PREPAID_VALUE") {
    const prepaidValue = Number(plan.prepaidValueConfig?.prepaidValue || 0);
    const bonusValue = Number(plan.prepaidValueConfig?.bonusValue || 0);
    const benefits = [`Pay ${formatCurrency(plan.sellingPrice)} and use ${formatCurrency(prepaidValue)}`];
    if (bonusValue > 0) benefits.push(`Includes ${formatCurrency(bonusValue)} bonus value`);
    return benefits;
  }

  const paidQuantity = Number(plan.prepaidSessionsConfig?.paidQuantity || 0);
  const creditedQuantity = Number(plan.prepaidSessionsConfig?.creditedQuantity || 0);
  const bonusQuantity = Math.max(creditedQuantity - paidQuantity, 0);
  const benefits = [`Pay for ${paidQuantity} session${paidQuantity === 1 ? "" : "s"} and receive ${creditedQuantity}`];
  if (bonusQuantity > 0) {
    benefits.push(`${bonusQuantity} bonus session${bonusQuantity === 1 ? "" : "s"} included`);
  }
  return benefits;
}

function serializePublicMembershipPlan(plan) {
  return {
    id: String(plan._id),
    planType: plan.planType,
    typeLabel: PLAN_TYPE_LABELS[plan.planType],
    name: normalizeText(plan.name),
    sellingPrice: Number(plan.sellingPrice || 0),
    validity: VALIDITY_LABELS[plan.duration] || normalizeText(plan.duration),
    benefits: buildPublicMembershipBenefits(plan),
  };
}

async function loadPublicMembershipPlans(vendorObjectId) {
  const allowedTypes = isPrepaidMembershipWalletEnabled()
    ? PUBLIC_PLAN_TYPES
    : ["DISCOUNT"];
  const plans = await MembershipPlan.find({
    vendorId: vendorObjectId,
    status: "ACTIVE",
    planType: { $in: allowedTypes },
  })
    .select(
      "_id planType name sellingPrice duration discountPercentage minimumBillAmount prepaidValueConfig prepaidSessionsConfig"
    )
    .sort({ updatedAt: -1, _id: 1 })
    .lean();

  return plans.map(serializePublicMembershipPlan);
}

function isOfferLabel(value) {
  return normalizeText(value).toLowerCase() === "offers";
}

function isOfferNode(node, pathNames = []) {
  const customType = normalizeText(node?.customType).toLowerCase();
  if (customType === "offer") return true;
  if (isOfferLabel(node?.name)) return true;
  return pathNames.some(isOfferLabel);
}

function getOfferDescription(node) {
  return (
    normalizeText(node?.offerText) ||
    normalizeText(node?.description) ||
    normalizeText(node?.freeText) ||
    normalizeText(node?.packagesIncludes) ||
    normalizeText(node?.terms)
  );
}

function buildOfferFromNode(node, pathNames = []) {
  const title = normalizeText(node?.name);
  const description = getOfferDescription(node);
  const imageUrl = normalizeText(node?.imageUrl || node?.iconUrl);
  const price = Number(node?.price || 0) || 0;
  const mrp = Number(node?.mrp || 0) || 0;
  const discountPercent = Number(node?.discountPercent || 0) || 0;

  if (!title && !description && !imageUrl) return null;
  if (isOfferLabel(title) && !description && !imageUrl && price <= 0 && mrp <= 0 && discountPercent <= 0) {
    return null;
  }

  return {
    id: String(node?._id || node?.id || `${title}-${description}`),
    title: title || "Current Offer",
    description,
    imageUrl,
    price,
    mrp,
    discountPercent,
    terms: normalizeText(node?.terms),
    sourceLabel: pathNames.find(isOfferLabel) ? "" : normalizeText(pathNames[pathNames.length - 1]),
  };
}

function dedupeOffers(offers) {
  const seen = new Set();
  const unique = [];

  offers.forEach((offer) => {
    if (!offer) return;
    const key = [
      normalizeText(offer.title).toLowerCase(),
      normalizeText(offer.description).toLowerCase(),
      normalizeText(offer.imageUrl),
    ].join("|");
    if (seen.has(key)) return;
    seen.add(key);
    unique.push(offer);
  });

  return unique.slice(0, MAX_OFFERS);
}

function buildPathMap(nodes) {
  const byId = new Map();
  nodes.forEach((node) => byId.set(String(node._id), node));

  const getPath = (node) => {
    const path = [];
    let current = node;
    const guard = new Set();

    while (current && !guard.has(String(current._id))) {
      guard.add(String(current._id));
      path.unshift(normalizeText(current.name));
      const parentId = current.parentNodeId || current.parentVendorPriceNodeId || null;
      current = parentId ? byId.get(String(parentId)) : null;
    }

    return path.filter(Boolean);
  };

  return getPath;
}

async function loadOffers(vendorObjectId) {
  const [menuNodes, priceNodes, customPackages] = await Promise.all([
    VendorMenuNode.find({
      vendorId: vendorObjectId,
      datasetStatus: { $ne: "archived" },
      pricingStatus: "Active",
      visibleToUser: { $ne: false },
    }).lean(),
    VendorPriceNode.find({
      vendorId: vendorObjectId,
      pricingStatus: "Active",
      visibleToUser: { $ne: false },
    }).lean(),
    VendorCustomPackage.find({
      vendorId: vendorObjectId,
      pricingStatus: "Active",
      visibleToUser: { $ne: false },
      isDeleted: { $ne: true },
    }).lean(),
  ]);

  const menuPathFor = buildPathMap(menuNodes);
  const pricePathFor = buildPathMap(priceNodes);

  const menuOffers = menuNodes
    .map((node) => {
      const pathNames = menuPathFor(node);
      return isOfferNode(node, pathNames) && isOfferCurrentlyValid(node)
        ? buildOfferFromNode(node, pathNames)
        : null;
    })
    .filter(Boolean);

  const priceOffers = priceNodes
    .map((node) => {
      const pathNames = pricePathFor(node);
      return isOfferNode(node, pathNames) && isOfferCurrentlyValid(node)
        ? buildOfferFromNode(node, pathNames)
        : null;
    })
    .filter(Boolean);

  const customOffers = customPackages
    .map((node) => {
      const pathNames = Array.isArray(node.pathLabels) ? node.pathLabels : [];
      return isOfferNode(node, pathNames) && isOfferCurrentlyValid(node)
        ? buildOfferFromNode(node, pathNames)
        : null;
    })
    .filter(Boolean);

  return dedupeOffers([...menuOffers, ...priceOffers, ...customOffers]);
}

async function loadRewardHighlights(vendorObjectId) {
  const [rule, issuedRows] = await Promise.all([
    VendorLoyaltyRule.findOne({ vendorId: vendorObjectId }).lean(),
    LoyaltyLedger.aggregate([
      {
        $match: {
          vendorId: vendorObjectId,
          type: { $in: ["EARN", "EARN_REVERSAL"] },
        },
      },
      {
        $group: {
          _id: null,
          earned: {
            $sum: {
              $cond: [{ $eq: ["$type", "EARN"] }, { $max: ["$points", 0] }, 0],
            },
          },
          reversed: {
            $sum: {
              $cond: [{ $eq: ["$type", "EARN_REVERSAL"] }, { $abs: "$points" }, 0],
            },
          },
        },
      },
    ]),
  ]);

  const percentPer100 = Number(rule?.earn?.percentPer100 || 0) || 0;
  const enabled = Boolean(rule?.isEnabled) && percentPer100 > 0;
  const minBillAmount = Number(rule?.minBillAmount || 0) || 0;
  const issuedRow = issuedRows?.[0] || {};

  return {
    programEnabled: enabled,
    earnPercent: enabled ? percentPer100 : 0,
    minBillAmount: enabled ? minBillAmount : 0,
    eligibilitySummary: enabled && minBillAmount > 0
      ? `Eligible bills of ₹${minBillAmount.toLocaleString("en-IN")} or more`
      : "Eligible bills only",
    totalIssuedPoints: Math.max(0, Math.round(Number(issuedRow.earned || 0) - Number(issuedRow.reversed || 0))),
  };
}

exports.getPublicVendorHighlights = async (req, res) => {
  try {
    const { vendorId } = req.params;
    if (!isValidObjectId(vendorId)) {
      return res.status(400).json({ success: false, message: "Valid vendorId required" });
    }

    const cacheKey = String(vendorId);
    const cached = highlightsCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return res.json(cached.payload);
    }

    const vendorObjectId = new mongoose.Types.ObjectId(vendorId);
    const vendor = await DummyVendor.findById(vendorObjectId)
      .select("businessName vendorName name selectedTemplateKey subdomain")
      .lean();

    if (!vendor) {
      return res.status(404).json({ success: false, message: "Vendor not found" });
    }

    const [offers, rewards, membershipPlans] = await Promise.all([
      loadOffers(vendorObjectId),
      loadRewardHighlights(vendorObjectId),
      loadPublicMembershipPlans(vendorObjectId),
    ]);

    const payload = {
      success: true,
      data: {
        vendor: {
          vendorId: String(vendor._id),
          businessName: vendor.businessName || vendor.vendorName || vendor.name || "",
          selectedTemplateKey: vendor.selectedTemplateKey || "",
          subdomain: vendor.subdomain || "",
        },
        offers,
        rewards,
        membershipPlans,
        hasHighlights: offers.length > 0 || rewards.programEnabled || membershipPlans.length > 0,
      },
    };

    highlightsCache.set(cacheKey, {
      expiresAt: Date.now() + HIGHLIGHTS_CACHE_TTL_MS,
      payload,
    });

    return res.json(payload);
  } catch (err) {
    console.error("Public vendor highlights error:", err);
    return res.status(500).json({ success: false, message: "Failed to load vendor highlights" });
  }
};
