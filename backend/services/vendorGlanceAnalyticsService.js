const mongoose = require("mongoose");
const BillingSession = require("../models/BillingSession");
const CustomerMembership = require("../models/CustomerMembership");
const { buildReportItemBreakdown } = require("./billingReportItemBreakdownService");
const {
  StylistRevenueAllocationError,
  reconcileStylistBillRevenue,
} = require("./stylistRevenueAllocationService");
const { getIstDayBounds, getIstMonthStart } = require("./revenueReportingTimezone");

const RETAIL_CATEGORY_KEY = "retail-products";
const UNCATEGORIZED_KEY = "uncategorized";

function toPaise(value) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.round(number * 100) : 0;
}

function fromPaise(value) {
  return Math.round(Number(value || 0)) / 100;
}

function emptyCustomerAnalytics() {
  return { totalCustomers: 0, newCustomers: 0, existingCustomers: 0, newCustomerPercentage: 0 };
}

function normalizeHierarchyId(value) {
  if (value instanceof mongoose.Types.ObjectId) return value.toString();
  const candidate = String(value ?? "").trim();
  return /^[a-f\d]{24}$/i.test(candidate) ? candidate.toLowerCase() : "";
}

function buildCustomerPeriod(periodCustomers, firstVisitMap, periodStart) {
  if (!periodCustomers.length) return emptyCustomerAnalytics();
  let newCustomers = 0;
  for (const customer of periodCustomers) {
    const firstVisit = firstVisitMap.get(String(customer._id));
    if (firstVisit && firstVisit >= periodStart) newCustomers += 1;
  }
  const totalCustomers = periodCustomers.length;
  return {
    totalCustomers,
    newCustomers,
    existingCustomers: totalCustomers - newCustomers,
    newCustomerPercentage: Math.round((newCustomers / totalCustomers) * 10000) / 100,
  };
}

async function getCustomerAnalytics({ vendorId, todayStart, monthStart, endExclusive, billingModel }) {
  const periodCustomers = await billingModel.aggregate([
    { $match: { vendorId, status: "COMPLETED", customerId: { $ne: null }, createdAt: { $gte: monthStart, $lt: endExclusive } } },
    { $group: { _id: "$customerId", servedToday: { $max: { $cond: [{ $gte: ["$createdAt", todayStart] }, 1, 0] } } } },
  ]);
  if (!periodCustomers.length) {
    return { today: emptyCustomerAnalytics(), month: emptyCustomerAnalytics() };
  }
  const customerIds = periodCustomers.map((row) => row._id);
  const firstVisits = await billingModel.aggregate([
    { $match: { vendorId, status: "COMPLETED", customerId: { $in: customerIds }, createdAt: { $lt: endExclusive } } },
    { $group: { _id: "$customerId", firstVisit: { $min: "$createdAt" } } },
  ]);
  const firstVisitMap = new Map(firstVisits.map((row) => [String(row._id), row.firstVisit]));
  const todayCustomers = periodCustomers.filter((row) => Number(row.servedToday) === 1);
  return {
    today: buildCustomerPeriod(todayCustomers, firstVisitMap, todayStart),
    month: buildCustomerPeriod(periodCustomers, firstVisitMap, monthStart),
  };
}

function resolveCategory(item = {}) {
  if (item.itemType === "PRODUCT") {
    return { key: RETAIL_CATEGORY_KEY, categoryId: null, label: "Retail Products" };
  }
  const pathIds = Array.isArray(item.categoryPathIds) ? item.categoryPathIds : [];
  const rootCategoryId = normalizeHierarchyId(item.rootCategoryId);
  const firstPathId = normalizeHierarchyId(pathIds[0]);
  const categoryId = rootCategoryId && firstPathId === rootCategoryId
    ? normalizeHierarchyId(pathIds[1])
    : firstPathId;
  const label = Array.isArray(item.nodePath) ? String(item.nodePath[0] || "").trim() : "";
  if (!categoryId || categoryId === rootCategoryId || !label) {
    return { key: UNCATEGORIZED_KEY, categoryId: null, label: "Uncategorized" };
  }
  return { key: `category:${categoryId}`, categoryId, label };
}

function createCategoryAccumulator() {
  return { totalPaise: 0, categories: new Map(), unreconciledBillIds: new Set() };
}

function addCategoryAmount(accumulator, category, amountPaise, occurredAt) {
  accumulator.totalPaise += amountPaise;
  const existing = accumulator.categories.get(category.key) || {
    categoryId: category.categoryId,
    name: category.label,
    salesPaise: 0,
    labelAt: new Date(0),
  };
  existing.salesPaise += amountPaise;
  if (occurredAt >= existing.labelAt) {
    existing.name = category.label;
    existing.labelAt = occurredAt;
  }
  accumulator.categories.set(category.key, existing);
}

function serializeCategories(accumulator) {
  const categories = [...accumulator.categories.entries()].map(([key, row]) => ({
    key,
    categoryId: row.categoryId,
    name: row.name,
    salesAmount: fromPaise(row.salesPaise),
    contributionPercentage: accumulator.totalPaise > 0
      ? Math.round((row.salesPaise / accumulator.totalPaise) * 10000) / 100
      : 0,
  }));
  categories.sort((left, right) =>
    right.salesAmount - left.salesAmount || left.name.localeCompare(right.name) || left.key.localeCompare(right.key)
  );
  return {
    totalSalesValue: fromPaise(accumulator.totalPaise),
    categories,
    reconciliation: {
      complete: accumulator.unreconciledBillIds.size === 0,
      unreconciledBillCount: accumulator.unreconciledBillIds.size,
    },
  };
}

async function getCategoryAnalytics({ vendorId, todayStart, monthStart, endExclusive, billingModel, membershipModel }) {
  const bills = await billingModel.find({ vendorId, status: "COMPLETED", createdAt: { $gte: monthStart, $lt: endExclusive } })
    .select("_id createdAt cartItems grossAmount discountAmount membershipDiscountAmount additionalManualDiscountAmount manualDiscountMode manualDiscountPercent membershipBillingSnapshot gstInvoiceSnapshot totalAmount")
    .sort({ createdAt: 1, _id: 1 })
    .lean();
  const membershipIds = [...new Set(bills.map((bill) => bill.membershipBillingSnapshot?.customerMembershipId).filter(Boolean).map(String))];
  const memberships = membershipIds.length
    ? await membershipModel.find({ _id: { $in: membershipIds } }).lean()
    : [];
  const membershipMap = new Map(memberships.map((membership) => [String(membership._id), membership]));
  const today = createCategoryAccumulator();
  const month = createCategoryAccumulator();

  for (const bill of bills) {
    const breakdown = buildReportItemBreakdown(bill, membershipMap);
    const occurredAt = new Date(bill.createdAt);
    const targets = occurredAt >= todayStart ? [month, today] : [month];
    let allocation;
    try {
      allocation = reconcileStylistBillRevenue({
        bill,
        lineBreakdown: breakdown.lines,
        membershipAllocationUnavailable: breakdown.membershipAllocationUnavailable,
      });
    } catch (error) {
      if (!(error instanceof StylistRevenueAllocationError)) throw error;
      const fallbackPaise = toPaise(bill.totalAmount);
      for (const target of targets) {
        addCategoryAmount(target, resolveCategory(), fallbackPaise, occurredAt);
        target.unreconciledBillIds.add(String(bill._id));
      }
      continue;
    }
    if (!allocation.lines.length) {
      const fallbackPaise = toPaise(bill.totalAmount);
      for (const target of targets) addCategoryAmount(target, resolveCategory(), fallbackPaise, occurredAt);
      continue;
    }
    for (const line of allocation.lines) {
      const category = resolveCategory(line.item);
      const amountPaise = toPaise(line.netRevenue);
      for (const target of targets) addCategoryAmount(target, category, amountPaise, occurredAt);
    }
  }
  return { today: serializeCategories(today), month: serializeCategories(month) };
}

async function getVendorGlanceAnalytics({ vendorId, now = new Date(), dependencies = {} }) {
  if (!mongoose.Types.ObjectId.isValid(vendorId)) {
    const error = new TypeError("Valid vendorId required");
    error.statusCode = 400;
    throw error;
  }
  const billingModel = dependencies.BillingSession || BillingSession;
  const membershipModel = dependencies.CustomerMembership || CustomerMembership;
  const vendorObjectId = new mongoose.Types.ObjectId(vendorId);
  const todayBounds = getIstDayBounds(now);
  const params = {
    vendorId: vendorObjectId,
    todayStart: todayBounds.start,
    monthStart: getIstMonthStart(now),
    endExclusive: todayBounds.endExclusive,
    billingModel,
  };
  const [customers, categorySales] = await Promise.all([
    getCustomerAnalytics(params),
    getCategoryAnalytics({ ...params, membershipModel }),
  ]);
  return {
    timezone: "Asia/Kolkata",
    generatedAt: now.toISOString(),
    periods: {
      today: {
        from: params.todayStart.toISOString(),
        endExclusive: params.endExclusive.toISOString(),
        customers: customers.today,
        categorySales: categorySales.today,
      },
      month: {
        from: params.monthStart.toISOString(),
        endExclusive: params.endExclusive.toISOString(),
        customers: customers.month,
        categorySales: categorySales.month,
      },
    },
  };
}

module.exports = {
  getVendorGlanceAnalytics,
  _private: { buildCustomerPeriod, resolveCategory, serializeCategories },
};
