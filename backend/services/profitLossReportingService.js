const mongoose = require("mongoose");
const BillingSession = require("../models/BillingSession");
const CustomerMembership = require("../models/CustomerMembership");
const ExpenseRecord = require("../models/ExpenseRecord");
const InventoryStockLedger = require("../models/InventoryStockLedger");
const StaffIncentivePlan = require("../models/StaffIncentivePlan");
const StaffSalesEligibilityPlan = require("../models/StaffSalesEligibilityPlan");
const Transaction = require("../models/Transaction");
const VendorResource = require("../models/VendorResource");
const {
  getIstDateParts,
  getIstMonthBounds,
  getIstMonthKey,
  istCalendarStartToUtc,
} = require("./revenueReportingTimezone");
const {
  calculateIncentiveMetrics,
  firstApplicableByResource,
  serializeEligibility,
} = require("./staffIncentiveService");
const {
  StylistRevenueAllocationError,
  expandStylistRevenueLine,
  reconcileStylistBillRevenue,
} = require("./stylistRevenueAllocationService");
const { _private: dashboardReporting } = require("../controllers/vendorDashboardController");

class ProfitLossReportError extends Error {
  constructor(message, code, statusCode = 400) {
    super(message);
    this.name = "ProfitLossReportError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

function safeAddPaise(left, right, field) {
  const total = Number(left || 0) + Number(right || 0);
  if (!Number.isSafeInteger(total)) {
    throw new ProfitLossReportError(`${field} exceeds the supported range`, "profit_loss_amount_out_of_range", 500);
  }
  return total;
}

function resolveProfitLossPeriod(monthValue, now = new Date()) {
  const currentMonth = getIstMonthKey(now);
  const month = String(monthValue || currentMonth).trim();
  let bounds;
  try {
    bounds = getIstMonthBounds(month);
  } catch {
    throw new ProfitLossReportError("Month must use YYYY-MM", "invalid_profit_loss_month");
  }
  if (month > currentMonth) {
    throw new ProfitLossReportError("Future months are not available", "future_profit_loss_month");
  }
  const current = month === currentMonth;
  const today = getIstDateParts(now);
  const queryEndExclusive = current
    ? istCalendarStartToUtc({ ...today, day: today.day + 1 })
    : bounds.endExclusive;
  return {
    month,
    current,
    start: bounds.start,
    endExclusive: queryEndExclusive,
    reportingCutoff: current ? new Date(now) : new Date(bounds.endExclusive.getTime() - 1),
    label: current ? "Estimated Monthly Position" : "Estimated Profit or Loss",
    timezone: "Asia/Kolkata",
  };
}

function billDateFilter(period) {
  return {
    $or: [
      { completedAt: { $gte: period.start, $lt: period.endExclusive } },
      {
        $and: [
          { $or: [{ completedAt: null }, { completedAt: { $exists: false } }] },
          { createdAt: { $gte: period.start, $lt: period.endExclusive } },
        ],
      },
    ],
  };
}

function validPaise(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function operationalRevenueForBill(bill = {}) {
  const taxable = bill.gstInvoiceSnapshot?.totals?.taxableValuePaise;
  if (validPaise(taxable)) {
    return { revenuePaise: taxable, source: "GST_TAXABLE_VALUE", warning: null };
  }
  const prepaidOperational = bill.prepaidSettlementSnapshot?.operationalServiceValuePaise;
  if (validPaise(prepaidOperational)) {
    return {
      revenuePaise: prepaidOperational,
      source: "PREPAID_OPERATIONAL_VALUE",
      warning: bill.gstInvoiceSnapshot ? "INVALID_GST_SNAPSHOT_FALLBACK" : null,
    };
  }
  const totalAmount = Number(bill.totalAmount);
  if (!Number.isFinite(totalAmount) || totalAmount < 0) {
    return { revenuePaise: null, source: "UNAVAILABLE", warning: "INVALID_BILL_REVENUE" };
  }
  return {
    revenuePaise: Math.round(totalAmount * 100),
    source: "NON_GST_BILL_TOTAL",
    warning: bill.gstInvoiceSnapshot ? "INVALID_GST_SNAPSHOT_FALLBACK" : null,
  };
}

function summarizeRevenue(bills = []) {
  const result = {
    earnedRevenuePaise: 0,
    completedBillCount: bills.length,
    gstBillCount: 0,
    prepaidRedemptionBillCount: 0,
    legacyDateFallbackCount: 0,
    unavailableBillCount: 0,
    sourceCounts: {},
    warnings: [],
  };
  for (const bill of bills) {
    if (!bill.completedAt) result.legacyDateFallbackCount += 1;
    if (bill.gstInvoiceSnapshot) result.gstBillCount += 1;
    if (bill.prepaidSettlementSnapshot) result.prepaidRedemptionBillCount += 1;
    const row = operationalRevenueForBill(bill);
    result.sourceCounts[row.source] = (result.sourceCounts[row.source] || 0) + 1;
    if (row.revenuePaise === null) {
      result.unavailableBillCount += 1;
    } else {
      result.earnedRevenuePaise = safeAddPaise(
        result.earnedRevenuePaise,
        row.revenuePaise,
        "Revenue"
      );
    }
    if (row.warning) result.warnings.push({ code: row.warning, billId: String(bill._id || "") });
  }
  return result;
}

function summarizeInventory(ledgers = [], bills = []) {
  let knownInventoryCostPaise = 0;
  let unknownCostMovementCount = 0;
  let partialCostMovementCount = 0;
  let unknownCostQuantityBaseUnits = 0;
  for (const ledger of ledgers) {
    if (validPaise(ledger.knownMovementCostPaise)) {
      knownInventoryCostPaise = safeAddPaise(
        knownInventoryCostPaise,
        ledger.knownMovementCostPaise,
        "Inventory cost"
      );
    }
    const unknownQuantity = Number(ledger.unknownCostQuantityBaseUnits || 0);
    if (unknownQuantity > 0 || ledger.knownMovementCostPaise === null) {
      unknownCostMovementCount += 1;
      unknownCostQuantityBaseUnits += Math.max(unknownQuantity, 0);
      if (validPaise(ledger.knownMovementCostPaise) && unknownQuantity > 0) {
        partialCostMovementCount += 1;
      }
    }
  }
  let pendingDeductionCount = 0;
  let failedDeductionCount = 0;
  let untrackedConsumptionBillCount = 0;
  for (const bill of bills) {
    const snapshot = bill.inventoryConsumptionSnapshot;
    if (!snapshot) continue;
    if (snapshot.deductionStatus === "PENDING") pendingDeductionCount += 1;
    if (snapshot.deductionStatus === "FAILED") failedDeductionCount += 1;
    const expectedQuantity = (snapshot.aggregatedProducts || []).reduce(
      (sum, product) => sum + Number(product.deductionQuantityBaseUnits || 0),
      0
    );
    if (
      snapshot.deductionStatus === "SKIPPED" &&
      expectedQuantity > 0 &&
      snapshot.settingsStatus !== "ACTIVE"
    ) {
      untrackedConsumptionBillCount += 1;
    }
  }
  const complete =
    unknownCostMovementCount === 0 &&
    pendingDeductionCount === 0 &&
    failedDeductionCount === 0 &&
    untrackedConsumptionBillCount === 0;
  return {
    knownInventoryCostPaise,
    movementCount: ledgers.length,
    unknownCostMovementCount,
    partialCostMovementCount,
    unknownCostQuantityBaseUnits,
    pendingDeductionCount,
    failedDeductionCount,
    untrackedConsumptionBillCount,
    complete,
  };
}

function buildTransactionMap(transactions = []) {
  return new Map(transactions.map((row) => [String(row.billingSessionId || ""), row]));
}

function buildMembershipMap(memberships = []) {
  return new Map(memberships.map((row) => [String(row._id || ""), row]));
}

function mergeBillReportingSnapshots(bills, transactions) {
  const transactionMap = buildTransactionMap(transactions);
  return bills.map((bill) => {
    const transaction = transactionMap.get(String(bill._id || ""));
    return {
      ...bill,
      grossAmount: bill.grossAmount ?? transaction?.grossAmount,
      discountAmount: bill.discountAmount ?? transaction?.discountAmount,
      membershipDiscountAmount:
        bill.membershipDiscountAmount ?? transaction?.membershipDiscountAmount,
      additionalManualDiscountAmount:
        bill.additionalManualDiscountAmount ?? transaction?.additionalManualDiscountAmount,
      membershipBillingSnapshot:
        bill.membershipBillingSnapshot || transaction?.membershipBillingSnapshot || null,
    };
  });
}

function aggregateStaffSales({ bills, transactions, memberships }) {
  const reportingBills = mergeBillReportingSnapshots(bills, transactions);
  const membershipMap = buildMembershipMap(memberships);
  const serviceSales = new Map();
  const retailSales = new Map();
  const issues = [];
  for (const bill of reportingBills) {
    try {
      const breakdown = dashboardReporting.buildReportItemBreakdown(bill, membershipMap);
      const allocation = reconcileStylistBillRevenue({
        bill,
        lineBreakdown: breakdown.lines,
        membershipAllocationUnavailable: breakdown.membershipAllocationUnavailable,
      });
      const serviceLines = allocation.lines
        .filter((line) => line.item?.itemType !== "PRODUCT")
        .flatMap(expandStylistRevenueLine);
      const retailLines = allocation.lines
        .filter((line) => line.item?.itemType === "PRODUCT")
        .flatMap(dashboardReporting.expandRetailRevenueLine);
      for (const line of serviceLines) {
        const id = String(line.item?.resourceId || "").trim();
        if (!id) continue;
        serviceSales.set(id, Number(serviceSales.get(id) || 0) + Number(line.netRevenue || 0));
      }
      for (const line of retailLines) {
        const id = String(line.item?.resourceId || "").trim();
        if (!id) continue;
        retailSales.set(id, Number(retailSales.get(id) || 0) + Number(line.netRevenue || 0));
      }
    } catch (error) {
      if (!(error instanceof StylistRevenueAllocationError)) throw error;
      issues.push({ billId: String(bill._id || ""), code: error.code || "stylist_reconciliation_failed" });
    }
  }
  return { serviceSales, retailSales, issues, complete: issues.length === 0 };
}

function summarizeStaff({
  resources,
  plans,
  eligibilityPlans,
  staffSales,
  month,
  now,
  historical,
}) {
  const activeResources = resources.filter((resource) => resource.status === "Active");
  const applicablePlans = firstApplicableByResource(
    plans
      .filter((plan) => plan.effectiveMonth <= month)
      .sort((left, right) =>
        right.effectiveMonth.localeCompare(left.effectiveMonth) ||
        new Date(right.updatedAt || 0) - new Date(left.updatedAt || 0)
      )
  );
  const eligibility = serializeEligibility(
    eligibilityPlans
      .filter((plan) => plan.effectiveMonth <= month)
      .sort((left, right) => right.effectiveMonth.localeCompare(left.effectiveMonth))[0] || null,
    month
  );
  let fullMonthlySalaryPaise = 0;
  let estimatedIncentivePaise = 0;
  const missingSalaryStaff = [];
  let unavailableIncentiveCount = 0;
  const resourceById = new Map(resources.map((resource) => [String(resource._id), resource]));

  for (const resource of activeResources) {
    const plan = applicablePlans.get(String(resource._id));
    if (!plan) {
      missingSalaryStaff.push({ id: String(resource._id), name: resource.name || "Staff member" });
      continue;
    }
    fullMonthlySalaryPaise = safeAddPaise(
      fullMonthlySalaryPaise,
      Number(plan.monthlySalaryPaise || 0),
      "Salary cost"
    );
  }

  const incentiveResourceIds = new Set([
    ...staffSales.serviceSales.keys(),
    ...staffSales.retailSales.keys(),
    ...activeResources.map((resource) => String(resource._id)),
  ]);
  for (const resourceId of incentiveResourceIds) {
    const plan = applicablePlans.get(resourceId) || null;
    const metrics = calculateIncentiveMetrics({
      serviceSales: staffSales.serviceSales.get(resourceId) || 0,
      retailSales: staffSales.retailSales.get(resourceId) || 0,
      plan,
      eligibility,
      monthKey: month,
      reconciliationComplete: staffSales.complete,
      now,
    });
    if (metrics.estimatedIncentive === null) {
      if (
        (plan && Number(plan.monthlySalesTargetPaise || 0) > 0) ||
        (!plan && resourceById.get(resourceId)?.status === "Active")
      ) {
        unavailableIncentiveCount += 1;
      }
      continue;
    }
    estimatedIncentivePaise = safeAddPaise(
      estimatedIncentivePaise,
      Math.round(metrics.estimatedIncentive * 100),
      "Estimated incentive"
    );
  }

  return {
    activeStaffCount: activeResources.length,
    configuredSalaryStaffCount: activeResources.length - missingSalaryStaff.length,
    fullMonthlySalaryPaise,
    missingSalaryStaff,
    estimatedIncentivePaise,
    unavailableIncentiveCount,
    incentiveReconciliationIssueCount: staffSales.issues.length,
    historicalStatusLimitation: historical,
    complete:
      missingSalaryStaff.length === 0 &&
      unavailableIncentiveCount === 0 &&
      staffSales.complete &&
      !historical,
  };
}

function summarizeExpenses(expenses = []) {
  const grouped = new Map();
  let totalAmountPaise = 0;
  let potentialOverlap = false;
  const overlapPattern = /(salary|payroll|incentive|stock purchase|inventory purchase|cost of goods)/i;
  for (const expense of expenses) {
    totalAmountPaise = safeAddPaise(totalAmountPaise, expense.amountPaise, "Operating expenses");
    const key = String(expense.categoryId || expense.categoryNameSnapshot || "unknown");
    const row = grouped.get(key) || {
      categoryId: key,
      categoryName: expense.categoryNameSnapshot || "Other Expenses",
      totalAmountPaise: 0,
      expenseCount: 0,
    };
    row.totalAmountPaise = safeAddPaise(row.totalAmountPaise, expense.amountPaise, "Expense category");
    row.expenseCount += 1;
    grouped.set(key, row);
    if (overlapPattern.test(expense.categoryNameSnapshot || "")) potentialOverlap = true;
  }
  return {
    totalAmountPaise,
    expenseCount: expenses.length,
    categories: [...grouped.values()].sort((left, right) => right.totalAmountPaise - left.totalAmountPaise),
    potentialOverlap,
  };
}

function buildProfitLossResult({ period, revenue, inventory, staff, expenses }) {
  const estimatedProfitLossPaise =
    revenue.earnedRevenuePaise -
    inventory.knownInventoryCostPaise -
    staff.fullMonthlySalaryPaise -
    staff.estimatedIncentivePaise -
    expenses.totalAmountPaise;
  if (!Number.isSafeInteger(estimatedProfitLossPaise)) {
    throw new ProfitLossReportError("Profit or loss exceeds the supported range", "profit_loss_amount_out_of_range", 500);
  }
  const warnings = [];
  if (revenue.unavailableBillCount) warnings.push({ code: "REVENUE_INCOMPLETE", count: revenue.unavailableBillCount });
  const invalidRevenueSnapshotCount = revenue.warnings.filter(
    (warning) => warning.code === "INVALID_GST_SNAPSHOT_FALLBACK"
  ).length;
  if (invalidRevenueSnapshotCount) {
    warnings.push({ code: "REVENUE_SNAPSHOT_FALLBACK", count: invalidRevenueSnapshotCount });
  }
  if (revenue.legacyDateFallbackCount) warnings.push({ code: "LEGACY_BILL_DATE_FALLBACK", count: revenue.legacyDateFallbackCount });
  if (!inventory.complete) warnings.push({ code: "INVENTORY_COST_INCOMPLETE" });
  if (staff.missingSalaryStaff.length) warnings.push({ code: "ACTIVE_STAFF_SALARY_MISSING", count: staff.missingSalaryStaff.length });
  if (staff.unavailableIncentiveCount || staff.incentiveReconciliationIssueCount) {
    warnings.push({ code: "INCENTIVE_ESTIMATE_INCOMPLETE" });
  }
  if (staff.historicalStatusLimitation) warnings.push({ code: "HISTORICAL_STAFF_STATUS_UNAVAILABLE" });
  if (expenses.potentialOverlap) warnings.push({ code: "MANUAL_EXPENSE_OVERLAP_POSSIBLE" });
  const complete =
    revenue.unavailableBillCount === 0 &&
    invalidRevenueSnapshotCount === 0 &&
    inventory.complete &&
    staff.complete;
  return {
    period,
    revenue,
    inventory,
    staff,
    expenses,
    result: {
      estimatedProfitLossPaise,
      estimatedMarginPercent: revenue.earnedRevenuePaise > 0
        ? Math.round((estimatedProfitLossPaise * 10000) / revenue.earnedRevenuePaise) / 100
        : null,
      status: complete ? "COMPLETE_ESTIMATE" : "INCOMPLETE_ESTIMATE",
      label: period.label,
    },
    warnings,
  };
}

async function defaultLoadBills(vendorId, period) {
  return BillingSession.find({ vendorId, status: "COMPLETED", ...billDateFilter(period) }).lean();
}

async function defaultLoadLedgers(vendorId, period) {
  return InventoryStockLedger.find({
    vendorId,
    movementType: { $in: ["SERVICE_CONSUMPTION", "RETAIL_SALE"] },
    actualActivityAt: { $gte: period.start, $lt: period.endExclusive },
  }).lean();
}

async function defaultLoadTransactions(vendorId, billIds) {
  return Transaction.find({ vendorId, billingSessionId: { $in: billIds }, status: "COMPLETED" }).lean();
}

async function defaultLoadMemberships(ids, vendorId) {
  return ids.length ? CustomerMembership.find({ _id: { $in: ids }, vendorId }).lean() : [];
}

async function defaultLoadResources(vendorId) {
  return VendorResource.find({ vendorId }).select("name status").lean();
}

async function defaultLoadPlans(vendorId, month) {
  return StaffIncentivePlan.find({ vendorId, effectiveMonth: { $lte: month } })
    .sort({ effectiveMonth: -1, updatedAt: -1 })
    .lean();
}

async function defaultLoadEligibilityPlans(vendorId, month) {
  return StaffSalesEligibilityPlan.find({ vendorId, effectiveMonth: { $lte: month } })
    .sort({ effectiveMonth: -1, updatedAt: -1 })
    .lean();
}

async function defaultLoadExpenses(vendorId, period) {
  return ExpenseRecord.find({
    vendorId,
    status: "ACTIVE",
    expenseDate: { $gte: period.start, $lt: period.endExclusive },
  }).lean();
}

async function loadProfitLossReport({ vendorId, month, now = new Date(), dependencies = {} }) {
  if (!mongoose.Types.ObjectId.isValid(String(vendorId || ""))) {
    throw new ProfitLossReportError("Vendor is invalid", "invalid_vendor");
  }
  const vendorObjectId = new mongoose.Types.ObjectId(String(vendorId));
  const period = resolveProfitLossPeriod(month, now);
  const loadBills = dependencies.loadBills || defaultLoadBills;
  const loadLedgers = dependencies.loadLedgers || defaultLoadLedgers;
  const loadResources = dependencies.loadResources || defaultLoadResources;
  const loadPlans = dependencies.loadPlans || defaultLoadPlans;
  const loadEligibilityPlans = dependencies.loadEligibilityPlans || defaultLoadEligibilityPlans;
  const loadExpenses = dependencies.loadExpenses || defaultLoadExpenses;
  const bills = await loadBills(vendorObjectId, period);
  const billIds = bills.map((bill) => bill._id);
  const loadTransactions = dependencies.loadTransactions || defaultLoadTransactions;
  const transactions = await loadTransactions(vendorObjectId, billIds);
  const reportingBills = mergeBillReportingSnapshots(bills, transactions);
  const membershipIds = [...new Set(reportingBills
    .map((bill) => bill.membershipBillingSnapshot?.customerMembershipId)
    .filter(Boolean)
    .map(String))];
  const loadMemberships = dependencies.loadMemberships || defaultLoadMemberships;
  const [ledgers, resources, plans, eligibilityPlans, expenses, memberships] = await Promise.all([
    loadLedgers(vendorObjectId, period),
    loadResources(vendorObjectId, period),
    loadPlans(vendorObjectId, period.month),
    loadEligibilityPlans(vendorObjectId, period.month),
    loadExpenses(vendorObjectId, period),
    loadMemberships(membershipIds, vendorObjectId),
  ]);
  const staffSales = aggregateStaffSales({ bills, transactions, memberships });
  const revenue = summarizeRevenue(bills);
  const inventory = summarizeInventory(ledgers, bills);
  const staff = summarizeStaff({
    resources,
    plans,
    eligibilityPlans,
    staffSales,
    month: period.month,
    now,
    historical: !period.current,
  });
  const expenseSummary = summarizeExpenses(expenses);
  return buildProfitLossResult({ period, revenue, inventory, staff, expenses: expenseSummary });
}

module.exports = {
  ProfitLossReportError,
  aggregateStaffSales,
  billDateFilter,
  buildProfitLossResult,
  loadProfitLossReport,
  operationalRevenueForBill,
  resolveProfitLossPeriod,
  summarizeExpenses,
  summarizeInventory,
  summarizeRevenue,
  summarizeStaff,
};

