const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const mongoose = require("mongoose");

const ExpenseCategory = require("../models/ExpenseCategory");
const ExpenseRecord = require("../models/ExpenseRecord");
const {
  DEFAULT_EXPENSE_CATEGORIES,
  buildExpenseFilter,
  expensesToCsv,
  listDefaultCategories,
  parseExpenseDateKey,
  parseExpenseMonth,
  protectCsvText,
  validateCustomCategoryName,
} = require("../services/expenseManagementService");

const backendRoot = path.resolve(__dirname, "..");
const controllerSource = fs.readFileSync(path.join(backendRoot, "controllers/vendorExpenseController.js"), "utf8");
const routeSource = fs.readFileSync(path.join(backendRoot, "routes/vendorExpenseRoutes.js"), "utf8");

test("built-in expense categories are stable, active and database-free", () => {
  assert.equal(DEFAULT_EXPENSE_CATEGORIES.length, 10);
  assert.deepEqual(DEFAULT_EXPENSE_CATEGORIES.map((category) => category.name), [
    "Rent",
    "Electricity & Utilities",
    "Staff Welfare",
    "Marketing & Advertising",
    "Maintenance & Repairs",
    "Internet & Phone",
    "Cleaning & Housekeeping",
    "Transportation",
    "Office & Administration",
    "Other Expenses",
  ]);
  assert.ok(listDefaultCategories().every((category) =>
    category.id.startsWith("default:") && category.type === "DEFAULT" && category.status === "ACTIVE"
  ));
});

test("custom category normalization prevents built-in conflicts", () => {
  assert.deepEqual(validateCustomCategoryName("  Pet   Supplies  "), {
    name: "Pet Supplies",
    normalizedName: "pet supplies",
  });
  assert.throws(
    () => validateCustomCategoryName("  ELECTRICITY   & utilities "),
    (error) => error.code === "expense_category_default_conflict" && error.statusCode === 409
  );
  assert.throws(
    () => validateCustomCategoryName("x".repeat(101)),
    (error) => error.code === "expense_category_name_too_long"
  );
});

test("category schema has vendor-scoped active duplicate protection", () => {
  const uniqueIndex = ExpenseCategory.schema.indexes().find(([, options]) =>
    options.name === "expense_category_vendor_active_name_unique"
  );
  assert.deepEqual(uniqueIndex[0], { vendorId: 1, normalizedName: 1 });
  assert.equal(uniqueIndex[1].unique, true);
  assert.deepEqual(uniqueIndex[1].partialFilterExpression, { status: "ACTIVE" });
});

test("category and expense models validate normalization and positive integer paise", async () => {
  const vendorId = new mongoose.Types.ObjectId();
  const category = new ExpenseCategory({ vendorId, name: "  Staff   Meals  " });
  await category.validate();
  assert.equal(category.normalizedName, "staff meals");

  const base = {
    vendorId,
    expenseDate: new Date("2026-11-30T18:30:00.000Z"),
    expenseDateKey: "2026-12-01",
    categoryId: "default:rent",
    categoryNameSnapshot: "Rent",
  };
  await new ExpenseRecord({ ...base, amountPaise: 1 }).validate();
  await assert.rejects(() => new ExpenseRecord({ ...base, amountPaise: 0 }).validate(), /positive integer paise/);
  await assert.rejects(() => new ExpenseRecord({ ...base, amountPaise: 100.5 }).validate(), /positive integer paise/);
});

test("expense dates use IST calendar boundaries and reject invalid or future dates", () => {
  const now = new Date("2026-12-03T10:00:00.000Z");
  assert.deepEqual(parseExpenseDateKey("2026-12-01", { now }), {
    expenseDateKey: "2026-12-01",
    expenseDate: new Date("2026-11-30T18:30:00.000Z"),
  });
  assert.throws(() => parseExpenseDateKey("2026-02-30", { now }), /invalid/);
  assert.throws(
    () => parseExpenseDateKey("2026-12-04", { now }),
    (error) => error.code === "future_expense_date"
  );
  assert.deepEqual(parseExpenseMonth("2026-12", { now }), {
    month: "2026-12",
    start: new Date("2026-11-30T18:30:00.000Z"),
    endExclusive: new Date("2026-12-31T18:30:00.000Z"),
  });
});

test("shared filters enforce vendor, active status, month and category isolation", () => {
  const vendorId = new mongoose.Types.ObjectId();
  const result = buildExpenseFilter(vendorId, {
    month: "2026-12",
    categoryId: "default:rent",
  });
  assert.equal(result.mongo.vendorId, vendorId);
  assert.equal(result.mongo.status, "ACTIVE");
  assert.equal(result.mongo.categoryId, "default:rent");
  assert.equal(result.mongo.expenseDate.$gte.toISOString(), "2026-11-30T18:30:00.000Z");
  assert.equal(result.mongo.expenseDate.$lt.toISOString(), "2026-12-31T18:30:00.000Z");
});

test("CSV preserves filtered records and protects spreadsheet formulas", () => {
  assert.equal(protectCsvText("=HYPERLINK(\"bad\")"), "'=HYPERLINK(\"bad\")");
  for (const value of ["+SUM(A1:A2)", "-10+20", "@cmd"]) {
    assert.ok(protectCsvText(value).startsWith("'"));
  }
  const csv = expensesToCsv([
    {
      expenseDateKey: "2026-12-01",
      categoryNameSnapshot: "Marketing & Advertising",
      amountPaise: 12345,
      notes: "=HYPERLINK(\"bad\")",
    },
  ]);
  assert.ok(csv.startsWith("\uFEFF"));
  assert.match(csv, /"123\.45"/);
  assert.match(csv, /"'=HYPERLINK\(""bad""\)"/);
});

test("authenticated routes and controller preserve vendor isolation, audit and soft deletion", () => {
  assert.match(routeSource, /requireVendorAccessFromExistingAuth/);
  assert.match(routeSource, /router\.use\("\/:vendorId"/);
  assert.match(controllerSource, /req\.vendorWriteAuth\?\.vendorId/);
  assert.match(controllerSource, /vendorId, status: "ACTIVE"/);
  assert.match(controllerSource, /ExpenseAuditEvent\.create/);
  assert.match(controllerSource, /eventType: "UPDATED"/);
  assert.match(controllerSource, /eventType: "DELETED"/);
  assert.match(controllerSource, /expense\.status = "DELETED"/);
  assert.match(controllerSource, /withTransaction/);
  assert.match(controllerSource, /\.skip\(\(page - 1\) \* limit\)/);
});

test("historical category snapshots are independent from category rename operations", () => {
  assert.match(controllerSource, /categoryNameSnapshot: category\.name/);
  assert.doesNotMatch(controllerSource, /updateMany\([\s\S]*categoryNameSnapshot/);
});

