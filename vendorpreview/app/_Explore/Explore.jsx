"use client";
export const dynamic = "force-dynamic";

import { useEffect, useState, useMemo, useRef } from "react";
import { useVendor } from "../context/VendorContext";
import "./Explore.css";
import "./ExploreInline.css";
import HeroSection from "../Hero/Hero";
import { API_BASE_URL } from "../../config";
// adjust path if needed: ../config or ../../config
import { Suspense } from "react";
import {
  LuCalendarDays,
  LuIndianRupee,
  LuReceiptText,
  LuTrendingUp,
  LuUserRound,
} from "react-icons/lu";
import ResourceButton from "./components/ResourceButton";
import ProfileDashboard from "../components/dashboard/ProfileDashboard";
import MyStylists from "../components/dashboard/MyStylist";
import PackagesPortal from "../PackagesPortal/PackagesPortal";
import VendorGalleryModal from "../components/gallery/VendorGalleryModal";
import TodayRevenue from "../components/dashboard/TodayRevenue";
import MonthRevenue from "../components/dashboard/MonthRevenue";
import YearRevenue from "../components/dashboard/YearRevenue";
import CustomerSearch from "../components/dashboard/CustomerSearch";
import LoyaltySettings from "../components/dashboard/LoyaltySettings";
import SubscriptionDashboard from "../components/dashboard/SubscriptionDashboard";
import EnquiriesDashboard from "../components/dashboard/EnquiriesDashboard";
import WebsiteAnalyticsDashboard from "../components/dashboard/WebsiteAnalyticsDashboard";
import CustomerAnalyticsDashboard from "../components/dashboard/CustomerAnalyticsDashboard";
import WhatsappBusinessDashboard from "../components/dashboard/WhatsappBusinessDashboard";
import WhatsappMarketingDashboard from "../components/dashboard/WhatsappMarketingDashboard";
import MembershipPlansDashboard from "../components/dashboard/MembershipPlansDashboard";
import InventoryDashboard from "../components/dashboard/InventoryDashboard";
import StaffAttendanceDashboard from "../components/dashboard/StaffAttendanceDashboard";
import ExpenseManagementDashboard from "../components/dashboard/ExpenseManagementDashboard";
import CampaignDashboard from "../components/dashboard/CampaignDashboard";
import ProfitLossDashboard from "../components/dashboard/ProfitLossDashboard";
import OutstandingPayments from "../components/dashboard/OutstandingPayments";
import AdminDashboardV2 from "../components/dashboard/AdminDashboardV2.jsx";
import {
  applyDashboardPermissions,
  hasDashboardPermission,
  normalizeDashboardPermissions,
} from "../components/dashboard/dashboardPermissions.mjs";
import GstReports from "../components/dashboard/GstReports";
import AppointmentCalendar, { TodayAppointmentsWidget } from "../components/dashboard/AppointmentCalendar";
import { useSearchParams } from "next/navigation";
import { useSessionGuard } from "../Login/useSessionGuard";
import ModernPreviewTemplate from "./templates/ModernPreviewTemplate";
import CatalogPreviewTemplate from "./templates/CatalogPreviewTemplate";
import NurseriesPreviewTemplate from "./templates/NurseriesPreviewTemplate";
import EcommercePreviewTemplate from "./templates/EcommercePreviewTemplate";
import PremiumLightPreviewTemplate from "./templates/PremiumLightPreviewTemplate";
import { CART_UPDATED_EVENT, ENQUIRY_OPEN_EVENT, createEnquirySubmissionKey } from "../utils/enquiryFlow";
import {
  formatReceiptCurrency,
  printReceiptSnapshot,
} from "../utils/receiptPrint";
import {
  ADMIN_OPEN_DASHBOARD_EVENT,
  ADMIN_OPEN_MENU_EVENT,
} from "../utils/adminQuickActions";
import {
  isRecentIntentionalLogout,
  markIntentionalLogout,
} from "../utils/sessionRevalidation.mjs";
import { getVendorAuthHeaders, getVendorAuthMethod } from "../utils/vendorAuth";
import {
  matchesSearchText,
} from "../utils/searchNormalization.mjs";
import {
  exchangeAdminHandoff,
  persistAdminVendorSession,
} from "../utils/adminVendorSession.mjs";
import { getGstSummaryPercentages } from "./gstPreviewDisplay.mjs";
import {
  hasEnabledGstBilling,
  isGstPreviewAvailable,
} from "./gstPreviewVisibility.mjs";
import {
  buildPrepaidBillPresentation,
  createPrepaidAuthorizationBinding,
  getPrepaidPackageSelectionState,
  getPrepaidPackageWallets,
  getPrepaidWalletSelectionAction,
  getPrepaidWalletQuote,
  resolvePrepaidPackageService,
} from "./prepaidWalletUi.mjs";
import {
  createMembershipPreviewRequestKey,
  getMembershipVerificationGate,
  resolveSelectedDiscountMembershipId,
} from "./membershipVerificationUi.mjs";
import {
  getQuickBillingCustomerSearchPlacement,
  normalizeQuickBillingCustomerSearch,
  validateQuickBillingCustomerSearch,
} from "./quickBillingCustomerUi.mjs";
import {
  buildCustomerProfilePatch,
  formatCustomerMonthDayInput,
  validateCustomerMonthDay,
} from "./quickBillingCustomerProfile.mjs";
import MultiStylistSelector from "./components/MultiStylistSelector";
import QuickBillingInventoryConsumption from "./components/QuickBillingInventoryConsumption";
import { inventoryRequest } from "../components/dashboard/inventoryApi";
import {
  createInventoryConsumptionPreviewKey,
  indexInventoryConsumptionLines,
} from "./inventoryConsumptionUi.mjs";
import {
  buildQuickBillingRetailCatalog,
  formatRetailSellingUnit,
} from "./quickBillingRetailUi.mjs";
import {
  paymentStatusLabel,
  resolvePartialPayment,
} from "./partialPaymentUi.mjs";
import {
  getCartStylistAllocationError,
  isBillingStylistSelectable,
  serializeStylistAllocations,
  toggleStylistAllocation,
  updateStylistAllocationPercent,
} from "./stylistAllocation.mjs";
const FOOTER_GALLERY_OPEN_EVENT = "ynot-footer-open-gallery";
const CART_ORIGIN_PUBLIC = "PUBLIC_ENQUIRY";
const CART_ORIGIN_BILLING = "VENDOR_BILLING";
const QUICK_BILLING_INITIAL_LIMIT = 30;

function parsePaymentAmountToPaise(value) {
  const text = String(value ?? "").trim();
  if (!text) return { valid: false, empty: true, paise: null };
  if (!/^\d+(?:\.\d{0,2})?$/.test(text)) {
    return { valid: false, empty: false, paise: null };
  }
  const [rupees, fraction = ""] = text.split(".");
  const paise = Number(rupees) * 100 + Number(fraction.padEnd(2, "0"));
  return Number.isSafeInteger(paise)
    ? { valid: true, empty: false, paise }
    : { valid: false, empty: false, paise: null };
}

function formatPaymentPaiseInput(paise) {
  const normalized = Math.max(Number(paise) || 0, 0);
  return (normalized / 100).toFixed(2);
}

function getBalancedPaymentInputs({
  editedField,
  value,
  totalPaise,
  cashInput = "0.00",
  onlineInput = "0.00",
  cardInput = "0.00",
  lastNonCardField = "cash",
}) {
  const parsed = parsePaymentAmountToPaise(value);
  if (!parsed.valid) {
    return {
      valid: false,
      error: parsed.empty
        ? "Enter a payment amount."
        : "Enter a valid amount with at most two decimal places.",
    };
  }
  const balanceField = editedField === "cash"
    ? "online"
    : editedField === "online"
      ? "cash"
      : lastNonCardField === "online" ? "cash" : "online";
  const inputs = { cash: cashInput, online: onlineInput, card: cardInput };
  const amounts = {};
  for (const field of ["cash", "online", "card"]) {
    if (field === balanceField) continue;
    const fieldValue = field === editedField ? value : inputs[field];
    const fieldAmount = field === editedField ? parsed : parsePaymentAmountToPaise(fieldValue);
    if (!fieldAmount.valid) {
      return { valid: false, error: `Enter a valid ${field} amount with at most two decimal places.` };
    }
    amounts[field] = fieldAmount.paise;
  }
  const fixedPaise = Object.values(amounts).reduce((sum, amount) => sum + amount, 0);
  if (fixedPaise > totalPaise) {
    return { valid: false, error: "Payment amounts cannot exceed the final payable amount." };
  }
  amounts[balanceField] = totalPaise - fixedPaise;
  return {
    valid: true,
    cashInput: editedField === "cash" ? value : formatPaymentPaiseInput(amounts.cash),
    onlineInput: editedField === "online" ? value : formatPaymentPaiseInput(amounts.online),
    cardInput: editedField === "card" ? value : formatPaymentPaiseInput(amounts.card),
    cashAmountPaise: amounts.cash,
    onlineAmountPaise: amounts.online,
    cardAmountPaise: amounts.card,
  };
}

function buildQuickBillingServiceIndex(nodes, initialPath = [], initialPathIds = []) {
  const services = [];

  function walk(currentNodes, path, pathIds, category, categoryKeys) {
    if (!Array.isArray(currentNodes)) return;

    currentNodes.forEach((node) => {
      if (!node || typeof node !== "object") return;

      const name = String(node.name || node.title || "Untitled").trim() || "Untitled";
      const nodeId = node.categoryId || node._id || node.id || null;
      const nodePath = [...path, name];
      const categoryPathIds = nodeId ? [...pathIds, nodeId] : [...pathIds];
      const children = Array.isArray(node.children) ? node.children : [];
      const nodeKey = String(nodeId || nodePath.join("/"));
      const nextCategoryKeys =
        children.length > 0 ? [...categoryKeys, nodeKey] : categoryKeys;
      const resolvedCategory =
        category ||
        (children.length === 0
          ? { key: "root-services", name: "Other services" }
          : { key: nodeKey, name });

      if (children.length === 0 && node.price !== undefined && node.price !== null) {
        services.push({
          node,
          nodePath,
          categoryPathIds,
          serviceName: name,
          categoryPath: nodePath.slice(0, -1).join(" / "),
          categoryKey: resolvedCategory.key,
          categoryName: resolvedCategory.name,
          categoryKeys: nextCategoryKeys,
          searchText: nodePath.join(" ").toLowerCase(),
        });
        return;
      }

      walk(children, nodePath, categoryPathIds, resolvedCategory, nextCategoryKeys);
    });
  }

  walk(nodes, initialPath, initialPathIds, null, []);
  return services;
}

function buildQuickBillingCategoryTree(nodes, parentKey = null, parentPath = []) {
  if (!Array.isArray(nodes)) return [];

  return nodes.reduce((categories, node) => {
    if (!node || typeof node !== "object") return categories;

    const children = Array.isArray(node.children) ? node.children : [];
    if (children.length === 0) return categories;

    const name = String(node.name || node.title || "Untitled").trim() || "Untitled";
    const nodeId = node.categoryId || node._id || node.id || null;
    const key = String(nodeId || [...parentPath.map((entry) => entry.name), name].join("/"));
    const path = [...parentPath, { key, name }];

    categories.push({
      key,
      name,
      parentKey,
      path,
      children: buildQuickBillingCategoryTree(children, key, path),
    });
    return categories;
  }, []);
}

function findQuickBillingCategory(categories, categoryKey) {
  if (!categoryKey || categoryKey === "all" || !Array.isArray(categories)) return null;

  for (const category of categories) {
    if (category.key === categoryKey) return category;
    const nestedMatch = findQuickBillingCategory(category.children, categoryKey);
    if (nestedMatch) return nestedMatch;
  }
  return null;
}

function sortQuickBillingSubcategories(categories) {
  return [...(Array.isArray(categories) ? categories : [])].sort((left, right) =>
    String(left?.name || "").localeCompare(String(right?.name || ""), undefined, {
      sensitivity: "base",
    })
  );
}

function findDefaultQuickBillingCategoryKey(categories, services) {
  const availableServices = Array.isArray(services) ? services : [];

  for (const category of Array.isArray(categories) ? categories : []) {
    const categoryServices = availableServices.filter((service) =>
      service.categoryKeys.includes(category.key)
    );
    if (categoryServices.length === 0) continue;

    const hasDirectServices = categoryServices.some(
      (service) => service.categoryKeys[service.categoryKeys.length - 1] === category.key
    );
    if (hasDirectServices) return category.key;

    const firstBillableChild = category.children.find((child) =>
      availableServices.some((service) => service.categoryKeys.includes(child.key))
    );
    return firstBillableChild?.key || category.key;
  }

  return availableServices.some((service) => service.categoryKey === "root-services")
    ? "root-services"
    : "none";
}

function filterQuickBillingServices(services, query) {
  if (!String(query || "").trim()) {
    return Array.isArray(services) ? services : [];
  }

  return (Array.isArray(services) ? services : []).filter((service) => {
    return matchesSearchText(query, service?.searchText || service?.serviceName);
  });
}

function getQuickBillingInitialQuantity(minQty) {
  return Math.max(1, Number(minQty) || 1);
}

function getQuickBillingIncrementedQuantity(quantity, stepQty) {
  return Number(quantity || 0) + Math.max(1, Number(stepQty) || 1);
}

function getQuickBillingDecrementedQuantity(quantity, minQty, stepQty) {
  const safeMinimum = getQuickBillingInitialQuantity(minQty);
  if (Number(quantity || 0) <= safeMinimum) return null;
  return Math.max(safeMinimum, Number(quantity || 0) - Math.max(1, Number(stepQty) || 1));
}

function normalizePreviewTemplateKey(value) {
  const normalized = String(value || "").trim().toLowerCase();
  return ["classic", "modern", "catalog", "astrology", "nurseries", "ecommerce", "premium_light"].includes(normalized) ? normalized : "";
}
// import { useLoginPopup } from "./LoginPopupContext";

const toAnchor = (label) =>
  label
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9\s-]/g, "")
    .replace(/\s+/g, "-");

function safeClone(value) {
  if (typeof globalThis !== "undefined" && typeof globalThis.structuredClone === "function") {
    return globalThis.structuredClone(value);
  }

  try {
    return JSON.parse(JSON.stringify(value));
  } catch {
    if (Array.isArray(value)) {
      return value.map((item) => safeClone(item));
    }

    if (value && typeof value === "object") {
      return Object.fromEntries(
        Object.entries(value).map(([key, entryValue]) => [key, safeClone(entryValue)])
      );
    }

    return value;
  }
}

function getPrimaryVendorMobile(vendorInfo) {
  const rawPhone = vendorInfo?.phone || vendorInfo?.vendor?.phone || "";
  const digits = String(rawPhone || "").replace(/\D/g, "");

  if (digits.length === 10) return digits;
  if (digits.length > 10 && digits.endsWith(digits.slice(-10))) {
    return digits.slice(-10);
  }

  return "";
}

function getSafeDeviceId() {
  if (typeof globalThis !== "undefined") {
    const randomUuid = globalThis.crypto?.randomUUID;
    if (typeof randomUuid === "function") {
      return randomUuid.call(globalThis.crypto);
    }
  }

  return `dev-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function buildFreeTextMapFromTree(nodes) {
  const map = {};

  function walk(node) {
    if (node.id) {
      const raw = node.enableFreeText;
      map[node.id] =
        raw === true ||
        raw === "true" ||
        raw === 1 ||
        raw === "1";
    }
    node.children?.forEach(walk);
  }

  nodes.forEach(walk);
  return map;
}
function buildPackagesMapFromTree(nodes) {
  const map = {};

  function walk(node) {
    if (node.id && node.packagesIncludes) {
      map[node.id] = node.packagesIncludes;
    }
    node.children?.forEach(walk);
  }

  nodes.forEach(walk);
  return map;
}

function buildNameMapFromTree(nodes) {
  const map = {};

  function walk(node) {
    // ⭐ YOUR CATEGORY API USES _id
    if (node.id && node.name) {
      map[node.id] = node.name.trim();

    }
    node.children?.forEach(walk);
  }

  nodes.forEach(walk);
  return map;
}


function isOffersLabel(value) {
  return String(value || "").trim().toLowerCase() === "offers";
}

function isOfferClassifiedNode(node, pathLabels = []) {
  const customType = String(node?.customType || "").trim().toLowerCase();
  if (customType === "offer") return true;
  if (isOffersLabel(node?.name)) return true;
  return pathLabels.some(isOffersLabel);
}

function buildImageMapFromTree(nodes) {
  const map = {};

  function walk(node, inheritedImage = null, pathLabels = []) {
    const currentPath = [...pathLabels, node?.name].filter(Boolean);
    const isOfferNode = isOfferClassifiedNode(node, pathLabels);
    const currentImage = isOfferNode ? inheritedImage : node.imageUrl || inheritedImage;

    if (node.id && currentImage && !isOfferNode) {
      map[node.id] = currentImage;
    }

    node.children?.forEach(child =>
      walk(child, currentImage, currentPath)
    );
  }

  nodes.forEach(n => walk(n));
  return map;
}

const SUBSCRIPTION_WARNING_WINDOW_DAYS = 7;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

function singularizeHumanResourceLabel(label) {
  const cleaned = String(label || "").trim();
  if (!cleaned) return "Resource";

  const parts = cleaned.split(/\s+/);
  const last = parts[parts.length - 1];
  let singular = last;

  if (/ies$/i.test(last)) singular = last.replace(/ies$/i, "y");
  else if (/(ches|shes|sses|xes|zes)$/i.test(last)) singular = last.replace(/es$/i, "");
  else if (/s$/i.test(last) && !/ss$/i.test(last)) singular = last.replace(/s$/i, "");

  parts[parts.length - 1] = singular;
  return parts.join(" ");
}

function cloneCustomPackageNode(node) {
  return {
    _id: node._id,
    id: node._id,
    vendorCustomPackageId: node._id,
    name: node.name || "",
    imageUrl: node.imageUrl || "",
    packagesIncludes: node.packagesIncludes || "",
    terms: node.terms || "",
    offerText: node.offerText || "",
    customType: node.customType || "",
    pricingStatus: node.pricingStatus || "Active",
    isLeaf: node.isLeaf !== false,
    price: node.isLeaf === false ? null : Number(node.price) || 0,
    sequence: Number.isFinite(Number(node.sequence)) ? Number(node.sequence) : 0,
    sourceType: "custom_package",
    children: Array.isArray(node.children)
      ? node.children.map(cloneCustomPackageNode)
      : [],
  };
}

function mergeCustomPackagesIntoPricingTree(pricingTree, customTree, nameMap, rootCategoryId) {
  const clonedTree = Array.isArray(pricingTree)
    ? safeClone(pricingTree)
    : [];

  const packagesTargets = new Map();
  const standardTargets = new Map();

  const getEffectiveCustomType = (value) => {
    const normalized = String(value || "").trim().toLowerCase();
    if (normalized === "service_item" || normalized === "offer") return normalized;
    return "package";
  };

  const ensureCustomMergeContainer = (targetNode) => {
    if (!targetNode || targetNode.isLeaf !== true) {
      return targetNode;
    }

    const existingChildren = Array.isArray(targetNode.children)
      ? targetNode.children
      : [];
    const originalLeafId = String(
      targetNode._id || targetNode.id || targetNode.categoryId || `leaf-${Date.now()}`
    );
    const originalLeafNode = {
      ...safeClone(targetNode),
      _id: `${originalLeafId}-base`,
      id: `${originalLeafId}-base`,
      children: [],
    };

    targetNode.isLeaf = false;
    targetNode.price = null;
    targetNode.children = [originalLeafNode, ...existingChildren];
    return targetNode;
  };

  function walkStandard(nodes, parentNode = null) {
    (nodes || []).forEach((node) => {
      const standardKey = node?.categoryId || node?._id
        ? `standard:${String(node.categoryId || node._id)}`
        : null;
      if (standardKey) {
        standardTargets.set(standardKey, node);
      }

      const resolvedName = nameMap?.[node?.categoryId] || node?.name || "";
      if (resolvedName.trim().toLowerCase() === "packages") {
        const key = parentNode?.categoryId || parentNode?._id
          ? `standard:${String(parentNode.categoryId || parentNode._id)}`
          : `root:${String(rootCategoryId)}`;
        packagesTargets.set(key, node);
      }

      if (Array.isArray(node.children) && node.children.length > 0) {
        walkStandard(node.children, node);
      }
    });
  }

  walkStandard(clonedTree, null);

  (customTree || []).forEach((customNode) => {
    if (!customNode || customNode.parentNodeType === "custom_package") return;

    let targetKey = null;
    const effectiveCustomType = getEffectiveCustomType(customNode.customType);

    if (customNode.parentNodeType === "root") {
      targetKey = `root:${String(rootCategoryId)}`;
    } else if (
      (customNode.parentNodeType === "standard_subcategory" ||
        customNode.parentNodeType === "standard_category") &&
      customNode.parentNodeId
    ) {
      targetKey = `standard:${String(customNode.parentNodeId)}`;
    }

    if (!targetKey) return;

    let targetNode = null;
    if (effectiveCustomType === "package") {
      targetNode =
        standardTargets.get(targetKey) ||
        packagesTargets.get(targetKey);
    } else {
      targetNode = standardTargets.get(targetKey);
    }
    if (!targetNode) return;

    if (targetNode.isLeaf === true) {
      targetNode = ensureCustomMergeContainer(targetNode);
    }

    if (!Array.isArray(targetNode.children)) {
      targetNode.children = [];
    }

    targetNode.children.push(cloneCustomPackageNode(customNode));
  });

  return clonedTree;
}

function normalizePreviewPricingTree(nodes = []) {
  return (Array.isArray(nodes) ? nodes : []).map((node) => {
    const normalizedId = node?.categoryId || node?.id || node?._id || null;
    return {
      ...node,
      _id: node?._id || normalizedId,
      id: node?.id || normalizedId,
      categoryId: normalizedId,
      children: normalizePreviewPricingTree(node?.children || []),
    };
  });
}

// --------------------------------------------------
// CHIP
// --------------------------------------------------
function Chip({ active, onClick, children }) {
  return (
    <button className={`chip ${active ? "active" : ""}`} onClick={onClick}>
      {children}
    </button>
  );
}

function TermsList({ terms }) {
  if (!terms || terms.length === 0) return null;

  return (
    <ul className="ws-terms">
      {terms.map((t, i) => (
        <li key={i}>
          <span className="ws-check">✓</span>
          {t}
        </li>
      ))}
    </ul>
  );
}



function ServiceCard({ data, sectionName, openLogin, addToCart }) {

  const [selectedSubSub, setSelectedSubSub] = useState(null);
  const [selectedMain, setSelectedMain] = useState(
    data.defaultMain || data.options?.[0]?.label || null
  );
  const [selectedSub, setSelectedSub] = useState(data.defaultSub || null);

  const showTitle =
    !!data.title &&
    (!sectionName ||
      data.title.trim().toLowerCase() !== sectionName.trim().toLowerCase());

  const formatPrice = (n) => {
    const price = Number(n || 0);
    if (price <= 0) return "Contact for price";
    return `₹${price.toLocaleString("en-IN")}`;
  };

  const buildCartPath = (...segments) => {
    const normalized = segments
      .map((segment) => String(segment || "").trim())
      .filter(Boolean);

    return normalized.filter((segment, index) => {
      if (index === 0) return true;
      return segment.toLowerCase() !== normalized[index - 1].toLowerCase();
    });
  };

useEffect(() => {
  if (!selectedMain || !selectedSub) {
    setSelectedSubSub(null);
    return;
  }

  const main = data.options?.find(o => o.label === selectedMain);
  if (!main) return;

  const sub = main.subOptions?.find(s => s.label === selectedSub);
  if (!sub) return;

  // ✅ IF LEVEL 5 EXISTS → pick cheapest
  if (sub.subSubOptions?.length) {
    const cheapest = sub.subSubOptions.reduce((a, b) =>
      (b.price || 0) < (a.price || 0) ? b : a
    );

    setSelectedSubSub(cheapest.label);
  } else {
    setSelectedSubSub(null);
  }
}, [selectedSub, selectedMain, data.options]);
  useEffect(() => {
    setSelectedMain(data.defaultMain || data.options?.[0]?.label || null);
    setSelectedSub(data.defaultSub || null);
  }, [data.defaultMain, data.defaultSub, data.options]);

  useEffect(() => {
  if (!selectedMain) return;

  const main = data.options?.find(o => o.label === selectedMain);
  if (!main) return;

  if (main.subOptions?.length) {
    const cheapestSub = main.subOptions.reduce((a, b) =>
      (b.price || 0) < (a.price || 0) ? b : a
    );

    setSelectedSub(cheapestSub.label);

    // ⭐ LEVEL 5 handling
    if (cheapestSub.subSubOptions?.length) {
      const cheapestSubSub = cheapestSub.subSubOptions.reduce((a, b) =>
        (b.price || 0) < (a.price || 0) ? b : a
      );

      setSelectedSubSub(cheapestSubSub.label);
    } else {
      setSelectedSubSub(null);
    }

    return;
  }

  setSelectedSub(null);
  setSelectedSubSub(null);
}, [selectedMain, data.options]);

const total = useMemo(() => {
  let sum = 0;

  const main = data.options?.find(o => o.label === selectedMain);
  if (!main) return data.base;

  // LEVEL 2 price
  sum += main.price || 0;

  const sub = main.subOptions?.find(s => s.label === selectedSub);

  // LEVEL 3 price
  if (sub && !sub.subSubOptions) {
    sum += sub.price || 0;
  }

  // LEVEL 4 + LEVEL 5
  if (sub?.subSubOptions?.length) {
    const subSub = sub.subSubOptions.find(s => s.label === selectedSubSub);

    if (subSub) {
      sum += subSub.price || 0;
    }
  }

  return sum || data.base;
}, [data, selectedMain, selectedSub, selectedSubSub]);

  const selectedPackagesIncludes = useMemo(() => {
    if (!selectedMain) return "";

    const main = data.options?.find((option) => option.label === selectedMain);
    if (!main) return "";

    if (selectedSub && main.subOptions?.length) {
      const sub = main.subOptions.find((option) => option.label === selectedSub);
      return sub?.packagesIncludes || "";
    }

    return main.packagesIncludes || "";
  }, [data.options, selectedMain, selectedSub]);

  const dynamicImg = useMemo(() => {
    if (!selectedMain) return data.img || null;

    const main = data.options?.find((option) => option.label === selectedMain);
    if (selectedSub && main?.subOptions?.length) {
      const sub = main.subOptions.find((option) => option.label === selectedSub);
      if (sub?.imageUrl) return sub.imageUrl;
    }

    return main?.imageUrl || data.img || null;
  }, [data, selectedMain, selectedSub, selectedSubSub]);

  const selectedOfferText = useMemo(() => {
    if (!selectedMain) return data.offerText || "";

    const main = data.options?.find((option) => option.label === selectedMain);
    if (!main) return data.offerText || "";

    if (selectedSub && main.subOptions?.length) {
      const sub = main.subOptions.find((option) => option.label === selectedSub);
      return sub?.offerText || main.offerText || data.offerText || "";
    }

    return main.offerText || data.offerText || "";
  }, [data, selectedMain, selectedSub, selectedSubSub]);

  const selectedTerms = useMemo(() => {
    if (!selectedMain) return [];

    const main = data.options?.find((option) => option.label === selectedMain);
    if (!main) return [];

    if (selectedSub && main.subOptions?.length) {
      const sub = main.subOptions.find((option) => option.label === selectedSub);
      if (!sub) return main.terms || [];

      if (selectedSubSub && Array.isArray(sub.subSubOptions) && sub.subSubOptions.length > 0) {
        const subSub = sub.subSubOptions.find((option) => option.label === selectedSubSub);
        return subSub?.terms || sub?.terms || main.terms || [];
      }

      return sub?.terms || main.terms || [];
    }

    return main.terms || [];
  }, [data.options, selectedMain, selectedSub, selectedSubSub]);

  const handleSimpleAddToCart = () => {
    const categoryPath = buildCartPath(sectionName, data.title);
    const serviceId = data.id || data._id || data.categoryId || data.title;
    const serviceName = data.title;

    addToCart(
      {
        _id: serviceId,
        categoryId: serviceId,
        name: serviceName,
        price: Number(data.base) || 0,
      },
      categoryPath,
      []
    );
  };

const handleConfiguredAddToCart = () => {
  const categoryPath = buildCartPath(
    sectionName,
    data.title,
    selectedMain,
    selectedSub,
    selectedSubSub
  );

const serviceId = data.id || data._id || data.categoryId;
const cartKey = [
  serviceId,
  selectedMain,
  selectedSub,
  selectedSubSub
].filter(Boolean).join("_");

  const serviceName =
    selectedSubSub ||   // ✅ PRIORITY LEVEL 5
    selectedSub ||
    selectedMain ||
    data.title;

  addToCart(
    {
      _id: serviceId,
      categoryId: serviceId,
      cartKey,
      name: serviceName,
      price: Number(total) || 0,
    },
    categoryPath,
    []
  );
};

  if (data.simple) {
    return (
      <div className="ws-card">
        {showTitle && <h3 className="ws-title">{data.title}</h3>}
        <div className="ws-media">
          {data.offerText ? (
            <div className="offer-banner offer-blast">
              {data.offerText}
            </div>
          ) : (
            data.img && (
              <img
                className="ws-media-img ws-media-img-standard"
                src={data.img}
                alt={data.title}
              />
            )
          )}
        </div>

        <div className="ws-price">
          {!data.offerText && formatPrice(data.base)}
        </div>

        <TermsList terms={data.terms} />

        {data.packagesIncludes && (
          <div className="ws-package-box">
            <div className="ws-package-title">Package Includes</div>
            <ul className="ws-package-list">
              {String(data.packagesIncludes || "")
                .split(",")
                .filter(Boolean)
                .map((pkg, i) => (
                  <li key={i}>
                    <span className="ws-check">✓</span>
                    {pkg.trim()}
                  </li>
                ))}
            </ul>
          </div>
        )}

        {typeof addToCart === "function" ? (
          <div className="ws-actions">
            <button className="btn-primary" onClick={handleSimpleAddToCart}>
              Add to Cart
            </button>
          </div>
        ) : null}
      </div>
    );
  }


  return (
    <div className="ws-card">
      {showTitle && <h3 className="ws-title">{data.title}</h3>}

      {sectionName &&
        data.title?.trim().toLowerCase() !==
        sectionName.trim().toLowerCase() && (
          <h4 className="ws-mobile-category">{sectionName}</h4>
        )}

      <div className="ws-media" key={selectedOfferText || dynamicImg}>
        <div className="ws-media">
  {selectedOfferText ? (
    <div className="offer-full">
      {selectedOfferText}
    </div>
  ) : (
    dynamicImg && (
      <img
        className="ws-media-img ws-media-img-standard"
        src={dynamicImg}
        alt={data.title}
      />
    )
  )}


          {selectedOfferText && (
            <div className="offer-banner offer-confetti">
              {selectedOfferText}
            </div>
          )}
        </div>
      </div>

      {!selectedOfferText && (
        <div className="ws-price">{formatPrice(total)}</div>
      )}

      <div className="ws-subhead">Select Service</div>

      <div className="ws-chips">
        {data.options?.map((opt) => (
          <Chip
            key={opt.label}
            active={selectedMain === opt.label}
            onClick={() =>
              setSelectedMain(selectedMain === opt.label ? null : opt.label)
            }
          >
            {opt.label}
          </Chip>
        ))}
      </div>

      {selectedMain &&
        data.options?.find((option) => option.label === selectedMain)?.subOptions
          ?.length > 0 && (
          <div className="ws-subsection">
            <div className="ws-subhead small">Choose {selectedMain} Type</div>
            <div className="ws-chips">
              {data.options
                .find((option) => option.label === selectedMain)
                .subOptions.map((subOption) => (
                  <Chip
                    key={subOption.label}
                    active={selectedSub === subOption.label}
                    onClick={() =>
                      setSelectedSub(
                        selectedSub === subOption.label ? null : subOption.label
                      )
                    }
                  >
                    {subOption.label}
                  </Chip>
                ))}
            </div>
          </div>
        )}
      {selectedMain &&
        data.options
          ?.find((opt) => opt.label === selectedMain)
          ?.subOptions?.find((sub) => sub.label === selectedSub)
          ?.subOptions?.length > 0 && (

          <div className="ws-subsection">
            <div className="ws-subhead small">
              Choose {selectedSub} Type
            </div>

            <div className="ws-chips">
              {data.options
                .find((opt) => opt.label === selectedMain)
                .subOptions.find((sub) => sub.label === selectedSub)
                .subSubOptions.map((subSub) => (
                  <Chip
                    key={subSub.label}
                    active={selectedSubSub === subSub.label}
                    onClick={() =>
                      setSelectedSubSub(
                        selectedSubSub === subSub.label ? null : subSub.label
                      )
                    }
                  >
                    {subSub.label}
                  </Chip>
                ))}
            </div>
          </div>
        )}
        {selectedMain &&
  data.options
    ?.find((opt) => opt.label === selectedMain)
    ?.subOptions?.find((sub) => sub.label === selectedSub)
    ?.subSubOptions?.length > 0 && (

    <div className="ws-subsection">
      <div className="ws-subhead small">
        Choose {selectedSub} Option
      </div>

      <div className="ws-chips">
        {data.options
          .find((opt) => opt.label === selectedMain)
          .subOptions.find((sub) => sub.label === selectedSub)
          .subSubOptions.map((subSub) => (
            <Chip
              key={subSub.label}
              active={selectedSubSub === subSub.label}
              onClick={() =>
                setSelectedSubSub(
                  selectedSubSub === subSub.label ? null : subSub.label
                )
              }
            >
              {subSub.label}
            </Chip>
          ))}
      </div>
    </div>
)}

      <TermsList terms={selectedTerms} />

      {selectedPackagesIncludes && (
        <div className="ws-package-box">
          <div className="ws-package-title">Package Includes</div>
          <ul className="ws-package-list">
            {String(selectedPackagesIncludes || "")
              .split(",")
              .filter(Boolean)
              .map((pkg, i) => (
                <li key={i}>
                  <span className="ws-check">✓</span>
                  {pkg.trim()}
                </li>
              ))}
          </ul>
        </div>
      )}

      {typeof addToCart === "function" ? (
        <div className="ws-actions">
          <button className="btn-primary" onClick={handleConfiguredAddToCart}>
            Add to Cart
          </button>
        </div>
      ) : null}
    </div>
  );
}


// --------------------------------------------------
// API → UI Converter with min price detection
// --------------------------------------------------

function normalizeTerms(terms) {
  if (!terms) return [];

  return terms
    .split(/[.,]/)
    .map(t => t.trim())
    .filter(Boolean);
}

function collectLeafTerms(node) {
  const terms = [];

  function walk(n) {
    if (
      n.isLeaf &&
      n.pricingStatus === "Active" &&
      n.terms
    ) {
      terms.push(...normalizeTerms(n.terms));
    }
    n.children?.forEach(walk);
  }

  walk(node);

  // Keep summaries concise when rolling up leaf-level terms.
  return [...new Set(terms)].slice(0, 3);
}

function convertFromTree(tree, imageMap, nameMap, freeTextMap, packagesMap) {
  const getName = (node) =>
    node?.name || nameMap?.[node?.categoryId] || "";
  const getImage = (node) =>
    node?.imageUrl || imageMap?.[node?.categoryId] || null;
  const getPackagesIncludes = (node) =>
    node?.packagesIncludes || packagesMap?.[node?.categoryId] || "";

  const result = tree.map(level0 => {
    const children = level0.children || [];


    /* =====================================================
   ✅ CASE — LEVEL0 ITSELF IS A LEAF (ROOT SIMPLE CARD)
===================================================== */
    if (
      level0.isLeaf &&
      level0.pricingStatus === "Active"
    ) {
      return {
        sectionName: getName(level0),
        cards: [{
          id: level0.categoryId,
          title: getName(level0),
          img: getImage(level0),
          base: Number(level0.price) || 0,
          options: [],
          simple: true,
          terms: normalizeTerms(level0.terms || ""),
          offerText: level0.offerText || "",
          packagesIncludes: getPackagesIncludes(level0)
        }]
      };
    }

    /* =====================================================
       ✅ CASE 0 — LEVEL0 ITSELF IS A LEAF
       ===================================================== */

    /* =====================================================
       🟡 LOGIC 1 — GROUP ONLY IF ALL CHILDREN ARE LEAVES
       (Salon / Zero Trim / Size Based)
       ===================================================== */
    const activeLeaves = children.filter(c =>
      c.isLeaf &&
      c.pricingStatus === "Active"
    );
    const allChildrenAreLeaves =
      children.length &&
      children.every(c => c.isLeaf);

    if (activeLeaves.length > 1 && allChildrenAreLeaves) {

      let minPrice = Infinity;

      const options = activeLeaves.map(c => {
        const price = Number(c.price) || 0;
        minPrice = Math.min(minPrice, price);

        return {
          label: getName(c).trim(),

          price,
          imageUrl: getImage(c),
          terms: normalizeTerms(c.terms || ""),
          offerText: c.offerText || "",
          packagesIncludes: getPackagesIncludes(c),
          subOptions: []
        };
      });

      return {
        sectionName: getName(level0),
        cards: [{
          id: level0.categoryId,
          title: getName(level0),
          img: getImage(level0),
          options,
          base: minPrice === Infinity ? 0 : minPrice,
          defaultMain: options[0]?.label || null,
          defaultSub: null,
          simple: false
        }]
      };
    }

    /* =====================================================
       🔵 LOGIC 2 — NORMAL HIERARCHY (Tuition Flow)
       ===================================================== */
    const cards = children.map(level1 => {

      /* ---------- LEVEL1 IS DIRECT LEAF ---------- */
      if (
        level1.isLeaf &&
        level1.pricingStatus === "Active"
      ) {
        return {
          id: level1.categoryId,
          title: getName(level1),
          img: getImage(level1),
          base: Number(level1.price) || 0,
          options: [],
          simple: true,
          terms: normalizeTerms(level1.terms || ""),
          offerText: level1.offerText || "",
          packagesIncludes: getPackagesIncludes(level1)
        };
      }
      let minPrice = Infinity;
      let defaultMain = null;
      let defaultSub = null;
      const options = [];
      let cardOfferText =
        typeof level1.offerText === "string" && level1.offerText.trim() !== ""
          ? level1.offerText.trim()
          : "";
      (level1.children || []).forEach(level2 => {

        /* ---------- LEVEL2 IS LEAF ---------- */
        if (level2.isLeaf && level2.pricingStatus === "Active") {
          const price = Number(level2.price) || 0;
          // ⭐ IF THIS NODE IS OFFER ONLY (NO PRICE)
          // ⭐ OFFER ONLY NODE → still create an option
          if (
            level2.offerText &&
            !level2.price
          ) {
            options.push({
              label: getName(level2).trim(),

              price: 0,
              imageUrl: getImage(level2),
              terms: normalizeTerms(level2.terms || ""),
              offerText: level2.offerText || "",
              packagesIncludes: getPackagesIncludes(level2),
              subOptions: []
            });

            return;
          }
          options.push({
            label: getName(level2).trim(),

            price,
            imageUrl: getImage(level2),
            terms: normalizeTerms(level2.terms || ""),
            offerText: level2.offerText || "",
            packagesIncludes: getPackagesIncludes(level2),
            subOptions: []
          });

          if (price < minPrice) {
            minPrice = price;
            defaultMain = getName(level2).trim();
          }
        }

        /* ---------- LEVEL2 HAS SUBOPTIONS ---------- */
        else if (level2.children?.length) {

  const subOptions = (level2.children || []).map(level3 => {

    // 🔹 LEVEL 3 = leaf
    if (level3.isLeaf && level3.pricingStatus === "Active") {
      const price = Number(level3.price) || 0;

      if (price < minPrice) {
        minPrice = price;
        defaultMain = getName(level2).trim();
        defaultSub = getName(level3).trim();
      }

      return {
        label: getName(level3).trim(),
        price,
        imageUrl: getImage(level3),
        terms: normalizeTerms(level3.terms || ""),
        offerText: level3.offerText || "",
        packagesIncludes: getPackagesIncludes(level3)
      };
    }

    // 🔹 LEVEL 4 → LEVEL 5 exists
    if (level3.children?.length) {
      return {
        label: getName(level3).trim(),
        price: 0,
        imageUrl: getImage(level3),

        subSubOptions: level3.children
          .filter(c => c.isLeaf && c.pricingStatus === "Active")
          .map(c => ({
            label: getName(c).trim(),
            price: Number(c.price) || 0,
            imageUrl: getImage(c),
            terms: normalizeTerms(c.terms || ""),
            offerText: c.offerText || "",
            packagesIncludes: getPackagesIncludes(c)
          }))
          .filter(option => {
            const price = Number(option.price) || 0;

            if (price < minPrice) {
              minPrice = price;
              defaultMain = getName(level2).trim();
              defaultSub = getName(level3).trim();
            }

            return true;
          })
      };
    }

    return null;
  }).filter(Boolean).filter(option => {
    if (option.subSubOptions) {
      return option.subSubOptions.length > 0;
    }

    return true;
  });

  if (subOptions.length) {
    options.push({
      label: getName(level2).trim(),
      price: 0,
      imageUrl: getImage(level2),
      subOptions
    });
  }
}

      });

      if (!options.length && !cardOfferText) return null;
      if (!defaultMain && options.length) {
        defaultMain = options[0].label;
      }

      return {
        id: level1.categoryId,
        title: getName(level1),
        img: getImage(level1),
        options,
        base: minPrice === Infinity ? 0 : minPrice,
        defaultMain,
        defaultSub,
        simple: false,
        terms: collectLeafTerms(level1),
        offerText: cardOfferText || ""
      };

    }).filter(Boolean);

    return {
      sectionName: getName(level0),
      cards
    };

  }).filter(section => section?.cards?.length);

  // ✅ NOW reorder properly
  return result;
}

// --------------------------------------------------
// MAIN Explore Page
// --------------------------------------------------
function ExploreContent({ onReady, onOpenServices }) {
  useSessionGuard();



  // ================= CART + BILLING STATES =================
  const [cartItems, setCartItems] = useState([]);
  const [inventoryConsumptionPreview, setInventoryConsumptionPreview] = useState(null);
  const [inventoryConsumptionLoading, setInventoryConsumptionLoading] = useState(false);
  const [inventoryConsumptionError, setInventoryConsumptionError] = useState("");
  const [quickBillingRetailProducts, setQuickBillingRetailProducts] = useState([]);
  const [quickBillingRetailError, setQuickBillingRetailError] = useState("");
  const [cartOrigin, setCartOrigin] = useState(null);
  const cartOriginRef = useRef(null);
  const [cartOpen, setCartOpen] = useState(false);
  const cartTotal = cartItems.reduce(
    (sum, item) => sum + (Number(item.price) || 0) * (Number(item.qty) || 0),
    0
  );

  const [discountAmount, setDiscountAmount] = useState(0);
  const [discountPercent, setDiscountPercent] = useState(0);
  const [discountMode, setDiscountMode] = useState(null); // "amount" | "percent"
  const [appliedDiscount, setAppliedDiscount] = useState(0);
  const [showDiscountPopup, setShowDiscountPopup] = useState(false);
  const [cashAmountInput, setCashAmountInput] = useState("");
  const [onlineAmountInput, setOnlineAmountInput] = useState("");
  const [cardAmountInput, setCardAmountInput] = useState("");
  const [paymentAllocationError, setPaymentAllocationError] = useState("");
  const [partialPaymentEnabled, setPartialPaymentEnabled] = useState(false);
  const [amountReceivedInput, setAmountReceivedInput] = useState("");
  const partialPaymentUserEditedRef = useRef(false);
  const previousPayablePaiseRef = useRef(0);
  const cashAmountInputRef = useRef("");
  const onlineAmountInputRef = useRef("");
  const cardAmountInputRef = useRef("");
  const paymentHasUserEditedRef = useRef(false);
  const lastEditedPaymentFieldRef = useRef("cash");
  const [standardPaymentMode, setStandardPaymentMode] = useState("ONLINE");
  const [selectedPaymentMode, setSelectedPaymentMode] = useState("STANDARD");
  const [prepaidCapabilities, setPrepaidCapabilities] = useState(null);
  const [prepaidWallets, setPrepaidWallets] = useState([]);
  const [prepaidWallet, setPrepaidWallet] = useState(null);
  const [prepaidWalletStatus, setPrepaidWalletStatus] = useState("idle");
  const [prepaidWalletError, setPrepaidWalletError] = useState("");
  const [prepaidPackageShortcutError, setPrepaidPackageShortcutError] = useState("");
  const [prepaidAuthorization, setPrepaidAuthorization] = useState(null);
  const [prepaidOtp, setPrepaidOtp] = useState("");
  const [prepaidOtpError, setPrepaidOtpError] = useState("");
  const [prepaidOtpBusy, setPrepaidOtpBusy] = useState(false);
  const [prepaidNow, setPrepaidNow] = useState(Date.now());
  const prepaidCapabilitiesRequestRef = useRef(0);
  const prepaidWalletRequestRef = useRef(0);
  const prepaidAuthorizationBindingRef = useRef("");
  const [discountMemberships, setDiscountMemberships] = useState([]);
  const [selectedDiscountMembershipId, setSelectedDiscountMembershipId] = useState("");


  const [resources, setResources] = useState([]);
  const [percentPer100, setPercentPer100] = useState(0);
  const [expiryDays, setExpiryDays] = useState(0);
  const [ruleLoaded, setRuleLoaded] = useState(false);
  const [loyaltyEnabled, setLoyaltyEnabled] = useState(false);


  const [customerMobile, setCustomerMobile] = useState("");
  const [customerSearch, setCustomerSearch] = useState("");
  const [customerSearchResults, setCustomerSearchResults] = useState([]);
  const [customerSearchLoading, setCustomerSearchLoading] = useState(false);
  const [customerSearchError, setCustomerSearchError] = useState("");
  const [customerSearchOpen, setCustomerSearchOpen] = useState(false);
  const [customerSearchRetryNonce, setCustomerSearchRetryNonce] = useState(0);
  const [customerFirstSearchPinned, setCustomerFirstSearchPinned] = useState(false);
  const [billingCustomerIsNew, setBillingCustomerIsNew] = useState(false);
  const [customerName, setCustomerName] = useState("");
  const [loadedCustomerName, setLoadedCustomerName] = useState("");
  const [customerBirthday, setCustomerBirthday] = useState("");
  const [loadedCustomerBirthday, setLoadedCustomerBirthday] = useState("");
  const [customerAnniversary, setCustomerAnniversary] = useState("");
  const [loadedCustomerAnniversary, setLoadedCustomerAnniversary] = useState("");
  const [customerNameStatus, setCustomerNameStatus] = useState("");
  const customerMobileLookupRef = useRef("");
  const customerVerificationRequestRef = useRef(0);
  const customerNameRequestRef = useRef(0);
  const customerProfileEditRevisionRef = useRef(0);
  const customerProfileMobileRevisionRef = useRef(0);
  const [availablePoints, setAvailablePoints] = useState(0);
  const [redeemPoints, setRedeemPoints] = useState(0);
  const [earnPoints, setEarnPoints] = useState(0);

  const [customerId, setCustomerId] = useState(null);
  const [billingId, setBillingId] = useState(null);

  const [showOtpInput, setShowOtpInput] = useState(false);
  const [verifyingCustomer, setVerifyingCustomer] = useState(false);
  const [checkingCustomer, setCheckingCustomer] = useState(false);
  const [customerValidated, setCustomerValidated] = useState(false);
  const [loyaltyWalletStatus, setLoyaltyWalletStatus] = useState("idle");
  const [loyaltyWalletError, setLoyaltyWalletError] = useState("");
  const loyaltyWalletRequestRef = useRef(0);
  const [processingBill, setProcessingBill] = useState(false);
  const processingBillRef = useRef(false);
  const [showBillSuccess, setShowBillSuccess] = useState(false);
  const [billType, setBillType] = useState("customer");
  const [billSuccessMessage, setBillSuccessMessage] = useState("");
  const [receiptSnapshot, setReceiptSnapshot] = useState(null);
  const [membershipPreviewResult, setMembershipPreview] = useState(null);
  const [membershipPreviewResolvedKey, setMembershipPreviewResolvedKey] = useState("");
  const [membershipPreviewLoading, setMembershipPreviewLoading] = useState(false);
  const [membershipPreviewErrorResult, setMembershipPreviewError] = useState("");
  const [membershipPreviewErrorKey, setMembershipPreviewErrorKey] = useState("");
  const [membershipPreviewRetryNonce, setMembershipPreviewRetryNonce] = useState(0);
  const membershipPreviewRequestRef = useRef(0);
  const [gstPreview, setGstPreview] = useState(null);
  const [gstPreviewLoading, setGstPreviewLoading] = useState(false);
  const [gstPreviewError, setGstPreviewError] = useState("");
  const [gstDraftStatus, setGstDraftStatus] = useState("loading");
  const [gstDraftVendorId, setGstDraftVendorId] = useState("");
  const [gstPreviewRetryNonce, setGstPreviewRetryNonce] = useState(0);
  const gstPreviewRequestRef = useRef(0);
  const customerSearchRequestRef = useRef(0);
  const selectedBillingCustomerLabelRef = useRef("");
  const customerOutstandingRequestRef = useRef(0);
  const [customerOutstanding, setCustomerOutstanding] = useState({
    status: "idle",
    customerId: "",
    billCount: 0,
    totalOutstandingPaise: 0,
  });


  const [vendorLoaded, setVendorLoaded] = useState(false);
  const [dataLoaded, setDataLoaded] = useState(false);
  const [category, setCategory] = useState(null);
  const [hrCategory, setHrCategory] = useState(null);
  const [mobile, setMobile] = useState("");
  const [otp, setOtp] = useState("");
  const [otpAttemptToken, setOtpAttemptToken] = useState("");
  const [otpSent, setOtpSent] = useState(false);
  const [loadingOtp, setLoadingOtp] = useState(false);

  const [showLogin, setShowLogin] = useState(false);
  const [isCustomerLoggedIn, setIsCustomerLoggedIn] = useState(false);
  const [showSessionExpiredPopup, setShowSessionExpiredPopup] = useState(false);
  const vendorLogout = async () => {
    if (typeof window === "undefined") return;

    const sessionVendorId = String(localStorage.getItem("vendorSessionVendorId") || vendorId || "");
    const vendorToken = sessionVendorId
      ? localStorage.getItem(`vendorToken:${sessionVendorId}`)
      : null;
    const activeToken = vendorToken || localStorage.getItem("authToken");
    const intentionalLogoutAt = Date.now();
    markIntentionalLogout(localStorage, intentionalLogoutAt);

    const logoutRequest = activeToken
      ? fetch(`${API_BASE_URL}/api/customers/logout`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ token: activeToken }),
          keepalive: true,
        }).catch(() => null)
      : Promise.resolve(null);

    if (sessionVendorId) localStorage.removeItem(`vendorToken:${sessionVendorId}`);
    if (vendorId) localStorage.removeItem(`vendorToken:${vendorId}`);
    if (localStorage.getItem("authToken") === activeToken) localStorage.removeItem("authToken");

    localStorage.removeItem("vendorSessionVendorId");
    localStorage.removeItem("vendorLoginTime");
    localStorage.removeItem("sessionDeviceId");
    localStorage.removeItem("userType");

    pendingLoginDestinationRef.current = null;
    setPendingLoginDestination(null);
    setPendingAction(null);
    setHasActiveVendorSession(false);
    setVendorSessionPrincipal("");
    setAuthenticatedOperator(null);
    setStaffDashboardPermissions([]);
    setStaffPermissionsLoaded(false);
    setCanManageQuickLoginPasscode(false);
    setShowSessionExpiredPopup(false);
    resetBillingState();
    setViewMode("preview");
    window.dispatchEvent(new Event("storage"));
    window.dispatchEvent(new Event("auth-changed"));
    window.setTimeout(() => {
      if (localStorage.getItem("ynotIntentionalLogoutAt") === String(intentionalLogoutAt)) {
        localStorage.removeItem("ynotIntentionalLogoutAt");
      }
    }, 5000);
    await logoutRequest;
  };
  const getStoredViewMode = () => {
    if (typeof window === "undefined") return "preview";
    const stored = localStorage.getItem("viewMode");
    if (stored === "new-dashboard") return "preview";
    return stored || "preview";
  };
  const [viewMode, setViewMode] = useState("preview");
  const [appointmentCalendarInitialDate, setAppointmentCalendarInitialDate] = useState("");
  const previousViewModeRef = useRef("preview");
  const quickBillingReturnViewRef = useRef("preview");

  useEffect(() => {
    const stored = localStorage.getItem("viewMode");

    if (stored && stored !== "new-dashboard") {
      setViewMode(stored);
    }
  }, []); const persistViewMode = (nextMode) => {
    if (typeof window !== "undefined") {
      if (nextMode === "new-dashboard") {
        localStorage.removeItem("viewMode");
      } else {
        localStorage.setItem("viewMode", nextMode);
      }
    }
    setViewMode(nextMode);
  };

  useEffect(() => {
    const handleSessionExpired = () => {
      if (isRecentIntentionalLogout(localStorage)) {
        setShowSessionExpiredPopup(false);
        return;
      }
      vendorLogout();
      resetQuickLoginPasscodeModal();
      setShowSessionExpiredPopup(true);
      setShowVendorLogin(false);
      setShowLogin(false);
      setOpenServices(false);
      setServiceType(null);
      setServiceLoading(false);
      setPendingLoginDestination(null);
      setPendingAction(null);
      persistViewMode("preview");
    };

    window.addEventListener("session-expired", handleSessionExpired);
    return () =>
      window.removeEventListener("session-expired", handleSessionExpired);
  }, []);
  const vendorIdRef = useRef(null);
  const [activeRevenueTab, setActiveRevenueTab] = useState("today");
  const [selectedRevenueCustomer, setSelectedRevenueCustomer] = useState(null);
  const [showOptions, setShowOptions] = useState(false);
  const [openServices, setOpenServices] = useState(false);
  const [serviceType, setServiceType] = useState(null);
  const [galleryReadOnly, setGalleryReadOnly] = useState(true);
  const [serviceLoading, setServiceLoading] = useState(false);

  const [showVendorLogin, setShowVendorLogin] = useState(false);
  const previousShowVendorLoginRef = useRef(false);
  const [vendorMobile, setVendorMobile] = useState("");
  const [vendorOtp, setVendorOtp] = useState("");
  const [vendorOtpAttemptToken, setVendorOtpAttemptToken] = useState("");
  const [showVendorOtp, setShowVendorOtp] = useState(false);
  const [showVendorPasscode, setShowVendorPasscode] = useState(false);
  const [vendorPasscode, setVendorPasscode] = useState("");
  const [vendorPasscodeError, setVendorPasscodeError] = useState("");
  const [verifyingVendorPasscode, setVerifyingVendorPasscode] = useState(false);
  const [loginAsAdmin, setLoginAsAdmin] = useState(false);
  const [pendingAction, setPendingAction] = useState(null);
  const [pendingLoginDestination, setPendingLoginDestination] = useState(null);
  const pendingLoginDestinationRef = useRef(null);
  const [hasActiveVendorSession, setHasActiveVendorSession] = useState(false);
  const [vendorSessionPrincipal, setVendorSessionPrincipal] = useState("");
  const [authenticatedOperator, setAuthenticatedOperator] = useState(null);
  const [staffDashboardPermissions, setStaffDashboardPermissions] = useState([]);
  const [staffPermissionsLoaded, setStaffPermissionsLoaded] = useState(false);
  const [sessionContextRefresh, setSessionContextRefresh] = useState(0);
  const [canManageQuickLoginPasscode, setCanManageQuickLoginPasscode] = useState(false);
  const [showQuickLoginPasscodeModal, setShowQuickLoginPasscodeModal] = useState(false);
  const [quickLoginPasscode, setQuickLoginPasscode] = useState("");
  const [quickLoginConfirmPasscode, setQuickLoginConfirmPasscode] = useState("");
  const [quickLoginPasscodeError, setQuickLoginPasscodeError] = useState("");
  const [quickLoginPasscodeNotice, setQuickLoginPasscodeNotice] = useState("");
  const [savingQuickLoginPasscode, setSavingQuickLoginPasscode] = useState(false);

  const finalTotal = Math.max(cartTotal - appliedDiscount, 0);

  const [showAdminPasscode, setShowAdminPasscode] = useState(false);
  const [, setAdminPasscode] = useState("");

  const resetVendorPasscodeState = () => {
    setShowVendorPasscode(false);
    setVendorPasscode("");
    setVendorPasscodeError("");
    setVerifyingVendorPasscode(false);
  };

  const resetQuickLoginPasscodeModal = () => {
    setShowQuickLoginPasscodeModal(false);
    setQuickLoginPasscode("");
    setQuickLoginConfirmPasscode("");
    setQuickLoginPasscodeError("");
    setSavingQuickLoginPasscode(false);
  };

  const openQuickLoginPasscodeSettings = () => {
    setQuickLoginPasscodeNotice("");
    setQuickLoginPasscodeError("");
    setQuickLoginPasscode("");
    setQuickLoginConfirmPasscode("");
    setShowQuickLoginPasscodeModal(true);
  };

  const resetVendorLoginState = ({ clearPendingAction = true } = {}) => {
    setShowVendorLogin(false);
    setLoginAsAdmin(false);
    setShowAdminPasscode(false);
    setAdminPasscode("");
    setShowVendorOtp(false);
    setVendorOtp("");
    setVendorOtpAttemptToken("");
    resetVendorPasscodeState();
    resetQuickLoginPasscodeModal();
    if (clearPendingAction) {
      setPendingAction(null);
    }
    pendingLoginDestinationRef.current = null;
    setPendingLoginDestination(null);
  };

  const getWhatsAppBillingWarning = (response) => {
    const whatsapp = response?.whatsapp || {};
    if (
      ["ynot_msg91", "ynot_meta"].includes(whatsapp.provider) &&
      whatsapp.sendExpected === false &&
      whatsapp.reason === "insufficient_balance"
    ) {
      return "Bill generated successfully. WhatsApp message was not sent because your WhatsApp balance is 0. Please recharge to continue sending bills on WhatsApp.";
    }
    return "";
  };

  const getReceiptVendorPhone = () => {
    return String(
      vendorInfo?.phone ||
      vendorInfo?.mobile ||
      vendorInfo?.businessPhone ||
      vendorInfo?.contactPhone ||
      ""
    ).trim();
  };

  const getReceiptVendorAddress = () => {
    return String(
      vendorInfo?.location?.address ||
      vendorInfo?.address ||
      vendorInfo?.businessAddress ||
      vendorInfo?.fullAddress ||
      ""
    ).trim();
  };

  const buildBillingCartItemsSnapshot = () => {
    return cartItems.map((item) => {
      const stylistAllocations = serializeStylistAllocations(item);
      return {
        itemId: item.itemId,
        lineKey: item.cartKey || item.lineKey || item.itemId,
        itemSource: item.itemSource,
        itemType: item.itemType,
        categoryId: item.categoryId,
        name: item.name,
        price: Number(item.price) || 0,
        qty: Number(item.qty) || 1,
        total: (Number(item.price) || 0) * (Number(item.qty) || 1),
        resourceId: stylistAllocations.length === 1 ? stylistAllocations[0].resourceId : null,
        resourceName: item.resourceName || "",
        stylistAllocations,
        parentId: item.parentId || null,
        rootCategoryId: item.rootCategoryId || null,
        nodePath: item.nodePath || [],
        categoryPathIds: item.categoryPathIds || [],
        inventoryConsumptionOverrides: Array.isArray(item.inventoryConsumptionOverrides)
          ? item.inventoryConsumptionOverrides
          : [],
        retailUnitLabel: item.retailUnitLabel,
        retailPackageSizeBaseUnits: item.retailPackageSizeBaseUnits,
        retailBaseUnit: item.retailBaseUnit,
      };
    });
  };

  const buildMembershipPreviewItems = () =>
    cartItems.map((item) => ({
      itemId: item.itemId,
      name: item.name,
      price: Number(item.price) || 0,
      qty: Number(item.qty) || 1,
      total: (Number(item.price) || 0) * (Number(item.qty) || 1),
      cartKey: item.cartKey || item.itemId || "",
      categoryId: item.categoryId || null,
      nodePath: item.nodePath || [],
      categoryPathIds: item.categoryPathIds || [],
    }));

  const gstPreviewItems = useMemo(() =>
    cartItems.map((item) => ({
      itemId: item.itemId,
      itemSource: item.itemSource,
      qty: Number(item.qty) || 1,
    })), [cartItems]);

  const formatMembershipPreviewAmount = (value) =>
    `₹${Number(value || 0).toLocaleString("en-IN")}`;

  const hasQualifyingMembershipPreview = () =>
    Boolean(
      membershipPreview?.hasEffectiveMembership &&
      membershipPreview?.preview?.qualifiesForMinimum &&
      Number(membershipPreview?.preview?.membershipDiscountAmount || 0) > 0
    );

  const getAuthoritativeCartTotal = () => {
    if (membershipPreview?.hasEffectiveMembership) {
      return Number(
        membershipPreview?.preview?.finalPayableAmount ??
          Math.max(
            Number(membershipPreview?.preview?.previewPayableAmount ?? finalTotal) -
              Number(redeemPoints || 0),
            0
          )
      );
    }
    return Math.max(Number(finalTotal || 0) - Number(redeemPoints || 0), 0);
  };

  const getAuthoritativeEarnPoints = () => {
    if (membershipPreview?.hasEffectiveMembership) {
      return Number(membershipPreview?.preview?.estimatedRewardPoints || 0);
    }
    return Math.floor(
      (Math.max(Number(finalTotal || 0) - Number(redeemPoints || 0), 0) / 100) *
        Number(percentPer100 || 0)
    );
  };

  const handleBillingCustomerInputChange = (value) => {
    const inputValue = String(value || "");
    const nextMobile = normalizeQuickBillingCustomerSearch(inputValue).mobile;

    customerSearchRequestRef.current += 1;
    customerVerificationRequestRef.current += 1;
    customerNameRequestRef.current += 1;
    customerProfileEditRevisionRef.current += 1;
    customerProfileMobileRevisionRef.current = customerProfileEditRevisionRef.current;
    loyaltyWalletRequestRef.current += 1;
    prepaidWalletRequestRef.current += 1;
    selectedBillingCustomerLabelRef.current = "";
    setCustomerSearch(inputValue);
    setCustomerMobile(nextMobile);
    customerMobileLookupRef.current = nextMobile;
    setCustomerSearchOpen(true);
    setCustomerSearchResults([]);
    setCustomerSearchError("");
    setBillingCustomerIsNew(false);
    setCustomerId(null);
    setCustomerValidated(false);
    setVerifyingCustomer(false);
    setCheckingCustomer(false);
    setAvailablePoints(0);
    setRedeemPoints(0);
    setLoyaltyWalletStatus("idle");
    setLoyaltyWalletError("");
    setCustomerName("");
    setLoadedCustomerName("");
    setCustomerBirthday("");
    setLoadedCustomerBirthday("");
    setCustomerAnniversary("");
    setLoadedCustomerAnniversary("");
    setCustomerNameStatus("");
    setMembershipPreview(null);
    setMembershipPreviewResolvedKey("");
    setDiscountMemberships([]);
    setSelectedDiscountMembershipId("");
    setMembershipPreviewError("");
    setMembershipPreviewErrorKey("");
    setMembershipPreviewLoading(false);
    setStandardPaymentMode("ONLINE");
    setSelectedPaymentMode("STANDARD");
    setPartialPaymentEnabled(false);
    setAmountReceivedInput("");
    partialPaymentUserEditedRef.current = false;
    setPrepaidWallets([]);
    setPrepaidWallet(null);
    setPrepaidWalletStatus("idle");
    setPrepaidWalletError("");
    setPrepaidPackageShortcutError("");
    setPrepaidAuthorization(null);
    setPrepaidOtp("");
    setPrepaidOtpError("");
  };

  const fetchVendorCustomerName = async ({ mobile, customerId: resolvedCustomerId }) => {
    if (!vendorId || !mobile || mobile.length !== 10 || !resolvedCustomerId) return;
    const requestId = customerNameRequestRef.current + 1;
    const expectedVendorId = String(vendorId);
    const expectedEditRevision = customerProfileMobileRevisionRef.current;
    customerNameRequestRef.current = requestId;
    const vendorToken =
      typeof window !== "undefined"
        ? localStorage.getItem(`vendorToken:${vendorId}`)
        : null;
    if (!vendorToken) return;

    try {
      setCustomerNameStatus("Loading saved details...");
      const res = await fetch(
        `${API_BASE_URL}/api/vendor/dashboard/customer/profile?vendorId=${encodeURIComponent(vendorId)}&phone=${encodeURIComponent(`91${mobile}`)}`,
        {
          cache: "no-store",
          headers: {
            Authorization: `Bearer ${vendorToken}`,
          },
        }
      );
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) throw new Error(json?.message || "Name lookup failed");
      if (
        customerNameRequestRef.current !== requestId ||
        customerMobileLookupRef.current !== mobile ||
        customerProfileEditRevisionRef.current !== expectedEditRevision ||
        String(vendorIdRef.current || "") !== expectedVendorId
      ) return;
      const nextName = String(json?.data?.name || "");
      const nextBirthday = String(json?.data?.birthdayMonthDay || "");
      const nextAnniversary = String(json?.data?.anniversaryMonthDay || "");
      setCustomerName(nextName);
      setLoadedCustomerName(nextName);
      setCustomerBirthday(nextBirthday);
      setLoadedCustomerBirthday(nextBirthday);
      setCustomerAnniversary(nextAnniversary);
      setLoadedCustomerAnniversary(nextAnniversary);
      setCustomerNameStatus(
        nextName || nextBirthday || nextAnniversary ? "Saved details loaded" : ""
      );
    } catch {
      if (
        customerNameRequestRef.current === requestId &&
        customerMobileLookupRef.current === mobile &&
        customerProfileEditRevisionRef.current === expectedEditRevision &&
        String(vendorIdRef.current || "") === expectedVendorId
      ) {
        setCustomerNameStatus("");
      }
    }
  };

  const saveVendorCustomerNameIfNeeded = async ({ vendorToken }) => {
    const profileChanges = buildCustomerProfilePatch({
      current: {
        name: customerName,
        birthdayMonthDay: customerBirthday,
        anniversaryMonthDay: customerAnniversary,
      },
      loaded: {
        name: loadedCustomerName,
        birthdayMonthDay: loadedCustomerBirthday,
        anniversaryMonthDay: loadedCustomerAnniversary,
      },
    });
    if (!profileChanges.valid) throw new Error(profileChanges.error);
    if (!vendorId || !customerId || !Object.keys(profileChanges.patch).length) return;

    const res = await fetch(`${API_BASE_URL}/api/vendor/dashboard/customer/profile`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        ...(vendorToken ? { Authorization: `Bearer ${vendorToken}` } : {}),
      },
      body: JSON.stringify({
        vendorId,
        customerId,
        ...profileChanges.patch,
      }),
    });
    const json = await res.json().catch(() => null);
    if (!res.ok || !json?.success) {
      throw new Error(json?.message || "Unable to save customer details");
    }
    setLoadedCustomerName(String(json?.data?.name || ""));
    setLoadedCustomerBirthday(String(json?.data?.birthdayMonthDay || ""));
    setLoadedCustomerAnniversary(String(json?.data?.anniversaryMonthDay || ""));
  };

  const selectBillingCustomerSearchResult = (result) => {
    const digits = String(result?.fullNumber || result?.phone || "").replace(/\D/g, "");
    const localPhone = digits.startsWith("91") && digits.length > 10 ? digits.slice(2) : digits;
    const nextMobile = localPhone.slice(-10);
    const nextName = String(result?.name || "");
    const nextBirthday = String(result?.birthdayMonthDay || "");
    const nextAnniversary = String(result?.anniversaryMonthDay || "");
    const nextCustomerId = result?.customerId || null;
    if (!/^\d{10}$/.test(nextMobile)) return;
    const customerChanged =
      String(customerId || "") !== String(nextCustomerId || "") || customerMobile !== nextMobile;

    const prepaidSelectionAction = getPrepaidWalletSelectionAction({
      currentCustomerId: customerId,
      nextCustomerId,
      walletStatus: prepaidWalletStatus,
    });

    const selectedLabel = nextName ? `${nextName} ${nextMobile}` : nextMobile;
    customerSearchRequestRef.current += 1;
    customerProfileEditRevisionRef.current += 1;
    customerProfileMobileRevisionRef.current = customerProfileEditRevisionRef.current;
    selectedBillingCustomerLabelRef.current = selectedLabel;
    setCustomerSearch(selectedLabel);
    setCustomerSearchOpen(false);
    setCustomerSearchResults([]);
    setBillingCustomerIsNew(false);
    setCustomerMobile(nextMobile);
    customerMobileLookupRef.current = nextMobile;
    setCustomerName(nextName);
    setLoadedCustomerName(nextName);
    setCustomerBirthday(nextBirthday);
    setLoadedCustomerBirthday(nextBirthday);
    setCustomerAnniversary(nextAnniversary);
    setLoadedCustomerAnniversary(nextAnniversary);
    setCustomerNameStatus(
      nextName || nextBirthday || nextAnniversary ? "Saved details loaded" : ""
    );
    setCustomerId(nextCustomerId);
    if (customerChanged) {
      setMembershipPreview(null);
      setMembershipPreviewResolvedKey("");
      setMembershipPreviewError("");
      setMembershipPreviewErrorKey("");
      setMembershipPreviewLoading(Boolean(nextCustomerId && cartItems.length > 0));
      setDiscountMemberships([]);
      setSelectedDiscountMembershipId("");
    }
    setAvailablePoints(0);
    setRedeemPoints(0);
    loyaltyWalletRequestRef.current += 1;
    setLoyaltyWalletStatus(nextCustomerId ? "loading" : "idle");
    setLoyaltyWalletError("");
    if (nextCustomerId) {
      fetchWallet(nextCustomerId, nextMobile);
    }
    setStandardPaymentMode("ONLINE");
    setSelectedPaymentMode("STANDARD");
    if (prepaidSelectionAction === "RESET") {
      prepaidWalletRequestRef.current += 1;
      setPrepaidWallets([]);
      setPrepaidWallet(null);
      setPrepaidWalletStatus(nextCustomerId ? "loading" : "idle");
      setPrepaidWalletError("");
      setPrepaidPackageShortcutError("");
    } else if (prepaidSelectionAction === "RETRY") {
      fetchPrepaidWallet(nextCustomerId);
    }
    setPrepaidAuthorization(null);
    setPrepaidOtp("");
    setPrepaidOtpError("");
  };

  const requestBillingCustomerSearch = () => {
    const validation = validateQuickBillingCustomerSearch(customerSearch);
    if (!validation.valid) {
      setCustomerSearchError(validation.error);
      setCustomerSearchOpen(true);
      return;
    }
    setCustomerSearchError("");
    setCustomerSearchOpen(true);
    setCustomerSearchRetryNonce((current) => current + 1);
  };

  const renderBillingCustomerSearch = ({ customerFirst = false } = {}) => {
    const packageCount = getPrepaidPackageWallets(prepaidWallets).length;
    const valueWalletCount = prepaidWallets.filter(
      (wallet) => wallet?.walletType === "PREPAID_VALUE" && Number(wallet.remainingAmountPaise) > 0
    ).length;

    if (customerId) {
      return (
        <section className={`quick-billing-customer-summary${customerFirst ? " customer-first" : ""}`}>
          <div className="quick-billing-customer-identity">
            <span className="quick-billing-customer-icon" aria-hidden="true">
              <LuUserRound />
            </span>
            <div className="quick-billing-customer-summary-copy">
              <span>Selected Customer</span>
              <strong title={customerName || "Customer"}>{customerName || "Customer"}</strong>
              <small>+91 {customerMobile}</small>
            </div>
          </div>
          <div className="quick-billing-customer-summary-meta">
            {loyaltyWalletStatus === "ready" ? <span>{availablePoints} loyalty points</span> : null}
            {packageCount > 0 ? <span>{packageCount} prepaid package{packageCount === 1 ? "" : "s"}</span> : null}
            {valueWalletCount > 0 ? <span>{valueWalletCount} prepaid wallet{valueWalletCount === 1 ? "" : "s"} available</span> : null}
          </div>
          <button type="button" onClick={() => handleBillingCustomerInputChange("")}>
            Change Customer
          </button>
          {customerOutstanding.status === "ready" &&
          customerOutstanding.customerId === String(customerId) &&
          customerOutstanding.billCount > 0 &&
          customerOutstanding.totalOutstandingPaise > 0 ? (
            <div className="quick-billing-customer-outstanding-alert" role="status">
              <div>
                <strong>
                  Previous outstanding ₹{formatPaymentPaiseInput(customerOutstanding.totalOutstandingPaise)}
                </strong>
                <span>
                  {customerOutstanding.billCount} outstanding bill{customerOutstanding.billCount === 1 ? "" : "s"}
                </span>
              </div>
              {canCollectOutstanding ? (
                <button
                  type="button"
                  onClick={() => openOutstandingPayments({
                    id: String(customerId),
                    label: customerName || `+91 ${customerMobile}`,
                  })}
                >
                  View &amp; Collect
                </button>
              ) : null}
            </div>
          ) : null}
        </section>
      );
    }

    return (
    <div className={`quick-billing-customer-search${customerFirst ? " customer-first" : ""}`}>
      <label>
        Customer Search <span>(Optional)</span>
      </label>
      <div className="quick-billing-customer-search-row">
        <input
          value={customerSearch}
          onChange={(e) => handleBillingCustomerInputChange(e.target.value)}
          onFocus={() => {
            if (customerFirst) setCustomerFirstSearchPinned(true);
            if (customerSearchResults.length || customerSearchLoading || customerSearchError) {
              setCustomerSearchOpen(true);
            }
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              requestBillingCustomerSearch();
            }
          }}
          placeholder="Enter customer mobile number"
          inputMode="tel"
          autoComplete="tel"
        />
        <button type="button" onClick={requestBillingCustomerSearch} disabled={customerSearchLoading}>
          {customerSearchLoading ? "Searching..." : "Search"}
        </button>
      </div>
      {customerSearchOpen && (customerSearchLoading || customerSearchError || customerSearchResults.length > 0 || customerSearch.trim().length >= 2) ? (
        <div className="quick-billing-customer-search-results">
          {customerSearchLoading ? (
            <div style={{ padding: "10px", color: "#aaa", fontSize: "13px" }}>Searching...</div>
          ) : customerSearchError ? (
            <div style={{ padding: "10px", color: "#fca5a5", fontSize: "13px" }}>{customerSearchError}</div>
          ) : customerSearchResults.length ? (
            customerSearchResults.map((result) => (
              <button
                key={`${result.customerId}-${result.fullNumber || result.phone}`}
                type="button"
                onClick={() => selectBillingCustomerSearchResult(result)}
                className="quick-billing-customer-search-result"
              >
                <div style={{ fontWeight: 700 }}>{result.name || result.fullNumber || result.phone || "Customer"}</div>
                {result.name ? (
                  <div style={{ color: "#aaa", fontSize: "12px", marginTop: "2px" }}>
                    {result.fullNumber ? `+${result.fullNumber}` : result.phone || ""}
                  </div>
                ) : null}
              </button>
            ))
          ) : customerMobile ? null : (
            <div style={{ padding: "10px", color: "#aaa", fontSize: "13px" }}>
              No matching customers.
            </div>
          )}
        </div>
      ) : null}
      {customerMobile ? (
        <div style={{ color: "#aaa", fontSize: "12px", marginTop: "6px" }}>
          {billingCustomerIsNew
            ? `No existing customer found for +91 ${customerMobile}. Continue billing to create this customer.`
            : `Billing mobile: +91 ${customerMobile}`}
        </div>
      ) : customerSearch.trim() ? (
        <div style={{ color: "#aaa", fontSize: "12px", marginTop: "6px" }}>
          Select a customer or enter a valid 10-digit mobile number. Clear this field for walk-in billing.
        </div>
      ) : null}
    </div>
    );
  };

  const renderBillingCustomerDetails = () => {
    if (!customerMobile || customerMobile.length !== 10) return null;

    const birthdayValidation = validateCustomerMonthDay(customerBirthday, "Birthday");
    const anniversaryValidation = validateCustomerMonthDay(customerAnniversary, "Anniversary");
    const updateProfileField = (setter, value) => {
      customerProfileEditRevisionRef.current += 1;
      setter(value);
      setCustomerNameStatus("");
    };

    return (
      <section className="quick-billing-customer-details" aria-label="Customer details">
        <label className="quick-billing-customer-detail full-width">
          <span>Customer Name {billingCustomerIsNew ? "(optional)" : ""}</span>
          <input
            value={customerName}
            onChange={(event) => updateProfileField(setCustomerName, event.target.value)}
            placeholder="Optional customer name"
            maxLength={100}
            autoComplete="name"
          />
        </label>
        <label className="quick-billing-customer-detail">
          <span>Birthday <small>(optional)</small></span>
          <input
            value={customerBirthday}
            onChange={(event) =>
              updateProfileField(setCustomerBirthday, formatCustomerMonthDayInput(event.target.value))
            }
            placeholder="MM/DD"
            inputMode="numeric"
            maxLength={5}
            aria-invalid={!birthdayValidation.valid}
          />
          {!birthdayValidation.valid ? <small className="error">{birthdayValidation.error}</small> : null}
        </label>
        <label className="quick-billing-customer-detail">
          <span>Anniversary <small>(optional)</small></span>
          <input
            value={customerAnniversary}
            onChange={(event) =>
              updateProfileField(setCustomerAnniversary, formatCustomerMonthDayInput(event.target.value))
            }
            placeholder="MM/DD"
            inputMode="numeric"
            maxLength={5}
            aria-invalid={!anniversaryValidation.valid}
          />
          {!anniversaryValidation.valid ? (
            <small className="error">{anniversaryValidation.error}</small>
          ) : null}
        </label>
        {customerNameStatus ? (
          <div className="quick-billing-customer-detail-status">{customerNameStatus}</div>
        ) : null}
      </section>
    );
  };

  const renderMembershipPreviewCard = () => {
    if (membershipVerification.pending) {
      return (
        <div className="membership-billing-preview-card">
          <div className="membership-billing-preview-head">
            <strong>Membership</strong>
            <span className="membership-billing-status">Checking...</span>
          </div>
        </div>
      );
    }
    if (membershipPreviewError) {
      return (
        <div className="membership-billing-preview-card warning">
          <div className="membership-billing-preview-head">
            <strong>Membership</strong>
            <span className="membership-billing-status">Unavailable</span>
          </div>
          <p>{membershipPreviewError}</p>
          <button
            type="button"
            className="membership-billing-preview-retry"
            onClick={() => setMembershipPreviewRetryNonce((current) => current + 1)}
          >
            Retry membership check
          </button>
        </div>
      );
    }
    const membershipSelector = discountMemberships.length > 1 ? (
      <fieldset className="membership-billing-selector">
        <legend>Select one Discount Membership</legend>
        {discountMemberships.map((membership) => (
          <label
            key={membership.id}
            className={selectedDiscountMembershipId === membership.id ? "selected" : ""}
          >
            <input
              type="radio"
              name="quick-billing-discount-membership"
              checked={selectedDiscountMembershipId === membership.id}
              onChange={() => setSelectedDiscountMembershipId(membership.id)}
            />
            <span>
              <strong>{membership.planName || "Discount Membership"}</strong>
              <small>
                {Number(membership.discountPercentage || 0)}% · Expires {membership.expiresAt
                  ? new Date(membership.expiresAt).toLocaleDateString("en-IN")
                  : "-"}
              </small>
            </span>
          </label>
        ))}
        {!selectedDiscountMembershipId ? <small>Select one membership. Benefits are never stacked.</small> : null}
      </fieldset>
    ) : null;
    if (membershipPreview?.selectionRequired) return membershipSelector;
    if (!membershipPreview?.hasEffectiveMembership) return null;

    const preview = membershipPreview.preview || {};
    const membership = membershipPreview.membership || {};
    const discountPercentage = Number(membership.discountPercentage || preview.discountPercentage || 0);
    const minimumBillAmount = Number(membership.minimumBillAmount || preview.minimumBillAmount || 0);
    const subtotal = Number(preview.subtotal || 0);
    const membershipDiscountAmount = Number(preview.membershipDiscountAmount || 0);
    const additionalManualDiscountAmount = Number(preview.additionalManualDiscountAmount || 0);
    const estimatedRewardPoints = Number(preview.estimatedRewardPoints || 0);
    const redeemValue = Math.max(Number(redeemPoints || 0), 0);
    const previewPayableBeforeRedemption = Number(preview.previewPayableAmount ?? subtotal);
    const previewFinalPaid = Math.max(previewPayableBeforeRedemption - redeemValue, 0);
    const qualifiesForMinimum = preview.qualifiesForMinimum === true;
    const remainingToQualify = Math.max(minimumBillAmount - subtotal, 0);
    const statusLabel = qualifiesForMinimum ? "Eligible" : "Below minimum";
    const previewMessage = qualifiesForMinimum
      ? "This membership discount will be applied when the bill is generated."
      : `Spend ${formatMembershipPreviewAmount(remainingToQualify)} more to qualify.`;

    return (
      <>
      {membershipSelector}
      <div className="membership-billing-preview-card">
        <div className="membership-billing-preview-head">
          <strong>{membership.planName || "Membership"}</strong>
          <span className={`membership-billing-status ${qualifiesForMinimum ? "eligible" : "below"}`}>
            {statusLabel}
          </span>
        </div>
        <div className="membership-billing-preview-meta">
          {discountPercentage}% discount · Min bill {formatMembershipPreviewAmount(minimumBillAmount)}
          {membership.expiresAt ? (
            <> · Expires {new Date(membership.expiresAt).toLocaleDateString("en-IN")}</>
          ) : null}
        </div>
        <div className="membership-billing-preview-lines">
          <div>
            <span>Membership discount</span>
            <strong>
              {membershipDiscountAmount > 0 ? "-" : ""}
              {formatMembershipPreviewAmount(membershipDiscountAmount)}
            </strong>
          </div>
          {additionalManualDiscountAmount > 0 && (
            <div>
              <span>Additional discount</span>
              <strong>-{formatMembershipPreviewAmount(additionalManualDiscountAmount)}</strong>
            </div>
          )}
          {redeemValue > 0 && (
            <div>
              <span>Points redeemed</span>
              <strong>-{formatMembershipPreviewAmount(redeemValue)}</strong>
            </div>
          )}
          <div className="preview-payable">
            <span>Final payable</span>
            <strong>{formatMembershipPreviewAmount(previewFinalPaid)}</strong>
          </div>
          <div>
            <span>Estimated loyalty points</span>
            <strong>{estimatedRewardPoints}</strong>
          </div>
        </div>
        {preview.manualDiscountCapped && (
          <small>Manual discount preview is capped to eligible item balances.</small>
        )}
        <small>{previewMessage}</small>
      </div>
      </>
    );
  };

  const formatGstPreviewAmount = (paise) =>
    `₹${(Number(paise || 0) / 100).toLocaleString("en-IN", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })}`;

  const renderGstPreviewCard = () => {
    const totals = gstPreview?.totals;
    const summaryRates = totals
      ? getGstSummaryPercentages(gstPreview?.lines, totals)
      : null;
    return (
      <details className="gst-bill-preview-card">
        <summary>
          <span>GST Bill Summary</span>
        </summary>
        <div className="gst-bill-preview-body">
          <p>Current bill tax summary based on the saved GST settings.</p>
          {gstPreviewLoading ? <p>Calculating server-verified GST preview...</p> : null}
          {gstPreviewError ? (
            <div className="gst-bill-preview-error" role="alert">
              <p>{gstPreviewError}</p>
              <button
                type="button"
                onClick={() => setGstPreviewRetryNonce((value) => value + 1)}
              >
                Retry GST preview
              </button>
            </div>
          ) : null}
          {totals && !gstPreviewLoading ? (
            <>
              {(gstPreview.warnings || []).some(
                (warning) => warning.code === "classification_missing"
              ) ? (
                <small className="gst-bill-preview-warning">
                  SAC/HSN is not provided. GST remains calculated; the completed bill will use the appropriate document label.
                </small>
              ) : null}
              <div className="gst-bill-preview-lines">
                <div><span>Subtotal</span><strong>{formatGstPreviewAmount(totals.grossAmountPaise)}</strong></div>
                <div><span>Manual discount</span><strong>-{formatGstPreviewAmount(totals.manualDiscountPaise)}</strong></div>
                <div><span>Membership discount</span><strong>-{formatGstPreviewAmount(totals.membershipDiscountPaise)}</strong></div>
                <div><span>Taxable amount</span><strong>{formatGstPreviewAmount(totals.taxableValuePaise)}</strong></div>
                {totals.cgstPaise > 0 ? <div><span>CGST{summaryRates?.cgst ? ` (${summaryRates.cgst})` : ""}</span><strong>{formatGstPreviewAmount(totals.cgstPaise)}</strong></div> : null}
                {totals.sgstPaise > 0 ? <div><span>SGST{summaryRates?.sgst ? ` (${summaryRates.sgst})` : ""}</span><strong>{formatGstPreviewAmount(totals.sgstPaise)}</strong></div> : null}
                {totals.utgstPaise > 0 ? <div><span>UTGST{summaryRates?.utgst ? ` (${summaryRates.utgst})` : ""}</span><strong>{formatGstPreviewAmount(totals.utgstPaise)}</strong></div> : null}
                {totals.igstPaise > 0 ? <div><span>IGST{summaryRates?.igst ? ` (${summaryRates.igst})` : ""}</span><strong>{formatGstPreviewAmount(totals.igstPaise)}</strong></div> : null}
                <div><span>Total GST{summaryRates?.total ? ` (${summaryRates.total})` : ""}</span><strong>{formatGstPreviewAmount(totals.totalTaxPaise)}</strong></div>
                <div><span>Invoice total</span><strong>{formatGstPreviewAmount(totals.invoiceAmountPaise)}</strong></div>
                <div><span>Loyalty redemption</span><strong>-{formatGstPreviewAmount(totals.loyaltyRedemptionPaise)}</strong></div>
                <div className="gst-preview-payable"><span>Final payable</span><strong>{formatGstPreviewAmount(totals.estimatedCustomerPayablePaise)}</strong></div>
              </div>
              <details className="gst-bill-preview-items">
                <summary>Item tax details</summary>
                {(gstPreview.lines || []).map((line) => (
                  <div key={`${line.itemSource}:${line.itemId}`} className="gst-bill-preview-item">
                    <strong>{line.name} × {line.quantity}</strong>
                    <span>
                      {line.itemType} · {line.classificationCode
                        ? `${line.itemType === "PRODUCT" ? "HSN" : "SAC"} ${line.classificationCode}`
                        : "Classification pending"} · {line.gstRateBps / 100}% GST
                    </span>
                    <span>Taxable {formatGstPreviewAmount(line.taxableValuePaise)} · GST {formatGstPreviewAmount(line.totalGstPaise)}</span>
                  </div>
                ))}
              </details>
            </>
          ) : null}
        </div>
      </details>
    );
  };

  const buildReceiptSnapshot = ({ billingSessionId, billingItems, completeData }) => {
    const transaction = completeData?.transaction || {};
    const prepaidSettlement = buildPrepaidBillPresentation({
      paymentMode: transaction.paymentMode,
      snapshot: transaction.prepaidSettlementSnapshot,
      cartItems: billingItems,
    });
    const redeemedValue =
      transaction.redeemValue ??
      transaction.redeemedPoints ??
      redeemPoints ??
      0;
    const netCollected =
      transaction.finalPaidAmount ??
      Math.max(finalTotal - Number(redeemedValue || 0), 0);

    return {
      vendorName: String(vendorInfo?.businessName || vendorInfo?.name || "YNOT Vendor").trim(),
      vendorPhone: getReceiptVendorPhone(),
      vendorAddress: getReceiptVendorAddress(),
      completedAt: new Date().toISOString(),
      billingSessionId: String(
        transaction.billingSessionId || billingSessionId || ""
      ),
      customerLabel: customerMobile ? `+91 ${customerMobile}` : "Walk-in",
      items: (billingItems || []).map((item) => ({
        name: String(item.name || "Item"),
        qty: Number(item.qty || 0),
        price: Number(item.price || 0),
        total: Number(item.total || 0),
        hierarchy: Array.isArray(item.nodePath) ? item.nodePath.filter(Boolean).join(" / ") : "",
        resourceName: String(item.resourceName || "").trim(),
      })),
      grossAmount: Number(transaction.grossAmount ?? cartTotal ?? 0),
      discountAmount: Number(transaction.discountAmount ?? appliedDiscount ?? 0),
      membershipDiscountAmount: Number(transaction.membershipDiscountAmount || 0),
      additionalManualDiscountAmount: Number(transaction.additionalManualDiscountAmount || 0),
      manualDiscountPercent: discountMode === "percent" ? Number(discountPercent || 0) : 0,
      membershipPlanName: String(transaction.membershipBillingSnapshot?.planName || ""),
      rewardsRedeemed: Number(redeemedValue || 0),
      pointsEarned: Number(completeData?.billing?.pointsEarned ?? transaction.pointsEarned ?? getAuthoritativeEarnPoints()),
      pointsRedeemed: Number(redeemedValue || 0),
      netCollected: Number(netCollected || 0),
      paymentMode: String(transaction.paymentMode || "ONLINE"),
      paymentBreakdown: transaction.paymentBreakdown || null,
      prepaidSettlement,
      gstInvoice: completeData?.gstInvoice || null,
    };
  };

  const handlePrintReceipt = () => {
    printReceiptSnapshot(receiptSnapshot);
  };


  const validateVendorLoginMobile = () => {
    const pageVendorPhone =
      vendorInfo?.phone ||
      vendorInfo?.mobile ||
      vendorInfo?.businessPhone;

    const clean = (num) => num?.replace(/\D/g, "").slice(-10);
    if (clean(vendorMobile) !== clean(pageVendorPhone)) {
      alert("This number is not the vendor phone");
      return false;
    }

    return true;
  };

  const completeVendorLogin = async (data, deviceId) => {
    const loginDestination = pendingLoginDestinationRef.current || pendingLoginDestination;
    localStorage.setItem("sessionDeviceId", deviceId);

    if (data?.token) {
      localStorage.setItem(`vendorToken:${vendorId}`, data.token);
      localStorage.setItem("authToken", data.token);
    }
    localStorage.setItem("vendorLoginTime", String(Date.now()));
    localStorage.setItem("userType", data?.role === "staff" ? "staff" : "vendor");
    setVendorSessionPrincipal(data?.role === "staff" ? "STAFF" : "OWNER");
    setStaffDashboardPermissions(
      data?.role === "staff" ? normalizeDashboardPermissions(data?.permissions) : []
    );
    setStaffPermissionsLoaded(true);
    if (vendorId) {
      localStorage.setItem("vendorSessionVendorId", String(vendorId));
    }
    localStorage.removeItem("isAdminLogin");
    window.dispatchEvent(new Event("storage"));
    window.dispatchEvent(new Event("auth-changed"));
    setHasActiveVendorSession(true);

    setShowVendorLogin(false);
    setShowVendorOtp(false);
    setVendorOtp("");
    setVendorOtpAttemptToken("");
    setLoginAsAdmin(false);
    setShowAdminPasscode(false);
    setAdminPasscode("");
    resetVendorPasscodeState();

    if (pendingAction === "GENERATE_BILL") {
      await handleGenerateBill();
      setPendingAction(null);
    } else if (loginDestination === "menu") {
      enterVendorBilling();
    } else {
      persistViewMode("new-dashboard");
    }
    pendingLoginDestinationRef.current = null;
    setPendingLoginDestination(null);
  };

  const handleVendorLogin = () => {
    if (!validateVendorLoginMobile()) {
      return;
    }

    setShowVendorPasscode(true);
    setShowVendorOtp(false);
    setVendorOtp("");
    setVendorOtpAttemptToken("");
    setVendorPasscode("");
    setVendorPasscodeError("");
  };

  const requestVendorOtpLogin = async () => {
    if (!validateVendorLoginMobile()) {
      return;
    }

    try {
      setLoadingOtp(true);
      const payload = {
        countryCode,
        phone: vendorMobile,
        vendorId,
        categoryId: rootCategoryId,
      };

      const res = await fetch(`${API_BASE_URL}/api/customers/request-otp`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify(payload),
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok || data?.success === false) {
        alert(data?.message || "Something went wrong");
        return;
      }

      setVendorOtpAttemptToken(data?.otpAttemptToken || "");
      setShowVendorPasscode(false);
      setVendorPasscode("");
      setVendorPasscodeError("");
      setShowVendorOtp(true);
    } catch (err) {
      console.error(err);
      alert("Something went wrong");
    } finally {
      setLoadingOtp(false);
    }
  };

  const loginWithVendorPasscode = async () => {
    const nextPasscode = String(vendorPasscode || "").replace(/\D/g, "").slice(0, 4);
    if (!/^\d{4}$/.test(nextPasscode)) {
      setVendorPasscodeError("Enter your 4-digit passcode.");
      return;
    }

    if (verifyingVendorPasscode) return;

    try {
      setVerifyingVendorPasscode(true);
      setVendorPasscodeError("");

      const deviceId =
        localStorage.getItem("deviceId") || getSafeDeviceId();

      localStorage.setItem("deviceId", deviceId);

      const res = await fetch(`${API_BASE_URL}/api/customers/vendor-passcode-login`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          countryCode,
          phone: vendorMobile,
          vendorId,
          categoryId: rootCategoryId,
          passcode: nextPasscode,
        }),
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok || data?.success === false) {
        setVendorPasscode("");
        setVendorPasscodeError(data?.message || "Invalid mobile number or passcode.");
        return;
      }

      const passcodeSuccess = data?.token || data?.message === "verified";
      if (!passcodeSuccess) {
        setVendorPasscode("");
        setVendorPasscodeError("Unable to login. Please try again.");
        return;
      }

      await completeVendorLogin(data, deviceId);
    } catch (err) {
      console.error(err);
      setVendorPasscode("");
      setVendorPasscodeError("Something went wrong. Please try again.");
    } finally {
      setVerifyingVendorPasscode(false);
    }
  };

  const handleQuickLoginPasscodeChange = (setter) => (event) => {
    const nextValue = event.target.value.replace(/\D/g, "").slice(0, 4);
    setter(nextValue);
    setQuickLoginPasscodeError("");
    setQuickLoginPasscodeNotice("");
  };

  const saveQuickLoginPasscode = async () => {
    const passcode = String(quickLoginPasscode || "").replace(/\D/g, "").slice(0, 4);
    const confirmPasscode = String(quickLoginConfirmPasscode || "").replace(/\D/g, "").slice(0, 4);

    if (!/^\d{4}$/.test(passcode) || !/^\d{4}$/.test(confirmPasscode)) {
      setQuickLoginPasscodeError("Enter a 4-digit passcode.");
      return;
    }

    if (passcode !== confirmPasscode) {
      setQuickLoginPasscodeError("Passcodes do not match.");
      return;
    }

    if (savingQuickLoginPasscode) return;

    try {
      setSavingQuickLoginPasscode(true);
      setQuickLoginPasscodeError("");
      setQuickLoginPasscodeNotice("");

      const res = await fetch(`${API_BASE_URL}/api/customers/vendor-passcode`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...getVendorAuthHeaders(vendorId),
        },
        body: JSON.stringify({
          passcode,
          confirmPasscode,
        }),
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok || data?.success === false) {
        setQuickLoginPasscode("");
        setQuickLoginConfirmPasscode("");
        setQuickLoginPasscodeError(data?.message || "Unable to save passcode. Please try again.");
        return;
      }

      resetQuickLoginPasscodeModal();
      setQuickLoginPasscodeNotice("Quick Login passcode saved.");
    } catch (err) {
      console.error("Quick Login passcode save failed:", err?.message || err);
      setQuickLoginPasscode("");
      setQuickLoginConfirmPasscode("");
      setQuickLoginPasscodeError("Unable to save passcode. Please try again.");
    } finally {
      setSavingQuickLoginPasscode(false);
    }
  };

  const verifyVendorOtp = async () => {
    try {
      const deviceId =
        localStorage.getItem("deviceId") || getSafeDeviceId();

      localStorage.setItem("deviceId", deviceId);

      const res = await fetch(`${API_BASE_URL}/api/customers/verify-otp`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          countryCode: "91",
          phone: vendorMobile,
          otp: vendorOtp,
          vendorId,
          categoryId: rootCategoryId,
          otpAttemptToken: vendorOtpAttemptToken,
          deviceId,
        }),
      });

      const data = await res.json().catch(() => ({}));
      console.log("VERIFY OTP RESPONSE:", data);

      if (!res.ok || data?.success === false) {
        alert(data?.message || "Something went wrong");
        return;
      }

      const alreadyVerified =
        typeof data?.message === "string" &&
        data.message.toLowerCase().includes("already verified");

      const otpSuccess = data?.success || data?.token || alreadyVerified;
      if (otpSuccess) {
        await completeVendorLogin(data, deviceId);
        return;
      }

      alert(data?.message || "Something went wrong");
    } catch (err) {
      console.error(err);
      alert("Something went wrong");
    }
  };
  const applyDiscount = () => {
    let nextDiscount = 0;

    if (discountMode === "amount") {
      const safeAmount = Math.min(
        Math.max(Number(discountAmount) || 0, 0),
        cartTotal
      );
      if (safeAmount !== discountAmount) {
        setDiscountAmount(safeAmount);
      }
      nextDiscount = safeAmount;
    } else if (discountMode === "percent") {
      const safePercent = Math.min(
        Math.max(Number(discountPercent) || 0, 0),
        100
      );
      if (safePercent !== discountPercent) {
        setDiscountPercent(safePercent);
      }
      nextDiscount = Math.floor((cartTotal * safePercent) / 100);
    }

    setAppliedDiscount(nextDiscount);
  };
  // ================= MENU TREE (TEMP SAFE STATE) =================
  const [menuTree, setMenuTree] = useState([]);


  const [selectedServiceName, setSelectedServiceName] = useState("");
  const [selectedPrice, setSelectedPrice] = useState(null);
  const [selectedTerms, setSelectedTerms] = useState("");
  const [selectedAttributes, setSelectedAttributes] = useState({});
  const [selectedCategoryPath, setSelectedCategoryPath] = useState([]);
  const [selectedCategoryIds, setSelectedCategoryIds] = useState([]);
  const [activeClassicCategory, setActiveClassicCategory] = useState("");
  const [menuSearch, setMenuSearch] = useState("");
  const [showOutstandingPayments, setShowOutstandingPayments] = useState(false);
  const [outstandingCustomerFilter, setOutstandingCustomerFilter] = useState(null);
  const [outstandingRefreshVersion, setOutstandingRefreshVersion] = useState(0);
  const [revenueRefreshVersion, setRevenueRefreshVersion] = useState(0);

  const openOutstandingPayments = (customerFilter = null) => {
    setOutstandingCustomerFilter(customerFilter);
    setShowOutstandingPayments(true);
  };

  const closeOutstandingPayments = () => {
    setShowOutstandingPayments(false);
    setOutstandingCustomerFilter(null);
  };
  const quickBillingSearchInputRef = useRef(null);
  const [quickBillingCategory, setQuickBillingCategory] = useState("none");
  const [quickBillingVisibleCount, setQuickBillingVisibleCount] = useState(
    QUICK_BILLING_INITIAL_LIMIT
  );
  const [pricingRefreshNonce, setPricingRefreshNonce] = useState(0);
  // ================= MOBILE DETECTION =================
  const [isMobile, setIsMobile] = useState(false);
  useEffect(() => {
    if (typeof window === "undefined") return;
    localStorage.setItem("viewMode", viewMode);
  }, [viewMode]);
  useEffect(() => {
    const checkMobile = () => {
      setIsMobile(window.innerWidth <= 768);
    };

    checkMobile(); // run once
    window.addEventListener("resize", checkMobile);

    return () => window.removeEventListener("resize", checkMobile);
  }, []);
  const checkLogin = () => {
    const token = localStorage.getItem("authToken");
    setIsCustomerLoggedIn(Boolean(token));
  };

  useEffect(() => {
    checkLogin();

    window.addEventListener("storage", checkLogin);
    return () => window.removeEventListener("storage", checkLogin);
  }, []);

  const openLogin = (serviceData) => {
    if (serviceData) {
      setSelectedServiceName(serviceData.serviceName || "");
      setSelectedPrice(serviceData.price ?? null);
      setSelectedTerms(serviceData.terms || "");
      setSelectedAttributes(serviceData.attributes || {});
      setSelectedCategoryPath(serviceData.categoryPath || []);
      setSelectedCategoryIds(serviceData.categoryIds || []);
    }

    setShowLogin(true);
  };

  const closeLogin = () => {
    setShowLogin(false);
    checkLogin();
  };

  const customerLogout = () => {
    localStorage.removeItem("authToken");
    localStorage.removeItem("token");
    localStorage.removeItem("loginTime");
    localStorage.removeItem("sessionHour");
    setIsCustomerLoggedIn(false);
    setCustomerId(null);
    setCustomerMobile("");
    setPartialPaymentEnabled(false);
    setAmountReceivedInput("");
    partialPaymentUserEditedRef.current = false;
    setMobile("");
    setAvailablePoints(0);
    setRedeemPoints(0);
    setEarnPoints(0);
  };

  const [showInvalidMobilePopup, setShowInvalidMobilePopup] = useState(false);
  const { vendorInfo, setVendorInfo } = useVendor();

  const [countryCode, setCountryCode] = useState("91");

  useEffect(() => {
    const wasOpen = previousShowVendorLoginRef.current;
    previousShowVendorLoginRef.current = showVendorLogin;

    if (!showVendorLogin || wasOpen || loginAsAdmin || showAdminPasscode) {
      return;
    }

    setVendorMobile(getPrimaryVendorMobile(vendorInfo));
  }, [showVendorLogin, loginAsAdmin, showAdminPasscode, vendorInfo]);

  const searchParams = useSearchParams();
  const queryRootCategoryId = searchParams.get("rootCategoryId");
  const queryVendorId = searchParams.get("vendorId");
  const queryTemplate = String(searchParams.get("template") || "").trim().toLowerCase();
  const adminHandoffCode = String(searchParams.get("adminHandoff") || "").trim();
  const [defaultTemplateKey, setDefaultTemplateKey] = useState("classic");
  const activeTemplateKey =
    normalizePreviewTemplateKey(queryTemplate) ||
    normalizePreviewTemplateKey(vendorInfo?.selectedTemplateKey) ||
    normalizePreviewTemplateKey(defaultTemplateKey) ||
    "classic";
  const [subscriptionPopup, setSubscriptionPopup] = useState(null);
  const [dismissedSubscriptionPopupKey, setDismissedSubscriptionPopupKey] =
    useState(null);
  const vendorId =
    queryVendorId ||
    vendorInfo?._id ||
    vendorInfo?.vendor?._id ||
    null;
  const dashboardVariant = "v2";
  const inventoryConsumptionPreviewKey = useMemo(
    () => createInventoryConsumptionPreviewKey(cartItems),
    [cartItems]
  );
  const inventoryConsumptionLines = useMemo(
    () => indexInventoryConsumptionLines(inventoryConsumptionPreview),
    [inventoryConsumptionPreview]
  );

  useEffect(() => {
    if (!vendorId || viewMode !== "menu" || typeof window === "undefined") return undefined;
    const token = localStorage.getItem(`vendorToken:${vendorId}`);
    if (!token) return undefined;
    const controller = new AbortController();
    inventoryRequest(vendorId, "/retail-catalog", { signal: controller.signal })
      .then((payload) => {
        if (!controller.signal.aborted) {
          setQuickBillingRetailProducts(Array.isArray(payload?.data) ? payload.data : []);
          setQuickBillingRetailError("");
        }
      })
      .catch((error) => {
        if (error?.name === "AbortError" || controller.signal.aborted) return;
        setQuickBillingRetailProducts([]);
        setQuickBillingRetailError(error?.message || "Retail products are temporarily unavailable.");
      });
    return () => controller.abort();
  }, [vendorId, viewMode]);

  useEffect(() => {
    const previewItems = JSON.parse(inventoryConsumptionPreviewKey);
    if (!vendorId || cartOrigin !== CART_ORIGIN_BILLING || previewItems.length === 0) {
      setInventoryConsumptionPreview(null);
      setInventoryConsumptionLoading(false);
      setInventoryConsumptionError("");
      return undefined;
    }
    const token = typeof window !== "undefined"
      ? localStorage.getItem(`vendorToken:${vendorId}`)
      : null;
    if (!token) return undefined;

    const controller = new AbortController();
    setInventoryConsumptionLoading(true);
    setInventoryConsumptionError("");
    inventoryRequest(vendorId, "/consumption-preview", {
      method: "POST",
      body: { cartItems: previewItems },
      signal: controller.signal,
    })
      .then((payload) => {
        if (!controller.signal.aborted) setInventoryConsumptionPreview(payload?.data || null);
      })
      .catch((error) => {
        if (error?.name === "AbortError" || controller.signal.aborted) return;
        setInventoryConsumptionPreview(null);
        setInventoryConsumptionError(error?.message || "Inventory details are temporarily unavailable.");
      })
      .finally(() => {
        if (!controller.signal.aborted) setInventoryConsumptionLoading(false);
      });
    return () => controller.abort();
  }, [vendorId, cartOrigin, inventoryConsumptionPreviewKey]);
  useEffect(() => {
    if (!vendorId || !adminHandoffCode) return undefined;

    let active = true;
    exchangeAdminHandoff({
      apiBaseUrl: API_BASE_URL,
      handoffCode: adminHandoffCode,
    })
      .then((data) => {
        if (!active) return;

        persistAdminVendorSession({
          storage: localStorage,
          expectedVendorId: vendorId,
          response: data,
          randomUUID: globalThis.crypto?.randomUUID?.bind(globalThis.crypto),
        });
        setHasActiveVendorSession(true);
        setShowVendorLogin(false);
        persistViewMode("new-dashboard");
        window.dispatchEvent(new Event("auth-changed"));

        const cleanUrl = new URL(window.location.href);
        cleanUrl.searchParams.delete("adminHandoff");
        window.history.replaceState({}, "", cleanUrl.toString());
      })
      .catch((error) => {
        if (active) alert(error.message || "Admin handoff failed");
      });

    return () => { active = false; };
  }, [adminHandoffCode, vendorId]);
  const gstPreviewAvailable = isGstPreviewAvailable({
    status: gstDraftStatus,
    loadedVendorId: gstDraftVendorId,
    currentVendorId: vendorId,
    hasActiveVendorSession,
    viewMode,
  });
  const prepaidSelected = selectedPaymentMode !== "STANDARD";
  const membershipPreviewRequestKey = createMembershipPreviewRequestKey({
    vendorId,
    customerId,
    customerMobile,
    cartItems,
    discountMode,
    appliedDiscount,
    discountPercent,
    percentPer100,
    redeemPoints,
    selectedDiscountMembershipId,
    prepaidSelected,
  });
  const membershipPreview = membershipPreviewResolvedKey === membershipPreviewRequestKey
    ? membershipPreviewResult
    : null;
  const membershipPreviewError = membershipPreviewErrorKey === membershipPreviewRequestKey
    ? membershipPreviewErrorResult
    : "";
  const membershipVerification = getMembershipVerificationGate({
    customerId,
    cartItemCount: cartItems.length,
    prepaidSelected,
    preview: membershipPreview,
    loading: membershipPreviewLoading,
    error: membershipPreviewError,
    discountMembershipCount: discountMemberships.length,
    selectedDiscountMembershipId,
  });
  const paymentFinalPayablePaise = Math.max(
    Number.isInteger(gstPreview?.totals?.estimatedCustomerPayablePaise) && gstPreviewAvailable
      ? gstPreview.totals.estimatedCustomerPayablePaise
      : Math.round(
          ((prepaidSelected
            ? Math.max(finalTotal - (selectedPaymentMode === "PREPAID_VALUE" ? redeemPoints : 0), 0)
            : getAuthoritativeCartTotal()) + Number.EPSILON) * 100
        ),
    0
  );
  const partialPaymentState = resolvePartialPayment({
    enabled: partialPaymentEnabled,
    amountInput: amountReceivedInput,
    payablePaise: paymentFinalPayablePaise,
  });
  const hasValidPartialPaymentMobile = /^\d{10}$/.test(customerMobile);
  const paymentAllocationTargetPaise = partialPaymentEnabled && partialPaymentState.valid
    ? partialPaymentState.amountReceivedPaise
    : paymentFinalPayablePaise;

  useEffect(() => {
    const previousPayable = previousPayablePaiseRef.current;
    previousPayablePaiseRef.current = paymentFinalPayablePaise;
    if (!partialPaymentEnabled) {
      partialPaymentUserEditedRef.current = false;
      setAmountReceivedInput(formatPaymentPaiseInput(paymentFinalPayablePaise));
      return;
    }
    const parsed = parsePaymentAmountToPaise(amountReceivedInput);
    if (
      !partialPaymentUserEditedRef.current ||
      (parsed.valid && parsed.paise === previousPayable) ||
      (parsed.valid && parsed.paise > paymentFinalPayablePaise)
    ) {
      partialPaymentUserEditedRef.current = false;
      setAmountReceivedInput(formatPaymentPaiseInput(paymentFinalPayablePaise));
    }
    // Amount edits must remain visible for inline validation; only payable/opt-in changes rebalance it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paymentFinalPayablePaise, partialPaymentEnabled]);

  useEffect(() => {
    if (selectedPaymentMode === "STANDARD") return;
    setPartialPaymentEnabled(false);
    partialPaymentUserEditedRef.current = false;
  }, [selectedPaymentMode]);

  useEffect(() => {
    if (selectedPaymentMode !== "PREPAID_SESSIONS") return;
    setDiscountAmount(0);
    setDiscountPercent(0);
    setAppliedDiscount(0);
    setDiscountMode(null);
    setShowDiscountPopup(false);
    setRedeemPoints(0);
    setShowOtpInput(false);
    setOtp("");
  }, [selectedPaymentMode]);

  useEffect(() => {
    if (standardPaymentMode !== "SPLIT") {
      const cashInput = standardPaymentMode === "CASH"
        ? formatPaymentPaiseInput(paymentAllocationTargetPaise)
        : "0.00";
      const onlineInput = standardPaymentMode === "ONLINE"
        ? formatPaymentPaiseInput(paymentAllocationTargetPaise)
        : "0.00";
      const cardInput = standardPaymentMode === "CARD"
        ? formatPaymentPaiseInput(paymentAllocationTargetPaise)
        : "0.00";
      cashAmountInputRef.current = cashInput;
      onlineAmountInputRef.current = onlineInput;
      cardAmountInputRef.current = cardInput;
      setCashAmountInput(cashInput);
      setOnlineAmountInput(onlineInput);
      setCardAmountInput(cardInput);
      setPaymentAllocationError("");
      return;
    }
    const editedField = paymentHasUserEditedRef.current
      ? lastEditedPaymentFieldRef.current
      : "cash";
    const editedValue = paymentHasUserEditedRef.current
      ? editedField === "cash"
        ? cashAmountInputRef.current
        : onlineAmountInputRef.current
      : formatPaymentPaiseInput(paymentAllocationTargetPaise);
    const balanced = getBalancedPaymentInputs({
      editedField,
      value: editedValue || formatPaymentPaiseInput(paymentAllocationTargetPaise),
      totalPaise: paymentAllocationTargetPaise,
      cashInput: cashAmountInputRef.current || "0.00",
      onlineInput: onlineAmountInputRef.current || "0.00",
      cardInput: paymentHasUserEditedRef.current
        ? cardAmountInputRef.current || "0.00"
        : "0.00",
      lastNonCardField: lastEditedPaymentFieldRef.current,
    });

    if (!balanced.valid) {
      setPaymentAllocationError(
        "Final payable changed. Review the Cash, Online and Card amounts before completing the bill."
      );
      return;
    }
    cashAmountInputRef.current = balanced.cashInput;
    onlineAmountInputRef.current = balanced.onlineInput;
    cardAmountInputRef.current = balanced.cardInput;
    setCashAmountInput(balanced.cashInput);
    setOnlineAmountInput(balanced.onlineInput);
    setCardAmountInput(balanced.cardInput);
    setPaymentAllocationError("");
  }, [paymentAllocationTargetPaise, standardPaymentMode]);

  const handlePaymentAmountChange = (field, value) => {
    paymentHasUserEditedRef.current = true;
    if (field !== "card") lastEditedPaymentFieldRef.current = field;
    if (field === "cash") {
      cashAmountInputRef.current = value;
      setCashAmountInput(value);
    } else if (field === "online") {
      onlineAmountInputRef.current = value;
      setOnlineAmountInput(value);
    } else {
      cardAmountInputRef.current = value;
      setCardAmountInput(value);
    }

    const balanced = getBalancedPaymentInputs({
      editedField: field,
      value,
      totalPaise: paymentAllocationTargetPaise,
      cashInput: cashAmountInputRef.current || "0.00",
      onlineInput: onlineAmountInputRef.current || "0.00",
      cardInput: cardAmountInputRef.current || "0.00",
      lastNonCardField: lastEditedPaymentFieldRef.current,
    });
    if (!balanced.valid) {
      setPaymentAllocationError(balanced.error);
      return;
    }
    cashAmountInputRef.current = balanced.cashInput;
    onlineAmountInputRef.current = balanced.onlineInput;
    cardAmountInputRef.current = balanced.cardInput;
    setCashAmountInput(balanced.cashInput);
    setOnlineAmountInput(balanced.onlineInput);
    setCardAmountInput(balanced.cardInput);
    setPaymentAllocationError("");
  };

  const getValidatedPaymentSubmission = () => {
    if (partialPaymentEnabled && !hasValidPartialPaymentMobile) {
      setPaymentAllocationError("Enter customer mobile number to enable partial payments.");
      return null;
    }
    if (partialPaymentEnabled && !partialPaymentState.valid) {
      setPaymentAllocationError(partialPaymentState.error);
      return null;
    }
    const amountReceivedPaise = partialPaymentEnabled
      ? partialPaymentState.amountReceivedPaise
      : paymentFinalPayablePaise;
    if (partialPaymentEnabled && amountReceivedPaise === 0) {
      setPaymentAllocationError("");
      return { amountReceivedPaise: 0 };
    }
    const partialFields = partialPaymentEnabled ? { amountReceivedPaise } : {};
    if (standardPaymentMode === "CARD") {
      setPaymentAllocationError("");
      return {
        ...partialFields,
        paymentMode: "CARD",
        paymentBreakdown: {
          cashAmountPaise: 0,
          onlineAmountPaise: 0,
          cardAmountPaise: paymentAllocationTargetPaise,
        },
      };
    }
    if (standardPaymentMode === "CASH" || standardPaymentMode === "ONLINE") {
      setPaymentAllocationError("");
      return {
        ...partialFields,
        paymentMode: standardPaymentMode,
        paymentBreakdown: {
          cashAmountPaise: standardPaymentMode === "CASH" ? paymentAllocationTargetPaise : 0,
          onlineAmountPaise: standardPaymentMode === "ONLINE" ? paymentAllocationTargetPaise : 0,
        },
      };
    }
    const cash = parsePaymentAmountToPaise(cashAmountInput);
    const online = parsePaymentAmountToPaise(onlineAmountInput);
    const card = parsePaymentAmountToPaise(cardAmountInput);
    if (!cash.valid || !online.valid || !card.valid) {
      setPaymentAllocationError("Enter valid Cash, Online and Card amounts with at most two decimal places.");
      return null;
    }
    const positiveMethodCount = [cash.paise, online.paise, card.paise]
      .filter((amount) => amount > 0).length;
    if (positiveMethodCount < 2) {
      setPaymentAllocationError("Split payment requires at least two payment methods with positive amounts.");
      return null;
    }
    if (cash.paise + online.paise + card.paise !== paymentAllocationTargetPaise) {
      setPaymentAllocationError(`Cash, Online and Card amounts must equal the ${partialPaymentEnabled ? "amount received" : "final payable amount"}.`);
      return null;
    }
    setPaymentAllocationError("");
    return {
      ...partialFields,
      paymentMode: "SPLIT",
      paymentBreakdown: {
        cashAmountPaise: cash.paise,
        onlineAmountPaise: online.paise,
        cardAmountPaise: card.paise,
      },
    };
  };

  const prepaidWalletPaymentAvailable = Boolean(
    prepaidCapabilities?.walletPaymentAvailable &&
    !cartItems.some((item) => item.itemType === "PRODUCT")
  );
  const prepaidWalletQuote = useMemo(
    () =>
      getPrepaidWalletQuote({
        wallet: prepaidWallet,
        cartItems,
        finalPayablePaise: paymentFinalPayablePaise,
        hasManualDiscount: Number(appliedDiscount) > 0,
        redeemPoints: selectedPaymentMode === "PREPAID_SESSIONS" ? 0 : redeemPoints,
      }),
    [
      prepaidWallet,
      cartItems,
      paymentFinalPayablePaise,
      appliedDiscount,
      redeemPoints,
      selectedPaymentMode,
    ]
  );
  const prepaidBinding = createPrepaidAuthorizationBinding({
    walletId: prepaidWallet?.id,
    customerId,
    cartItems,
    finalPayablePaise: paymentFinalPayablePaise,
    amountPaise: prepaidWalletQuote.amountPaise,
    quantity: prepaidWalletQuote.quantity,
    loyaltyRedemptionAmount: selectedPaymentMode === "PREPAID_VALUE" ? redeemPoints : 0,
  });

  const clearPrepaidAuthorization = (message = "") => {
    setPrepaidAuthorization(null);
    setPrepaidOtp("");
    setPrepaidOtpError(message);
    prepaidAuthorizationBindingRef.current = "";
    setBillingId(null);
  };

  async function fetchPrepaidWallet(resolvedCustomerId) {
    if (!vendorId || !resolvedCustomerId || !prepaidWalletPaymentAvailable) return null;
    const requestId = prepaidWalletRequestRef.current + 1;
    prepaidWalletRequestRef.current = requestId;
    setPrepaidWalletStatus("loading");
    setPrepaidWalletError("");
    try {
      const response = await fetch(
        `${API_BASE_URL}/api/vendor/prepaid-wallets/${encodeURIComponent(vendorId)}/customer/${encodeURIComponent(resolvedCustomerId)}`,
        { cache: "no-store", headers: getVendorAuthHeaders(vendorId) }
      );
      const payload = await response.json().catch(() => null);
      if (prepaidWalletRequestRef.current !== requestId) return null;
      if (response.status === 404) {
        setPrepaidWallets([]);
        setPrepaidWallet(null);
        setPrepaidWalletStatus("unavailable");
        return null;
      }
      if (!response.ok || !payload?.success) {
        throw new Error(payload?.message || "Unable to load prepaid wallet");
      }
      const wallets = Array.isArray(payload.wallets)
        ? payload.wallets
        : payload.wallet
          ? [payload.wallet]
          : [];
      setPrepaidWallets(wallets);
      setPrepaidWallet((current) => {
        const retained = wallets.find((wallet) => String(wallet.id) === String(current?.id));
        return retained || (wallets.length === 1 ? wallets[0] : null);
      });
      setPrepaidWalletStatus("ready");
      return wallets.length === 1 ? wallets[0] : null;
    } catch (error) {
      if (prepaidWalletRequestRef.current !== requestId) return null;
      setPrepaidWallets([]);
      setPrepaidWallet(null);
      setPrepaidWalletStatus("error");
      setPrepaidWalletError(error?.message || "Unable to load prepaid wallet");
      return null;
    }
  }

  useEffect(() => {
    const requestId = prepaidCapabilitiesRequestRef.current + 1;
    prepaidCapabilitiesRequestRef.current = requestId;
    setPrepaidCapabilities(null);
    if (!vendorId || !hasActiveVendorSession || viewMode !== "menu") return undefined;

    const controller = new AbortController();
    fetch(
      `${API_BASE_URL}/api/vendor/prepaid-wallets/${encodeURIComponent(vendorId)}/capabilities`,
      {
        cache: "no-store",
        signal: controller.signal,
        headers: getVendorAuthHeaders(vendorId),
      }
    )
      .then(async (response) => ({ response, payload: await response.json().catch(() => null) }))
      .then(({ response, payload }) => {
        if (prepaidCapabilitiesRequestRef.current !== requestId) return;
        setPrepaidCapabilities(
          response.ok && payload?.success
            ? payload.capabilities
            : { walletPaymentAvailable: false }
        );
      })
      .catch((error) => {
        if (error?.name !== "AbortError" && prepaidCapabilitiesRequestRef.current === requestId) {
          setPrepaidCapabilities({ walletPaymentAvailable: false });
        }
      });
    return () => controller.abort();
  }, [vendorId, hasActiveVendorSession, viewMode]);

  useEffect(() => {
    if (!prepaidWalletPaymentAvailable || !customerId) {
      prepaidWalletRequestRef.current += 1;
      setPrepaidWallets([]);
      setPrepaidWallet(null);
      setPrepaidWalletStatus("idle");
      setSelectedPaymentMode("STANDARD");
      clearPrepaidAuthorization();
      return;
    }
    fetchPrepaidWallet(customerId);
  }, [prepaidWalletPaymentAvailable, customerId, vendorId]);

  useEffect(() => {
    if (!prepaidAuthorization) return;
    if (prepaidAuthorizationBindingRef.current !== prepaidBinding) {
      clearPrepaidAuthorization("Bill details changed. Request a new wallet OTP.");
    }
  }, [prepaidBinding, prepaidAuthorization]);

  useEffect(() => {
    if (!prepaidAuthorization) return undefined;
    const timer = window.setInterval(() => setPrepaidNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [prepaidAuthorization]);

  async function preparePrepaidAuthorization({ billingSessionId, resend = false }) {
    if (!prepaidWallet || !prepaidWalletQuote.eligible || !billingSessionId) return false;
    setPrepaidOtpBusy(true);
    setPrepaidOtpError("");
    try {
      const response = await fetch(
        `${API_BASE_URL}/api/vendor/prepaid-wallets/${encodeURIComponent(vendorId)}/authorizations/prepare`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...getVendorAuthHeaders(vendorId),
          },
          body: JSON.stringify({
            walletId: prepaidWallet.id,
            billingSessionId,
            ...(prepaidWallet.walletType === "PREPAID_VALUE"
              ? {
                  amountPaise: prepaidWalletQuote.amountPaise,
                  loyaltyRedemptionAmount: redeemPoints,
                }
              : { quantity: prepaidWalletQuote.quantity }),
          }),
        }
      );
      const payload = await response.json().catch(() => null);
      if (
        payload?.code === "prepaid_otp_delivery_uncertain" &&
        payload?.authorization?.id
      ) {
        setPrepaidAuthorization(payload.authorization);
        setPrepaidOtp("");
        prepaidAuthorizationBindingRef.current = prepaidBinding;
        setPrepaidNow(Date.now());
        setPrepaidOtpError(payload.message || "OTP delivery could not be confirmed.");
        return true;
      }
      if (!response.ok || !payload?.success) {
        throw new Error(payload?.message || "Unable to send wallet OTP");
      }
      setPrepaidAuthorization(payload.authorization);
      setPrepaidOtp("");
      prepaidAuthorizationBindingRef.current = prepaidBinding;
      setPrepaidNow(Date.now());
      return true;
    } catch (error) {
      setPrepaidOtpError(error?.message || (resend ? "Unable to resend OTP" : "Unable to send OTP"));
      return false;
    } finally {
      setPrepaidOtpBusy(false);
    }
  }

  async function completePrepaidBilling(authorizationId) {
    if (processingBillRef.current) return;
    processingBillRef.current = true;
    setProcessingBill(true);
    try {
      const completeRes = await fetch(`${API_BASE_URL}/api/billing/complete`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...getVendorAuthHeaders(vendorId),
        },
        body: JSON.stringify({
          billingId,
          paymentMode: prepaidWallet.walletType,
          prepaidAuthorizationId: authorizationId,
        }),
      });
      const completeData = await completeRes.json().catch(() => null);
      if (!completeRes.ok || !completeData?.success) {
        throw new Error(completeData?.message || "Wallet billing completion failed");
      }
      const billingItems = buildBillingCartItemsSnapshot();
      const settlement = completeData?.transaction?.prepaidSettlementSnapshot;
      const refreshedWallet = await fetchPrepaidWallet(customerId);
      const consumedMessage = settlement?.walletType === "PREPAID_VALUE"
        ? `Wallet payment of ₹${formatPaymentPaiseInput(settlement.authorizedAmountPaise)} completed.`
        : `${Number(settlement?.authorizedQuantity || prepaidWalletQuote.quantity)} prepaid session credit(s) used.`;
      const remainingMessage = refreshedWallet?.walletType === "PREPAID_VALUE"
        ? ` Remaining balance: ₹${formatPaymentPaiseInput(refreshedWallet.remainingAmountPaise)}.`
        : refreshedWallet?.walletType === "PREPAID_SESSIONS"
          ? ` Remaining sessions: ${refreshedWallet.remainingQuantity}.`
          : "";
      setReceiptSnapshot(
        buildReceiptSnapshot({ billingSessionId: billingId, billingItems, completeData })
      );
      setBillType("customer");
      setBillSuccessMessage(
        `${consumedMessage}${remainingMessage}${getWhatsAppBillingWarning(completeData) ? ` ${getWhatsAppBillingWarning(completeData)}` : ""}`
      );
      setShowBillSuccess(true);
      resetBillingState();
    } catch (error) {
      setPrepaidOtpError(error?.message || "Wallet billing completion failed");
    } finally {
      processingBillRef.current = false;
      setProcessingBill(false);
    }
  }

  async function handleVerifyPrepaidOtp() {
    if (!prepaidAuthorization?.id || !/^\d{6}$/.test(prepaidOtp)) {
      setPrepaidOtpError("Enter the 6-digit OTP sent to the enrolled customer mobile.");
      return;
    }
    setPrepaidOtpBusy(true);
    setPrepaidOtpError("");
    try {
      const response = await fetch(
        `${API_BASE_URL}/api/vendor/prepaid-wallets/${encodeURIComponent(vendorId)}/authorizations/${encodeURIComponent(prepaidAuthorization.id)}/verify`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...getVendorAuthHeaders(vendorId),
          },
          body: JSON.stringify({ otp: prepaidOtp }),
        }
      );
      const payload = await response.json().catch(() => null);
      if (!response.ok || !payload?.success) {
        if (Number.isSafeInteger(payload?.remainingVerificationAttempts)) {
          setPrepaidAuthorization((current) => current
            ? { ...current, remainingVerificationAttempts: payload.remainingVerificationAttempts }
            : current);
        }
        throw new Error(payload?.message || "Wallet OTP verification failed");
      }
      setPrepaidAuthorization((current) => ({ ...current, ...payload.authorization }));
      setPrepaidOtpBusy(false);
      await completePrepaidBilling(payload.authorization.id);
    } catch (error) {
      setPrepaidOtpError(error?.message || "Wallet OTP verification failed");
      setPrepaidOtpBusy(false);
    }
  }
  const galleryRowId =
    vendorInfo?.galleryRowId ||
    vendorInfo?.rowId ||
    vendorInfo?.rows?.[0]?._id ||
    "default";
  const rootCategoryId =
    queryRootCategoryId ||
    vendorInfo?.categoryId ||
    vendorInfo?.category?._id ||
    vendorInfo?.rootCategoryId ||
    null;
  const hrEnabled = Boolean(hrCategory?.enableHumanResources);
  const hrPluralLabel = useMemo(() => {
    const raw = String(hrCategory?.humanResourceLabel || "").trim();
    if (!raw) return "Resources";
    return raw.replace(/^manage\s+/i, "").trim() || "Resources";
  }, [hrCategory?.humanResourceLabel]);
  const hrSingularLabel = useMemo(
    () => singularizeHumanResourceLabel(hrPluralLabel),
    [hrPluralLabel]
  );
  const hrDashboardTitle = "My Staff";
  const hrDashboardDescription = `View and manage ${resources.length} staff records.`;
  const hrSelectorLabel = hrSingularLabel;
  const hrPerformanceTitle = `${hrSingularLabel} Performance`;
  const renderPaymentModeSelector = () => {
    const otpExpiresIn = prepaidAuthorization?.expiresAt
      ? Math.max(Math.ceil((new Date(prepaidAuthorization.expiresAt).getTime() - prepaidNow) / 1000), 0)
      : 0;
    const resendIn = prepaidAuthorization?.resendAvailableAt
      ? Math.max(Math.ceil((new Date(prepaidAuthorization.resendAvailableAt).getTime() - prepaidNow) / 1000), 0)
      : 0;
    return (
    <div className="quick-billing-payment-allocation">
      <div className="quick-billing-payment-payable">
        <span>Final Payable Amount</span>
        <strong>{formatPaymentPaiseInput(paymentFinalPayablePaise)}</strong>
      </div>
      {selectedPaymentMode === "STANDARD" ? <div className="quick-billing-partial-payment">
        <label className="quick-billing-partial-toggle">
          <input
            type="checkbox"
            checked={partialPaymentEnabled}
            disabled={!hasValidPartialPaymentMobile}
            onChange={(event) => {
              const enabled = event.target.checked;
              setPartialPaymentEnabled(enabled);
              partialPaymentUserEditedRef.current = false;
              setAmountReceivedInput(formatPaymentPaiseInput(paymentFinalPayablePaise));
              paymentHasUserEditedRef.current = false;
              setPaymentAllocationError("");
            }}
          />
          <span><strong>Partial Payment / Pay Later</strong><small>Record the full sale now and collect the balance later.</small></span>
        </label>
        {!hasValidPartialPaymentMobile ? (
          <small className="quick-billing-partial-helper">Enter customer mobile number to enable partial payments.</small>
        ) : null}
        {partialPaymentEnabled ? <div className="quick-billing-partial-details">
          <label>
            <span>Amount Received</span>
            <input
              type="text"
              inputMode="decimal"
              value={amountReceivedInput}
              aria-invalid={!partialPaymentState.valid}
              onChange={(event) => {
                partialPaymentUserEditedRef.current = true;
                setAmountReceivedInput(event.target.value);
                paymentHasUserEditedRef.current = false;
                setPaymentAllocationError("");
              }}
            />
          </label>
          <div className="quick-billing-partial-summary">
            <span>Outstanding <b>₹{formatPaymentPaiseInput(partialPaymentState.valid ? partialPaymentState.outstandingPaise : paymentFinalPayablePaise)}</b></span>
            <span className={`status-${partialPaymentState.valid ? partialPaymentState.paymentStatus.toLowerCase() : "invalid"}`}>
              {partialPaymentState.valid ? paymentStatusLabel(partialPaymentState.paymentStatus) : "Review Amount"}
            </span>
          </div>
          {!partialPaymentState.valid ? <div className="quick-billing-payment-error" role="alert">{partialPaymentState.error}</div> : null}
        </div> : null}
      </div> : null}
      {prepaidWalletPaymentAvailable ? (
        <div className="quick-billing-payment-options" role="radiogroup" aria-label="Prepaid payment method">
          {prepaidWallets.map((wallet) => {
          const selected = selectedPaymentMode === wallet.walletType && prepaidWallet?.id === wallet.id;
          const balance = wallet.walletType === "PREPAID_VALUE"
            ? `₹${formatPaymentPaiseInput(wallet.remainingAmountPaise)}`
            : `${wallet.remainingQuantity ?? 0} session${Number(wallet.remainingQuantity) === 1 ? "" : "s"}`;
          return (
            <label key={wallet.id} className={selected ? "selected" : ""}>
              <input
                type="radio"
                name="quick-billing-payment-mode"
                checked={selected}
                onChange={() => {
                  setPrepaidWallet(wallet);
                  setSelectedPaymentMode(wallet.walletType);
                  setPartialPaymentEnabled(false);
                  partialPaymentUserEditedRef.current = false;
                  paymentHasUserEditedRef.current = false;
                  cashAmountInputRef.current = "0.00";
                  onlineAmountInputRef.current = "0.00";
                  cardAmountInputRef.current = "0.00";
                  setCashAmountInput("0.00");
                  setOnlineAmountInput("0.00");
                  setCardAmountInput("0.00");
                  setPaymentAllocationError("");
                  clearPrepaidAuthorization();
                }}
              />
              <span>
                <strong>{wallet.planName || (wallet.walletType === "PREPAID_VALUE" ? "Prepaid Wallet" : "Prepaid Packages")}</strong>
                <small>
                  {wallet.walletType === "PREPAID_VALUE" ? "Prepaid Wallet" : "Prepaid Packages"} · {balance} · Expires {wallet.expiresAt
                    ? new Date(wallet.expiresAt).toLocaleDateString("en-IN")
                    : "-"}
                </small>
              </span>
            </label>
          );
          })}
        </div>
      ) : null}

      {selectedPaymentMode === "STANDARD" && paymentAllocationTargetPaise > 0 ? <div className="quick-billing-standard-methods" role="radiogroup" aria-label="Payment method">
        {[
              ["ONLINE", "UPI"],
              ["CASH", "Cash"],
              ["CARD", "Card"],
              ["SPLIT", "Split"],
            ].map(([mode, label]) => (
              <label key={mode} className={selectedPaymentMode === "STANDARD" && standardPaymentMode === mode ? "selected" : ""}>
                <input
                  type="radio"
                  name="quick-billing-standard-payment-mode"
                  checked={selectedPaymentMode === "STANDARD" && standardPaymentMode === mode}
                  onChange={() => {
                    setSelectedPaymentMode("STANDARD");
                    setStandardPaymentMode(mode);
                    paymentHasUserEditedRef.current = false;
                    setPaymentAllocationError("");
                    clearPrepaidAuthorization();
                  }}
                />
                {label}
              </label>
            ))}
      </div> : null}

      {selectedPaymentMode === "STANDARD" && paymentAllocationTargetPaise > 0 ? (
        <>
          {standardPaymentMode === "SPLIT" ? <div className="quick-billing-payment-inputs">
            <label>
              <span>Cash Amount</span>
              <input
                type="text"
                inputMode="decimal"
                value={cashAmountInput}
                onChange={(event) => handlePaymentAmountChange("cash", event.target.value)}
                aria-invalid={Boolean(paymentAllocationError)}
              />
            </label>
            <label>
              <span>Card Amount</span>
              <input
                type="text"
                inputMode="decimal"
                value={cardAmountInput}
                onChange={(event) => handlePaymentAmountChange("card", event.target.value)}
                aria-invalid={Boolean(paymentAllocationError)}
              />
            </label>
            <label>
              <span>Online / UPI Amount</span>
              <input
                type="text"
                inputMode="decimal"
                value={onlineAmountInput}
                onChange={(event) => handlePaymentAmountChange("online", event.target.value)}
                aria-invalid={Boolean(paymentAllocationError)}
              />
            </label>
          </div> : null}
          {paymentAllocationError ? (
            <div className="quick-billing-payment-error" role="alert">
              {paymentAllocationError}
            </div>
          ) : null}
        </>
      ) : selectedPaymentMode !== "STANDARD" ? (
        <div className="quick-billing-prepaid-card">
          <div className="quick-billing-prepaid-heading">
            <strong>{prepaidWallet?.planName || (prepaidWallet?.walletType === "PREPAID_VALUE" ? "Prepaid Wallet" : "Prepaid Packages")}</strong>
            <span>Expires {prepaidWallet?.expiresAt ? new Date(prepaidWallet.expiresAt).toLocaleDateString("en-IN") : "-"}</span>
          </div>
          {prepaidWallet?.walletType === "PREPAID_VALUE" ? (
            <div className="quick-billing-prepaid-lines">
              <div><span>Available</span><strong>₹{formatPaymentPaiseInput(prepaidWallet.remainingAmountPaise)}</strong></div>
              <div><span>Wallet deduction</span><strong>₹{formatPaymentPaiseInput(prepaidWalletQuote.amountPaise)}</strong></div>
              <div><span>Expected balance</span><strong>₹{formatPaymentPaiseInput(prepaidWalletQuote.expectedRemainingAmountPaise)}</strong></div>
            </div>
          ) : (
            <>
              <p className="quick-billing-prepaid-item">
                {prepaidWallet?.eligibleItem?.itemName || "Eligible item"} · {prepaidWallet?.eligibleItem?.itemType || "Item"}
              </p>
              <div className="quick-billing-prepaid-lines">
                <div><span>Available sessions</span><strong>{prepaidWallet?.remainingQuantity ?? 0}</strong></div>
                <div><span>Credits consumed</span><strong>{prepaidWalletQuote.quantity ?? 0}</strong></div>
                <div><span>Expected balance</span><strong>{prepaidWalletQuote.expectedRemainingQuantity ?? 0}</strong></div>
              </div>
            </>
          )}
          {membershipPreview?.hasEffectiveMembership ? (
            <p className="quick-billing-prepaid-item">
              Discount Membership benefits are not applied when prepaid payment is selected.
            </p>
          ) : null}
          <button
            type="button"
            className="quick-billing-prepaid-standard-action"
            onClick={() => {
              setSelectedPaymentMode("STANDARD");
              setStandardPaymentMode("ONLINE");
              setPrepaidWallet(null);
              clearPrepaidAuthorization();
            }}
          >
            Use regular payment instead
          </button>
          {!prepaidWalletQuote.eligible ? (
            <div className="quick-billing-payment-error" role="alert">{prepaidWalletQuote.reason}</div>
          ) : null}
          {prepaidAuthorization ? (
            <div className="quick-billing-prepaid-otp">
              <p>
                {prepaidAuthorization.deliveryStatus === "UNCERTAIN"
                  ? `OTP delivery to ${prepaidAuthorization.maskedMobile || "the enrolled mobile"} could not be confirmed. Enter the code if it arrived.`
                  : `OTP sent to ${prepaidAuthorization.maskedMobile || "the enrolled mobile"}.`}
                {otpExpiresIn > 0 ? ` Expires in ${otpExpiresIn}s.` : " OTP expired."}
              </p>
              <input
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                value={prepaidOtp}
                onChange={(event) => setPrepaidOtp(event.target.value.replace(/\D/g, "").slice(0, 6))}
                placeholder="Enter 6-digit OTP"
                aria-label="Prepaid wallet OTP"
              />
              <div className="quick-billing-prepaid-otp-actions">
                <button type="button" onClick={handleVerifyPrepaidOtp} disabled={prepaidOtpBusy || otpExpiresIn === 0}>
                  {prepaidOtpBusy ? "Please wait..." : "Verify OTP & Complete"}
                </button>
                <button
                  type="button"
                  className="secondary"
                  disabled={prepaidOtpBusy || resendIn > 0}
                  onClick={() => preparePrepaidAuthorization({ billingSessionId: billingId, resend: true })}
                >
                  {resendIn > 0 ? `Resend in ${resendIn}s` : "Resend OTP"}
                </button>
              </div>
              {Number.isSafeInteger(prepaidAuthorization.remainingVerificationAttempts) ? (
                <small>{prepaidAuthorization.remainingVerificationAttempts} verification attempt(s) remaining.</small>
              ) : prepaidAuthorization.maxVerificationAttempts ? (
                <small>Maximum {prepaidAuthorization.maxVerificationAttempts} verification attempts per OTP.</small>
              ) : null}
            </div>
          ) : prepaidWalletQuote.eligible ? (
            <p className="quick-billing-prepaid-help">Generate the bill to send customer OTP authorization. No Cash or Online amount will be recorded.</p>
          ) : null}
          {prepaidOtpError ? <div className="quick-billing-payment-error" role="alert">{prepaidOtpError}</div> : null}
        </div>
      ) : null}
      {prepaidWalletPaymentAvailable && customerId && prepaidWalletStatus === "loading" ? (
        <p className="quick-billing-prepaid-status">Checking prepaid wallet...</p>
      ) : null}
      {prepaidWalletPaymentAvailable && customerId && prepaidWalletStatus === "unavailable" ? (
        <p className="quick-billing-prepaid-status">No active prepaid wallet is available for this customer.</p>
      ) : null}
      {prepaidWalletPaymentAvailable && prepaidWalletStatus === "ready" && prepaidWallets.length > 1 && !prepaidWallet ? (
        <p className="quick-billing-prepaid-status">Select one prepaid wallet or package. Balances are never combined.</p>
      ) : null}
      {prepaidWalletPaymentAvailable && prepaidWalletError ? (
        <p className="quick-billing-payment-error" role="alert">{prepaidWalletError}</p>
      ) : null}
    </div>
    );
  };
  useEffect(() => {
    if (!hrEnabled && viewMode === "stylists-dashboard") {
      setViewMode("new-dashboard");
    }
  }, [hrEnabled, viewMode]);
  const stylistAllocationError = getCartStylistAllocationError(cartItems);
  const canGenerateBill =
    cartItems.length > 0 &&
    !!vendorId &&
    (!partialPaymentEnabled || hasValidPartialPaymentMobile) &&
    (!partialPaymentEnabled || partialPaymentState.valid) &&
    !showOtpInput &&
    !prepaidAuthorization &&
    !membershipVerification.blocked &&
    !stylistAllocationError &&
    !processingBill;
  useEffect(() => {
    if (pendingAction === "GENERATE_BILL") return;

    const isAdmin = localStorage.getItem("isAdminLogin");
    if (isAdmin === "true") {
      setLoginAsAdmin(true);
    }
  }, [vendorId, pendingAction]);
  const handleOpenServices = (type) => {
    if (typeof onOpenServices === "function") {
      onOpenServices(type);
      return;
    }

    if (type !== "packages" && type !== "gallery") {
      console.warn("Unsupported local dashboard service action", { type });
      return;
    }

    setServiceLoading(type === "packages");
    setGalleryReadOnly(type === "gallery" ? false : true);
    setServiceType(type);
    setOpenServices(true);
  };
  const renderDashboardHeader = (title, onBack) => (
    <div className="new-dashboard-header">
      <button
        className="new-dashboard-nav-btn"
        type="button"
        onClick={onBack}
      >
        <span aria-hidden="true">←</span>
        <span>Back</span>
      </button>
      <div className="new-dashboard-title">
        {title}
      </div>
    </div>
  );
  const verifyOtp = async () => {
    if (!otp || otp.length < 4) {
      alert("Enter valid OTP");
      return;
    }

    try {
      setLoadingOtp(true);

      const res = await fetch(
        `${API_BASE_URL}/api/customers/verify-otp`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            categoryId: rootCategoryId,
            vendorId: vendorId,
            countryCode: "91",
            phone: mobile,
            otp: otp,
            otpAttemptToken,
          }),
        }
      );

      const data = await res.json().catch(() => ({}));

      if (!res.ok || data?.success === false) {
        alert(data.message || "OTP verification failed");
        return;
      }

      // ⭐ Save token
      if (data?.token) {
        localStorage.setItem("authToken", data.token);
        localStorage.setItem("loginTime", String(Date.now())); // ⏱ save login time
        setIsCustomerLoggedIn(true);
      }
      window.dispatchEvent(new Event("storage"));
      window.dispatchEvent(new Event("auth-changed"));

      // ⭐ CUSTOMER ID FROM BACKEND
      const customerId =
        data?.customerId ||
        data?.customer?._id ||
        data?.user?._id;

      // ⭐ CALL ENQUIRY API AFTER LOGIN
      await createEnquiry(customerId);

      closeLogin();
    } catch (err) {
      console.error(err);
      alert("Server error");
    } finally {
      setLoadingOtp(false);
    }
  };
  const createEnquiry = async (customerId) => {
    try {
      const enquiryPhone = mobile;

      const payload = {
        submissionKey: createEnquirySubmissionKey(),
        vendorId: String(vendorId),
        categoryId: String(rootCategoryId),
        customerId,
        phone: enquiryPhone,

        serviceName: selectedServiceName || "",
        source: selectedCategoryPath?.[0] || "",   // ⭐ FIXED

        price:
          selectedPrice == null || selectedPrice === ""
            ? null
            : Number(selectedPrice),

        terms: selectedTerms || "",
        categoryPath: selectedCategoryPath || [],
        categoryIds: selectedCategoryIds || [],
        attributes: selectedAttributes || {},
      };

      const res = await fetch(
        `${API_BASE_URL}/api/enquiries`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify(payload),
        }
      );

      const data = await res.json();

      if (!res.ok) {
        console.error("Enquiry error:", data);
        return;
      }

      console.log("✅ Enquiry created", data);
    } catch (err) {
      console.error("Enquiry API error", err);
    }
  };



  const requestOtp = async () => {
    if (!mobile || mobile.length !== 10) {
      setShowInvalidMobilePopup(true);
      return;
    }

    try {
      setLoadingOtp(true);

      const otpUrl = `${API_BASE_URL.replace(/\/api\/?$/, "")}/api/customers/request-otp`;
      const payload = {
        countryCode: "91",
        phone: mobile,
        vendorId,
        categoryId: rootCategoryId,
      };
      const res = await fetch(otpUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify(payload),
      });

      const data = await res.json().catch(() => ({}));
      console.log("[OTP] response:", {
        status: res.status,
        ok: res.ok,
        data,
      });

      if (!res.ok || data?.success === false) {
        alert(data?.message || "OTP request failed");
        return;
      }

      setOtpAttemptToken(data?.otpAttemptToken || "");
      setOtpSent(true);
    } catch (err) {
      console.error(err);
      alert("Server error");
    } finally {
      setLoadingOtp(false);
    }
  };

  useEffect(() => {
    if (!queryVendorId) {
      setVendorLoaded(true);
      return;
    }

    async function fetchVendor() {
      try {
        const res = await fetch(
          `${API_BASE_URL}/api/dummy-vendors/${queryVendorId}`,
          { cache: "no-store" }
        );

        if (!res.ok) throw new Error("Vendor API failed");

        const data = await res.json();
        setVendorInfo(data);

        setVendorLoaded(true); // ✅ MARK DONE
      } catch (err) {
        console.error("Vendor fetch error", err);
        setVendorLoaded(true); // still unblock UI
      }
    }

    fetchVendor();
  }, [queryVendorId, setVendorInfo]);

  useEffect(() => {
    let cancelled = false;

    async function loadDefaultTemplate() {
      try {
        const response = await fetch(`${API_BASE_URL}/api/preview-templates/default`, {
          cache: "no-store",
        });
        const data = await response.json();
        if (!cancelled) {
          setDefaultTemplateKey(normalizePreviewTemplateKey(data?.key) || "classic");
        }
      } catch (error) {
        console.error("Default template fetch failed", error);
        if (!cancelled) {
          setDefaultTemplateKey("classic");
        }
      }
    }

    loadDefaultTemplate();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!vendorId) {
      setSubscriptionPopup(null);
      return;
    }

    let cancelled = false;

    async function loadSubscriptionPopup() {
      try {
        const [subscriptionRes, contactRes] = await Promise.all([
          fetch(`${API_BASE_URL}/api/public-vendors/${vendorId}/subscription-status`, {
            cache: "no-store",
          }),
          fetch(`${API_BASE_URL}/api/app-config/public-site-contact`, {
            cache: "no-store",
          }),
        ]);

        const subscriptionJson = await subscriptionRes.json().catch(() => null);
        const contactJson = await contactRes.json().catch(() => null);

        if (cancelled) return;

        const supportPhone = String(contactJson?.phone || "").trim();
        const expiryValue = subscriptionJson?.data?.expiryDate;

        if (!subscriptionRes.ok || !subscriptionJson?.success || !subscriptionJson?.data?.exists) {
          setSubscriptionPopup({
            key: "expired:no-subscription",
            type: "expired",
            supportPhone,
          });
          return;
        }

        if (!expiryValue) {
          setSubscriptionPopup({
            key: "expired:missing-expiry",
            type: "expired",
            supportPhone,
          });
          return;
        }

        const expiryDate = new Date(expiryValue);
        if (Number.isNaN(expiryDate.getTime())) {
          setSubscriptionPopup(null);
          return;
        }

        const now = new Date();

        if (expiryDate.getTime() < now.getTime()) {
          setSubscriptionPopup({
            key: `expired:${expiryDate.toISOString()}`,
            type: "expired",
            supportPhone,
          });
          return;
        }

        const daysRemaining = Math.ceil(
          (expiryDate.getTime() - now.getTime()) / MS_PER_DAY
        );

        if (daysRemaining <= SUBSCRIPTION_WARNING_WINDOW_DAYS) {
          const nextPopup = {
            key: `warning:${expiryDate.toISOString()}`,
            type: "warning",
            supportPhone,
            daysRemaining,
          };

          if (dismissedSubscriptionPopupKey === nextPopup.key) {
            setSubscriptionPopup(null);
            return;
          }

          setSubscriptionPopup(nextPopup);
          return;
        }

        setSubscriptionPopup(null);
      } catch (error) {
        if (!cancelled) {
          console.error("Subscription popup fetch failed", error);
          setSubscriptionPopup(null);
        }
      }
    }

    loadSubscriptionPopup();

    return () => {
      cancelled = true;
    };
  }, [vendorId, dismissedSubscriptionPopupKey]);

  const closeSubscriptionPopup = () => {
    if (!subscriptionPopup || subscriptionPopup.type !== "warning") return;
    setDismissedSubscriptionPopupKey(subscriptionPopup.key);
    setSubscriptionPopup(null);
  };

  const subscriptionPopupMessage = useMemo(() => {
    if (!subscriptionPopup) return "";

    const contactLine = subscriptionPopup.supportPhone
      ? ` Please contact ${subscriptionPopup.supportPhone}.`
      : " Please contact support.";

    if (subscriptionPopup.type === "expired") {
      return `Your subscription has expired.${contactLine}`;
    }

    const dayLabel =
      subscriptionPopup.daysRemaining === 1 ? "day" : "days";

    return `Your subscription will expire in ${subscriptionPopup.daysRemaining} ${dayLabel}.${contactLine}`;
  }, [subscriptionPopup]);


  const handleVerifyOtp = async () => {
    if (!billingId || !otp) return;

    const vendorToken =
      typeof window !== "undefined"
        ? localStorage.getItem(`vendorToken:${vendorId}`)
        : null;

    if (!vendorToken) {
      setLoginAsAdmin(false);
      setShowAdminPasscode(false);
      setAdminPasscode("");
      setShowVendorOtp(false);
      setVendorOtp("");
      setVendorOtpAttemptToken("");
      resetVendorPasscodeState();
      setShowVendorLogin(true);
      return;
    }

    const storedVendorId =
      typeof window !== "undefined"
        ? localStorage.getItem("vendorSessionVendorId")
        : null;

    if (storedVendorId !== String(vendorId)) {
      // Different vendor → force login
      setLoginAsAdmin(false);
      setShowAdminPasscode(false);
      setAdminPasscode("");
      setShowVendorOtp(false);
      setVendorOtp("");
      setVendorOtpAttemptToken("");
      resetVendorPasscodeState();
      setShowVendorLogin(true);
      return;
    }

    try {
      setVerifyingOtp(true);

      const verifyRes = await fetch(`${API_BASE_URL}/api/billing/verify-otp`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(vendorToken ? { Authorization: `Bearer ${vendorToken}` } : {}),
        },
        body: JSON.stringify({
          billingId,
          otp,
        }),
      });

      const verifyData = await verifyRes.json().catch(() => null);
      if (!verifyRes.ok || !verifyData?.success) {
        alert(verifyData?.message || "OTP verification failed");
        return;
      }

      const paymentSubmission = getValidatedPaymentSubmission();
      if (!paymentSubmission) return;

      const completeRes = await fetch(`${API_BASE_URL}/api/billing/complete`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(vendorToken ? { Authorization: `Bearer ${vendorToken}` } : {}),
        },
        body: JSON.stringify({
          billingId,
          discountMembershipId: selectedDiscountMembershipId || undefined,
          ...paymentSubmission,
        }),
      });

      const completeData = await completeRes.json().catch(() => null);
      if (!completeRes.ok || !completeData?.success) {
        alert(completeData?.message || "Billing completion failed");
        return;
      }

      if (completeData?.success) {
        setReceiptSnapshot(
          buildReceiptSnapshot({
            billingSessionId: billingId,
            billingItems: buildBillingCartItemsSnapshot(),
            completeData,
          })
        );
        setBillSuccessMessage(
          getWhatsAppBillingWarning(completeData) ||
            "OTP verified successfully and the bill generated."
        );
        setShowBillSuccess(true);
        setCartItems([]);
        setCustomerMobile("");
        setAvailablePoints(0);
        setRedeemPoints(0);
        setCustomerId(null);
        setBillingId(null);
        setEarnPoints(0);
        setMenuSearch("");
        resetBillingState();
      }

      setShowOtpInput(false);
      setRedeemPoints(0);
      setOtp("");
    } catch (err) {
      console.error(err);
    }
    finally {
      setVerifyingOtp(false); // ✅ stop loader
    }
  };






  function extractSelfManagedHeroImages(pricingTree) {
    const images = [];

    function walk(nodes, inheritedActive = false, pathLabels = []) {
      (nodes || []).forEach((node) => {
        const currentPath = [...pathLabels, node?.name].filter(Boolean);
        const isOfferNode = isOfferClassifiedNode(node, pathLabels);
        const isActive =
          String(node?.pricingStatus || "Active").trim().toLowerCase() !== "inactive";
        const hasActiveDescendant = (node?.children || []).some((child) => {
          if (String(child?.pricingStatus || "Active").trim().toLowerCase() !== "inactive") {
            return true;
          }
          return (child?.children || []).length ? hasActiveDescendantInTree([child]) : false;
        });
        const shouldUseNodeImage = isActive || inheritedActive || hasActiveDescendant;

        if (shouldUseNodeImage && !isOfferNode && node?.imageUrl) {
          images.push(node.imageUrl);
        }

        if (node?.children?.length) {
          walk(node.children, isActive || inheritedActive, currentPath);
        }
      });
    }

    function hasActiveDescendantInTree(nodes) {
      return (nodes || []).some((node) => {
        if (String(node?.pricingStatus || "Active").trim().toLowerCase() !== "inactive") {
          return true;
        }
        return hasActiveDescendantInTree(node?.children || []);
      });
    }

    walk(pricingTree || []);

    return [...new Set(images.filter(Boolean))].slice(0, 5);
  }

  function extractHeroImages(categoryTree, pricingTree) {
    const images = [];

    // 👉 Build set of ACTIVE categoryIds
    const activeIds = new Set();

    function collectActive(nodes) {
      nodes.forEach(n => {
        if (n.pricingStatus === "Active") {
          activeIds.add(n.categoryId);
        }
        if (n.children?.length) collectActive(n.children);
      });
    }

    collectActive(pricingTree || []);

    // 👉 Walk category tree & pick only active images
    function walk(nodes, pathLabels = []) {
      nodes.forEach(n => {
        const currentPath = [...pathLabels, n?.name].filter(Boolean);
        const isOfferNode = isOfferClassifiedNode(n, pathLabels);

        if (activeIds.has(n.id) && !isOfferNode && n.imageUrl) {
          images.push(n.imageUrl);
        }
        if (n.children?.length) walk(n.children, currentPath);
      });
    }

    walk(categoryTree || []);

    return images.slice(0, 5);
  }
  const [heroImages, setHeroImages] = useState([]);
  const [vendorGalleryImages, setVendorGalleryImages] = useState([]);
  const mergedHeroImages = useMemo(
    () => [...new Set([...vendorGalleryImages, ...heroImages])],
    [heroImages, vendorGalleryImages]
  );

  const [finalCategories, setFinalCategories] = useState([]);
  const orderedCategories = useMemo(() => {
    const offers = [];
    const normal = [];

    finalCategories.forEach(sec => {
      const isOffer =
        sec.sectionName?.toLowerCase() === "offers";

      if (isOffer) {
        offers.push(sec);
      } else {
        normal.push(sec);
      }
    });

    return [...normal, ...offers]; // ✅ Offers always last
  }, [finalCategories]);



  useEffect(() => {


    if (!vendorId || !rootCategoryId) {
      setDataLoaded(true);
      return;
    }

    async function load() {
      try {
        const isSelfManagedVendor = vendorInfo?.pricingSource === "self_managed";
        const PRICING_API =
          isSelfManagedVendor
            ? `${API_BASE_URL}/api/vendor-menu/${vendorId}/tree?mode=user`
            : `${API_BASE_URL}/api/vendor-price-nodes/tree` +
              `?vendorId=${vendorId}` +
              `&rootCategoryId=${rootCategoryId}` +
              `&mode=user`;

        const customPackagesApi =
          `${API_BASE_URL}/api/vendor-custom-packages` +
          `?vendorId=${vendorId}` +
          `&rootCategoryId=${rootCategoryId}` +
          `&mode=user`;

        const [pricingRes, categoryRes, customPackagesRes] = await Promise.all([
          fetch(PRICING_API, { cache: "no-store" }),
          fetch(
            `${API_BASE_URL}/api/categories/tree?rootCategoryId=${rootCategoryId}`,
            { cache: "no-store" }
          ),
          fetch(customPackagesApi, { cache: "no-store" }),
        ]);

        if (!pricingRes.ok) {
          const text = await pricingRes.text();
          console.error("Pricing API returned non-JSON:", text);
          throw new Error("Pricing API failed");
        }

        if (!categoryRes.ok) {
          throw new Error("Category tree API failed");
        }

        if (!customPackagesRes.ok) {
          const text = await customPackagesRes.text();
          console.error("Custom packages API returned non-JSON:", text);
          throw new Error("Custom packages API failed");
        }

        const pricingData = await pricingRes.json();
        const treeData = await categoryRes.json();
        const customPackagesData = await customPackagesRes.json();

        // Always normalize to array
        const categoryTree = Array.isArray(treeData)
          ? treeData
          : [treeData];
        const categoryObj = categoryTree[0] || null;
        setCategory(categoryObj);
        const imageMap = buildImageMapFromTree(categoryTree);
        const nameMap = buildNameMapFromTree(categoryTree);
        const packagesMap = buildPackagesMapFromTree(categoryTree);
        const freeTextMap = buildFreeTextMapFromTree(categoryTree);
        const masterIdSet = new Set(Object.keys(nameMap));
        const normalizedPricingTree = normalizePreviewPricingTree(
          isSelfManagedVendor ? pricingData?.children || [] : pricingData?.tree || []
        );
        const mergedPricingTree = isSelfManagedVendor
          ? normalizedPricingTree
          : mergeCustomPackagesIntoPricingTree(
              normalizedPricingTree,
              customPackagesData?.data || [],
              nameMap,
              rootCategoryId
            );

        // ⭐ FIND INVALID NODES
        function collectInvalidNodes(nodes, invalid = []) {
          nodes.forEach(node => {
            if (isSelfManagedVendor) {
              if (node.children?.length) {
                collectInvalidNodes(node.children, invalid);
              }
              return invalid;
            }
            if (!masterIdSet.has(node.categoryId)) {
              invalid.push(node);
            }

            if (node.children?.length) {
              collectInvalidNodes(node.children, invalid);
            }
          });

          return invalid;
        }

        const invalidNodes = collectInvalidNodes(mergedPricingTree);




        setHeroImages(
          isSelfManagedVendor
            ? extractSelfManagedHeroImages(mergedPricingTree)
            : extractHeroImages(categoryTree, mergedPricingTree)
        );

        const activeMenuTree = filterActiveMenuTree(mergedPricingTree);
        setMenuTree(activeMenuTree);

        const converted = convertFromTree(
          activeMenuTree,
          imageMap,
          nameMap,
          freeTextMap,
          packagesMap
        ).filter(Boolean);
        // ✅ Always push "Offers" section to bottom
        setFinalCategories(converted);
        setVendorInfo(prev => ({
          ...prev,
          categoryData: categoryObj,
          previewSeoData: buildPreviewSeoData(activeMenuTree, converted, categoryObj)
        }));
        setDataLoaded(true);

      } catch (e) {
        console.error("API Error:", e);
        setDataLoaded(true);
      }
    }
    load();
  }, [vendorId, rootCategoryId, pricingRefreshNonce, vendorInfo?.pricingSource]);

  useEffect(() => {
    if (!rootCategoryId) return;

    fetch(`${API_BASE_URL}/api/dummy-categories/${rootCategoryId}`)
      .then((res) => res.json())
      .then((data) => {
        setHrCategory(data);
        console.log("CATEGORY STATE:", data);
      })
      .catch((err) => {
        console.error("Failed to load category", err);
      });
  }, [rootCategoryId]);

  useEffect(() => {
    if (!vendorId) return;

    fetch(`${API_BASE_URL}/api/vendor-resources?vendorId=${vendorId}`)
      .then((res) => res.json())
      .then((data) => {
        setResources(Array.isArray(data) ? data : []);
      })
      .catch((err) => {
        console.error("Failed loading resources", err);
      });
  }, [vendorId]);

  useEffect(() => {
    if (!vendorInfo?.resources) return;
    setResources(Array.isArray(vendorInfo.resources) ? vendorInfo.resources : []);
  }, [vendorInfo?.resources]);

  useEffect(() => {
    if (!vendorId) return;

    fetch(`${API_BASE_URL}/api/vendor-gallery/${vendorId}/featured?limit=5`, {
      cache: "no-store",
    })
      .then(async (res) => {
        if (!res.ok) throw new Error("Featured gallery API failed");
        return res.json();
      })
      .then((data) => {
        const images = Array.isArray(data?.images)
          ? data.images
              .map((image) => image?.imageUrl || image?.url || "")
              .map((imageUrl) => String(imageUrl || "").trim())
              .filter(Boolean)
          : [];

        if (images.length > 0) {
          setVendorGalleryImages([...new Set(images)]);
          return;
        }

        return fetch(`${API_BASE_URL}/api/dummy-vendors/${vendorId}`, {
          cache: "no-store",
        })
          .then((res) => res.json())
          .then((vendor) => {
            if (!vendor?.rowImages) {
              setVendorGalleryImages([]);
              return;
            }

            const fallbackImages = Object.values(vendor.rowImages)
              .flat()
              .map((imageUrl) => String(imageUrl || "").trim())
              .filter(Boolean);
            setVendorGalleryImages([...new Set(fallbackImages)].slice(0, 5));
          });
      })
      .catch((err) => {
        console.error("Vendor gallery fetch failed", err);
        setVendorGalleryImages([]);
      });
  }, [vendorId]);

  useEffect(() => {
    if (vendorLoaded && dataLoaded) {
      onReady?.();
    }
  }, [vendorLoaded, dataLoaded, onReady]);


  const { cardsWithoutHeading, sectionsWithHeading } = useMemo(() => {
    const cards = [];
    const sections = [];

    orderedCategories.forEach(section => {
      // ✅ FORCE OFFERS ALWAYS WITH HEADING
      const isOfferSection =
        section.sectionName?.toLowerCase() === "offers";

      if (isOfferSection) {
        sections.push(section);
        return;
      }
      const hasSingleCard = section.cards.length === 1;
      const singleCard = section.cards[0];

      const hideHeading =
        hasSingleCard &&
        section.sectionName.toLowerCase() !== "offers" &&
        !singleCard.offerText?.trim() &&
        singleCard.title?.trim().toLowerCase() ===
        section.sectionName.trim().toLowerCase();

      if (hideHeading) {
        cards.push(singleCard);
      } else {
        sections.push(section);
      }
    });

    return { cardsWithoutHeading: cards, sectionsWithHeading: sections };
  }, [orderedCategories]);


  useEffect(() => {
    const compute = () => setIsMobile(window.innerWidth < 1024);
    compute();
    window.addEventListener("resize", compute);
    return () => window.removeEventListener("resize", compute);
  }, []);



  useEffect(() => {
    if (!vendorId) return;
    if (ruleLoaded) return; // 🔥 prevents refetch

    const fetchVendorRule = async () => {
      try {
        const res = await fetch(
          `${API_BASE_URL}/api/loyalty/vendor-rule/${encodeURIComponent(vendorId)}`,
          { headers: getVendorAuthHeaders(vendorId) }
        );

        if (!res.ok) {
          console.warn("No loyalty rule found for vendor yet");
          setExpiryDays(0);
          setPercentPer100(0);
          setEarnPoints(0);
          setLoyaltyEnabled(false);
          return;
        }

        const data = await res.json();


        if (data?.success && data?.data) {
          const enabled = data?.data?.isEnabled === true;
          setLoyaltyEnabled(enabled);

          if (enabled) {
            setPercentPer100(data?.data?.earn?.percentPer100 ?? 0);
            setExpiryDays(data?.data?.expiry?.expiryDays ?? 0);
          } else {
            setPercentPer100(0);
            setEarnPoints(0);
          }
        } else {
          setPercentPer100(0);
          setEarnPoints(0);
          setLoyaltyEnabled(false);
        }
      } catch (err) {
        console.error("Failed to load vendor rule", err);
        setPercentPer100(0);
        setEarnPoints(0);
        setLoyaltyEnabled(false);
      } finally {
        setRuleLoaded(true);
      }
    };

    fetchVendorRule();
  }, [vendorId, ruleLoaded]);

  useEffect(() => {
    // 🛑 DO NOT calculate until rule is loaded
    if (!ruleLoaded) {
      setEarnPoints(0);
      return;
    }

    if (!loyaltyEnabled || !percentPer100 || !cartTotal) {
      setEarnPoints(0);
      return;
    }

    const pts = Math.floor((cartTotal / 100) * percentPer100);
    setEarnPoints(pts);
  }, [cartTotal, percentPer100, ruleLoaded, loyaltyEnabled]);

  useEffect(() => {
    if (!customerMobile || customerMobile.length !== 10) return;
    if (!vendorId) return; // ✅ FIX

    const handle = setTimeout(() => {
      verifyCustomer(customerMobile);
    }, 500);

    return () => clearTimeout(handle);
  }, [customerMobile, vendorId]);

  useEffect(() => {
    const query = customerSearch.trim();
    const normalizedCustomerSearch = normalizeQuickBillingCustomerSearch(query);
    const hasTextSearch = /[^\d\s()+-]/.test(query) && query.length >= 2;
    const isSelectedCustomerLabel = selectedBillingCustomerLabelRef.current === query;
    const canSearch = Boolean(
      vendorId &&
        !isSelectedCustomerLabel &&
        (hasTextSearch ||
          (normalizedCustomerSearch.isPhoneInput && Boolean(normalizedCustomerSearch.mobile)))
    );

    if (!canSearch) {
      customerSearchRequestRef.current += 1;
      setCustomerSearchResults([]);
      setCustomerSearchLoading(false);
      setCustomerSearchError("");
      if (!customerMobile) setBillingCustomerIsNew(false);
      return undefined;
    }

    const vendorToken =
      typeof window !== "undefined"
        ? localStorage.getItem(`vendorToken:${vendorId}`)
        : null;
    if (!vendorToken) {
      setCustomerSearchResults([]);
      setCustomerSearchLoading(false);
      setCustomerSearchError("");
      return undefined;
    }

    const requestId = customerSearchRequestRef.current + 1;
    customerSearchRequestRef.current = requestId;
    const controller = new AbortController();
    const handle = setTimeout(async () => {
      try {
        setCustomerSearchLoading(true);
        setCustomerSearchError("");
        const params = new URLSearchParams({
          vendorId,
          search: query,
          limit: "10",
        });
        const res = await fetch(`${API_BASE_URL}/api/vendor/dashboard/customer?${params.toString()}`, {
          cache: "no-store",
          signal: controller.signal,
          headers: {
            Authorization: `Bearer ${vendorToken}`,
          },
        });
        const json = await res.json().catch(() => null);
        if (!res.ok || !json?.success) {
          throw new Error(json?.message || "Customer search failed");
        }
        if (customerSearchRequestRef.current !== requestId) return;
        const matches = Array.isArray(json?.data?.matches) ? json.data.matches : [];
        const queryDigits = query.replace(/\D/g, "");
        const localQueryDigits = queryDigits.startsWith("91") && queryDigits.length === 12
          ? queryDigits.slice(2)
          : queryDigits;
        const isExactMobileQuery = /^[\d\s()+-]*$/.test(query) && localQueryDigits.length === 10;
        const isNewCustomer = isExactMobileQuery && matches.length === 0;
        setCustomerSearchResults(matches);
        setBillingCustomerIsNew(isNewCustomer);
        setCustomerSearchOpen(!isNewCustomer);
      } catch (searchError) {
        if (searchError?.name === "AbortError") return;
        if (customerSearchRequestRef.current !== requestId) return;
        setCustomerSearchResults([]);
        setBillingCustomerIsNew(false);
        setCustomerSearchError(searchError?.message || "Unable to search customers");
      } finally {
        if (!controller.signal.aborted && customerSearchRequestRef.current === requestId) {
          setCustomerSearchLoading(false);
        }
      }
    }, 300);

    return () => {
      clearTimeout(handle);
      controller.abort();
    };
  }, [customerSearch, customerSearchRetryNonce, vendorId]);

  useEffect(() => {
    const requestId = customerOutstandingRequestRef.current + 1;
    customerOutstandingRequestRef.current = requestId;

    if (!vendorId || !customerId) {
      setCustomerOutstanding({
        status: "idle",
        customerId: "",
        billCount: 0,
        totalOutstandingPaise: 0,
      });
      return undefined;
    }

    const selectedCustomerId = String(customerId);
    const controller = new AbortController();
    setCustomerOutstanding({
      status: "loading",
      customerId: selectedCustomerId,
      billCount: 0,
      totalOutstandingPaise: 0,
    });

    const loadCustomerOutstanding = async () => {
      try {
        const params = new URLSearchParams({
          vendorId: String(vendorId),
          customerId: selectedCustomerId,
          page: "1",
          limit: "1",
        });
        const response = await fetch(`${API_BASE_URL}/api/billing/outstanding?${params}`, {
          cache: "no-store",
          signal: controller.signal,
          headers: getVendorAuthHeaders(vendorId),
        });
        const body = await response.json().catch(() => null);
        if (!response.ok || !body?.success) {
          throw new Error(body?.message || "Unable to load customer outstanding payments");
        }
        if (customerOutstandingRequestRef.current !== requestId) return;
        setCustomerOutstanding({
          status: "ready",
          customerId: selectedCustomerId,
          billCount: Number(body.summary?.billCount || 0),
          totalOutstandingPaise: Number(body.summary?.totalOutstandingPaise || 0),
        });
      } catch (error) {
        if (error?.name === "AbortError" || customerOutstandingRequestRef.current !== requestId) return;
        setCustomerOutstanding({
          status: "error",
          customerId: selectedCustomerId,
          billCount: 0,
          totalOutstandingPaise: 0,
        });
      }
    };

    loadCustomerOutstanding();
    return () => controller.abort();
  }, [vendorId, customerId, outstandingRefreshVersion]);

  useEffect(() => {
    const requestId = membershipPreviewRequestRef.current + 1;
    membershipPreviewRequestRef.current = requestId;

    if (
      !vendorId ||
      !customerId ||
      !customerMobile ||
      customerMobile.length !== 10 ||
      cartItems.length === 0 ||
      prepaidSelected
    ) {
      setMembershipPreview(null);
      setMembershipPreviewResolvedKey("");
      setMembershipPreviewError("");
      setMembershipPreviewErrorKey("");
      setMembershipPreviewLoading(false);
      return undefined;
    }

    const vendorToken =
      typeof window !== "undefined"
        ? localStorage.getItem(`vendorToken:${vendorId}`)
        : null;
    if (!vendorToken) {
      setMembershipPreview(null);
      setMembershipPreviewResolvedKey("");
      setMembershipPreviewError("");
      setMembershipPreviewErrorKey("");
      setMembershipPreviewLoading(false);
      return undefined;
    }

    setMembershipPreview(null);
    setMembershipPreviewResolvedKey("");
    setMembershipPreviewError("");
    setMembershipPreviewErrorKey("");
    setMembershipPreviewLoading(true);

    const controller = new AbortController();
    const handle = setTimeout(async () => {
      try {
        const res = await fetch(`${API_BASE_URL}/api/billing/membership-preview`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${vendorToken}`,
          },
          signal: controller.signal,
          body: JSON.stringify({
            vendorId,
            customerMobile,
            customerMembershipId: selectedDiscountMembershipId || undefined,
            items: buildMembershipPreviewItems(),
            manualDiscount: {
              mode: discountMode,
              amount: appliedDiscount,
              percent: discountPercent,
            },
            loyalty: {
              percentPer100,
            },
            redemption: {
              amount: redeemPoints,
            },
          }),
        });
        const json = await res.json().catch(() => null);
        if (!res.ok || !json?.success) {
          throw new Error(json?.message || "Membership preview failed");
        }
        if (membershipPreviewRequestRef.current !== requestId) return;
        const availableMemberships = Array.isArray(json.memberships) ? json.memberships : [];
        setDiscountMemberships(availableMemberships);
        setSelectedDiscountMembershipId((current) =>
          resolveSelectedDiscountMembershipId(availableMemberships, current)
        );
        setMembershipPreview(json);
        setMembershipPreviewResolvedKey(membershipPreviewRequestKey);
      } catch (previewError) {
        if (previewError?.name === "AbortError") return;
        if (membershipPreviewRequestRef.current !== requestId) return;
        console.error("Membership preview failed", previewError);
        setMembershipPreview(null);
        setMembershipPreviewResolvedKey("");
        setMembershipPreviewError(previewError?.message || "Unable to preview membership discount");
        setMembershipPreviewErrorKey(membershipPreviewRequestKey);
      } finally {
        if (!controller.signal.aborted && membershipPreviewRequestRef.current === requestId) {
          setMembershipPreviewLoading(false);
        }
      }
    }, 450);

    return () => {
      clearTimeout(handle);
      controller.abort();
    };
    // The canonical key contains every billing input and intentionally excludes stylist assignment.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [membershipPreviewRequestKey, membershipPreviewRetryNonce]);

  useEffect(() => {
    let cancelled = false;
    setGstDraftStatus("loading");
    setGstDraftVendorId("");

    if (!vendorId || !hasActiveVendorSession || viewMode !== "menu") {
      return () => {
        cancelled = true;
      };
    }

    const loadGstDraftStatus = async () => {
      try {
        const response = await fetch(
          `${API_BASE_URL}/api/vendor/gst-settings/${encodeURIComponent(vendorId)}`,
          {
            cache: "no-store",
            headers: getVendorAuthHeaders(vendorId),
          }
        );
        const payload = await response.json().catch(() => null);
        if (!cancelled) {
          setGstDraftVendorId(String(vendorId));
          setGstDraftStatus(
            response.ok && hasEnabledGstBilling(payload) ? "configured" : "unconfigured"
          );
        }
      } catch {
        if (!cancelled) {
          setGstDraftVendorId(String(vendorId));
          setGstDraftStatus("unconfigured");
        }
      }
    };

    loadGstDraftStatus();
    return () => {
      cancelled = true;
    };
  }, [vendorId, hasActiveVendorSession, viewMode]);

  useEffect(() => {
    const requestId = gstPreviewRequestRef.current + 1;
    gstPreviewRequestRef.current = requestId;
    if (!vendorId || cartItems.length === 0 || !gstPreviewAvailable) {
      setGstPreview(null);
      setGstPreviewError("");
      setGstPreviewLoading(false);
      return undefined;
    }
    const vendorToken = localStorage.getItem(`vendorToken:${vendorId}`);
    if (!vendorToken) return undefined;

    setGstPreviewLoading(true);
    setGstPreviewError("");
    const controller = new AbortController();
    const handle = setTimeout(async () => {
      try {
        const response = await fetch(`${API_BASE_URL}/api/vendor/gst-preview/${vendorId}`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${vendorToken}`,
          },
          signal: controller.signal,
          body: JSON.stringify({
            customerMobile: prepaidSelected ? "" : customerMobile,
            items: gstPreviewItems,
            manualDiscount: {
              mode: discountMode,
              amount: prepaidSelected && prepaidWallet?.walletType !== "PREPAID_VALUE"
                ? 0
                : appliedDiscount,
              percent: prepaidSelected && prepaidWallet?.walletType !== "PREPAID_VALUE"
                ? 0
                : discountPercent,
            },
            redemption: {
              amount: selectedPaymentMode === "PREPAID_SESSIONS" ? 0 : redeemPoints,
            },
          }),
        });
        const payload = await response.json().catch(() => null);
        if (!response.ok || !payload?.success) {
          throw new Error(payload?.message || "GST preview is unavailable");
        }
        if (gstPreviewRequestRef.current === requestId) setGstPreview(payload.data);
      } catch (error) {
        if (error?.name === "AbortError" || gstPreviewRequestRef.current !== requestId) return;
        setGstPreview(null);
        setGstPreviewError(error?.message || "GST preview is unavailable");
      } finally {
        if (!controller.signal.aborted && gstPreviewRequestRef.current === requestId) {
          setGstPreviewLoading(false);
        }
      }
    }, 500);

    return () => {
      clearTimeout(handle);
      controller.abort();
    };
  }, [
    vendorId,
    gstPreviewAvailable,
    cartItems.length,
    gstPreviewItems,
    customerMobile,
    discountMode,
    appliedDiscount,
    discountPercent,
    redeemPoints,
    prepaidSelected,
    selectedPaymentMode,
    prepaidWallet?.walletType,
    gstPreviewRetryNonce,
  ]);

  /*
  const saveLoyaltyRule = async () => {
    if (!vendorId) return;

    try {
      setSavingRule(true);
      setSaveMessage("");
      const payload = {
        vendorId,
        categoryId: rootCategoryId,
        isEnabled,
        earn: {
          percentPer100,
        },
        expiry: {
          expiryDays,
        },
      };


      const res = await fetch(
        `${API_BASE_URL}/api/loyalty/vendor-rule`, {

        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        const text = await res.text();
        console.error("🔥 Loyalty save API error:", text);
        throw new Error("Failed to save loyalty rule");
      }

      setSaveMessage("Saved ✓");
    } catch (err) {
      console.error("Failed to save loyalty rule", err);
    } finally {
      setSavingRule(false);
    }
  };
  */

  async function fetchWallet(cId, expectedMobile) {
    if (!cId || !vendorId) return;

    const requestId = loyaltyWalletRequestRef.current + 1;
    const expectedVendorId = String(vendorId);
    loyaltyWalletRequestRef.current = requestId;
    setLoyaltyWalletStatus("loading");
    setLoyaltyWalletError("");
    setRedeemPoints(0);

    try {
      const res = await fetch(
        `${API_BASE_URL}/api/loyalty/wallet?vendorId=${encodeURIComponent(vendorId)}&customerId=${encodeURIComponent(cId)}`,
        { headers: getVendorAuthHeaders(vendorId) }
      );

      const wallet = await res.json().catch(() => null);
      if (
        loyaltyWalletRequestRef.current !== requestId ||
        (expectedMobile && customerMobileLookupRef.current !== expectedMobile) ||
        String(vendorIdRef.current || "") !== expectedVendorId
      ) return;
      if (!res.ok || !wallet?.success) {
        throw new Error(wallet?.message || "Unable to load available points");
      }
      setAvailablePoints(Math.max(Number(wallet.availablePoints) || 0, 0));
      setLoyaltyWalletStatus("ready");
    } catch (err) {
      if (
        loyaltyWalletRequestRef.current !== requestId ||
        (expectedMobile && customerMobileLookupRef.current !== expectedMobile) ||
        String(vendorIdRef.current || "") !== expectedVendorId
      ) return;
      console.error("Wallet fetch failed", err?.message || err);
      setAvailablePoints(0);
      setLoyaltyWalletStatus("error");
      setLoyaltyWalletError(err?.message || "Unable to load available points");
    }
  }

  async function verifyCustomer(mobile) {
    if (!mobile || mobile.length !== 10) return;
    const requestId = customerVerificationRequestRef.current + 1;
    customerVerificationRequestRef.current = requestId;

    try {
      setVerifyingCustomer(true);
      setCheckingCustomer(true);
      setCustomerValidated(false);

      const vendorToken = localStorage.getItem(`vendorToken:${vendorId}`);
      if (!vendorToken) throw new Error("Vendor authentication required");

      const customerRes = await fetch(
        `${API_BASE_URL}/api/vendor/dashboard/customer/resolve`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${vendorToken}`,
          },
          body: JSON.stringify({ vendorId, phone: mobile }),
        }
      );

      const customerData = await customerRes.json();
      if (!customerRes.ok || !customerData?.success) {
        throw new Error(customerData?.message || "Unable to verify customer");
      }
      if (
        customerVerificationRequestRef.current !== requestId ||
        customerMobileLookupRef.current !== mobile
      ) return;
      const id = customerData?.data?.customerId || null;

      setCustomerId(id);
      setCustomerValidated(Boolean(id));
      if (id) {
        fetchWallet(id, mobile);
        fetchVendorCustomerName({ mobile, customerId: id });
      }
    } catch (err) {
      if (
        customerVerificationRequestRef.current !== requestId ||
        customerMobileLookupRef.current !== mobile
      ) return;
      console.error("Customer verification failed", err);
      setCustomerValidated(false);
    } finally {
      if (customerVerificationRequestRef.current === requestId) {
        setVerifyingCustomer(false);
        setCheckingCustomer(false);
      }
    }
  }

  const hasCurrentVendorSession = () => {
    if (typeof window === "undefined" || !vendorId) return false;
    const token = localStorage.getItem(`vendorToken:${vendorId}`);
    const sessionVendorId = localStorage.getItem("vendorSessionVendorId");
    return Boolean(token) && (!sessionVendorId || String(sessionVendorId) === String(vendorId));
  };

  const setTrackedCartOrigin = (origin) => {
    cartOriginRef.current = origin;
    setCartOrigin(origin);
  };

  const addToCart = (
    node,
    nodePath = [],
    categoryPathIds = [],
    origin = CART_ORIGIN_PUBLIC,
    options = {}
  ) => {
    if (origin === CART_ORIGIN_PUBLIC && hasCurrentVendorSession()) return;

    const previousOrigin = cartOriginRef.current;
    setTrackedCartOrigin(origin);
    setCartItems(prev => {
      const sourceItems =
        options.replaceCart || (previousOrigin && previousOrigin !== origin) ? [] : prev;
      const safePathIds = (categoryPathIds || []).filter(Boolean);
      const itemId = node._id || node.id || node.categoryId;
      const cartKey = node.cartKey || itemId;
      const categoryId = node.categoryId || node._id || node.id;
      const safeNodePath = Array.isArray(nodePath) && nodePath.length > 0
        ? nodePath
        : Array.isArray(node.nodePath)
          ? node.nodePath
          : [];
      const minQty = Number.isSafeInteger(options.initialQuantity) && options.initialQuantity > 0
        ? options.initialQuantity
        : getQuickBillingInitialQuantity(node.minQty);
      const stepQty = Math.max(1, Number(node.stepQty) || 1);
      const existing = sourceItems.find(i => (i.cartKey || i.itemId) === cartKey);
      if (existing) {
        if (options.incrementExisting === false) return sourceItems;
        return sourceItems.map(i => {
          if ((i.cartKey || i.itemId) !== cartKey) return i;
          const qty = getQuickBillingIncrementedQuantity(i.qty, i.stepQty);
          return { ...i, qty, total: i.price * qty };
        });
      }
      return [
        ...sourceItems,
        {
          cartKey,
          itemId,
          itemSource:
            node.itemSource === "inventory_product" || node.sourceType === "inventory_product"
              ? "inventory_product"
              : node.sourceType === "custom_package"
              ? "custom_package"
              : vendorInfo?.pricingSource === "self_managed"
                ? "vendor_menu_node"
                : "vendor_price_node",
          itemType:
            node.itemType || node.itemKind ||
            (node.sourceType === "custom_package" ? "PACKAGE" : undefined),
          categoryId,

          name: node.displayName || node.name,
          subtitle: node.subtitle || "",
          price: node.price,
          mrp: node.mrp ?? null,
          discountPercent: node.discountPercent ?? null,
          itemCode: node.itemCode || "",
          unitLabel: node.unitLabel || "",
          retailUnitLabel: node.itemType === "PRODUCT" ? node.unitLabel || "package" : undefined,
          retailPackageSizeBaseUnits: node.itemType === "PRODUCT" ? node.packageSizeBaseUnits : undefined,
          retailBaseUnit: node.itemType === "PRODUCT" ? node.baseUnit : undefined,
          availableStockBaseUnits: node.itemType === "PRODUCT" ? node.availableStockBaseUnits : undefined,
          minQty,
          stepQty,
          isOrderable: node.isOrderable !== false,
          imageUrl: node.imageUrl || "",
          qty: minQty,
          total: (Number(node.price) || 0) * minQty,
          resourceId: null,
          resourceName: "",
          stylistAllocations: [],

          parentId: node.parentId || null,
          rootCategoryId: rootCategoryId || node.rootCategoryId || null,
          nodePath: safeNodePath,
          categoryPathIds: safePathIds.length ? safePathIds : [categoryId],
        },
      ];
    });
  };
  const addPublicEnquiryItem = (node, nodePath = [], categoryPathIds = []) =>
    addToCart(node, nodePath, categoryPathIds, CART_ORIGIN_PUBLIC);
  const addVendorBillingItem = (node, nodePath = [], categoryPathIds = []) =>
    addToCart(node, nodePath, categoryPathIds, CART_ORIGIN_BILLING);
  const addRetailBillingItem = (node, nodePath = []) => {
    if (["PREPAID_VALUE", "PREPAID_SESSIONS"].includes(selectedPaymentMode)) {
      setSelectedPaymentMode("STANDARD");
      setPrepaidWallet(null);
      clearPrepaidAuthorization();
    }
    addToCart(node, nodePath, [], CART_ORIGIN_BILLING);
  };
  const clearCart = () => {
    const preserveBillingCustomer = viewMode === "menu" && hasCurrentVendorSession() && customerId;
    if (!preserveBillingCustomer) {
      resetBillingState({
        nextCartOrigin:
          viewMode === "menu" && hasCurrentVendorSession() ? CART_ORIGIN_BILLING : null,
      });
      return;
    }

    membershipPreviewRequestRef.current += 1;
    gstPreviewRequestRef.current += 1;
    setCartItems([]);
    setTrackedCartOrigin(CART_ORIGIN_BILLING);
    setCartOpen(false);
    setMembershipPreview(null);
    setMembershipPreviewResolvedKey("");
    setMembershipPreviewLoading(false);
    setMembershipPreviewError("");
    setMembershipPreviewErrorKey("");
    setDiscountMemberships([]);
    setSelectedDiscountMembershipId("");
    setGstPreview(null);
    setGstPreviewLoading(false);
    setGstPreviewError("");
    setBillingId(null);
    setShowOtpInput(false);
    setOtp("");
    setOtpAttemptToken("");
    setDiscountAmount(0);
    setDiscountPercent(0);
    setAppliedDiscount(0);
    setDiscountMode(null);
    setShowDiscountPopup(false);
    setRedeemPoints(0);
    setStandardPaymentMode("ONLINE");
    setSelectedPaymentMode("STANDARD");
    setPartialPaymentEnabled(false);
    setAmountReceivedInput("");
    partialPaymentUserEditedRef.current = false;
    setPrepaidWallet(null);
    setPrepaidPackageShortcutError("");
    clearPrepaidAuthorization();
    setMenuSearch("");
    localStorage.removeItem("ynot_cart");
  };

  const resetBillingState = ({ nextCartOrigin = null } = {}) => {
    customerSearchRequestRef.current += 1;
    customerVerificationRequestRef.current += 1;
    customerNameRequestRef.current += 1;
    customerProfileEditRevisionRef.current += 1;
    customerProfileMobileRevisionRef.current = customerProfileEditRevisionRef.current;
    membershipPreviewRequestRef.current += 1;
    gstPreviewRequestRef.current += 1;
    loyaltyWalletRequestRef.current += 1;
    prepaidWalletRequestRef.current += 1;
    setCartItems([]);
    setTrackedCartOrigin(nextCartOrigin);
    setCartOpen(false);
    setCustomerId(null);
    setCustomerMobile("");
    setCustomerSearch("");
    setCustomerSearchResults([]);
    setCustomerSearchLoading(false);
    setCustomerSearchError("");
    setCustomerSearchOpen(false);
    setCustomerFirstSearchPinned(false);
    setBillingCustomerIsNew(false);
    customerMobileLookupRef.current = "";
    selectedBillingCustomerLabelRef.current = "";
    setCustomerName("");
    setLoadedCustomerName("");
    setCustomerBirthday("");
    setLoadedCustomerBirthday("");
    setCustomerAnniversary("");
    setLoadedCustomerAnniversary("");
    setCustomerNameStatus("");
    setMobile("");
    setAvailablePoints(0);
    setRedeemPoints(0);
    setEarnPoints(0);
    setLoyaltyWalletStatus("idle");
    setLoyaltyWalletError("");
    setCustomerValidated(false);
    setVerifyingCustomer(false);
    setCheckingCustomer(false);
    setMembershipPreview(null);
    setMembershipPreviewResolvedKey("");
    setDiscountMemberships([]);
    setSelectedDiscountMembershipId("");
    setMembershipPreviewLoading(false);
    setMembershipPreviewError("");
    setMembershipPreviewErrorKey("");
    setGstPreview(null);
    setGstPreviewLoading(false);
    setGstPreviewError("");
    setBillingId(null);
    setShowOtpInput(false);
    setOtp("");
    setOtpAttemptToken("");
    setDiscountAmount(0);
    setDiscountPercent(0);
    setAppliedDiscount(0);
    setDiscountMode(null);
    setShowDiscountPopup(false);
    lastEditedPaymentFieldRef.current = "cash";
    paymentHasUserEditedRef.current = false;
    cashAmountInputRef.current = "";
    onlineAmountInputRef.current = "";
    cardAmountInputRef.current = "";
    setCashAmountInput("");
    setOnlineAmountInput("");
    setCardAmountInput("");
    setPaymentAllocationError("");
    setStandardPaymentMode("ONLINE");
    setSelectedPaymentMode("STANDARD");
    setPartialPaymentEnabled(false);
    setAmountReceivedInput("");
    partialPaymentUserEditedRef.current = false;
    setPrepaidWallets([]);
    setPrepaidWallet(null);
    setPrepaidWalletStatus("idle");
    setPrepaidWalletError("");
    setPrepaidPackageShortcutError("");
    setPrepaidAuthorization(null);
    setPrepaidOtp("");
    setPrepaidOtpError("");
    setPrepaidOtpBusy(false);
    prepaidAuthorizationBindingRef.current = "";
    setMenuSearch("");

    localStorage.removeItem("ynot_cart");
  };

  const enterVendorBilling = () => {
    if (viewMode !== "menu") {
      quickBillingReturnViewRef.current = viewMode === "new-dashboard" ? "new-dashboard" : "preview";
    }
    if (previousViewModeRef.current !== "menu") {
      resetBillingState({ nextCartOrigin: CART_ORIGIN_BILLING });
      previousViewModeRef.current = "menu";
    }
    persistViewMode("menu");
  };

  useEffect(() => {
    const previousViewMode = previousViewModeRef.current;
    if (viewMode === "menu" && previousViewMode !== "menu") {
      resetBillingState({ nextCartOrigin: CART_ORIGIN_BILLING });
    }
    previousViewModeRef.current = viewMode;
  }, [viewMode]);

  useEffect(() => {
    // ONLY reset when switching vendor AND NOT in dashboard
    const prevVendorId = vendorIdRef.current;
    vendorIdRef.current = vendorId;

    if (!vendorId || prevVendorId === vendorId) return;

    const storedView = localStorage.getItem("viewMode");

    if (viewMode === "new-dashboard" || storedView === "new-dashboard") return;

    resetBillingState();
  }, [vendorId, viewMode]);
  useEffect(() => {
    console.log("VIEW MODE:", viewMode);
  }, [viewMode]);

  async function handleGenerateBill() {
    if (stylistAllocationError) {
      alert(stylistAllocationError);
      return;
    }
    if (processingBillRef.current || processingBill) return;

    if (cartOriginRef.current !== CART_ORIGIN_BILLING) {
      alert("Open Billing and add services from the Billing menu before generating a bill.");
      return;
    }
    if (!vendorId || !cartItems.length) {
      alert("Cart is empty. Please add items.");
      return;
    }

    const vendorToken =
      typeof window !== "undefined"
        ? localStorage.getItem(`vendorToken:${vendorId}`)
        : null;

    if (!vendorToken) {
      setPendingAction("GENERATE_BILL");
      setLoginAsAdmin(false);
      setShowAdminPasscode(false);
      setAdminPasscode("");
      setShowVendorOtp(false);
      setVendorOtp("");
      setVendorOtpAttemptToken("");
      resetVendorPasscodeState();
      setShowVendorLogin(true);
      return;
    }

    const storedVendorId =
      typeof window !== "undefined"
        ? localStorage.getItem("vendorSessionVendorId")
        : null;

    if (storedVendorId !== String(vendorId)) {
      // Different vendor → force login
      setPendingAction("GENERATE_BILL");
      setLoginAsAdmin(false);
      setShowAdminPasscode(false);
      setAdminPasscode("");
      setShowVendorOtp(false);
      setVendorOtp("");
      setVendorOtpAttemptToken("");
      resetVendorPasscodeState();
      setShowVendorLogin(true);
      return;
    }

    if (customerMobile && (verifyingCustomer || checkingCustomer)) {
      alert("Please wait while the customer is being verified.");
      return;
    }

    if (customerMobile && !customerId) {
      alert("Unable to verify this customer mobile number. Please try again.");
      return;
    }

    if (customerId) {
      const profileValidation = buildCustomerProfilePatch({
        current: {
          name: customerName,
          birthdayMonthDay: customerBirthday,
          anniversaryMonthDay: customerAnniversary,
        },
        loaded: {
          name: loadedCustomerName,
          birthdayMonthDay: loadedCustomerBirthday,
          anniversaryMonthDay: loadedCustomerAnniversary,
        },
      });
      if (!profileValidation.valid) {
        alert(profileValidation.error);
        return;
      }
    }

    if (!prepaidSelected && customerId && cartItems.length > 0) {
      if (membershipPreviewError) {
        alert("Resolve the membership preview error before generating the bill.");
        return;
      }
      if (!membershipPreview) {
        return;
      }
      if (
        membershipPreview.selectionRequired ||
        (discountMemberships.length > 1 && !selectedDiscountMembershipId)
      ) {
        alert("Select one Discount Membership before generating the bill.");
        return;
      }
    }

    if (prepaidSelected) {
      if (gstPreviewAvailable && gstPreviewLoading) {
        alert("Please wait while the prepaid GST amount is calculated.");
        return;
      }
      if (gstPreviewAvailable && gstPreviewError) {
        alert("Resolve the GST preview error before using prepaid payment.");
        return;
      }
      if (!prepaidWalletPaymentAvailable || !prepaidWallet) {
        alert("Prepaid wallet payment is not available for this customer.");
        return;
      }
      if (selectedPaymentMode !== prepaidWallet.walletType) {
        alert("The selected prepaid payment option no longer matches the available wallet.");
        return;
      }
      if (!prepaidWalletQuote.eligible) {
        alert(prepaidWalletQuote.reason || "This bill is not eligible for prepaid wallet payment.");
        return;
      }
    }

    processingBillRef.current = true;
    try {
      setProcessingBill(true);

      if (customerId) {
        await saveVendorCustomerNameIfNeeded({ vendorToken });
      }

      // STEP 1 - Create billing session
      const createRes = await fetch(`${API_BASE_URL}/api/billing/create`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(vendorToken ? { Authorization: `Bearer ${vendorToken}` } : {}),
        },
        body: JSON.stringify({
          vendorId,
          customerId: customerId || null,
        }),
      });

      const createData = await createRes.json();
      if (!createData?.success) {
        alert(createData?.message || "Billing failed");
        return;
      }
      const newBillingId = createData?.data?._id;
      if (!newBillingId) {
        alert("Billing session failed");
        return;
      }
      setBillingId(newBillingId);

      // STEP 2 - Update cart with hierarchy fields
      const billingCartItems = buildBillingCartItemsSnapshot();
      const billingSubtotal = cartTotal;
      const billingDiscount = prepaidSelected && prepaidWallet?.walletType !== "PREPAID_VALUE"
        ? 0
        : appliedDiscount;
      const updateRes = await fetch(`${API_BASE_URL}/api/billing/update`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(vendorToken ? { Authorization: `Bearer ${vendorToken}` } : {}),
        },
        body: JSON.stringify({
          billingId: newBillingId,
          cartItems: billingCartItems,
          grossAmount: billingSubtotal,
          discountAmount: billingDiscount,
          manualDiscountMode:
            prepaidSelected && prepaidWallet?.walletType !== "PREPAID_VALUE"
              ? null
              : discountMode,
          manualDiscountPercent:
            (!prepaidSelected || prepaidWallet?.walletType === "PREPAID_VALUE") &&
            discountMode === "percent"
              ? discountPercent
              : 0,
        }),
      });

      const updateData = await updateRes.json().catch(() => null);
      if (!updateData?.success) {
        alert(updateData?.message || "Billing update failed");
        return;
      }

      if (prepaidSelected) {
        await preparePrepaidAuthorization({ billingSessionId: newBillingId });
        return;
      }

      if (redeemPoints > 0) {
        // STEP 3 - Request OTP for redemption
        const otpRes = await fetch(`${API_BASE_URL}/api/billing/request-otp`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...(vendorToken ? { Authorization: `Bearer ${vendorToken}` } : {}),
          },
          body: JSON.stringify({
            billingId: newBillingId,
            redeemPoints,
          }),
        });

        const otpData = await otpRes.json().catch(() => null);
        if (!otpRes.ok || !otpData?.success) {
          alert(otpData?.message || "OTP request failed");
          return;
        }

        setShowOtpInput(true);
        return;
      }

      // STEP 3 - Complete billing
      const paymentSubmission = getValidatedPaymentSubmission();
      if (!paymentSubmission) return;

      const completeRes = await fetch(`${API_BASE_URL}/api/billing/complete`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(vendorToken ? { Authorization: `Bearer ${vendorToken}` } : {}),
        },
        body: JSON.stringify({
          billingId: newBillingId,
          discountMembershipId: selectedDiscountMembershipId || undefined,
          ...paymentSubmission,
        }),
      });

      const completeData = await completeRes.json().catch(() => null);
      if (!completeRes.ok || !completeData?.success) {
        alert(completeData?.message || "Billing completion failed");
        return;
      }

      const isWalkIn = !customerMobile;
      setReceiptSnapshot(
        buildReceiptSnapshot({
          billingSessionId: newBillingId,
          billingItems: billingCartItems,
          completeData,
        })
      );
      setBillType(isWalkIn ? "walkin" : "customer");
      setBillSuccessMessage(getWhatsAppBillingWarning(completeData));
      setMenuSearch("");
      setShowBillSuccess(true);
      resetBillingState();
    } catch (err) {
      console.error(err);
      alert("Server error while billing");
    } finally {
      processingBillRef.current = false;
      setProcessingBill(false);
    }
  }



  const increaseQty = (cartKey) => {
    setCartItems(prev =>
      prev.map(i => {
        if ((i.cartKey || i.itemId) !== cartKey) return i;
        const qty = getQuickBillingIncrementedQuantity(i.qty, i.stepQty);
        return { ...i, qty, total: i.price * qty };
      })
    );
  };

  const openQuickActionMenu = () => {
    setShowOptions(false);
    const vendorToken =
      typeof window !== "undefined"
        ? localStorage.getItem(`vendorToken:${vendorId}`)
        : null;

    if (!vendorToken) {
      setPendingAction(null);
      pendingLoginDestinationRef.current = "menu";
      setPendingLoginDestination("menu");
      setLoginAsAdmin(false);
      setShowAdminPasscode(false);
      setAdminPasscode("");
      setShowVendorOtp(false);
      setVendorOtp("");
      setVendorOtpAttemptToken("");
      resetVendorPasscodeState();
      setShowVendorLogin(true);
      return;
    }

    const storedVendorId =
      typeof window !== "undefined"
        ? localStorage.getItem("vendorSessionVendorId")
        : null;

    if (storedVendorId !== String(vendorId)) {
      setPendingAction(null);
      pendingLoginDestinationRef.current = "menu";
      setPendingLoginDestination("menu");
      setLoginAsAdmin(false);
      setShowAdminPasscode(false);
      setAdminPasscode("");
      setShowVendorOtp(false);
      setVendorOtp("");
      setVendorOtpAttemptToken("");
      resetVendorPasscodeState();
      setShowVendorLogin(true);
      return;
    }

    pendingLoginDestinationRef.current = null;
    setPendingLoginDestination(null);
    enterVendorBilling();
  };

  const openQuickActionDashboard = () => {
    setShowOptions(false);
    const vendorToken =
      typeof window !== "undefined"
        ? localStorage.getItem(`vendorToken:${vendorId}`)
        : null;

    if (!vendorToken) {
      setPendingAction(null);
      pendingLoginDestinationRef.current = "dashboard";
      setPendingLoginDestination("dashboard");
      setLoginAsAdmin(false);
      setShowAdminPasscode(false);
      setAdminPasscode("");
      setShowVendorOtp(false);
      setVendorOtp("");
      setVendorOtpAttemptToken("");
      resetVendorPasscodeState();
      setShowVendorLogin(true);
      return;
    }

    const storedVendorId =
      typeof window !== "undefined"
        ? localStorage.getItem("vendorSessionVendorId")
        : null;

    if (storedVendorId !== String(vendorId)) {
      setPendingAction(null);
      pendingLoginDestinationRef.current = "dashboard";
      setPendingLoginDestination("dashboard");
      setLoginAsAdmin(false);
      setShowAdminPasscode(false);
      setAdminPasscode("");
      setShowVendorOtp(false);
      setVendorOtp("");
      setVendorOtpAttemptToken("");
      resetVendorPasscodeState();
      setShowVendorLogin(true);
      return;
    }

    pendingLoginDestinationRef.current = null;
    setPendingLoginDestination(null);
    setViewMode("new-dashboard");
  };

  useEffect(() => {
    if (typeof window === "undefined") return undefined;

    const handleAdminOpenMenu = () => openQuickActionMenu();
    const handleAdminOpenDashboard = () => openQuickActionDashboard();

    window.addEventListener(ADMIN_OPEN_MENU_EVENT, handleAdminOpenMenu);
    window.addEventListener(ADMIN_OPEN_DASHBOARD_EVENT, handleAdminOpenDashboard);

    return () => {
      window.removeEventListener(ADMIN_OPEN_MENU_EVENT, handleAdminOpenMenu);
      window.removeEventListener(ADMIN_OPEN_DASHBOARD_EVENT, handleAdminOpenDashboard);
    };
  }, [vendorId]);

  const decreaseQty = (cartKey) => {
    setCartItems(prev => {
      const item = prev.find(i => (i.cartKey || i.itemId) === cartKey);
      if (!item) return prev;
      const nextQuantity = getQuickBillingDecrementedQuantity(
        item.qty,
        item.minQty,
        item.stepQty
      );
      if (nextQuantity !== null) {
        return prev.map(i => {
          if ((i.cartKey || i.itemId) !== cartKey) return i;
          return { ...i, qty: nextQuantity, total: i.price * nextQuantity };
        });
      }
      return prev.filter(i => (i.cartKey || i.itemId) !== cartKey);
    });
  };

  const removeItem = (cartKey) => {
    setCartItems(prev => prev.filter(i => (i.cartKey || i.itemId) !== cartKey));
  };

  const updateItemStylists = (cartKey, resource) => {
    setCartItems(prev =>
      prev.map(item => {
        if ((item.cartKey || item.itemId) !== cartKey) return item;
        const stylistAllocations = toggleStylistAllocation(item, resource);
        return {
          ...item,
          stylistAllocations,
          resourceId: stylistAllocations.length === 1 ? stylistAllocations[0].resourceId : null,
          resourceName: stylistAllocations.map(({ resourceName }) => resourceName).join(", "),
        };
      })
    );
  };

  const updateItemInventoryOverrides = (cartKey, overrides) => {
    const comparable = (rows = []) => JSON.stringify(
      rows
        .map((row) => ({
          mappingId: String(row.mappingId),
          totalConsumptionBaseUnits: Number(row.totalConsumptionBaseUnits),
        }))
        .sort((left, right) => left.mappingId.localeCompare(right.mappingId))
    );
    setCartItems((current) => {
      let changed = false;
      const next = current.map((item) => {
        if (String(item.cartKey || item.itemId) !== String(cartKey)) return item;
        if (comparable(item.inventoryConsumptionOverrides) === comparable(overrides)) return item;
        changed = true;
        return { ...item, inventoryConsumptionOverrides: overrides };
      });
      return changed ? next : current;
    });
  };

  const updateItemStylistPercentage = (cartKey, resourceId, value) => {
    setCartItems(prev =>
      prev.map(item => {
        if ((item.cartKey || item.itemId) !== cartKey) return item;
        return {
          ...item,
          stylistAllocations: updateStylistAllocationPercent(item, resourceId, value),
        };
      })
    );
  };

  useEffect(() => {
    if (typeof window === "undefined") return;

    const cartState = {
      vendorId: String(vendorId || ""),
      rootCategoryId: String(rootCategoryId || ""),
      cartItems:
        cartOrigin === CART_ORIGIN_PUBLIC && !hasActiveVendorSession ? cartItems : [],
      cartTotal:
        cartOrigin === CART_ORIGIN_PUBLIC && !hasActiveVendorSession ? cartTotal : 0,
    };

    window.__ynotCartState = cartState;
    window.dispatchEvent(
      new CustomEvent(CART_UPDATED_EVENT, {
        detail: cartState,
      })
    );
  }, [cartItems, cartOrigin, cartTotal, hasActiveVendorSession, rootCategoryId, vendorId]);

  useEffect(() => {
    if (typeof window === "undefined") return undefined;

    const syncVendorSessionState = () => {
      const resolvedVendorId = String(vendorId || "");
      const sessionVendorId = localStorage.getItem("vendorSessionVendorId");
      const vendorToken = resolvedVendorId
        ? localStorage.getItem(`vendorToken:${resolvedVendorId}`)
        : null;
      const isActive =
        Boolean(vendorToken) &&
        (!sessionVendorId || String(sessionVendorId) === resolvedVendorId);
      const authMethod = isActive ? getVendorAuthMethod(resolvedVendorId) : "";
      const canManagePasscode =
        isActive && ["OTP", "ADMIN_IMPERSONATION"].includes(authMethod);

      setHasActiveVendorSession(isActive);
      setVendorSessionPrincipal(
        isActive && localStorage.getItem("userType") === "staff" ? "STAFF" : isActive ? "OWNER" : ""
      );
      if (!isActive) {
        setAuthenticatedOperator(null);
        setStaffDashboardPermissions([]);
        setStaffPermissionsLoaded(false);
      }
      setSessionContextRefresh((value) => value + 1);
      setCanManageQuickLoginPasscode(canManagePasscode);
      if (!canManagePasscode) {
        resetQuickLoginPasscodeModal();
      }
    };

    syncVendorSessionState();
    window.addEventListener("storage", syncVendorSessionState);
    window.addEventListener("auth-changed", syncVendorSessionState);
    window.addEventListener("session-expired", syncVendorSessionState);
    window.addEventListener("focus", syncVendorSessionState);

    return () => {
      window.removeEventListener("storage", syncVendorSessionState);
      window.removeEventListener("auth-changed", syncVendorSessionState);
      window.removeEventListener("session-expired", syncVendorSessionState);
      window.removeEventListener("focus", syncVendorSessionState);
    };
  }, [vendorId]);

  useEffect(() => {
    if (!hasActiveVendorSession || !vendorId || typeof window === "undefined") return undefined;
    const controller = new AbortController();
    const token = localStorage.getItem(`vendorToken:${vendorId}`);
    if (!token) return undefined;

    setAuthenticatedOperator(null);
    setStaffPermissionsLoaded(false);
    fetch(`${API_BASE_URL}/api/customers/session-context`, {
      cache: "no-store",
      headers: { Authorization: `Bearer ${token}` },
      signal: controller.signal,
    })
      .then(async (response) => {
        const payload = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(payload?.message || "Session context unavailable");
        return payload;
      })
      .then((payload) => {
        if (controller.signal.aborted) return;
        const isStaff = payload?.role === "staff" || payload?.actor?.type === "STAFF";
        setVendorSessionPrincipal(isStaff ? "STAFF" : "OWNER");
        setAuthenticatedOperator(payload?.actor || null);
        setStaffDashboardPermissions(isStaff ? normalizeDashboardPermissions(payload?.permissions) : []);
        setStaffPermissionsLoaded(true);
      })
      .catch((error) => {
        if (error?.name === "AbortError" || controller.signal.aborted) return;
        setAuthenticatedOperator(null);
        setStaffDashboardPermissions([]);
        setStaffPermissionsLoaded(false);
      });

    return () => controller.abort();
  }, [hasActiveVendorSession, sessionContextRefresh, vendorId]);

  useEffect(() => {
    if (typeof window === "undefined") return undefined;

    const handleFooterGalleryOpen = () => {
      setGalleryReadOnly(true);
      setServiceType("gallery");
      setOpenServices(true);
    };

    window.addEventListener(FOOTER_GALLERY_OPEN_EVENT, handleFooterGalleryOpen);
    return () => {
      window.removeEventListener(FOOTER_GALLERY_OPEN_EVENT, handleFooterGalleryOpen);
    };
  }, []);

  const handleClassicEnquiryAction = () => {
    if (hasActiveVendorSession) return;
    if (typeof window === "undefined") return;

    setViewMode("preview");
    window.dispatchEvent(
      new CustomEvent(ENQUIRY_OPEN_EVENT, {
        detail: { source: "classic-cart" },
      })
    );

    const contactSection = document.getElementById("contact");
    contactSection?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  useEffect(() => {
    if (!Array.isArray(orderedCategories) || orderedCategories.length === 0) return;
    if (
      activeClassicCategory &&
      orderedCategories.some((section) => section?.sectionName === activeClassicCategory)
    ) {
      return;
    }
    setActiveClassicCategory(orderedCategories[0]?.sectionName || "");
  }, [activeClassicCategory, orderedCategories]);

  const filterActiveMenuTree = (nodes) => {
    if (!Array.isArray(nodes)) return [];

    return nodes.reduce((acc, node) => {
      if (!node || typeof node !== "object") return acc;

      const children = Array.isArray(node.children) ? node.children : [];
      const filteredChildren = filterActiveMenuTree(children);
      const isActiveLeaf =
        node.isLeaf &&
        node.pricingStatus === "Active" &&
        node.price !== undefined &&
        node.price !== null;

      if (isActiveLeaf) {
        acc.push({
          ...node,
          children: [],
        });
        return acc;
      }

      if (filteredChildren.length > 0) {
        acc.push({
          ...node,
          children: filteredChildren,
        });
      }

      return acc;
    }, []);
  };

  const collectPreviewSeoItemNames = (nodes, names = []) => {
    if (!Array.isArray(nodes)) return names;

    nodes.forEach((node) => {
      if (!node || typeof node !== "object") return;

      if (node.isLeaf) {
        const itemName = String(
          node.displayName ||
            node.title ||
            node.name ||
            node.label ||
            ""
        ).trim();
        if (itemName) names.push(itemName);
        return;
      }

      if (Array.isArray(node.children) && node.children.length > 0) {
        collectPreviewSeoItemNames(node.children, names);
      }
    });

    return names;
  };

  const collectPreviewSeoPathPhrases = (nodes, phrases = [], ancestors = []) => {
    if (!Array.isArray(nodes)) return phrases;

    nodes.forEach((node) => {
      if (!node || typeof node !== "object") return;

      const label = String(
        node.displayName ||
          node.title ||
          node.name ||
          node.label ||
          ""
      ).trim();
      const nextAncestors = label ? [...ancestors, label] : ancestors;
      const children = Array.isArray(node.children) ? node.children : [];

      if (node.isLeaf) {
        const parts = nextAncestors.filter(Boolean);
        if (parts.length > 0) {
          phrases.push(parts.join(" "));
        }
        return;
      }

      if (children.length > 0) {
        collectPreviewSeoPathPhrases(children, phrases, nextAncestors);
      }
    });

    return phrases;
  };

  const buildSectionSeoPhrase = (parts) => {
    const rawParts = Array.isArray(parts)
      ? parts
          .map((part) => String(part || "").trim())
          .filter(Boolean)
      : [];

    if (rawParts.length === 0) return "";

    const genericRoots = new Set([
      "packages",
      "package",
      "offers",
      "offer",
      "services",
      "service",
      "products",
      "product",
      "menu",
    ]);

    const deduped = [];
    const seen = new Set();

    rawParts.forEach((part, index) => {
      const key = part.toLowerCase();
      if (index === 0 && rawParts.length > 1 && genericRoots.has(key)) {
        return;
      }
      if (seen.has(key)) return;
      seen.add(key);
      deduped.push(part);
    });

    return deduped.join(" ");
  };

  const collectPreviewSeoPhrasesFromSections = (sections = [], phrases = []) => {
    if (!Array.isArray(sections)) return phrases;

    sections.forEach((section) => {
      const sectionName = String(section?.sectionName || "").trim();
      const cards = Array.isArray(section?.cards) ? section.cards : [];

      cards.forEach((card) => {
        const cardTitle = String(card?.title || "").trim();
        const options = Array.isArray(card?.options) ? card.options : [];

        if (card?.simple || options.length === 0) {
          const phrase = buildSectionSeoPhrase([sectionName, cardTitle]);
          if (phrase) phrases.push(phrase);
          return;
        }

        options.forEach((option) => {
          const optionLabel = String(option?.label || "").trim();
          const subOptions = Array.isArray(option?.subOptions) ? option.subOptions : [];

          if (subOptions.length === 0) {
            const phrase = buildSectionSeoPhrase([sectionName, cardTitle, optionLabel]);
            if (phrase) phrases.push(phrase);
            return;
          }

          subOptions.forEach((subOption) => {
            const subLabel = String(subOption?.label || "").trim();
            const subSubOptions = Array.isArray(subOption?.subSubOptions)
              ? subOption.subSubOptions
              : [];

            if (subSubOptions.length === 0) {
              const phrase = buildSectionSeoPhrase([
                sectionName,
                cardTitle,
                optionLabel,
                subLabel,
              ]);
              if (phrase) phrases.push(phrase);
              return;
            }

            subSubOptions.forEach((subSubOption) => {
              const subSubLabel = String(subSubOption?.label || "").trim();
              const phrase = buildSectionSeoPhrase([
                sectionName,
                cardTitle,
                optionLabel,
                subLabel,
                subSubLabel,
              ]);
              if (phrase) phrases.push(phrase);
            });
          });
        });
      });
    });

    return phrases;
  };

  const collectPreviewSeoGroupNames = (nodes, names = []) => {
    if (!Array.isArray(nodes)) return names;

    nodes.forEach((node) => {
      if (!node || typeof node !== "object") return;

      const children = Array.isArray(node.children) ? node.children : [];
      if (children.length > 0) {
        const groupName = String(
          node.displayName ||
            node.title ||
            node.name ||
            node.label ||
            ""
        ).trim();
        if (groupName) names.push(groupName);
        collectPreviewSeoGroupNames(children, names);
      }
    });

    return names;
  };

  const buildPreviewSeoData = (activeMenuTree, convertedSections, categoryObj) => {
    const sectionTitles = Array.isArray(convertedSections)
      ? convertedSections
          .map((section) => String(section?.sectionName || "").trim())
          .filter(Boolean)
      : [];
    const phraseNames = [
      ...collectPreviewSeoPhrasesFromSections(convertedSections, []),
      ...collectPreviewSeoPathPhrases(activeMenuTree, []),
    ];
    const groupNames = collectPreviewSeoGroupNames(activeMenuTree, []);
    const itemNames = collectPreviewSeoItemNames(activeMenuTree, []);

    return {
      categoryName: String(categoryObj?.name || "").trim(),
      phraseNames: Array.from(new Set(phraseNames)).slice(0, 60),
      groupNames: Array.from(new Set(groupNames)),
      sectionTitles: Array.from(new Set(sectionTitles)),
      itemNames: Array.from(new Set(itemNames)).slice(0, 40),
    };
  };

  const quickBillingServices = useMemo(
    () =>
      buildQuickBillingServiceIndex(
        menuTree,
        [],
        rootCategoryId ? [rootCategoryId] : []
      ),
    [menuTree, rootCategoryId]
  );
  const quickBillingRetailCatalog = useMemo(
    () => buildQuickBillingRetailCatalog(quickBillingRetailProducts),
    [quickBillingRetailProducts]
  );
  const quickBillingItems = useMemo(
    () => [...quickBillingServices, ...quickBillingRetailCatalog.items],
    [quickBillingServices, quickBillingRetailCatalog]
  );

  const customerSearchPlacement = getQuickBillingCustomerSearchPlacement({
    cartItemCount: cartItems.length,
    customerId,
    customerFirstPinned: customerFirstSearchPinned,
  });

  const prepaidPackageWallets = useMemo(
    () => getPrepaidPackageWallets(prepaidWallets),
    [prepaidWallets]
  );

  const prepaidPackageServices = useMemo(() => {
    const resolved = new Map();
    prepaidPackageWallets.forEach((wallet) => {
      resolved.set(
        String(wallet.id),
        resolvePrepaidPackageService({
          wallet,
          services: quickBillingServices,
          pricingSource: vendorInfo?.pricingSource,
        })
      );
    });
    return resolved;
  }, [prepaidPackageWallets, quickBillingServices, vendorInfo?.pricingSource]);

  const handleUsePrepaidPackage = (wallet) => {
    setPrepaidPackageShortcutError("");
    const service = prepaidPackageServices.get(String(wallet?.id));
    if (!service) {
      setPrepaidPackageShortcutError(
        `${wallet?.eligibleItem?.itemName || "This package's service"} is archived or unavailable in the current menu.`
      );
      return;
    }

    const selectionState = getPrepaidPackageSelectionState({
      wallet,
      cartItems,
      selectedWallet: prepaidWallet,
      selectedPaymentMode,
    });
    if (
      selectionState.requiresConfirmation &&
      !window.confirm(
        "Using this prepaid package will replace the incompatible cart or prepaid selection. Continue?"
      )
    ) {
      return;
    }

    if (!selectionState.sameItemPresent || selectionState.hasIncompatibleCartItems) {
      addToCart(
        service.node,
        service.nodePath,
        service.categoryPathIds,
        CART_ORIGIN_BILLING,
        {
          replaceCart: selectionState.hasIncompatibleCartItems,
          incrementExisting: false,
          initialQuantity: 1,
        }
      );
    }
    setPrepaidWallet(wallet);
    setSelectedPaymentMode("PREPAID_SESSIONS");
    paymentHasUserEditedRef.current = false;
    setPaymentAllocationError("");
    clearPrepaidAuthorization();
  };

  const renderPrepaidPackageShortcuts = () => {
    if (!customerId || prepaidPackageWallets.length === 0) return null;
    return (
      <section className="quick-billing-package-shortcuts" aria-labelledby="prepaid-package-shortcuts-title">
        <div className="quick-billing-package-shortcuts-heading">
          <div>
            <h3 id="prepaid-package-shortcuts-title">Customer&apos;s Prepaid Packages</h3>
            <p>Select a package to add its eligible service.</p>
          </div>
          <span>{prepaidPackageWallets.length}</span>
        </div>
        <div className="quick-billing-package-shortcut-list">
          {prepaidPackageWallets.map((wallet) => {
            const selected =
              selectedPaymentMode === "PREPAID_SESSIONS" && prepaidWallet?.id === wallet.id;
            return (
              <article
                className={`quick-billing-package-shortcut${selected ? " selected" : ""}`}
                key={wallet.id}
              >
                <div className="quick-billing-package-shortcut-copy">
                  <strong>{wallet.planName || "Prepaid Package"}</strong>
                  <span>{wallet.eligibleItem?.itemName || "Eligible service"}</span>
                  <small>
                    {wallet.remainingQuantity} session{Number(wallet.remainingQuantity) === 1 ? "" : "s"}
                    {" · "}Expires {wallet.expiresAt
                      ? new Date(wallet.expiresAt).toLocaleDateString("en-IN")
                      : "-"}
                  </small>
                </div>
                <button
                  type="button"
                  disabled={selected}
                  onClick={() => handleUsePrepaidPackage(wallet)}
                >
                  {selected ? "Selected" : "Use Package"}
                </button>
              </article>
            );
          })}
        </div>
        {prepaidPackageShortcutError ? (
          <p className="quick-billing-package-shortcut-error" role="alert">
            {prepaidPackageShortcutError}
          </p>
        ) : null}
      </section>
    );
  };

  const quickBillingCategoryTree = useMemo(
    () => {
      const serviceTree = buildQuickBillingCategoryTree(menuTree);
      return quickBillingRetailCatalog.categoryRoot
        ? [...serviceTree, quickBillingRetailCatalog.categoryRoot]
        : serviceTree;
    },
    [menuTree, quickBillingRetailCatalog]
  );

  const requestedQuickBillingCategory = useMemo(
    () => findQuickBillingCategory(quickBillingCategoryTree, quickBillingCategory),
    [quickBillingCategory, quickBillingCategoryTree]
  );
  const requestedCategoryHasServices = requestedQuickBillingCategory
    ? quickBillingItems.some((service) =>
        service.categoryKeys.includes(requestedQuickBillingCategory.key)
      )
    : quickBillingCategory === "root-services" &&
      quickBillingItems.some((service) => service.categoryKey === "root-services");
  const defaultQuickBillingCategory = useMemo(
    () =>
      findDefaultQuickBillingCategoryKey(
        quickBillingCategoryTree,
        quickBillingItems
      ),
    [quickBillingCategoryTree, quickBillingItems]
  );
  const effectiveQuickBillingCategory = requestedCategoryHasServices
    ? quickBillingCategory
    : defaultQuickBillingCategory;
  const selectedQuickBillingCategory = useMemo(
    () =>
      findQuickBillingCategory(
        quickBillingCategoryTree,
        effectiveQuickBillingCategory
      ),
    [effectiveQuickBillingCategory, quickBillingCategoryTree]
  );
  const quickBillingParentCategory = selectedQuickBillingCategory?.parentKey
    ? findQuickBillingCategory(
        quickBillingCategoryTree,
        selectedQuickBillingCategory.parentKey
      )
    : null;
  const quickBillingSiblingCategories = sortQuickBillingSubcategories(
    quickBillingParentCategory?.children
  );
  const quickBillingChildCategories = sortQuickBillingSubcategories(
    selectedQuickBillingCategory?.children
  );

  const normalizedMenuSearch = menuSearch.trim();
  const quickBillingSearchResults = useMemo(
    () => filterQuickBillingServices(quickBillingItems, menuSearch),
    [quickBillingItems, menuSearch]
  );

  const quickBillingCategoryServices = useMemo(
    () =>
      effectiveQuickBillingCategory === "none"
        ? []
        : effectiveQuickBillingCategory === "root-services"
        ? quickBillingItems.filter(
            (service) => service.categoryKey === "root-services"
          )
        : quickBillingItems.filter(
            (service) => service.categoryKeys.includes(effectiveQuickBillingCategory)
          ),
    [effectiveQuickBillingCategory, quickBillingItems]
  );

  const displayedQuickBillingServices = normalizedMenuSearch
    ? quickBillingSearchResults
    : quickBillingCategoryServices.slice(0, quickBillingVisibleCount);

  const clearQuickBillingSearch = () => {
    setMenuSearch("");
    setQuickBillingVisibleCount(QUICK_BILLING_INITIAL_LIMIT);
    quickBillingSearchInputRef.current?.focus();
  };

  const renderQuickBillingServiceRows = (services) => (
    <div className="quick-billing-service-list" data-testid="quick-billing-service-list">
      {services.map((service, index) => {
        const isRetailProduct = service.resultType === "PRODUCT" || service.node.itemType === "PRODUCT";
        const itemId = service.node._id || service.node.id || service.node.categoryId;
        const cartKey = service.node.cartKey || itemId;
        const cartItem = cartItems.find(
          (item) => (item.cartKey || item.itemId) === cartKey
        );
        const rowKey = `${service.categoryPathIds.map(String).join("_")}-${String(itemId || index)}`;

        return (
          <div className="quick-billing-service-row" key={rowKey}>
            <div className="quick-billing-service-copy">
              <div className="quick-billing-service-name">
                {service.serviceName}
                <span className={`quick-billing-item-type ${isRetailProduct ? "product" : "service"}`}>
                  {isRetailProduct ? "Product" : "Service"}
                </span>
              </div>
              <div className="quick-billing-service-path">
                {isRetailProduct
                  ? `Retail Product · ${service.categoryPath}`
                  : service.categoryPath || "Service"}
              </div>
            </div>
            <div className="quick-billing-service-price">
              ₹ {service.node.price}
              {isRetailProduct ? <small>/ {formatRetailSellingUnit(service)}</small> : null}
            </div>
            {cartItem ? (
              <div className="quick-billing-quantity" aria-label={`${service.serviceName} quantity`}>
                <button
                  type="button"
                  onClick={() => decreaseQty(cartItem.cartKey || cartItem.itemId)}
                  aria-label={`Decrease ${service.serviceName}`}
                >
                  −
                </button>
                <span>{cartItem.qty}</span>
                <button
                  type="button"
                  onClick={() => increaseQty(cartItem.cartKey || cartItem.itemId)}
                  aria-label={`Increase ${service.serviceName}`}
                >
                  +
                </button>
              </div>
            ) : (
              <button
                className="quick-billing-add-btn"
                type="button"
                onClick={() =>
                  (isRetailProduct ? addRetailBillingItem : addVendorBillingItem)(
                    service.node,
                    service.nodePath,
                    service.categoryPathIds
                  )
                }
              >
                Add
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
  const [verifyingOtp, setVerifyingOtp] = useState(false);
  const previewCategory = useMemo(() => {
    if (!category && !hrCategory) return null;
    if (!category) return hrCategory;
    if (!hrCategory) return category;

    const categoryWebMenu = Array.isArray(category?.webMenu) ? category.webMenu : [];
    const hrWebMenu = Array.isArray(hrCategory?.webMenu) ? hrCategory.webMenu : [];

    return {
      ...hrCategory,
      ...category,
      webMenu: categoryWebMenu.length > 0 ? categoryWebMenu : hrWebMenu,
      enquiryConfig: category?.enquiryConfig || hrCategory?.enquiryConfig,
      homePopup: category?.homePopup || hrCategory?.homePopup,
    };
  }, [category, hrCategory]);
  const categoryHome = previewCategory?.homePopup || {};

  const heroTagline =
    vendorInfo?.customFields?.freeText1?.trim() ||
    categoryHome?.tagline?.trim() ||
    vendorInfo?.businessName ||
    previewCategory?.name ||
    "Premium Services";

  const heroDescription =
    vendorInfo?.customFields?.freeText2?.trim() ||
    categoryHome?.description?.trim() ||
    "We deliver quality services tailored for every customer.";

  const heroButton1 =
    categoryHome?.button1Label?.trim() || "Contact Us";

  const heroButton2 =
    categoryHome?.button2Label?.trim() || "";

  const vendorContactNumber = (() => {
    const raw =
      vendorInfo?.phone ||
      vendorInfo?.mobile ||
      vendorInfo?.businessPhone ||
      vendorInfo?.contactPhone ||
      "";
    const digits = String(raw).replace(/\D/g, "");
    if (!digits) return "";
    return digits.length === 10 ? `+91${digits}` : `+${digits}`;
  })();

  const handleHeroButton1Click = () => {
    if (heroButton1.trim().toLowerCase() !== "contact us") return;
    if (!vendorContactNumber) {
      window.alert("Vendor contact number is not available");
      return;
    }
    window.location.href = `tel:${vendorContactNumber}`;
  };

  useEffect(() => {
    const rule = vendorInfo?.loyaltyRule;
    if (!rule) return;

    const enabled = rule?.isEnabled === true;
    setLoyaltyEnabled(enabled);

    if (enabled) {
      setPercentPer100(rule?.earn?.percentPer100 ?? 0);
      setExpiryDays(rule?.expiry?.expiryDays ?? 0);
    } else {
      setPercentPer100(0);
      setEarnPoints(0);
    }

    setRuleLoaded(true);
  }, [vendorInfo?.loyaltyRule]);
  useEffect(() => {
    if (!discountMode) return;

    if (discountMode === "amount") {
      const safeAmount = Math.min(discountAmount, cartTotal);
      setAppliedDiscount(safeAmount);
    }

    if (discountMode === "percent") {
      const safePercent = Math.min(discountPercent, 100);
      const discount = Math.floor((cartTotal * safePercent) / 100);
      setAppliedDiscount(discount);
    }
  }, [cartTotal]);

  const baseDashboardNavigationGroups = [
    {
      id: "daily-operations",
      label: "Daily Operations",
      items: [
        { id: "staff-attendance", label: "Staff Attendance", icon: "attendance", onSelect: () => setViewMode("staff-attendance-dashboard") },
        { id: "quick-billing", label: "Quick Billing", icon: "billing", onSelect: enterVendorBilling },
        { id: "appointments", label: "Appointments", icon: "calendar", onSelect: () => setViewMode("appointment-calendar") },
        { id: "enquiries", label: "Enquiries", icon: "enquiries", onSelect: () => setViewMode("enquiries-dashboard") },
      ],
    },
    {
      id: "business-management",
      label: "Business Management",
      items: [
        { id: "profile", label: "Profile", icon: "profile", onSelect: () => setViewMode("profile-dashboard") },
        { id: "menu-pricing", label: "Menu & Pricing", icon: "menu", onSelect: () => handleOpenServices("packages") },
        { id: "memberships", label: "Memberships", icon: "membership", onSelect: () => setViewMode("membership-plans-dashboard") },
        { id: "inventory", label: "Inventory", icon: "inventory", onSelect: () => setViewMode("inventory-dashboard") },
        ...(hrEnabled
          ? [{ id: "staff", label: `${hrDashboardTitle} / Staff Incentives`, icon: "staff", onSelect: () => setViewMode("stylists-dashboard") }]
          : []),
        { id: "loyalty", label: "Loyalty", icon: "loyalty", onSelect: () => setViewMode("loyalty") },
      ],
    },
    {
      id: "finance-reports",
      label: "Finance & Reports",
      items: [
        {
          id: "revenues",
          label: "Revenues",
          icon: "revenue",
          onSelect: () => {
            setActiveRevenueTab("today");
            setViewMode("revenue-dashboard");
          },
        },
        {
          id: "profit-loss",
          label: "Profit & Loss",
          icon: "profit",
          onSelect: () => {
            setActiveRevenueTab("profit-loss");
            setViewMode("revenue-dashboard");
          },
        },
        { id: "expenses", label: "Expenses", icon: "expenses", onSelect: () => setViewMode("expense-management-dashboard") },
        { id: "gst-reports", label: "GST Reports", icon: "gst", onSelect: () => setViewMode("gst-reports-dashboard") },
        { id: "customer-analytics", label: "Customer Analytics", icon: "customers", onSelect: () => setViewMode("customer-analytics-dashboard") },
        { id: "website-analytics", label: "Website Analytics", icon: "analytics", onSelect: () => setViewMode("website-analytics-dashboard") },
      ],
    },
    {
      id: "marketing-settings",
      label: "Marketing & Settings",
      items: [
        { id: "whatsapp-business", label: "WhatsApp Business", icon: "whatsapp", onSelect: () => setViewMode("whatsapp-business-dashboard") },
        { id: "whatsapp-marketing", label: "WhatsApp Marketing", icon: "marketing", onSelect: () => setViewMode("whatsapp-marketing-dashboard") },
        { id: "campaigns", label: "Campaigns", icon: "campaigns", onSelect: () => setViewMode("campaigns-dashboard") },
        { id: "subscription", label: "Subscription", icon: "subscription", onSelect: () => setViewMode("subscription-dashboard") },
        ...(canManageQuickLoginPasscode
          ? [{ id: "quick-login-passcode", label: "Quick Login Passcode", icon: "passcode", onSelect: openQuickLoginPasscodeSettings }]
          : []),
      ],
    },
  ];
  const isStaffDashboardSession = vendorSessionPrincipal === "STAFF";
  const permissionAwareDashboardGroups = applyDashboardPermissions(
    baseDashboardNavigationGroups,
    staffDashboardPermissions,
    isStaffDashboardSession
  );
  const dashboardNavigationGroups = permissionAwareDashboardGroups.map((group) => ({
    ...group,
    items: group.items.filter((item) => item.id !== "campaigns" || !item.locked),
  }));
  const staffDashboardOverviewAllowed = !isStaffDashboardSession ||
    hasDashboardPermission(staffDashboardPermissions, "dashboard");
  const canCollectOutstanding = !isStaffDashboardSession ||
    hasDashboardPermission(staffDashboardPermissions, "quick-billing");
  const staffHasAnyDashboardAccess = !isStaffDashboardSession ||
    dashboardNavigationGroups.some((group) => group.items.some((item) => !item.locked)) ||
    staffDashboardOverviewAllowed;

  useEffect(() => {
    if (!isStaffDashboardSession || !staffPermissionsLoaded) return;
    const viewPermissions = {
      menu: "quick-billing",
      "appointment-calendar": "appointments",
      "enquiries-dashboard": "enquiries",
      "profile-dashboard": "profile",
      "membership-plans-dashboard": "memberships",
      "inventory-dashboard": "inventory",
      "stylists-dashboard": "staff",
      loyalty: "loyalty",
      "expense-management-dashboard": "expenses",
      "gst-reports-dashboard": "gst-reports",
      "customer-analytics-dashboard": "customer-analytics",
      "website-analytics-dashboard": "website-analytics",
      "whatsapp-business-dashboard": "whatsapp-business",
      "whatsapp-marketing-dashboard": "whatsapp-marketing",
      "campaigns-dashboard": "campaigns",
      "subscription-dashboard": "subscription",
    };
    let requiredPermission = viewPermissions[viewMode] || "";
    if (viewMode === "revenue-dashboard") {
      requiredPermission = activeRevenueTab === "profit-loss" ? "profit-loss" : "revenues";
    }
    if (requiredPermission && !hasDashboardPermission(staffDashboardPermissions, requiredPermission)) {
      setViewMode("new-dashboard");
    }
  }, [activeRevenueTab, isStaffDashboardSession, staffDashboardPermissions, staffPermissionsLoaded, viewMode]);

  return (
    <>

      {
        showLogin && (
          <div className="login-overlay" onClick={closeLogin}>
            <div
              className="login-modal"
              onClick={(e) => e.stopPropagation()}
            >
              <p className="login-small">Log in</p>

              <h2 className="login-title">
                Welcome to {
                  vendorInfo?.businessName ||
                  vendorInfo?.name ||
                  "Our Service"
                }
              </h2>

              <p className="login-desc">
                {otpSent
                  ? "Enter the OTP sent to your phone"
                  : "Explore our services with a quick login."}
              </p>

              {/* ================= MOBILE INPUT ================= */}
              {!otpSent && (
                <div className="login-input-row">
                  <select
                    className="login-code"
                    value={countryCode}
                    onChange={(e) => setCountryCode(e.target.value)}
                  >
                    <option value="91">IN +91</option>
                  </select>


                  <input
                    className="login-input"
                    placeholder="Mobile number"
                    value={mobile}
                    onChange={(e) => setMobile(e.target.value)}
                  />
                </div>
              )}

              {/* ================= OTP INPUT ================= */}
              {otpSent && (
                <input
                  className="login-input"
                  placeholder="Enter OTP"
                  value={otp}
                  onChange={(e) => setOtp(e.target.value)}
                />
              )}

              {/* ================= BUTTON ================= */}
              <button
                className="login-btn-main"
                onClick={!otpSent ? requestOtp : verifyOtp}
                disabled={loadingOtp}
              >
                {loadingOtp
                  ? "Please wait..."
                  : otpSent
                    ? "Verify OTP"
                    : "Continue"}
              </button>

              <button className="login-cancel" onClick={closeLogin}>
                Cancel
              </button>
            </div>
          </div>
        )

      }
      {/* ✅ HERO SECTION */}
      {showDiscountPopup && (
        <div
          style={{
            position: "fixed",
            inset: 0,
            background: "rgba(0, 0, 0, 0.65)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            zIndex: 3000,
          }}
          onClick={() => setShowDiscountPopup(false)}
        >
          <div
            style={{
              width: "min(90vw, 420px)",
              background: "#111",
              border: "1px solid #333",
              borderRadius: 10,
              padding: 16,
              color: "#fff",
              boxShadow: "0 12px 40px rgba(0, 0, 0, 0.4)",
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ fontWeight: 700, marginBottom: 10, color: "#F5D97A" }}>
              Apply Discount
            </div>
            <div style={{ display: "flex", gap: 16, alignItems: "center" }}>
              <label style={{ display: "flex", alignItems: "center", gap: 6 }}>
                <input
                  type="radio"
                  name="discountType"
                  value="amount"
                  checked={discountMode === "amount"}
                  onChange={() => {
                    setDiscountMode("amount");
                    setDiscountPercent(0);
                    setAppliedDiscount(0);
                  }}
                />
                Discount Amount
              </label>
              <label style={{ display: "flex", alignItems: "center", gap: 6 }}>
                <input
                  type="radio"
                  name="discountType"
                  value="percent"
                  checked={discountMode === "percent"}
                  onChange={() => {
                    setDiscountMode("percent");
                    setDiscountAmount(0);
                    setAppliedDiscount(0);
                  }}
                />
                Discount %
              </label>
            </div>
            {discountMode === "amount" && (
              <input
                type="number"
                placeholder="Enter discount amount"
                value={discountAmount || ""}
                min={0}
                max={cartTotal}
                onChange={(e) =>
                  setDiscountAmount(Math.max(Number(e.target.value) || 0, 0))
                }
                style={{
                  width: "100%",
                  background: "#111",
                  border: "1px solid #444",
                  padding: "10px",
                  borderRadius: "8px",
                  color: "#fff",
                  marginTop: "10px",
                }}
              />
            )}
            {discountMode === "percent" && (
              <input
                type="number"
                placeholder="Enter discount %"
                value={discountPercent || ""}
                min={0}
                max={100}
                onChange={(e) =>
                  setDiscountPercent(
                    Math.min(Math.max(Number(e.target.value) || 0, 0), 100)
                  )
                }
                style={{
                  width: "100%",
                  background: "#111",
                  border: "1px solid #444",
                  padding: "10px",
                  borderRadius: "8px",
                  color: "#fff",
                  marginTop: "10px",
                }}
              />
            )}
            <div style={{ display: "flex", gap: 10, marginTop: 12 }}>
              <button
                onClick={() => setShowDiscountPopup(false)}
                style={{
                  flex: 1,
                  background: "#222",
                  border: "1px solid #555",
                  padding: "10px",
                  borderRadius: "8px",
                  color: "#fff",
                  cursor: "pointer",
                }}
              >
                Cancel
              </button>
              <button
                onClick={() => {
                  if (!discountMode) return;
                  applyDiscount();
                  setShowDiscountPopup(false);
                }}
                disabled={!discountMode}
                style={{
                  flex: 1,
                  background: discountMode ? "#222" : "#1a1a1a",
                  border: "1px solid #555",
                  padding: "10px",
                  borderRadius: "8px",
                  color: "#fff",
                  cursor: discountMode ? "pointer" : "not-allowed",
                  opacity: discountMode ? 1 : 0.6,
                }}
              >
                Apply
              </button>
            </div>
          </div>
        </div>
      )}
      {activeTemplateKey === "modern" || activeTemplateKey === "astrology" ? (
        <ModernPreviewTemplate
          vendorInfo={vendorInfo}
          category={previewCategory}
          enquiryConfig={previewCategory?.enquiryConfig || null}
          orderedCategories={orderedCategories}
          sectionsWithHeading={sectionsWithHeading}
          cardsWithoutHeading={cardsWithoutHeading}
          mergedHeroImages={mergedHeroImages}
          vendorGalleryImages={vendorGalleryImages}
          heroTagline={heroTagline}
          heroDescription={heroDescription}
          heroButton1={heroButton1}
          heroButton2={heroButton2}
          onPrimaryAction={handleHeroButton1Click}
          onOpenMenu={enterVendorBilling}
          onOpenGallery={() => {
            setGalleryReadOnly(true);
            setServiceType("gallery");
            setOpenServices(true);
          }}
          cartItems={!hasActiveVendorSession && cartOrigin === CART_ORIGIN_PUBLIC ? cartItems : []}
          cartTotal={!hasActiveVendorSession && cartOrigin === CART_ORIGIN_PUBLIC ? cartTotal : 0}
          onAddToCart={hasActiveVendorSession ? undefined : addPublicEnquiryItem}
          onIncreaseQty={increaseQty}
          onDecreaseQty={decreaseQty}
          templateVariant={activeTemplateKey === "astrology" ? "astrology" : "modern"}
          colorScheme={vendorInfo?.modernColorScheme || "ivory"}
        />
      ) : activeTemplateKey === "catalog" ? (
        <CatalogPreviewTemplate
          vendorInfo={vendorInfo}
          category={previewCategory}
          orderedCategories={orderedCategories}
          sectionsWithHeading={sectionsWithHeading}
          cardsWithoutHeading={cardsWithoutHeading}
          mergedHeroImages={mergedHeroImages}
          heroTagline={heroTagline}
          heroDescription={heroDescription}
          onOpenMenu={enterVendorBilling}
          onOpenGallery={() => {
            setGalleryReadOnly(true);
            setServiceType("gallery");
            setOpenServices(true);
          }}
          cartItems={!hasActiveVendorSession && cartOrigin === CART_ORIGIN_PUBLIC ? cartItems : []}
          cartTotal={!hasActiveVendorSession && cartOrigin === CART_ORIGIN_PUBLIC ? cartTotal : 0}
          onAddToCart={hasActiveVendorSession ? undefined : addPublicEnquiryItem}
          onIncreaseQty={increaseQty}
          onDecreaseQty={decreaseQty}
          hasVendorSession={hasActiveVendorSession}
          onLogout={vendorLogout}
        />
      ) : activeTemplateKey === "nurseries" ? (
        <NurseriesPreviewTemplate
          vendorInfo={vendorInfo}
          category={previewCategory}
          orderedCategories={orderedCategories}
          sectionsWithHeading={sectionsWithHeading}
          cardsWithoutHeading={cardsWithoutHeading}
          mergedHeroImages={mergedHeroImages}
          heroTagline={heroTagline}
          heroDescription={heroDescription}
          cartItems={!hasActiveVendorSession && cartOrigin === CART_ORIGIN_PUBLIC ? cartItems : []}
          cartTotal={!hasActiveVendorSession && cartOrigin === CART_ORIGIN_PUBLIC ? cartTotal : 0}
          onAddToCart={hasActiveVendorSession ? undefined : addPublicEnquiryItem}
          onIncreaseQty={increaseQty}
          onDecreaseQty={decreaseQty}
          onOpenMenu={enterVendorBilling}
          onOpenGallery={() => {
            setGalleryReadOnly(true);
            setServiceType("gallery");
            setOpenServices(true);
          }}
          hasVendorSession={hasActiveVendorSession}
          onLogout={vendorLogout}
          colorScheme={vendorInfo?.nurseryColorScheme || "forest"}
        />
      ) : activeTemplateKey === "ecommerce" ? (
        <EcommercePreviewTemplate
          vendorInfo={vendorInfo}
          category={previewCategory}
          orderedCategories={orderedCategories}
          menuTree={menuTree}
          mergedHeroImages={mergedHeroImages}
          heroTagline={heroTagline}
          heroDescription={heroDescription}
          cartItems={!hasActiveVendorSession && cartOrigin === CART_ORIGIN_PUBLIC ? cartItems : []}
          cartTotal={!hasActiveVendorSession && cartOrigin === CART_ORIGIN_PUBLIC ? cartTotal : 0}
          onAddToCart={hasActiveVendorSession ? undefined : addPublicEnquiryItem}
          onIncreaseQty={increaseQty}
          onDecreaseQty={decreaseQty}
          onClearCart={clearCart}
          onOpenAdmin={openQuickActionDashboard}
          hasVendorSession={hasActiveVendorSession}
          onLogout={vendorLogout}
        />
      ) : activeTemplateKey === "premium_light" ? (
        <PremiumLightPreviewTemplate
          vendorInfo={vendorInfo}
          category={previewCategory}
          orderedCategories={orderedCategories}
          sectionsWithHeading={sectionsWithHeading}
          cardsWithoutHeading={cardsWithoutHeading}
          mergedHeroImages={mergedHeroImages}
          heroTagline={heroTagline}
          heroDescription={heroDescription}
          onOpenGallery={() => {
            setGalleryReadOnly(true);
            setServiceType("gallery");
            setOpenServices(true);
          }}
          cartItems={!hasActiveVendorSession && cartOrigin === CART_ORIGIN_PUBLIC ? cartItems : []}
          cartTotal={!hasActiveVendorSession && cartOrigin === CART_ORIGIN_PUBLIC ? cartTotal : 0}
          onAddToCart={hasActiveVendorSession ? undefined : addPublicEnquiryItem}
          onIncreaseQty={increaseQty}
          onDecreaseQty={decreaseQty}
          hasVendorSession={hasActiveVendorSession}
          onLogout={vendorLogout}
        />
      ) : (
        <>
          <HeroSection
            images={mergedHeroImages}

            // ⭐ GOOGLE (vendor API)
            googleRating={vendorInfo?.googlePlace?.rating}
            googleReviews={vendorInfo?.googlePlace?.userRatingsTotal}
            googleMapsUrl={vendorInfo?.googlePlace?.mapsUrl}

            // ⭐ TRUST
            trustSummary={vendorInfo?.trustSummary || vendorInfo?.trust}
            trustCategoryId={vendorInfo?.categoryId}


            // 🟢 CATEGORY (category API)
            tagline={heroTagline}
            description={heroDescription}
            button1Label={heroButton1}
            button2Label={heroButton2}
            onButton1Click={handleHeroButton1Click}
          />



          {/* ✅ EXISTING EXPLORE CONTENT */}
          <section
            id="categories"
            className={`women-styling theme-${String(vendorInfo?.classicColorScheme || "blackgold").trim().toLowerCase() || "blackgold"}`}
          >
            {/* CATEGORY NAVIGATION */}
            <div className="category-nav">
              {orderedCategories.map((section) => (
                <button
                  key={section.sectionName}
                  className={`category-nav-btn ${
                    activeClassicCategory === section.sectionName ? "is-active" : ""
                  }`}
                  onClick={() => {
                    setActiveClassicCategory(section.sectionName);
                    const el = document.getElementById(
                      `cat-${toAnchor(section.sectionName)}`
                    );
                    if (el) {
                      el.scrollIntoView({
                        behavior: "smooth",
                        block: "start",
                      });
                    }
                  }}
                >
                  {section.sectionName}
                </button>
              ))}
            </div>
            <div
              className={`explore-preview-layout ${
                !hasActiveVendorSession &&
                cartOrigin === CART_ORIGIN_PUBLIC &&
                !isMobile &&
                cartItems.length > 0
                  ? "has-cart"
                  : "no-cart"
                }`}
            >
              <div className="explore-preview-main">

                {/* 🔹 NORMAL SECTIONS */}
                {sectionsWithHeading.map(section => (
                  <div
                    key={section.sectionName}
                    id={`cat-${toAnchor(section.sectionName)}`}
                  >
                    <h2
                      id={`cat-${toAnchor(section.sectionName)}`}
                      className="ws-heading"
                    >
                      {section.sectionName}
                    </h2>

                    <div className="ws-grid">
                      {section.cards.map((c, index) => (
                        <ServiceCard
                          key={`${section.sectionName}-${c.id || c.title}-${index}`}
                          data={c}
                          sectionName={section.sectionName}
                          openLogin={openLogin}
                          addToCart={hasActiveVendorSession ? undefined : addPublicEnquiryItem}
                        />
                      ))}
                    </div>
                  </div>
                ))}

                {/* 🔹 FLAT GRID (NO HEADINGS) */}
                {cardsWithoutHeading.length > 0 && (
                  <div className="ws-grid">
                    {cardsWithoutHeading.map((c, index) => (
                      <div key={`flat-${c.id || c.title}-${index}`} className="ws-card-wrapper">
                        <h2
                          id={`cat-${toAnchor(c.title)}`}
                          className="ws-heading small"
                        >
                          {c.title}
                        </h2>
                        <ServiceCard
                          key={c.id}
                          data={c}
                          sectionName={c.title}
                          openLogin={openLogin}
                          addToCart={hasActiveVendorSession ? undefined : addPublicEnquiryItem}
                        />
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {!hasActiveVendorSession &&
                cartOrigin === CART_ORIGIN_PUBLIC &&
                !isMobile &&
                cartItems.length > 0 && (
                <aside className="explore-cart-sidebar">
                  <div className="explore-cart-widget">
                    <div className="explore-cart-widget-title">Selected Items</div>

                    {cartItems.map((item, index) => (
                      <div
                        key={`${item.cartKey || item.itemId || item.name}-${index}`}
                        className="explore-cart-widget-item"
                      >
                        <div className="explore-cart-widget-head">
                          <div className="explore-cart-widget-name">{item.name}</div>
                          <div className="explore-cart-widget-price">₹ {item.total}</div>
                        </div>

                        <div className="explore-cart-widget-controls">
                          <button
                            type="button"
                            className="explore-cart-widget-btn"
                            onClick={() => decreaseQty(item.cartKey || item.itemId)}
                          >
                            -
                          </button>
                          <span className="explore-cart-widget-qty">{item.qty}</span>
                          <button
                            type="button"
                            className="explore-cart-widget-btn"
                            onClick={() => increaseQty(item.cartKey || item.itemId)}
                          >
                            +
                          </button>
                        </div>
                      </div>
                    ))}

                    {cartItems.length > 0 && (
                      <div className="explore-cart-cashback-card">
                        <div className="explore-cart-cashback-left">
                          <div className="explore-cart-cashback-icon">🛒</div>

                          <div className="explore-cart-cashback-text">
                            <div className="explore-cart-cashback-title">
                              Items added to cart
                            </div>

                            <div className="explore-cart-cashback-copy">
                              You have {cartItems.length} item(s)
                            </div>
                          </div>
                        </div>

                        <div className="explore-cart-cashback-actions">
                          <button
                            type="button"
                            className="explore-cart-login-btn"
                            onClick={handleClassicEnquiryAction}
                          >
                            Service Enquiry
                          </button>
                        </div>
                      </div>
                    )}
                    {cartItems.length > 0 && loyaltyEnabled && earnPoints > 0 && (
                      <div className="explore-cart-cashback-card">
                        🎉 You will earn {earnPoints} points
                      </div>
                    )}

                    <div className="explore-cart-widget-total">
                      <span>Total</span>
                      <span>₹ {cartTotal}</span>
                    </div>
                  </div>
                </aside>
              )}
            </div>
          </section>
          {!hasActiveVendorSession &&
            cartOrigin === CART_ORIGIN_PUBLIC &&
            isMobile &&
            viewMode !== "menu" &&
            cartItems.length > 0 && (
            <div
              className={`explore-mobile-cart-fab theme-${String(vendorInfo?.classicColorScheme || "blackgold").trim().toLowerCase() || "blackgold"}`}
            >
              <div className="explore-mobile-cart-summary">
                <span className="explore-mobile-cart-count">{cartItems.length}</span>
                <span className="explore-mobile-cart-label">Cart</span>
                <span className="explore-mobile-cart-total">₹ {cartTotal}</span>
              </div>
              <div className="explore-mobile-cart-items">
                {cartItems.map((item, index) => (
                  <div
                    key={`${item.cartKey || item.itemId || item.name}-${index}`}
                    className="explore-mobile-cart-pill"
                  >
                    <span className="explore-mobile-cart-pill-name">{item.name}</span>
                    <div className="explore-mobile-cart-pill-controls">
                      <button
                        type="button"
                        onClick={() => decreaseQty(item.cartKey || item.itemId)}
                        aria-label={`Decrease ${item.name}`}
                      >
                        -
                      </button>
                      <span>{item.qty}</span>
                      <button
                        type="button"
                        onClick={() => increaseQty(item.cartKey || item.itemId)}
                        aria-label={`Increase ${item.name}`}
                      >
                        +
                      </button>
                    </div>
                  </div>
                ))}
              </div>
              <button
                type="button"
                className="explore-mobile-cart-action explore-mobile-cart-action-secondary"
                onClick={handleClassicEnquiryAction}
              >
                Service Enquiry
              </button>
            </div>
          )}
        </>
      )}
      {hasActiveVendorSession && viewMode === "preview" && vendorId && (
        <TodayAppointmentsWidget
          vendorId={vendorId}
          onOpen={(today) => {
            setAppointmentCalendarInitialDate(today);
            setViewMode("appointment-calendar");
          }}
        />
      )}
      {viewMode === "menu" && (
        <div>
          <div className="menuContainer">
            <OutstandingPayments
              vendorId={vendorId}
              open={showOutstandingPayments}
              customerFilter={outstandingCustomerFilter}
              onClose={closeOutstandingPayments}
              onCollectionComplete={() => {
                setOutstandingRefreshVersion((value) => value + 1);
                setRevenueRefreshVersion((value) => value + 1);
              }}
            />
            <div className="menu-overlay-shell">
              <div className="menu-overlay-header">
                <div className="menu-overlay-title">Menu</div>
                <div className="menu-overlay-actions">
                  <button
                    className="menu-overlay-outstanding-btn"
                    type="button"
                    onClick={() => openOutstandingPayments()}
                  >
                    Outstanding Payments
                  </button>
                  {/* {hrCategory && hrCategory.enableHumanResources && (
                <ResourceButton
                  vendorId={vendorId}
                  label={hrCategory.humanResourceLabel || "Manage Resources"}
                  floating={false}
                  className="menu-overlay-resource-btn"
                />
              )} */}
                  <button
                    className="menu-overlay-close-btn"
                    type="button"
                    onClick={() => {
                      setMenuSearch("");
                      persistViewMode(quickBillingReturnViewRef.current);
                    }}
                  >
                    Close
                  </button>
                </div>
              </div>

              <div className="menu-overlay-layout">
                <div className={`menu-overlay-main ${isMobile ? "mobile" : "desktop"}`}>
                  {customerSearchPlacement.customerFirst ? (
                    <div className="quick-billing-customer-first-panel">
                      {renderBillingCustomerSearch({ customerFirst: true })}
                      {renderPrepaidPackageShortcuts()}
                    </div>
                  ) : null}
                  <div className="menu-search-wrap">
                    <input
                      ref={quickBillingSearchInputRef}
                      className="menu-search-input"
                      type="text"
                      value={menuSearch}
                      onChange={(e) => {
                        setMenuSearch(e.target.value);
                        setQuickBillingVisibleCount(QUICK_BILLING_INITIAL_LIMIT);
                      }}
                      onKeyDown={(event) => {
                        if (event.key === "Escape" && menuSearch) {
                          event.preventDefault();
                          clearQuickBillingSearch();
                        }
                      }}
                      placeholder="Search services or retail products..."
                      aria-label="Search billing services and retail products"
                    />
                    {menuSearch && (
                      <button
                        type="button"
                        className="quick-billing-search-clear"
                        onClick={clearQuickBillingSearch}
                        aria-label="Clear service search"
                        title="Clear search"
                      >
                        ×
                      </button>
                    )}
                  </div>
                  {!normalizedMenuSearch && quickBillingCategoryTree.length > 0 && (
                    <div className="quick-billing-category-nav">
                      <div
                        className="quick-billing-category-strip quick-billing-top-categories"
                        aria-label="Top-level service categories"
                      >
                        {quickBillingCategoryTree.map((category) => (
                          <button
                            type="button"
                            key={category.key}
                            className={
                              selectedQuickBillingCategory?.path[0]?.key === category.key
                                ? "active"
                                : ""
                            }
                            onClick={() => {
                              setQuickBillingCategory(category.key);
                              setQuickBillingVisibleCount(QUICK_BILLING_INITIAL_LIMIT);
                            }}
                          >
                            {category.name}
                          </button>
                        ))}
                      </div>
                      {selectedQuickBillingCategory?.path.length > 1 && (
                        <div className="quick-billing-breadcrumbs" aria-label="Selected category path">
                          {selectedQuickBillingCategory.path.map((category, index) => (
                            <span key={category.key} className="quick-billing-breadcrumb-step">
                              {index > 0 && <span aria-hidden="true">/</span>}
                              <button
                                type="button"
                                className={
                                  index === selectedQuickBillingCategory.path.length - 1
                                    ? "current"
                                    : ""
                                }
                                onClick={() => {
                                  setQuickBillingCategory(category.key);
                                  setQuickBillingVisibleCount(QUICK_BILLING_INITIAL_LIMIT);
                                }}
                              >
                                {category.name}
                              </button>
                            </span>
                          ))}
                        </div>
                      )}
                      {quickBillingSiblingCategories.length > 0 && (
                        <div
                          className="quick-billing-category-strip"
                          aria-label="Sibling service categories"
                        >
                          {quickBillingSiblingCategories.map((category) => (
                            <button
                              type="button"
                              key={category.key}
                              className={
                                effectiveQuickBillingCategory === category.key ? "active" : ""
                              }
                              onClick={() => {
                                setQuickBillingCategory(category.key);
                                setQuickBillingVisibleCount(QUICK_BILLING_INITIAL_LIMIT);
                              }}
                            >
                              {category.name}
                            </button>
                          ))}
                        </div>
                      )}
                      {quickBillingChildCategories.length > 0 && (
                        <div
                          className="quick-billing-category-strip"
                          aria-label="Child service categories"
                        >
                          {quickBillingChildCategories.map((category) => (
                            <button
                              type="button"
                              key={category.key}
                              onClick={() => {
                                setQuickBillingCategory(category.key);
                                setQuickBillingVisibleCount(QUICK_BILLING_INITIAL_LIMIT);
                              }}
                            >
                              {category.name}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                  {quickBillingRetailError ? (
                    <div className="quick-billing-retail-warning">{quickBillingRetailError} Services remain available.</div>
                  ) : null}
                  {normalizedMenuSearch && displayedQuickBillingServices.length === 0 ? (
                    <div className="menu-empty-search">
                      {`No services or retail products found for “${normalizedMenuSearch}”.`}
                    </div>
                  ) : !normalizedMenuSearch && effectiveQuickBillingCategory === "none" ? (
                    <div className="menu-empty-search">No services available.</div>
                  ) : displayedQuickBillingServices.length === 0 ? (
                    <div className="menu-empty-search">No services available in this category.</div>
                  ) : (
                    <>
                      {normalizedMenuSearch && (
                        <div className="quick-billing-results-label">
                          {quickBillingSearchResults.length} result
                          {quickBillingSearchResults.length === 1 ? "" : "s"}
                        </div>
                      )}
                      {renderQuickBillingServiceRows(displayedQuickBillingServices)}
                      {!normalizedMenuSearch &&
                        quickBillingVisibleCount < quickBillingCategoryServices.length && (
                          <button
                            className="quick-billing-show-more"
                            type="button"
                            onClick={() =>
                              setQuickBillingVisibleCount(
                                (count) => count + QUICK_BILLING_INITIAL_LIMIT
                              )
                            }
                          >
                            Show More
                          </button>
                        )}
                    </>
                  )}
                </div>
                {!isMobile && (
                  <div className="menu-cart-rail">
                    <div
                      className="menu-cart-panel"
                      style={{
                        width: "100%",
                        maxHeight: "75vh",
                        overflowY: "auto",
                        background: "rgba(12, 10, 8, 0.95)",
                        border: "1px solid rgba(245, 217, 122, 0.35)",
                        borderRadius: 10,
                        padding: "12px",
                        color: "#f3f3f3",
                      }}
                    >
                      <div style={{ fontSize: 16, fontWeight: 700, color: "#F5D97A", marginBottom: 10 }}>
                        Cart
                      </div>
                      {cartItems.length === 0 ? (
                        <div style={{ color: "rgba(255,255,255,0.6)" }}>Empty</div>
                      ) : (
                        <>
                          {cartItems.map((item, index) => (
                            <div
                              key={`${item.cartKey || item.itemId || item.name}-${index}`}
                              style={{
                                display: "flex",
                                flexDirection: "column",
                                gap: 6,
                                marginBottom: 12,
                              }}
                            >
                              <div style={{ display: "flex", justifyContent: "space-between", gap: 12 }}>
                                <span style={{ flex: 1 }}>
                                  {item.nodePath && item.nodePath.length
                                    ? item.nodePath.join(" - ")
                                    : item.name}
                                </span>
                                <span style={{ minWidth: 80, textAlign: "right" }}>
                                  ₹ {item.total}
                                </span>
                              </div>
                              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                                <span style={{ minWidth: 40, color: "rgba(255,255,255,0.8)" }}>
                                  x{item.qty}
                                </span>
                                {item.itemType === "PRODUCT" ? (
                                  <span className={
                                    Number(item.qty) * Number(item.retailPackageSizeBaseUnits || 1) >
                                    Number(item.availableStockBaseUnits || 0)
                                      ? "quick-billing-retail-stock warning"
                                      : "quick-billing-retail-stock"
                                  }>
                                    {item.retailUnitLabel || "package"}
                                    {Number(item.qty) * Number(item.retailPackageSizeBaseUnits || 1) >
                                    Number(item.availableStockBaseUnits || 0) ? " · stock may go negative" : ""}
                                  </span>
                                ) : null}
                                <div style={{ display: "flex", gap: 6 }}>
                                  <button
                                    type="button"
                                    onClick={() => increaseQty(item.cartKey || item.itemId)}
                                    style={{
                                      width: 26,
                                      height: 26,
                                      borderRadius: 4,
                                      border: "1px solid rgba(245, 217, 122, 0.35)",
                                      background: "transparent",
                                      color: "#F5D97A",
                                      cursor: "pointer",
                                    }}
                                  >
                                    +
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => decreaseQty(item.cartKey || item.itemId)}
                                    style={{
                                      width: 26,
                                      height: 26,
                                      borderRadius: 4,
                                      border: "1px solid rgba(245, 217, 122, 0.35)",
                                      background: "transparent",
                                      color: "#F5D97A",
                                      cursor: "pointer",
                                    }}
                                  >
                                    -
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => removeItem(item.cartKey || item.itemId)}
                                    style={{
                                      width: 26,
                                      height: 26,
                                      borderRadius: 4,
                                      border: "1px solid rgba(245, 217, 122, 0.35)",
                                      background: "transparent",
                                      color: "#F5D97A",
                                      cursor: "pointer",
                                    }}
                                  >
                                    🗑
                                  </button>
                                </div>
                              </div>
                              {item.itemType !== "PRODUCT" ? <QuickBillingInventoryConsumption
                                item={item}
                                previewLine={inventoryConsumptionLines.get(String(item.cartKey || item.itemId))}
                                settingsStatus={inventoryConsumptionPreview?.settingsStatus}
                                loading={inventoryConsumptionLoading}
                                requestError={inventoryConsumptionError}
                                onCommit={(overrides) =>
                                  updateItemInventoryOverrides(item.cartKey || item.itemId, overrides)
                                }
                              /> : null}
                              {hrEnabled && item.itemType !== "PRODUCT" ? (
                                <MultiStylistSelector
                                  item={item}
                                  resources={resources.filter(isBillingStylistSelectable)}
                                  resourceLabel={hrSelectorLabel}
                                  onToggle={(resource) => updateItemStylists(item.cartKey || item.itemId, resource)}
                                  onPercentChange={(resourceId, value) =>
                                    updateItemStylistPercentage(item.cartKey || item.itemId, resourceId, value)
                                  }
                                />
                              ) : null}
                              {hrEnabled && item.itemType === "PRODUCT" ? (
                                <MultiStylistSelector
                                  item={item}
                                  resources={resources.filter(isBillingStylistSelectable)}
                                  resourceLabel="Sold By (Staff)"
                                  emptyLabel="No active staff available"
                                  multipleSelectionLabel="staff"
                                  onToggle={(resource) => updateItemStylists(item.cartKey || item.itemId, resource)}
                                  onPercentChange={(resourceId, value) =>
                                    updateItemStylistPercentage(item.cartKey || item.itemId, resourceId, value)
                                  }
                                />
                              ) : null}
                            </div>
                          ))}
                          <div
                            className="cart-total"
                            style={{
                              borderTop: "1px solid rgba(245, 217, 122, 0.25)",
                              paddingTop: 10,
                              marginTop: 8,
                              color: "#F5D97A",
                            }}
                          >
                            <div style={{ display: "flex", justifyContent: "space-between", fontWeight: 600 }}>
                              <span>Subtotal</span>
                              <span>₹ {cartTotal}</span>
                            </div>
                            {appliedDiscount > 0 && (
                              <div
                                style={{
                                  display: "flex",
                                  justifyContent: "space-between",
                                  fontWeight: 600,
                                  color: "rgba(245, 217, 122, 0.75)",
                                  marginTop: 4,
                                }}
                              >
                                <span>Discount</span>
                                <span style={{ display: "flex", alignItems: "center", gap: 6 }}>
                                  -₹ {appliedDiscount}

                                </span>
                              </div>
                            )}
                            {(appliedDiscount > 0 || hasQualifyingMembershipPreview()) && (
                              <div
                                style={{
                                  display: "flex",
                                  justifyContent: "space-between",
                                  fontWeight: 700,
                                  marginTop: 6,
                                }}
                              >
                                <span>Final Payable</span>
                                <span>₹ {getAuthoritativeCartTotal()}</span>
                              </div>
                            )}
                          </div>
                          {!prepaidSelected && loyaltyEnabled && getAuthoritativeEarnPoints() > 0 && (
                            <div style={{ marginTop: 6 }}>
                              You will earn: {getAuthoritativeEarnPoints()} points
                            </div>
                          )}
                          {hasActiveVendorSession ? (
                            <>
                              <div style={{ marginTop: 10, display: "flex", gap: 10 }}>
                                <button
                                  onClick={clearCart}
                                  style={{
                                    flex: 1,
                                    background: "#222",
                                    border: "1px solid #555",
                                    padding: "10px",
                                    borderRadius: "8px",
                                    color: "#fff",
                                    cursor: "pointer",
                                  }}
                                >
                                  Clear Cart
                                </button>
                                {selectedPaymentMode !== "PREPAID_SESSIONS" ? <button
                                  onClick={() => {
                                    if (appliedDiscount > 0) {
                                      setDiscountAmount(0);
                                      setDiscountPercent(0);
                                      setAppliedDiscount(0);
                                      setDiscountMode(null);
                                    } else {
                                      setShowDiscountPopup(true);
                                    }
                                  }}
                                  style={{
                                    flex: 1,
                                    background: appliedDiscount > 0 ? "#4a1a1a" : "#222",
                                    border: "1px solid #555",
                                    padding: "10px",
                                    borderRadius: "8px",
                                    color: "#fff",
                                    cursor: "pointer",
                                  }}
                                >
                                  {appliedDiscount > 0 ? "Clear Discount" : "Discount"}
                                </button> : null}
                              </div>
                              <div
                                style={{
                                  borderTop: "1px solid #333",
                                  marginTop: "20px",
                                  paddingTop: "15px",
                                }}
                                >
                                  {customerSearchPlacement.cart ? renderBillingCustomerSearch() : null}
                                {renderBillingCustomerDetails()}
                                {renderMembershipPreviewCard()}
                                {gstPreviewAvailable ? renderGstPreviewCard() : null}
                                {loyaltyEnabled && (
                                  <>
                                    {!customerMobile && (
                                      <div style={{ fontSize: "12px", color: "#facc15", marginTop: 6 }}>
                                        Walk-in billing — no loyalty points will be applied
                                      </div>
                                    )}
                                    {customerMobile &&
                                      (verifyingCustomer || loyaltyWalletStatus === "loading") && (
                                      <div style={{ fontSize: "12px", color: "#999", marginTop: 6 }}>
                                        Loading available points...
                                      </div>
                                    )}
                                    {customerMobile && loyaltyWalletStatus === "error" && (
                                      <div style={{ marginTop: 6 }}>
                                        <div style={{ fontSize: "12px", color: "#fca5a5" }}>
                                          {loyaltyWalletError || "Unable to load available points"}
                                        </div>
                                        <button
                                          type="button"
                                          className="membership-billing-preview-retry"
                                          onClick={() => fetchWallet(customerId, customerMobile)}
                                          disabled={!customerId}
                                        >
                                          Retry points lookup
                                        </button>
                                      </div>
                                    )}
                                    {customerMobile && loyaltyWalletStatus === "ready" && (
                                      <div style={{ fontSize: "13px", color: "#aaa", marginTop: 6 }}>
                                        Available Points: {availablePoints}
                                      </div>
                                    )}
                                    {selectedPaymentMode !== "PREPAID_SESSIONS" && loyaltyWalletStatus === "ready" && availablePoints > 0 && (
                                      <div style={{ marginTop: 8 }}>
                                        <div style={{ fontSize: "12px", color: "#aaa" }}>
                                          Redeem Points
                                        </div>
                                        <input
                                          type="number"
                                          value={redeemPoints}
                                          min={0}
                                          max={availablePoints}
                                          onChange={(e) => {
                                            const value = Number(e.target.value) || 0;
                                            const safeValue = Math.min(Math.max(value, 0), availablePoints);
                                            setRedeemPoints(safeValue);
                                          }}
                                          style={{
                                            width: "100%",
                                            background: "#111",
                                            border: "1px solid #444",
                                            padding: "10px",
                                            borderRadius: "8px",
                                            color: "#fff",
                                            marginTop: "6px",
                                          }}
                                        />
                                      </div>
                                    )}
                                    {showOtpInput && (
                                      <div style={{ marginTop: 10 }}>
                                        <input
                                          placeholder="Enter OTP"
                                          value={otp}
                                          onChange={(e) => setOtp(e.target.value)}
                                          style={{
                                            width: "100%",
                                            background: "#111",
                                            border: "1px solid #444",
                                            padding: "10px",
                                            borderRadius: "8px",
                                            color: "#fff",
                                          }}
                                        />
                                      </div>
                                    )}
                                    {showOtpInput && (
                                      <button
                                        onClick={handleVerifyOtp}
                                        disabled={verifyingOtp}
                                        style={{
                                          marginTop: "10px",
                                          width: "100%",
                                          background: "#222",
                                          border: "1px solid #555",
                                          padding: "10px",
                                          borderRadius: "8px",
                                          color: "#fff",
                                          cursor: verifyingOtp ? "not-allowed" : "pointer",
                                          opacity: verifyingOtp ? 0.7 : 1,
                                        }}
                                      >
                                        {verifyingOtp ? "Verifying..." : "Verify OTP"}
                                      </button>
                                    )}
                                  </>
                                )}
                                {renderPaymentModeSelector()}
                                <button
                                  onClick={() => {
                                    const vendorToken =
                                      typeof window !== "undefined"
                                        ? localStorage.getItem(`vendorToken:${vendorId}`)
                                        : null;

                                    if (!vendorToken) {
                                      setPendingAction("GENERATE_BILL");
                                      setLoginAsAdmin(false);
                                      setShowAdminPasscode(false);
                                      setAdminPasscode("");
                                      setShowVendorOtp(false);
                                      setVendorOtp("");
                                      setVendorOtpAttemptToken("");
                                      resetVendorPasscodeState();
                                      setShowVendorLogin(true);
                                      return;
                                    }

                                    const storedVendorId =
                                      typeof window !== "undefined"
                                        ? localStorage.getItem("vendorSessionVendorId")
                                        : null;

                                    if (storedVendorId !== String(vendorId)) {
                                      setPendingAction("GENERATE_BILL");
                                      setLoginAsAdmin(false);
                                      setShowAdminPasscode(false);
                                      setAdminPasscode("");
                                      setShowVendorOtp(false);
                                      setVendorOtp("");
                                      setVendorOtpAttemptToken("");
                                      resetVendorPasscodeState();
                                      setShowVendorLogin(true);
                                      return;
                                    }

                                    handleGenerateBill();
                                  }}
                                  style={{
                                    marginTop: "14px",
                                    width: "100%",
                                    background: "#e6c37a",
                                    color: "#000",
                                    padding: "12px",
                                    borderRadius: "10px",
                                    fontWeight: "600",
                                    opacity: canGenerateBill ? 1 : 0.6,
                                    cursor:
                                      canGenerateBill ? "pointer" : "not-allowed",
                                  }}
                                  disabled={!canGenerateBill}
                                >
                                  {processingBill
                                    ? "Generating..."
                                    : membershipVerification.pending
                                      ? "Checking membership..."
                                      : "Generate Bill"}
                                </button>
                              </div>
                            </>
                          ) : (
                            <div
                              style={{
                                borderTop: "1px solid #333",
                                marginTop: "20px",
                                paddingTop: "15px",
                                display: "flex",
                                gap: "10px",
                              }}
                            >
                              <button
                                onClick={clearCart}
                                style={{
                                  flex: 1,
                                  background: "#222",
                                  border: "1px solid #555",
                                  padding: "10px",
                                  borderRadius: "8px",
                                  color: "#fff",
                                  cursor: "pointer",
                                }}
                              >
                                Clear Cart
                              </button>
                              <button
                                onClick={handleClassicEnquiryAction}
                                style={{
                                  flex: 1,
                                  background: "#e6c37a",
                                  border: "none",
                                  padding: "10px",
                                  borderRadius: "8px",
                                  color: "#000",
                                  fontWeight: 600,
                                  cursor: "pointer",
                                }}
                              >
                                Service Enquiry
                              </button>
                            </div>
                          )}
                        </>
                      )}
                    </div>
                  </div>
                )}
              </div>

              {isMobile && (
                <>
                  <button
                    type="button"
                    className="menu-mobile-cart-pill"
                    onClick={() => setCartOpen(true)}
                    aria-label={`View cart with ${cartItems.length} items, total ₹${cartTotal}`}
                  >
                    <span>Cart ({cartItems.length})</span>
                    <span className="menu-mobile-cart-total">₹{cartTotal}</span>
                    <span className="menu-mobile-cart-view">View Cart</span>
                  </button>

                  {cartOpen && (
                    <div
                      className="menu-mobile-cart-sheet"
                      style={{
                        position: "fixed",
                        bottom: 0,
                        left: 0,
                        right: 0,
                        background: "#0a0a0a",
                        borderTopLeftRadius: "20px",
                        borderTopRightRadius: "20px",
                        maxHeight: "70vh",
                        overflowY: "auto",
                        padding: "20px",
                        zIndex: 4000,
                      }}
                    >
                      <div className="menu-mobile-cart-head" style={{ display: "flex", alignItems: "center", marginBottom: 12 }}>
                        <div className="menu-cart-title" style={{ fontSize: 16, fontWeight: 700, color: "#F5D97A" }}>
                          Cart
                        </div>
                        <button
                          className="menu-overlay-close-btn"
                          type="button"
                          onClick={() => {
                            setCartOpen(false);
                          }}
                          style={{
                            marginLeft: "auto",

                            border: "1px solid rgba(255,255,255,0.2)",
                            background: " linear-gradient(135deg, #e6bf6a, #cfa94e)",
                            color: " #0b0b0d",
                            padding: "6px 10px",
                            borderRadius: 6,
                            cursor: "pointer",
                          }}
                        >
                          Close
                        </button>
                      </div>
                      <div
                        style={{
                          background: "rgba(12, 10, 8, 0.95)",
                          border: "1px solid rgba(245, 217, 122, 0.35)",
                          borderRadius: 10,
                          padding: "12px",
                          color: "#f3f3f3",
                        }}
                      >
                        {cartItems.length === 0 ? (
                          <div style={{ color: "rgba(255,255,255,0.6)" }}>Empty</div>
                        ) : (
                          <>
                            {cartItems.map((item, index) => (
                              <div
                                key={`${item.cartKey || item.itemId || item.name}-${index}`}
                                style={{
                                  display: "flex",
                                  flexDirection: "column",
                                  gap: 6,
                                  marginBottom: 12,
                                }}
                              >
                                <div style={{ display: "flex", justifyContent: "space-between", gap: 12 }}>
                                  <span style={{ flex: 1 }}>
                                    {item.nodePath && item.nodePath.length
                                      ? item.nodePath.join(" - ")
                                      : item.name}
                                  </span>
                                  <span style={{ minWidth: 80, textAlign: "right" }}>
                                    ₹ {item.total}
                                  </span>
                                </div>
                                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                                  <span style={{ minWidth: 40, color: "rgba(255,255,255,0.8)" }}>
                                    x{item.qty}
                                  </span>
                                  {item.itemType === "PRODUCT" ? (
                                    <span className={
                                      Number(item.qty) * Number(item.retailPackageSizeBaseUnits || 1) >
                                      Number(item.availableStockBaseUnits || 0)
                                        ? "quick-billing-retail-stock warning"
                                        : "quick-billing-retail-stock"
                                    }>
                                      {item.retailUnitLabel || "package"}
                                      {Number(item.qty) * Number(item.retailPackageSizeBaseUnits || 1) >
                                      Number(item.availableStockBaseUnits || 0) ? " · stock may go negative" : ""}
                                    </span>
                                  ) : null}
                                  <div style={{ display: "flex", gap: 6 }}>
                                    <button
                                      type="button"
                                      onClick={() => increaseQty(item.cartKey || item.itemId)}
                                      style={{
                                        width: 26,
                                        height: 26,
                                        borderRadius: 4,
                                        border: "1px solid rgba(245, 217, 122, 0.35)",
                                        background: "transparent",
                                        color: "#F5D97A",
                                        cursor: "pointer",
                                      }}
                                    >
                                      +
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => decreaseQty(item.cartKey || item.itemId)}
                                      style={{
                                        width: 26,
                                        height: 26,
                                        borderRadius: 4,
                                        border: "1px solid rgba(245, 217, 122, 0.35)",
                                        background: "transparent",
                                        color: "#F5D97A",
                                        cursor: "pointer",
                                      }}
                                    >
                                      -
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => removeItem(item.cartKey || item.itemId)}
                                      style={{
                                        width: 26,
                                        height: 26,
                                        borderRadius: 4,
                                        border: "1px solid rgba(245, 217, 122, 0.35)",
                                        background: "transparent",
                                        color: "#F5D97A",
                                        cursor: "pointer",
                                      }}
                                    >
                                      🗑
                                    </button>
                                  </div>
                                </div>
                                {item.itemType !== "PRODUCT" ? <QuickBillingInventoryConsumption
                                  item={item}
                                  previewLine={inventoryConsumptionLines.get(String(item.cartKey || item.itemId))}
                                  settingsStatus={inventoryConsumptionPreview?.settingsStatus}
                                  loading={inventoryConsumptionLoading}
                                  requestError={inventoryConsumptionError}
                                  onCommit={(overrides) =>
                                    updateItemInventoryOverrides(item.cartKey || item.itemId, overrides)
                                  }
                                /> : null}
                                {hrEnabled && item.itemType !== "PRODUCT" ? (
                                  <MultiStylistSelector
                                    item={item}
                                    resources={resources.filter(isBillingStylistSelectable)}
                                    resourceLabel={hrSelectorLabel}
                                    onToggle={(resource) => updateItemStylists(item.cartKey || item.itemId, resource)}
                                    onPercentChange={(resourceId, value) =>
                                      updateItemStylistPercentage(item.cartKey || item.itemId, resourceId, value)
                                    }
                                  />
                                ) : null}
                                {hrEnabled && item.itemType === "PRODUCT" ? (
                                  <MultiStylistSelector
                                    item={item}
                                    resources={resources.filter(isBillingStylistSelectable)}
                                    resourceLabel="Sold By (Staff)"
                                    emptyLabel="No active staff available"
                                    multipleSelectionLabel="staff"
                                    onToggle={(resource) => updateItemStylists(item.cartKey || item.itemId, resource)}
                                    onPercentChange={(resourceId, value) =>
                                      updateItemStylistPercentage(item.cartKey || item.itemId, resourceId, value)
                                    }
                                  />
                                ) : null}
                              </div>
                            ))}
                            <div
                              className="cart-total"
                              style={{
                                borderTop: "1px solid rgba(245, 217, 122, 0.25)",
                                paddingTop: 10,
                                marginTop: 8,
                                color: "#F5D97A",
                              }}
                            >
                              <div style={{ display: "flex", justifyContent: "space-between", fontWeight: 600 }}>
                                <span>Subtotal</span>
                                <span>₹ {cartTotal}</span>
                              </div>
                              {appliedDiscount > 0 && (
                                <div
                                  style={{
                                    display: "flex",
                                    justifyContent: "space-between",
                                    fontWeight: 600,
                                    color: "rgba(245, 217, 122, 0.75)",
                                    marginTop: 4,
                                  }}
                                >
                                  <span>Discount</span>
                                  <span style={{ display: "flex", alignItems: "center", gap: 6 }}>
                                    -₹ {appliedDiscount}

                                  </span>
                                </div>
                              )}
                              {(appliedDiscount > 0 || hasQualifyingMembershipPreview()) && (
                                <div
                                  style={{
                                    display: "flex",
                                    justifyContent: "space-between",
                                    fontWeight: 700,
                                    marginTop: 6,
                                  }}
                                >
                                  <span>Final Payable</span>
                                  <span>₹ {getAuthoritativeCartTotal()}</span>
                                </div>
                              )}
                            </div>
                            {!prepaidSelected && loyaltyEnabled && getAuthoritativeEarnPoints() > 0 && (
                              <div style={{ marginTop: 6 }}>
                                You will earn: {getAuthoritativeEarnPoints()} points
                              </div>
                            )}
                            {hasActiveVendorSession ? (
                              <>
                                <div style={{ marginTop: "10px", display: "flex", gap: 10 }}>
                                  <button
                                    onClick={clearCart}
                                    style={{
                                      flex: 1,
                                      background: "#222",
                                      border: "1px solid #555",
                                      padding: "10px",
                                      borderRadius: "8px",
                                      color: "#fff",
                                      cursor: "pointer",
                                    }}
                                  >
                                    Clear Cart
                                  </button>
                                  {selectedPaymentMode !== "PREPAID_SESSIONS" ? <button
                                    onClick={() => {
                                      if (appliedDiscount > 0) {
                                        setDiscountAmount(0);
                                        setDiscountPercent(0);
                                        setAppliedDiscount(0);
                                        setDiscountMode(null);
                                      } else {
                                        setShowDiscountPopup(true);
                                      }
                                    }}
                                    style={{
                                      flex: 1,
                                      background: appliedDiscount > 0 ? "#4a1a1a" : "#222",
                                      border: "1px solid #555",
                                      padding: "10px",
                                      borderRadius: "8px",
                                      color: "#fff",
                                      cursor: "pointer",
                                    }}
                                  >
                                    {appliedDiscount > 0 ? "Clear Discount" : "Discount"}
                                  </button> : null}
                                </div>
                                <div
                                  style={{
                                    borderTop: "1px solid #333",
                                    marginTop: "20px",
                                    paddingTop: "15px",
                                  }}
                                  >
                                  {customerSearchPlacement.cart ? renderBillingCustomerSearch() : null}
                                  {renderBillingCustomerDetails()}
                                  {renderMembershipPreviewCard()}
                                  {gstPreviewAvailable ? renderGstPreviewCard() : null}
                                  {loyaltyEnabled && (
                                    <>
                                      {!customerMobile && (
                                        <div style={{ fontSize: "12px", color: "#facc15", marginTop: 6 }}>
                                          Walk-in billing — no loyalty points will be applied
                                        </div>
                                      )}
                                      {customerMobile &&
                                        (verifyingCustomer || loyaltyWalletStatus === "loading") && (
                                        <div style={{ fontSize: "12px", color: "#999", marginTop: 6 }}>
                                          Loading available points...
                                        </div>
                                      )}
                                      {customerMobile && loyaltyWalletStatus === "error" && (
                                        <div style={{ marginTop: 6 }}>
                                          <div style={{ fontSize: "12px", color: "#fca5a5" }}>
                                            {loyaltyWalletError || "Unable to load available points"}
                                          </div>
                                          <button
                                            type="button"
                                            className="membership-billing-preview-retry"
                                            onClick={() => fetchWallet(customerId, customerMobile)}
                                            disabled={!customerId}
                                          >
                                            Retry points lookup
                                          </button>
                                        </div>
                                      )}
                                      {customerMobile && loyaltyWalletStatus === "ready" && (
                                        <div style={{ fontSize: "13px", color: "#aaa" }}>
                                          Available Points: {availablePoints}
                                        </div>
                                      )}
                                      {selectedPaymentMode !== "PREPAID_SESSIONS" && loyaltyWalletStatus === "ready" && availablePoints > 0 && (
                                        <div style={{ marginTop: 8 }}>
                                          <div style={{ fontSize: "12px", color: "#aaa" }}>
                                            Redeem Points
                                          </div>
                                          <input
                                            type="number"
                                            value={redeemPoints}
                                            min={0}
                                            max={availablePoints}
                                            onChange={(e) => {
                                              const value = Number(e.target.value) || 0;
                                              setRedeemPoints(
                                                Math.min(Math.max(value, 0), availablePoints)
                                              );
                                            }}
                                            style={{
                                              width: "100%",
                                              background: "#111",
                                              border: "1px solid #444",
                                              padding: "10px",
                                              borderRadius: "8px",
                                              color: "#fff",
                                              marginTop: "6px",
                                            }}
                                          />
                                        </div>
                                      )}
                                      {showOtpInput && (
                                        <div style={{ marginTop: 10 }}>
                                          <input
                                            placeholder="Enter OTP"
                                            value={otp}
                                            onChange={(e) => setOtp(e.target.value)}
                                            style={{
                                              width: "100%",
                                              background: "#111",
                                              border: "1px solid #444",
                                              padding: "10px",
                                              borderRadius: "8px",
                                              color: "#fff",
                                            }}
                                          />
                                        </div>
                                      )}
                                      {showOtpInput && (
                                        <button
                                          onClick={handleVerifyOtp}
                                          disabled={verifyingOtp}
                                          style={{
                                            marginTop: "10px",
                                            width: "100%",
                                            background: "#222",
                                            border: "1px solid #555",
                                            padding: "10px",
                                            borderRadius: "8px",
                                            color: "#fff",
                                            cursor: verifyingOtp ? "not-allowed" : "pointer",
                                            opacity: verifyingOtp ? 0.7 : 1,
                                          }}
                                        >
                                          {verifyingOtp ? "Verifying..." : "Verify OTP"}
                                        </button>
                                    )}
                                  </>
                                )}
                                  {renderPaymentModeSelector()}
                                  <button
                                    onClick={() => {
                                      const vendorToken =
                                        typeof window !== "undefined"
                                          ? localStorage.getItem(`vendorToken:${vendorId}`)
                                          : null;

                                      if (!vendorToken) {
                                        setPendingAction("GENERATE_BILL");
                                        setLoginAsAdmin(false);
                                        setShowAdminPasscode(false);
                                        setAdminPasscode("");
                                        setShowVendorOtp(false);
                                        setVendorOtp("");
                                        setVendorOtpAttemptToken("");
                                        resetVendorPasscodeState();
                                        setShowVendorLogin(true);
                                        return;
                                      }

                                      const storedVendorId =
                                        typeof window !== "undefined"
                                          ? localStorage.getItem("vendorSessionVendorId")
                                          : null;

                                      if (storedVendorId !== String(vendorId)) {
                                        setPendingAction("GENERATE_BILL");
                                        setLoginAsAdmin(false);
                                        setShowAdminPasscode(false);
                                        setAdminPasscode("");
                                        setShowVendorOtp(false);
                                        setVendorOtp("");
                                        setVendorOtpAttemptToken("");
                                        resetVendorPasscodeState();
                                        setShowVendorLogin(true);
                                        return;
                                      }

                                      handleGenerateBill();
                                    }}
                                    style={{
                                      marginTop: "14px",
                                      width: "100%",
                                      background: "#e6c37a",
                                      color: "#000",
                                      padding: "12px",
                                      borderRadius: "10px",
                                      fontWeight: "600",
                                      opacity: canGenerateBill ? 1 : 0.6,
                                      cursor: canGenerateBill ? "pointer" : "not-allowed",
                                    }}
                                    disabled={!canGenerateBill}
                                  >
                                    {processingBill
                                      ? "Generating..."
                                      : membershipVerification.pending
                                        ? "Checking membership..."
                                        : "Generate Bill"}
                                  </button>
                                </div>
                              </>
                            ) : (
                              <div style={{ marginTop: "10px", display: "flex", gap: 10 }}>
                                <button
                                  onClick={clearCart}
                                  style={{
                                    flex: 1,
                                    background: "#222",
                                    border: "1px solid #555",
                                    padding: "10px",
                                    borderRadius: "8px",
                                    color: "#fff",
                                    cursor: "pointer",
                                  }}
                                >
                                  Clear Cart
                                </button>
                                <button
                                  onClick={handleClassicEnquiryAction}
                                  style={{
                                    flex: 1,
                                    background: "#e6c37a",
                                    border: "1px solid #e6c37a",
                                    padding: "10px",
                                    borderRadius: "8px",
                                    color: "#000",
                                    fontWeight: "600",
                                    cursor: "pointer",
                                  }}
                                >
                                  Service Enquiry
                                </button>
                              </div>
                            )}
                          </>
                        )}
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {viewMode === "loyalty" && (
        <LoyaltySettings
          vendorId={vendorId}
          rootCategoryId={rootCategoryId}
          onBack={() => setViewMode("new-dashboard")}
        />
      )}

      {false && viewMode === "loyalty" && (
        <div
          style={{
            position: "fixed",
            bottom: 0,
            left: 0,
            right: 0,
            background: "#111",
            color: "#fff",
            padding: 16,
            borderTopLeftRadius: 14,
            borderTopRightRadius: 14,
            maxHeight: "85vh",
            overflowY: "auto",
            zIndex: 9999,
          }}
        >
          <div style={{ fontSize: 18, fontWeight: 700, marginBottom: 12 }}>
            Loyalty Program Settings
          </div>

          {loadingRule ? (
            <div style={{ fontSize: 14, color: "#ccc", marginBottom: 12 }}>
              Loading...
            </div>
          ) : null}

          <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 12 }}>
            <label style={{ fontWeight: 600 }}>Enabled</label>
            <input
              type="checkbox"
              checked={isEnabled}
              onChange={(e) => setIsEnabled(e.target.checked)}
            />
          </div>

          <div style={{ marginBottom: 12 }}>
            <div style={{ fontSize: 14, marginBottom: 6 }}>Earn Percentage</div>
            <input
              type="number"
              value={percentPer100}
              onChange={(e) => setPercentPer100(Number(e.target.value))}
              style={{
                width: "100%",
                background: "#0b0b0b",
                border: "1px solid #333",
                color: "#fff",
                padding: "10px",
                borderRadius: 8,
              }}
            />
            <div style={{ fontSize: 12, color: "#aaa", marginTop: 4 }}>
              % points per ₹100 spent
            </div>
          </div>

          <div style={{ marginBottom: 16 }}>
            <div style={{ fontSize: 14, marginBottom: 6 }}>Expiry Days</div>
            <input
              type="number"
              value={expiryDays}
              onChange={(e) => setExpiryDays(Number(e.target.value))}
              style={{
                width: "100%",
                background: "#0b0b0b",
                border: "1px solid #333",
                color: "#fff",
                padding: "10px",
                borderRadius: 8,
              }}
            />
            <div style={{ fontSize: 12, color: "#aaa", marginTop: 4 }}>
              Points expiry (days)
            </div>
          </div>

          {saveMessage && (
            <div style={{ fontSize: 12, color: "#7fe3a2", marginBottom: 8 }}>
              {saveMessage}
            </div>
          )}

          <div style={{ display: "flex", gap: 10 }}>
            <button
              type="button"
              onClick={saveLoyaltyRule}
              disabled={savingRule}
              style={{
                flex: 1,
                background: "#e6c37a",
                color: "#000",
                padding: "10px",
                borderRadius: 10,
                fontWeight: 600,
                border: "none",
                cursor: savingRule ? "not-allowed" : "pointer",
                opacity: savingRule ? 0.7 : 1,
              }}
            >
              {savingRule ? "Saving..." : "Save Settings"}
            </button>
            <button
              type="button"
              onClick={enterVendorBilling}
              style={{
                flex: 1,
                background: "#222",
                color: "#fff",
                padding: "10px",
                borderRadius: 10,
                fontWeight: 600,
                border: "1px solid #333",
              }}
            >
              Close
            </button>
          </div>
        </div>
      )}

      {viewMode === "new-dashboard" && (
        <div className="new-dashboard-overlay">
          <div className="new-dashboard-shell">
            {renderDashboardHeader("Dashboard", () => setViewMode("preview"))}
            {quickLoginPasscodeNotice && (
              <div className="quick-login-passcode-notice">
                {quickLoginPasscodeNotice}
              </div>
            )}

            {dashboardVariant === "classic" ? (
            <div className="new-dashboard-grid">
              <div
                className="new-dashboard-card new-dashboard-card-action"
                onClick={() => {
                  setViewMode("profile-dashboard");
                }}
              >
                <div className="new-dashboard-card-title">
                  Profile
                </div>
                <div className="new-dashboard-card-desc">
                  Open profile management cards.
                </div>
              </div>
              {[
                {
                  title: "Prices",
                  description:
                    vendorInfo?.pricingSource === "self_managed"
                      ? "Review your uploaded menu hierarchy and active pricing."
                      : "Review service rates and pricing updates.",
                  onClick: () => handleOpenServices("packages"),
                },
                {
                  title: "Revenues",
                  description: "Track sales, billing totals, and earnings.",
                  onClick: () => {
                    setActiveRevenueTab("today");
                    setViewMode("revenue-dashboard");
                  },
                },
                {
                  title: "Expenses",
                  description: "Record everyday spending and review monthly expense totals.",
                  onClick: () => {
                    setViewMode("expense-management-dashboard");
                  },
                },
                ...(hrEnabled
                  ? [{
                      title: hrDashboardTitle,
                      description: hrDashboardDescription,
                      onClick: () => {
                        setViewMode("stylists-dashboard");
                      },
                    }]
                  : []),
                {
                  title: "Loyalty",
                  description: "Configure loyalty rules, earning, and expiry settings.",
                  onClick: () => {
                    setViewMode("loyalty");
                  },
                },
                {
                  title: "GST Reports",
                  description: "Reconcile GST invoices and download accountant-ready reports.",
                  onClick: () => {
                    setViewMode("gst-reports-dashboard");
                  },
                },
                {
                  title: "Memberships",
                  description: "Create discount membership plans for selected services.",
                  onClick: () => {
                    setViewMode("membership-plans-dashboard");
                  },
                },
                {
                  title: "Inventory Management",
                  description: "Manage products, stock receipts, adjustments, usage, and stock history.",
                  onClick: () => {
                    setViewMode("inventory-dashboard");
                  },
                },
                {
                  title: "Enquiries",
                  description: "Review recent and past enquiries, inspect details, and call customers back.",
                  onClick: () => {
                    setViewMode("enquiries-dashboard");
                  },
                },
                {
                  title: "Calendar",
                  description: "View and manage online and manual appointments by date.",
                  onClick: () => {
                    setViewMode("appointment-calendar");
                  },
                },
                {
                  title: "Manage My WhatsApp Business",
                  description: "Manage WhatsApp Business setup, messaging, and customer communication.",
                  onClick: () => {
                    setViewMode("whatsapp-business-dashboard");
                  },
                },
                {
                  title: "WhatsApp Marketing",
                  description: "Create reusable customer marketing message templates.",
                  onClick: () => {
                    setViewMode("whatsapp-marketing-dashboard");
                  },
                },
                {
                  title: "Website Analytics",
                  description: "Check visitors, CTA clicks, enquiries, and traffic sources.",
                  onClick: () => {
                    setViewMode("website-analytics-dashboard");
                  },
                },
                {
                  title: "Customer Analytics",
                  description: "Find top customers, inactive customers, and best-selling items.",
                  onClick: () => {
                    setViewMode("customer-analytics-dashboard");
                  },
                },
                {
                  title: "Subscription",
                  description: "Manage your subscription plan and billing.",
                  onClick: () => {
                    setViewMode("subscription-dashboard");
                  },
                },
                ...(canManageQuickLoginPasscode
                  ? [{
                      title: "Quick Login Passcode",
                      description: "Set or change your 4-digit passcode for faster login.",
                      onClick: openQuickLoginPasscodeSettings,
                    }]
                  : []),
              ].map((card) => (
                <div
                  key={card.title}
                  className={`new-dashboard-card ${card.onClick ? "new-dashboard-card-action" : ""}`}
                  onClick={card.onClick}
                  role={card.onClick ? "button" : undefined}
                  tabIndex={card.onClick ? 0 : undefined}
                  onKeyDown={
                    card.onClick
                      ? (event) => {
                        if (event.key === "Enter" || event.key === " ") {
                          event.preventDefault();
                          card.onClick();
                        }
                      }
                      : undefined
                  }
                >
                  <div className="new-dashboard-card-title">
                    {card.title}
                  </div>
                  <div className="new-dashboard-card-desc">
                    {card.description}
                  </div>
                </div>
              ))}
            </div>
            ) : null}
            <div>
              <AdminDashboardV2
                active
                vendorId={vendorId}
                navigationGroups={dashboardNavigationGroups}
                businessName={vendorInfo?.businessName || vendorInfo?.vendor?.businessName || vendorInfo?.name}
                logoUrl={vendorInfo?.logoUrl}
                operator={authenticatedOperator}
                overviewAllowed={staffDashboardOverviewAllowed}
                permissionsLoaded={!isStaffDashboardSession || staffPermissionsLoaded}
                noScreenAccess={isStaffDashboardSession && !staffHasAnyDashboardAccess}
                onLogout={vendorLogout}
              />
            </div>
          </div>
        </div>
      )}
      {showQuickLoginPasscodeModal && (
        <div
          className="login-overlay quick-login-passcode-overlay"
          onClick={resetQuickLoginPasscodeModal}
        >
          <form
            className="login-modal quick-login-passcode-modal"
            onClick={(event) => event.stopPropagation()}
            onSubmit={(event) => {
              event.preventDefault();
              saveQuickLoginPasscode();
            }}
          >
            <div>
              <div className="login-small">Quick Login Passcode</div>
              <div className="login-title">Quick Login Passcode</div>
              <p className="login-desc">
                Create a 4-digit passcode for faster login without OTP.
              </p>
            </div>

            <label className="quick-login-passcode-field">
              <span>New Passcode</span>
              <input
                className="login-input quick-login-passcode-input"
                type="password"
                inputMode="numeric"
                autoComplete="new-password"
                placeholder="••••"
                maxLength={4}
                value={quickLoginPasscode}
                onChange={handleQuickLoginPasscodeChange(setQuickLoginPasscode)}
              />
            </label>

            <label className="quick-login-passcode-field">
              <span>Confirm Passcode</span>
              <input
                className="login-input quick-login-passcode-input"
                type="password"
                inputMode="numeric"
                autoComplete="new-password"
                placeholder="••••"
                maxLength={4}
                value={quickLoginConfirmPasscode}
                onChange={handleQuickLoginPasscodeChange(setQuickLoginConfirmPasscode)}
              />
            </label>

            {quickLoginPasscodeError && (
              <div className="vendor-passcode-error">
                {quickLoginPasscodeError}
              </div>
            )}

            <div className="quick-login-passcode-actions">
              <button
                type="button"
                className="login-btn-secondary quick-login-passcode-cancel"
                onClick={resetQuickLoginPasscodeModal}
                disabled={savingQuickLoginPasscode}
              >
                Cancel
              </button>
              <button
                type="submit"
                className="vendor-login-btn vendor-login-btn-primary"
                disabled={savingQuickLoginPasscode}
              >
                {savingQuickLoginPasscode ? "Saving..." : "Save Passcode"}
              </button>
            </div>
          </form>
        </div>
      )}
      {showInvalidMobilePopup && (
        <div
          style={{
            position: "fixed",
            inset: 0,
            background: "rgba(0,0,0,0.6)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            zIndex: 9999,
          }}
          onClick={() => setShowInvalidMobilePopup(false)}
        >
          <div
            style={{
              background: "#111",
              color: "#fff",
              padding: "20px",
              borderRadius: "12px",
              width: "90%",
              maxWidth: "360px",
              textAlign: "center",
              border: "1px solid #444",
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ fontSize: "18px", fontWeight: 600, marginBottom: "10px" }}>
              Invalid Mobile Number
            </div>

            <div style={{ fontSize: "14px", color: "#ccc", marginBottom: "20px" }}>
              Please enter a valid 10-digit mobile number.
            </div>

            <button
              onClick={() => setShowInvalidMobilePopup(false)}
              style={{
                width: "100%",
                padding: "10px",
                background: "#e6c37a",
                color: "#000",
                borderRadius: "8px",
                border: "none",
                fontWeight: 600,
                cursor: "pointer",
              }}
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {viewMode === "profile-dashboard" && (
        <div className="new-dashboard-overlay">
          <div className="new-dashboard-shell">
            {renderDashboardHeader("Profile Dashboard", () => setViewMode("new-dashboard"))}

            <ProfileDashboard
              vendorInfo={vendorInfo}
              categorySocials={hrCategory?.socialHandle ?? null}
              onOpenServices={handleOpenServices}
            />
          </div>
        </div>
      )}

      {viewMode === "revenue-dashboard" && (
        <div className="new-dashboard-overlay revenue-dashboard-overlay">
          <div className="new-dashboard-shell">
            {renderDashboardHeader("Revenue Dashboard", () => setViewMode("new-dashboard"))}

            {canCollectOutstanding ? (
              <>
                <OutstandingPayments
                  vendorId={vendorId}
                  open={showOutstandingPayments}
                  customerFilter={outstandingCustomerFilter}
                  onClose={closeOutstandingPayments}
                  onCollectionComplete={() => {
                    setOutstandingRefreshVersion((value) => value + 1);
                    setRevenueRefreshVersion((value) => value + 1);
                  }}
                />
                <div className="revenue-dashboard-outstanding-row">
                  <button
                    type="button"
                    className="menu-overlay-outstanding-btn"
                    onClick={() => openOutstandingPayments()}
                  >
                    Outstanding Payments
                  </button>
                </div>
              </>
            ) : null}

            <div className="new-dashboard-grid revenue-dashboard-grid">
              {[
                {
                  title: "Today's Revenue",
                  mobileTitle: "Today",
                  icon: LuIndianRupee,
                  key: "today",
                },
                {
                  title: "This Month Revenue",
                  mobileTitle: "This Month",
                  icon: LuCalendarDays,
                  key: "month",
                },
                {
                  title: "Last 12 Months Revenue",
                  mobileTitle: "Last 12 Months",
                  icon: LuTrendingUp,
                  key: "year",
                },
                {
                  title: "Customer Search",
                  mobileTitle: "Customers",
                  icon: LuUserRound,
                  key: "customer",
                },
                {
                  title: "Profit & Loss",
                  mobileTitle: "Profit & Loss",
                  icon: LuReceiptText,
                  key: "profit-loss",
                },
              ].map((card) => (
                <div
                  key={card.title}
                  className={`new-dashboard-card new-dashboard-card-action revenue-dashboard-card ${activeRevenueTab === card.key ? "active" : ""
                    }`}
                  onClick={() => {
                    if (card.key === "customer") setSelectedRevenueCustomer(null);
                    setActiveRevenueTab(card.key);
                  }}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" || event.key === " ") {
                      event.preventDefault();
                      if (card.key === "customer") setSelectedRevenueCustomer(null);
                      setActiveRevenueTab(card.key);
                    }
                  }}
                >
                  <card.icon className="revenue-dashboard-card-icon" aria-hidden="true" />
                  <div className="new-dashboard-card-title revenue-dashboard-card-title">
                    <span className="revenue-card-copy-desktop">{card.title}</span>
                    <span className="revenue-card-copy-mobile">{card.mobileTitle}</span>
                  </div>
                </div>
              ))}
            </div>

            {activeRevenueTab && (
              <div className="revenue-data-container">
                {activeRevenueTab === "today" && (
                  <TodayRevenue
                    key={`today-${revenueRefreshVersion}`}
                    vendorId={vendorId}
                    businessName={vendorInfo?.businessName || vendorInfo?.name || "Your Business"}
                    embedded
                    hrEnabled={hrEnabled}
                    hrLabelSingular={hrSingularLabel}
                    hrPerformanceTitle={hrPerformanceTitle}
                  />
                )}

                {activeRevenueTab === "month" && (
                  <MonthRevenue
                    key={`month-${revenueRefreshVersion}`}
                    vendorId={vendorId}
                    businessName={vendorInfo?.businessName || vendorInfo?.name || "Your Business"}
                    hrEnabled={hrEnabled}
                    hrLabelSingular={hrSingularLabel}
                    hrPerformanceTitle={hrPerformanceTitle}
                  />
                )}

                {activeRevenueTab === "year" && (
                  <YearRevenue
                    key={`year-${revenueRefreshVersion}`}
                    vendorId={vendorId}
                    businessName={vendorInfo?.businessName || vendorInfo?.name || "Your Business"}
                    hrEnabled={hrEnabled}
                    hrLabelSingular={hrSingularLabel}
                    hrPerformanceTitle={hrPerformanceTitle}
                  />
                )}

                {activeRevenueTab === "customer" && (
                  <CustomerSearch vendorId={vendorId} initialCustomer={selectedRevenueCustomer} />
                )}

                {activeRevenueTab === "profit-loss" && (
                  <ProfitLossDashboard vendorId={vendorId} />
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {viewMode === "gst-reports-dashboard" && (
        <div className="new-dashboard-overlay">
          <div className="new-dashboard-shell">
            {renderDashboardHeader("GST Reports", () => setViewMode("new-dashboard"))}
            <GstReports vendorId={vendorId} />
          </div>
        </div>
      )}

      {viewMode === "staff-attendance-dashboard" && (
        <div className="new-dashboard-overlay">
          <div className="new-dashboard-shell">
            {renderDashboardHeader("Staff Attendance", () => setViewMode("new-dashboard"))}
            <StaffAttendanceDashboard key={vendorId} vendorId={vendorId} />
          </div>
        </div>
      )}

      {viewMode === "stylists-dashboard" && hrEnabled && (
        <div className="new-dashboard-overlay">
          <div className="new-dashboard-shell">
            {renderDashboardHeader(hrDashboardTitle, () => setViewMode("new-dashboard"))}

            <MyStylists
              vendorId={vendorId}
              resourceLabelPlural="Staff"
              resourceLabelSingular="Staff Member"
            />
          </div>
        </div>
      )}
      {viewMode === "website-analytics-dashboard" && (
        <div className="new-dashboard-overlay">
          <div className="new-dashboard-shell">
            {renderDashboardHeader("Website Analytics", () => setViewMode("new-dashboard"))}

            <WebsiteAnalyticsDashboard vendorId={vendorId} />
          </div>
        </div>
      )}
      {viewMode === "customer-analytics-dashboard" && (
        <div className="new-dashboard-overlay">
          <div className="new-dashboard-shell">
            {renderDashboardHeader("Customer Analytics", () => setViewMode("new-dashboard"))}

            <CustomerAnalyticsDashboard
              vendorId={vendorId}
              onViewCustomerHistory={(customer) => {
                setSelectedRevenueCustomer(customer);
                setActiveRevenueTab("customer");
                setViewMode("revenue-dashboard");
              }}
            />
          </div>
        </div>
      )}
      {viewMode === "membership-plans-dashboard" && (
        <div className="new-dashboard-overlay">
          <div className="new-dashboard-shell">
            {renderDashboardHeader("Membership Plans", () => setViewMode("new-dashboard"))}

            <MembershipPlansDashboard vendorId={vendorId} />
          </div>
        </div>
      )}
      {viewMode === "inventory-dashboard" && (
        <div className="new-dashboard-overlay">
          <div className="new-dashboard-shell">
            {renderDashboardHeader("Inventory Management", () => setViewMode("new-dashboard"))}

            <InventoryDashboard vendorId={vendorId} />
          </div>
        </div>
      )}
      {viewMode === "expense-management-dashboard" && (
        <div className="new-dashboard-overlay">
          <div className="new-dashboard-shell">
            {renderDashboardHeader("Expense Management", () => setViewMode("new-dashboard"))}

            <ExpenseManagementDashboard vendorId={vendorId} />
          </div>
        </div>
      )}
      {viewMode === "subscription-dashboard" && (
        <div className="new-dashboard-overlay">
          <div className="new-dashboard-shell">
            {renderDashboardHeader("Subscription", () => setViewMode("new-dashboard"))}

            <SubscriptionDashboard
              vendorId={vendorId}
            />

          </div>
        </div>
      )}

      {viewMode === "whatsapp-business-dashboard" && (
        <div className="new-dashboard-overlay">
          <div className="new-dashboard-shell">
            {renderDashboardHeader("Manage My WhatsApp Business", () => setViewMode("new-dashboard"))}

            <WhatsappBusinessDashboard vendorId={vendorId} />
          </div>
        </div>
      )}

      {viewMode === "whatsapp-marketing-dashboard" && (
        <div className="new-dashboard-overlay">
          <div className="new-dashboard-shell">
            {renderDashboardHeader("WhatsApp Marketing", () => setViewMode("new-dashboard"))}

            <WhatsappMarketingDashboard vendorId={vendorId} />
          </div>
        </div>
      )}

      {viewMode === "campaigns-dashboard" && (
        <div className="new-dashboard-overlay">
          <div className="new-dashboard-shell">
            {renderDashboardHeader("Campaigns", () => setViewMode("new-dashboard"))}
            <CampaignDashboard vendorId={vendorId} loyaltyEnabled={loyaltyEnabled} />
          </div>
        </div>
      )}

      {viewMode === "enquiries-dashboard" && (
        <div className="new-dashboard-overlay">
          <div className="new-dashboard-shell">
            {renderDashboardHeader("Enquiries", () => setViewMode("new-dashboard"))}

            <EnquiriesDashboard
              vendorId={vendorId}
              categoryId={rootCategoryId}
            />
          </div>
        </div>
      )}

      {openServices && serviceType === "packages" && (
        <PackagesPortal
          onLoaded={() => setServiceLoading(false)}
          onPricingUpdated={() => setPricingRefreshNonce((prev) => prev + 1)}
          onClose={() => {
            setOpenServices(false);
            setServiceType(null);
            setServiceLoading(false);
          }}
        />
      )}

      {openServices && serviceType === "gallery" && (
        <VendorGalleryModal
          vendorId={vendorId}
          rowId={galleryRowId}
          readOnly={galleryReadOnly}
          onClose={() => {
            setOpenServices(false);
            setServiceType(null);
            setServiceLoading(false);
            setGalleryReadOnly(true);
          }}
        />
      )}

      {serviceLoading && (
        <div className="profile-loader-overlay">
          <div className="profile-loader-spinner" />
        </div>
      )}

      {subscriptionPopup && (
        <div className="subscription-expiry-overlay">
          <div className="subscription-expiry-modal">
            <div className="subscription-expiry-badge">
              {subscriptionPopup.type === "expired" ? "Expired" : "Reminder"}
            </div>
            <h3 className="subscription-expiry-title">
              {subscriptionPopup.type === "expired"
                ? "Subscription expired"
                : "Subscription expiring soon"}
            </h3>
            <p className="subscription-expiry-text">
              {subscriptionPopupMessage}
            </p>
            {subscriptionPopup.type === "warning" && (
              <button
                type="button"
                className="subscription-expiry-close"
                onClick={closeSubscriptionPopup}
              >
                Close
              </button>
            )}
          </div>
        </div>
      )}

      {showVendorLogin && (
        <div
          className="login-overlay vendor-login-overlay"
          onClick={() => {
            resetVendorLoginState();
          }}
        >


          <div
            className="login-modal vendor-login-modal"
            onClick={(e) => e.stopPropagation()}
          >

            <h3 className="vendor-login-title">Vendor Login</h3>

            {showVendorPasscode ? (

              <>
                <div className="vendor-passcode-copy">
                  <div className="vendor-passcode-heading">Quick Login</div>
                  <div className="vendor-passcode-subtitle">Enter your 4-digit passcode</div>
                </div>

                <input
                  className="login-input vendor-login-input vendor-passcode-input"
                  type="password"
                  inputMode="numeric"
                  autoComplete="off"
                  placeholder="••••"
                  maxLength={4}
                  value={vendorPasscode}
                  onChange={(e) => {
                    const nextValue = e.target.value.replace(/\D/g, "").slice(0, 4);
                    setVendorPasscode(nextValue);
                    setVendorPasscodeError("");
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      loginWithVendorPasscode();
                    }
                  }}
                />

                {vendorPasscodeError && (
                  <div className="vendor-passcode-error">
                    {vendorPasscodeError}
                  </div>
                )}

                <button
                  className="login-btn-main vendor-login-btn vendor-login-btn-primary"
                  onClick={loginWithVendorPasscode}
                  disabled={verifyingVendorPasscode}
                >
                  {verifyingVendorPasscode ? "Logging in..." : "Login"}
                </button>

                <button
                  type="button"
                  className="vendor-login-link-btn"
                  onClick={requestVendorOtpLogin}
                  disabled={loadingOtp || verifyingVendorPasscode}
                >
                  {loadingOtp ? "Sending OTP..." : "Login with OTP"}
                </button>

                <button
                  className="login-btn-secondary vendor-login-btn vendor-login-btn-secondary"
                  type="button"
                  onClick={() => {
                    resetVendorPasscodeState();
                  }}
                >
                  Back
                </button>
              </>

            ) : !showVendorOtp ? (

              <>

                <div className="login-input-row">
                  <select
                    className="login-code"
                    value={countryCode}
                    onChange={(e) => setCountryCode(e.target.value)}
                  >
                    <option value="91">IN +91</option>
                  </select>

                  <input
                    placeholder="Enter mobile number"
                    value={vendorMobile}
                    onChange={(e) => {
                      setVendorMobile(e.target.value);
                      resetVendorPasscodeState();
                      setShowVendorOtp(false);
                      setVendorOtp("");
                      setVendorOtpAttemptToken("");
                    }}
                    className="login-input vendor-login-input"
                  />
                </div>

                <button
                  className="login-btn-main vendor-login-btn vendor-login-btn-primary"
                  onClick={handleVendorLogin}
                >
                  Continue
                </button>
              </>

            ) : (

              <>
                <input
                  placeholder="Enter OTP"
                  value={vendorOtp}
                  onChange={(e) => setVendorOtp(e.target.value.replace(/\D/g, "").slice(0, 6))}
                  className="login-input vendor-login-input"
                />

                <button
                  className="login-btn-main vendor-login-btn vendor-login-btn-primary"
                  onClick={verifyVendorOtp}
                  disabled={loadingOtp}
                >
                  {loadingOtp ? "Verifying..." : "Verify OTP"}
                </button>

                <button
                  className="login-btn-secondary vendor-login-btn vendor-login-btn-secondary"
                  type="button"
                  onClick={() => {
                    setShowVendorOtp(false);
                    setVendorOtp("");
                    setVendorOtpAttemptToken("");
                    setShowVendorPasscode(true);
                    setVendorPasscode("");
                    setVendorPasscodeError("");
                  }}
                >
                  Back
                </button>
              </>
            )}

          </div>
        </div>
      )}
      {showBillSuccess && (
        <div className="bill-success-overlay">
          <div className="bill-success-modal">
            <div className="bill-success-icon">✓</div>
            <div className="bill-success-title">Bill Generated</div>
            <div className="bill-success-text">
              {billSuccessMessage ||
                (billType === "walkin"
                  ? "Walk-in bill generated successfully."
                  : "Customer bill generated successfully.")}
            </div>
            <div className="bill-success-actions">
              {receiptSnapshot && (
                <button
                  className="bill-success-btn bill-success-print-btn"
                  onClick={handlePrintReceipt}
                >
                  Print Bill
                </button>
              )}
              <button
                className="bill-success-btn"
                onClick={() => {
                  setShowBillSuccess(false);
                  setBillSuccessMessage("");
                }}
              >
                OK
              </button>
            </div>
          </div>
        </div>
      )}

      {viewMode === "appointment-calendar" && (
        <div className="new-dashboard-overlay appointment-calendar-dashboard-overlay">
          <div className="new-dashboard-shell">
            {renderDashboardHeader("Appointments", () => setViewMode("new-dashboard"))}
            <AppointmentCalendar
              vendorId={vendorId}
              menuTree={menuTree}
              resources={resources}
              initialDate={appointmentCalendarInitialDate}
            />
          </div>
        </div>
      )}

      {showSessionExpiredPopup && (
        <div
          style={{
            position: "fixed",
            inset: 0,
            background: "rgba(0, 0, 0, 0.65)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            zIndex: 10000,
            padding: 16,
            backdropFilter: "blur(4px)",
          }}
        >
          <div
            style={{
              background: "#fff8e6", // soft gold background
              color: "#1a1a1a",
              borderRadius: 16,
              padding: "24px",
              maxWidth: 420,
              width: "100%",
              boxShadow: "0 25px 60px rgba(0,0,0,0.3)",
              border: "1px solid rgba(230,195,122,0.6)",
              textAlign: "center",
              animation: "fadeInScale 0.25s ease",
            }}
          >
            {/* Title */}
            <div
              style={{
                fontSize: 20,
                fontWeight: 700,
                marginBottom: 10,
                color: "#b88a2b",
              }}
            >
              Session Expired
            </div>

            {/* Message */}
            <div
              style={{
                fontSize: 14,
                marginBottom: 20,
                lineHeight: 1.6,
                color: "#333",
              }}
            >
              Your session has ended. Please log in again to continue.
            </div>

            {/* Button */}
            <button
              type="button"
              onClick={() => setShowSessionExpiredPopup(false)}
              style={{
                width: "100%",
                background: "linear-gradient(135deg, #e6c37a, #d4a94f)",
                color: "#1a1a1a",
                border: "none",
                padding: "12px",
                borderRadius: 12,
                fontWeight: 600,
                cursor: "pointer",
                transition: "all 0.2s ease",
              }}
              onMouseEnter={(e) => {
                e.target.style.transform = "translateY(-1px)";
                e.target.style.boxShadow = "0 8px 20px rgba(0,0,0,0.25)";
              }}
              onMouseLeave={(e) => {
                e.target.style.transform = "translateY(0)";
                e.target.style.boxShadow = "none";
              }}
            >
              OK, Got it
            </button>
          </div>

          {/* Animation */}

        </div>
      )}

    </>
  );

}
// --------------------------------------------------
// ✅ MAIN Explore Page with Suspense wrapper
// --------------------------------------------------
export default function Explore({ onReady, onOpenServices }) {
  return (

    <Suspense fallback={<div>Loading...</div>}>
      <ExploreContent
        onReady={onReady}
        onOpenServices={onOpenServices}
      />
    </Suspense>
  );
}
