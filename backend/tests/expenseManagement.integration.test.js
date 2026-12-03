const assert = require("node:assert/strict");
const { after, before, beforeEach, test } = require("node:test");
const mongoose = require("mongoose");
const { MongoMemoryReplSet } = require("mongodb-memory-server");

const controller = require("../controllers/vendorExpenseController");
const ExpenseAuditEvent = require("../models/ExpenseAuditEvent");
const ExpenseCategory = require("../models/ExpenseCategory");
const ExpenseRecord = require("../models/ExpenseRecord");

let replicaSet;

function request(vendorId, { body = {}, params = {}, query = {}, authType = "vendor" } = {}) {
  return {
    body,
    params,
    query,
    vendorWriteAuth: {
      authType,
      vendorId: String(vendorId),
      customerId: "customer-owner",
      admin: authType === "admin" ? { id: "admin-user" } : undefined,
    },
  };
}

function response() {
  return {
    statusCode: 200,
    headers: {},
    payload: undefined,
    status(code) { this.statusCode = code; return this; },
    setHeader(name, value) { this.headers[name] = value; },
    json(payload) { this.payload = payload; return this; },
    send(payload) { this.payload = payload; return this; },
  };
}

async function invoke(handler, req) {
  const res = response();
  await handler(req, res);
  return res;
}

before(async () => {
  replicaSet = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  await mongoose.connect(replicaSet.getUri(), { dbName: "expense-management-tests" });
  await Promise.all([
    ExpenseAuditEvent.init(),
    ExpenseCategory.init(),
    ExpenseRecord.init(),
  ]);
});

beforeEach(async () => {
  await Promise.all([
    ExpenseAuditEvent.deleteMany({}),
    ExpenseCategory.deleteMany({}),
    ExpenseRecord.deleteMany({}),
  ]);
});

after(async () => {
  await mongoose.disconnect();
  if (replicaSet) await replicaSet.stop();
});

test("custom category lifecycle prevents duplicates and preserves vendor isolation", async () => {
  const vendorA = new mongoose.Types.ObjectId();
  const vendorB = new mongoose.Types.ObjectId();
  const created = await invoke(controller.createCategory, request(vendorA, { body: { name: "Pet Supplies" } }));
  assert.equal(created.statusCode, 201);
  const category = created.payload.data.category;

  const duplicate = await invoke(controller.createCategory, request(vendorA, { body: { name: " pet   supplies " } }));
  assert.equal(duplicate.statusCode, 409);
  assert.equal(duplicate.payload.code, "expense_category_name_conflict");

  const otherVendor = await invoke(controller.listCategories, request(vendorB, { query: { includeArchived: "true" } }));
  assert.equal(otherVendor.payload.data.categories.filter((item) => item.type === "CUSTOM").length, 0);

  const renamed = await invoke(controller.renameCategory, request(vendorA, {
    params: { categoryId: category.customCategoryId },
    body: { name: "Grooming Supplies" },
  }));
  assert.equal(renamed.payload.data.category.name, "Grooming Supplies");

  const archived = await invoke(controller.archiveCategory, request(vendorA, {
    params: { categoryId: category.customCategoryId },
  }));
  assert.equal(archived.payload.data.category.status, "ARCHIVED");

  const restored = await invoke(controller.restoreCategory, request(vendorA, {
    params: { categoryId: category.customCategoryId },
  }));
  assert.equal(restored.payload.data.category.status, "ACTIVE");
});

test("expense CRUD is transactional, auditable, vendor scoped and snapshot preserving", async () => {
  const vendorA = new mongoose.Types.ObjectId();
  const vendorB = new mongoose.Types.ObjectId();
  const categoryResponse = await invoke(controller.createCategory, request(vendorA, {
    body: { name: "Pet Supplies" },
  }));
  const category = categoryResponse.payload.data.category;

  const created = await invoke(controller.createExpense, request(vendorA, {
    body: {
      expenseDate: "2026-12-01",
      categoryId: category.id,
      amountPaise: 12550,
      notes: "Brushes",
    },
  }));
  assert.equal(created.statusCode, 201);
  const expense = created.payload.data.expense;
  assert.equal(expense.categoryName, "Pet Supplies");

  await invoke(controller.renameCategory, request(vendorA, {
    params: { categoryId: category.customCategoryId },
    body: { name: "Grooming Supplies" },
  }));
  const unchanged = await ExpenseRecord.findById(expense.id).lean();
  assert.equal(unchanged.categoryNameSnapshot, "Pet Supplies");

  const forbiddenByScope = await invoke(controller.updateExpense, request(vendorB, {
    params: { expenseId: expense.id },
    body: { notes: "Cross-vendor edit" },
  }));
  assert.equal(forbiddenByScope.statusCode, 404);

  const updated = await invoke(controller.updateExpense, request(vendorA, {
    params: { expenseId: expense.id },
    body: { amountPaise: 13000, notes: "Brushes and towels" },
  }));
  assert.equal(updated.payload.data.expense.amountPaise, 13000);

  const deleted = await invoke(controller.deleteExpense, request(vendorA, {
    params: { expenseId: expense.id },
  }));
  assert.equal(deleted.payload.data.expense.status, "DELETED");
  assert.deepEqual(
    (await ExpenseAuditEvent.find({ expenseId: expense.id }).sort({ createdAt: 1 }).lean())
      .map((event) => event.eventType),
    ["CREATED", "UPDATED", "DELETED"]
  );
});

test("list, summary and CSV share filters and exclude deleted expenses", async () => {
  const vendorId = new mongoose.Types.ObjectId();
  const amounts = [10000, 25000];
  const created = [];
  for (const amountPaise of amounts) {
    const result = await invoke(controller.createExpense, request(vendorId, {
      body: {
        expenseDate: "2026-12-02",
        categoryId: "default:rent",
        amountPaise,
        notes: amountPaise === 10000 ? "=unsafe" : "Office rent",
      },
    }));
    created.push(result.payload.data.expense);
  }
  await invoke(controller.createExpense, request(vendorId, {
    body: { expenseDate: "2026-11-30", categoryId: "default:rent", amountPaise: 9999 },
  }));
  await invoke(controller.deleteExpense, request(vendorId, {
    params: { expenseId: created[1].id },
  }));

  const filters = { month: "2026-12", categoryId: "default:rent" };
  const listed = await invoke(controller.listExpenses, request(vendorId, {
    query: { ...filters, page: "1", limit: "1" },
  }));
  assert.equal(listed.payload.data.pagination.total, 1);
  assert.equal(listed.payload.data.expenses[0].amountPaise, 10000);

  const summary = await invoke(controller.getSummary, request(vendorId, { query: filters }));
  assert.equal(summary.payload.data.totalAmountPaise, 10000);
  assert.equal(summary.payload.data.expenseCount, 1);

  const csv = await invoke(controller.exportCsv, request(vendorId, { query: filters }));
  assert.match(csv.headers["Content-Disposition"], /expenses-2026-12\.csv/);
  assert.match(csv.payload, /"100\.00"/);
  assert.match(csv.payload, /"'=unsafe"/);
  assert.doesNotMatch(csv.payload, /250\.00|99\.99/);
});

