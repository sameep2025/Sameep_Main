import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  emptyExpenseForm,
  formatExpenseCurrency,
  getIstMonthKey,
  getIstTodayKey,
  parseRupeesToPaise,
} from "../app/components/dashboard/expenseUi.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dashboard = fs.readFileSync(
  path.join(root, "app/components/dashboard/ExpenseManagementDashboard.jsx"),
  "utf8"
);
const css = fs.readFileSync(
  path.join(root, "app/components/dashboard/ExpenseManagementDashboard.css"),
  "utf8"
);
const api = fs.readFileSync(path.join(root, "app/components/dashboard/expenseApi.js"), "utf8");
const explore = fs.readFileSync(path.join(root, "app/_Explore/Explore.jsx"), "utf8");

test("expense form helpers preserve exact paise and IST defaults", () => {
  assert.equal(parseRupeesToPaise("1"), 100);
  assert.equal(parseRupeesToPaise("1.05"), 105);
  assert.equal(parseRupeesToPaise("0"), null);
  assert.equal(parseRupeesToPaise("12.345"), null);
  assert.equal(formatExpenseCurrency(12345), "₹123.45");
  const boundary = new Date("2026-11-30T19:00:00.000Z");
  assert.equal(getIstTodayKey(boundary), "2026-12-01");
  assert.equal(getIstMonthKey(boundary), "2026-12");
  assert.deepEqual(emptyExpenseForm(boundary), {
    expenseDate: "2026-12-01",
    categoryId: "",
    amountRupees: "",
    notes: "",
  });
});

test("dashboard navigation opens the Expense Management workspace", () => {
  assert.match(explore, /import ExpenseManagementDashboard/);
  assert.match(explore, /title: "Expenses"/);
  assert.match(explore, /setViewMode\("expense-management-dashboard"\)/);
  assert.match(explore, /<ExpenseManagementDashboard vendorId=\{vendorId\}/);
});

test("dashboard supports required filters, summary, CRUD, pagination and CSV", () => {
  assert.match(dashboard, /Selected Month/);
  assert.match(dashboard, /Spending by category/);
  assert.match(dashboard, /Expense History/);
  assert.match(dashboard, /Manage Categories/);
  assert.match(dashboard, /Export CSV/);
  assert.match(dashboard, /method: editingExpense \? "PATCH" : "POST"/);
  assert.match(dashboard, /method: "DELETE"/);
  assert.match(dashboard, /pagination\.pages > 1/);
  assert.match(api, /getVendorAuthHeaders\(vendorId\)/);
  assert.match(api, /\/api\/vendor\/expenses/);
});

test("Add Expense remains a minimal mobile-friendly form with inline category creation", () => {
  assert.match(dashboard, /Expense Date/);
  assert.match(dashboard, /Category/);
  assert.match(dashboard, /Amount \(₹\)/);
  assert.match(dashboard, /Notes <span>Optional<\/span>/);
  assert.match(dashboard, /Add & Select/);
  assert.match(dashboard, /inputMode="decimal"/);
  assert.match(dashboard, /max=\{getIstTodayKey\(\)\}/);
  assert.match(css, /@media \(max-width: 600px\)/);
  assert.match(css, /\.expense-mobile-add \{ position: fixed/);
  assert.match(css, /env\(safe-area-inset-bottom\)/);
});

test("category manager distinguishes immutable defaults and lifecycle-managed custom categories", () => {
  assert.match(dashboard, /Built-in Categories/);
  assert.match(dashboard, /Custom Categories/);
  assert.match(dashboard, /Existing expenses will keep this category/);
  assert.match(dashboard, /\/archive/);
  assert.match(dashboard, /\/restore/);
  assert.match(dashboard, /category\.type === "DEFAULT"/);
  assert.match(dashboard, /category\.type === "CUSTOM"/);
});

