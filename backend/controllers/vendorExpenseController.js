const mongoose = require("mongoose");
const ExpenseAuditEvent = require("../models/ExpenseAuditEvent");
const ExpenseCategory = require("../models/ExpenseCategory");
const ExpenseRecord = require("../models/ExpenseRecord");
const {
  ExpenseManagementError,
  buildExpenseFilter,
  expenseSnapshot,
  expensesToCsv,
  listDefaultCategories,
  parseExpenseDateKey,
  resolveExpenseCategory,
  serializeCategory,
  serializeExpense,
  validateCustomCategoryName,
} = require("../services/expenseManagementService");

const MAX_PAGE_SIZE = 100;
const MAX_CSV_ROWS = 50_000;

function text(value, maxLength, field, { optional = false } = {}) {
  const raw = String(value ?? "").normalize("NFKC").trim();
  if (!optional && !raw) throw new ExpenseManagementError(`${field} is required`, `expense_${field}_required`);
  if (raw.length > maxLength) {
    throw new ExpenseManagementError(`${field} cannot exceed ${maxLength} characters`, `expense_${field}_too_long`);
  }
  return raw;
}

function positiveInteger(value, field, max) {
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0 || parsed > max) {
    throw new ExpenseManagementError(`${field} must be a positive whole number`, `invalid_${field}`);
  }
  return parsed;
}

function authorizedVendorId(req) {
  const value = String(req.vendorWriteAuth?.vendorId || "").trim();
  if (!mongoose.Types.ObjectId.isValid(value)) {
    throw new ExpenseManagementError("Vendor is invalid", "invalid_vendor");
  }
  return new mongoose.Types.ObjectId(value);
}

function actorFromRequest(req) {
  if (req.vendorWriteAuth?.authType === "admin") {
    return { type: "ADMIN", id: text(req.vendorWriteAuth.admin?.id, 80, "actor", { optional: true }) };
  }
  return { type: "VENDOR", id: text(req.vendorWriteAuth?.customerId, 80, "actor", { optional: true }) };
}

function customCategoryObjectId(value) {
  const direct = String(value || "").replace(/^custom:/, "");
  if (!mongoose.Types.ObjectId.isValid(direct)) {
    throw new ExpenseManagementError("Custom category is invalid", "invalid_expense_category");
  }
  return new mongoose.Types.ObjectId(direct);
}

function expenseObjectId(value) {
  const normalized = String(value || "").trim();
  if (!mongoose.Types.ObjectId.isValid(normalized)) {
    throw new ExpenseManagementError("Expense is invalid", "invalid_expense_id");
  }
  return new mongoose.Types.ObjectId(normalized);
}

function pagination(query) {
  return {
    page: positiveInteger(query.page === undefined ? 1 : query.page, "page", 1_000_000),
    limit: positiveInteger(query.limit === undefined ? 25 : query.limit, "limit", MAX_PAGE_SIZE),
  };
}

function handleError(res, error, context) {
  let status = Number(error?.statusCode) || 500;
  let code = error?.code || "expense_request_failed";
  let message = error?.message || "Expense request failed";
  if (Number(error?.code) === 11000) {
    status = 409;
    code = "expense_category_name_conflict";
    message = "An active category with this name already exists";
  } else if (error?.name === "ValidationError" || error?.name === "CastError") {
    status = 400;
    code = "expense_validation_failed";
    message = error?.name === "ValidationError"
      ? Object.values(error.errors || {})[0]?.message || "Expense data is invalid"
      : "Expense data is invalid";
  } else if (!(error instanceof ExpenseManagementError)) {
    message = "Expense request failed";
  }
  if (status >= 500) console.error(`[Expenses] ${context}`, { name: error?.name, code: error?.code });
  return res.status(status).json({ success: false, message, code });
}

async function withTransaction(work) {
  const session = await mongoose.startSession();
  try {
    let result;
    await session.withTransaction(async () => {
      result = await work(session);
    });
    return result;
  } finally {
    await session.endSession();
  }
}

async function listCategories(req, res) {
  try {
    const vendorId = authorizedVendorId(req);
    const includeArchived = String(req.query.includeArchived || "").toLowerCase() === "true";
    const custom = await ExpenseCategory.find({
      vendorId,
      ...(includeArchived ? {} : { status: "ACTIVE" }),
    }).sort({ status: 1, name: 1 }).lean();
    return res.json({
      success: true,
      data: {
        categories: [...listDefaultCategories(), ...custom.map(serializeCategory)],
      },
    });
  } catch (error) {
    return handleError(res, error, "list categories");
  }
}

async function createCategory(req, res) {
  try {
    const vendorId = authorizedVendorId(req);
    const actor = actorFromRequest(req);
    const categoryName = validateCustomCategoryName(req.body?.name);
    const category = await ExpenseCategory.create({
      vendorId,
      ...categoryName,
      audit: {
        createdByType: actor.type,
        createdById: actor.id,
        updatedByType: actor.type,
        updatedById: actor.id,
      },
    });
    return res.status(201).json({ success: true, data: { category: serializeCategory(category) } });
  } catch (error) {
    return handleError(res, error, "create category");
  }
}

async function renameCategory(req, res) {
  try {
    const vendorId = authorizedVendorId(req);
    const actor = actorFromRequest(req);
    const categoryId = customCategoryObjectId(req.params.categoryId);
    const categoryName = validateCustomCategoryName(req.body?.name);
    const category = await ExpenseCategory.findOneAndUpdate(
      { _id: categoryId, vendorId },
      {
        $set: {
          ...categoryName,
          "audit.updatedByType": actor.type,
          "audit.updatedById": actor.id,
        },
      },
      { new: true, runValidators: true }
    );
    if (!category) throw new ExpenseManagementError("Custom category not found", "expense_category_not_found", 404);
    return res.json({ success: true, data: { category: serializeCategory(category) } });
  } catch (error) {
    return handleError(res, error, "rename category");
  }
}

async function setCategoryStatus(req, res, status) {
  try {
    const vendorId = authorizedVendorId(req);
    const actor = actorFromRequest(req);
    const categoryId = customCategoryObjectId(req.params.categoryId);
    const category = await ExpenseCategory.findOneAndUpdate(
      { _id: categoryId, vendorId },
      {
        $set: {
          status,
          archivedAt: status === "ARCHIVED" ? new Date() : null,
          "audit.updatedByType": actor.type,
          "audit.updatedById": actor.id,
        },
      },
      { new: true, runValidators: true }
    );
    if (!category) throw new ExpenseManagementError("Custom category not found", "expense_category_not_found", 404);
    return res.json({ success: true, data: { category: serializeCategory(category) } });
  } catch (error) {
    return handleError(res, error, `${status.toLowerCase()} category`);
  }
}

const archiveCategory = (req, res) => setCategoryStatus(req, res, "ARCHIVED");
const restoreCategory = (req, res) => setCategoryStatus(req, res, "ACTIVE");

function expenseInput(body, { partial = false, now = new Date() } = {}) {
  const has = (field) => Object.prototype.hasOwnProperty.call(body || {}, field);
  const result = {};
  if (!partial || has("expenseDate")) Object.assign(result, parseExpenseDateKey(body?.expenseDate, { now }));
  if (!partial || has("categoryId")) result.categoryId = String(body?.categoryId || "").trim();
  if (!partial || has("amountPaise")) {
    result.amountPaise = positiveInteger(
      body?.amountPaise,
      "amountPaise",
      ExpenseRecord.constants.MAX_EXPENSE_AMOUNT_PAISE
    );
  }
  if (!partial || has("notes")) result.notes = text(body?.notes, 500, "notes", { optional: true });
  if (partial && !Object.keys(result).length) {
    throw new ExpenseManagementError("No editable expense fields were provided", "expense_update_empty");
  }
  return result;
}

async function createExpense(req, res) {
  try {
    const vendorId = authorizedVendorId(req);
    const actor = actorFromRequest(req);
    const input = expenseInput(req.body);
    const created = await withTransaction(async (session) => {
      const category = await resolveExpenseCategory(vendorId, input.categoryId, { session });
      const [expense] = await ExpenseRecord.create([{
        vendorId,
        expenseDate: input.expenseDate,
        expenseDateKey: input.expenseDateKey,
        categoryId: category.categoryId,
        customCategoryId: category.customCategoryId,
        categoryNameSnapshot: category.name,
        amountPaise: input.amountPaise,
        notes: input.notes,
        audit: {
          createdByType: actor.type,
          createdById: actor.id,
          updatedByType: actor.type,
          updatedById: actor.id,
        },
      }], { session });
      await ExpenseAuditEvent.create([{
        vendorId,
        expenseId: expense._id,
        eventType: "CREATED",
        actor,
        before: null,
        after: expenseSnapshot(expense),
      }], { session });
      return expense;
    });
    return res.status(201).json({ success: true, data: { expense: serializeExpense(created) } });
  } catch (error) {
    return handleError(res, error, "create expense");
  }
}

async function updateExpense(req, res) {
  try {
    const vendorId = authorizedVendorId(req);
    const actor = actorFromRequest(req);
    const expenseId = expenseObjectId(req.params.expenseId);
    const input = expenseInput(req.body, { partial: true });
    const updated = await withTransaction(async (session) => {
      const expense = await ExpenseRecord.findOne({ _id: expenseId, vendorId, status: "ACTIVE" }).session(session);
      if (!expense) throw new ExpenseManagementError("Expense not found", "expense_not_found", 404);
      const before = expenseSnapshot(expense);
      if (input.categoryId !== undefined) {
        const category = await resolveExpenseCategory(vendorId, input.categoryId, { session });
        expense.categoryId = category.categoryId;
        expense.customCategoryId = category.customCategoryId;
        expense.categoryNameSnapshot = category.name;
      }
      for (const field of ["expenseDate", "expenseDateKey", "amountPaise", "notes"]) {
        if (input[field] !== undefined) expense[field] = input[field];
      }
      expense.audit.updatedByType = actor.type;
      expense.audit.updatedById = actor.id;
      await expense.save({ session });
      await ExpenseAuditEvent.create([{
        vendorId,
        expenseId: expense._id,
        eventType: "UPDATED",
        actor,
        before,
        after: expenseSnapshot(expense),
      }], { session });
      return expense;
    });
    return res.json({ success: true, data: { expense: serializeExpense(updated) } });
  } catch (error) {
    return handleError(res, error, "update expense");
  }
}

async function deleteExpense(req, res) {
  try {
    const vendorId = authorizedVendorId(req);
    const actor = actorFromRequest(req);
    const expenseId = expenseObjectId(req.params.expenseId);
    const deleted = await withTransaction(async (session) => {
      const expense = await ExpenseRecord.findOne({ _id: expenseId, vendorId, status: "ACTIVE" }).session(session);
      if (!expense) throw new ExpenseManagementError("Expense not found", "expense_not_found", 404);
      const before = expenseSnapshot(expense);
      expense.status = "DELETED";
      expense.deletedAt = new Date();
      expense.deletedByType = actor.type;
      expense.deletedById = actor.id;
      expense.audit.updatedByType = actor.type;
      expense.audit.updatedById = actor.id;
      await expense.save({ session });
      await ExpenseAuditEvent.create([{
        vendorId,
        expenseId: expense._id,
        eventType: "DELETED",
        actor,
        before,
        after: expenseSnapshot(expense),
      }], { session });
      return expense;
    });
    return res.json({ success: true, data: { expense: serializeExpense(deleted) } });
  } catch (error) {
    return handleError(res, error, "delete expense");
  }
}

async function listExpenses(req, res) {
  try {
    const vendorId = authorizedVendorId(req);
    const filters = buildExpenseFilter(vendorId, req.query);
    const { page, limit } = pagination(req.query);
    const [records, total] = await Promise.all([
      ExpenseRecord.find(filters.mongo)
        .sort({ expenseDate: -1, _id: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      ExpenseRecord.countDocuments(filters.mongo),
    ]);
    return res.json({
      success: true,
      data: {
        expenses: records.map(serializeExpense),
        pagination: { page, limit, total, pages: Math.max(1, Math.ceil(total / limit)) },
        filters: { month: filters.month, categoryId: filters.categoryId },
      },
    });
  } catch (error) {
    return handleError(res, error, "list expenses");
  }
}

async function getSummary(req, res) {
  try {
    const vendorId = authorizedVendorId(req);
    const filters = buildExpenseFilter(vendorId, req.query);
    const rows = await ExpenseRecord.aggregate([
      { $match: filters.mongo },
      { $sort: { updatedAt: 1, _id: 1 } },
      {
        $group: {
          _id: "$categoryId",
          categoryName: { $last: "$categoryNameSnapshot" },
          totalAmountPaise: { $sum: "$amountPaise" },
          expenseCount: { $sum: 1 },
        },
      },
      { $sort: { totalAmountPaise: -1, categoryName: 1 } },
    ]);
    return res.json({
      success: true,
      data: {
        month: filters.month,
        categoryId: filters.categoryId,
        totalAmountPaise: rows.reduce((total, row) => total + row.totalAmountPaise, 0),
        expenseCount: rows.reduce((total, row) => total + row.expenseCount, 0),
        categories: rows.map((row) => ({
          categoryId: row._id,
          categoryName: row.categoryName,
          totalAmountPaise: row.totalAmountPaise,
          expenseCount: row.expenseCount,
        })),
      },
    });
  } catch (error) {
    return handleError(res, error, "get expense summary");
  }
}

async function exportCsv(req, res) {
  try {
    const vendorId = authorizedVendorId(req);
    const filters = buildExpenseFilter(vendorId, req.query);
    const records = await ExpenseRecord.find(filters.mongo)
      .sort({ expenseDate: -1, _id: -1 })
      .limit(MAX_CSV_ROWS + 1)
      .lean();
    if (records.length > MAX_CSV_ROWS) {
      throw new ExpenseManagementError("CSV export is limited to 50,000 expenses", "expense_csv_too_large", 413);
    }
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="expenses-${filters.month}.csv"`);
    return res.send(expensesToCsv(records));
  } catch (error) {
    return handleError(res, error, "export expense CSV");
  }
}

module.exports = {
  archiveCategory,
  createCategory,
  createExpense,
  deleteExpense,
  exportCsv,
  getSummary,
  listCategories,
  listExpenses,
  renameCategory,
  restoreCategory,
  updateExpense,
};

