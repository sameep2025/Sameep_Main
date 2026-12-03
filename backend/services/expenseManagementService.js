const mongoose = require("mongoose");
const ExpenseCategory = require("../models/ExpenseCategory");
const ExpenseRecord = require("../models/ExpenseRecord");
const {
  getIstDayKey,
  getIstMonthBounds,
  getIstMonthKey,
  istCalendarStartToUtc,
} = require("./revenueReportingTimezone");

const DEFAULT_EXPENSE_CATEGORIES = Object.freeze([
  { id: "default:rent", name: "Rent" },
  { id: "default:electricity-utilities", name: "Electricity & Utilities" },
  { id: "default:staff-welfare", name: "Staff Welfare" },
  { id: "default:marketing-advertising", name: "Marketing & Advertising" },
  { id: "default:maintenance-repairs", name: "Maintenance & Repairs" },
  { id: "default:internet-phone", name: "Internet & Phone" },
  { id: "default:cleaning-housekeeping", name: "Cleaning & Housekeeping" },
  { id: "default:transportation", name: "Transportation" },
  { id: "default:office-administration", name: "Office & Administration" },
  { id: "default:other-expenses", name: "Other Expenses" },
]);

const DEFAULT_BY_ID = new Map(DEFAULT_EXPENSE_CATEGORIES.map((category) => [category.id, category]));
const DEFAULT_NAME_KEYS = new Set(
  DEFAULT_EXPENSE_CATEGORIES.map((category) => ExpenseCategory.normalizeName(category.name))
);

class ExpenseManagementError extends Error {
  constructor(message, code, statusCode = 400) {
    super(message);
    this.name = "ExpenseManagementError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

function parseExpenseDateKey(value, { now = new Date() } = {}) {
  const input = String(value || "").trim();
  const match = /^(\d{4})-(0[1-9]|1[0-2])-([0-2]\d|3[01])$/.exec(input);
  if (!match) throw new ExpenseManagementError("Expense date must use YYYY-MM-DD", "invalid_expense_date");
  const year = Number(match[1]);
  const month = Number(match[2]) - 1;
  const day = Number(match[3]);
  const check = new Date(Date.UTC(year, month, day));
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month ||
    check.getUTCDate() !== day
  ) {
    throw new ExpenseManagementError("Expense date is invalid", "invalid_expense_date");
  }
  if (input > getIstDayKey(now)) {
    throw new ExpenseManagementError("Expense date cannot be in the future", "future_expense_date");
  }
  return { expenseDateKey: input, expenseDate: istCalendarStartToUtc({ year, month, day }) };
}

function parseExpenseMonth(value, { now = new Date() } = {}) {
  const month = String(value || getIstMonthKey(now)).trim();
  try {
    return { month, ...getIstMonthBounds(month) };
  } catch {
    throw new ExpenseManagementError("Month must use YYYY-MM", "invalid_expense_month");
  }
}

function normalizeCategoryId(value) {
  return String(value || "").trim();
}

function customCategoryPublicId(id) {
  return `custom:${String(id)}`;
}

function parseCustomCategoryId(value) {
  const normalized = normalizeCategoryId(value);
  if (!normalized.startsWith("custom:")) return null;
  const id = normalized.slice(7);
  return mongoose.Types.ObjectId.isValid(id) ? new mongoose.Types.ObjectId(id) : null;
}

function serializeCategory(category) {
  const value = category?.toObject ? category.toObject() : category;
  return {
    id: customCategoryPublicId(value._id),
    customCategoryId: String(value._id),
    name: value.name,
    type: "CUSTOM",
    status: value.status,
    archivedAt: value.archivedAt || null,
    createdAt: value.createdAt,
    updatedAt: value.updatedAt,
  };
}

function listDefaultCategories() {
  return DEFAULT_EXPENSE_CATEGORIES.map((category) => ({
    ...category,
    customCategoryId: null,
    type: "DEFAULT",
    status: "ACTIVE",
    archivedAt: null,
  }));
}

function validateCustomCategoryName(value) {
  const name = String(value || "").normalize("NFKC").trim().replace(/\s+/g, " ");
  const normalizedName = ExpenseCategory.normalizeName(name);
  if (!normalizedName) {
    throw new ExpenseManagementError("Category name is required", "expense_category_name_required");
  }
  if (name.length > 100) {
    throw new ExpenseManagementError(
      "Category name cannot exceed 100 characters",
      "expense_category_name_too_long"
    );
  }
  if (DEFAULT_NAME_KEYS.has(normalizedName)) {
    throw new ExpenseManagementError(
      "This name is already used by a built-in category",
      "expense_category_default_conflict",
      409
    );
  }
  return { name, normalizedName };
}

async function resolveExpenseCategory(vendorId, categoryId, { session, requireActive = true } = {}) {
  const normalized = normalizeCategoryId(categoryId);
  const builtIn = DEFAULT_BY_ID.get(normalized);
  if (builtIn) {
    return { categoryId: builtIn.id, customCategoryId: null, name: builtIn.name, type: "DEFAULT" };
  }
  const customId = parseCustomCategoryId(normalized);
  if (!customId) {
    throw new ExpenseManagementError("Expense category is invalid", "invalid_expense_category");
  }
  const query = ExpenseCategory.findOne({
    _id: customId,
    vendorId,
    ...(requireActive ? { status: "ACTIVE" } : {}),
  });
  if (session) query.session(session);
  const category = await query.lean();
  if (!category) {
    throw new ExpenseManagementError("Expense category is unavailable", "expense_category_unavailable", 404);
  }
  return {
    categoryId: customCategoryPublicId(category._id),
    customCategoryId: category._id,
    name: category.name,
    type: "CUSTOM",
  };
}

function buildExpenseFilter(vendorId, query = {}, options = {}) {
  const range = parseExpenseMonth(query.month, options);
  const categoryId = normalizeCategoryId(query.categoryId);
  if (categoryId && !DEFAULT_BY_ID.has(categoryId) && !parseCustomCategoryId(categoryId)) {
    throw new ExpenseManagementError("Category filter is invalid", "invalid_expense_category");
  }
  return {
    month: range.month,
    categoryId,
    mongo: {
      vendorId,
      status: "ACTIVE",
      expenseDate: { $gte: range.start, $lt: range.endExclusive },
      ...(categoryId ? { categoryId } : {}),
    },
  };
}

function expenseSnapshot(record) {
  const value = record?.toObject ? record.toObject() : record;
  return {
    expenseDateKey: value.expenseDateKey,
    categoryId: value.categoryId,
    customCategoryId: value.customCategoryId ? String(value.customCategoryId) : null,
    categoryNameSnapshot: value.categoryNameSnapshot,
    amountPaise: value.amountPaise,
    notes: value.notes || "",
    status: value.status,
  };
}

function serializeExpense(record) {
  const value = record?.toObject ? record.toObject() : record;
  return {
    id: String(value._id),
    expenseDate: value.expenseDateKey,
    categoryId: value.categoryId,
    categoryName: value.categoryNameSnapshot,
    amountPaise: value.amountPaise,
    notes: value.notes || "",
    status: value.status,
    createdAt: value.createdAt,
    updatedAt: value.updatedAt,
  };
}

function protectCsvText(value) {
  const text = String(value ?? "").replace(/\r?\n/g, " ");
  return /^[=+\-@]/.test(text.trimStart()) ? `'${text}` : text;
}

function csvCell(value) {
  const text = protectCsvText(value).replace(/"/g, '""');
  return `"${text}"`;
}

function expensesToCsv(records) {
  const rows = [
    ["Expense Date", "Category", "Amount (INR)", "Notes"],
    ...records.map((record) => [
      record.expenseDateKey,
      record.categoryNameSnapshot,
      (record.amountPaise / 100).toFixed(2),
      record.notes || "",
    ]),
  ];
  return `\uFEFF${rows.map((row) => row.map(csvCell).join(",")).join("\r\n")}\r\n`;
}

module.exports = {
  DEFAULT_EXPENSE_CATEGORIES,
  ExpenseManagementError,
  buildExpenseFilter,
  customCategoryPublicId,
  expenseSnapshot,
  expensesToCsv,
  listDefaultCategories,
  parseCustomCategoryId,
  parseExpenseDateKey,
  parseExpenseMonth,
  protectCsvText,
  resolveExpenseCategory,
  serializeCategory,
  serializeExpense,
  validateCustomCategoryName,
};
