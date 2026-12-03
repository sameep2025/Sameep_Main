"use client";

import { useEffect, useMemo, useState } from "react";
import {
  FiArchive,
  FiDownload,
  FiEdit3,
  FiPlus,
  FiRefreshCw,
  FiRotateCcw,
  FiSettings,
  FiTrash2,
  FiX,
} from "react-icons/fi";
import { downloadExpenseCsv, expenseQuery, expenseRequest } from "./expenseApi";
import {
  emptyExpenseForm,
  formatExpenseCurrency,
  formatExpenseDate,
  getIstMonthKey,
  getIstTodayKey,
  parseRupeesToPaise,
} from "./expenseUi.mjs";
import "./ExpenseManagementDashboard.css";

function Dialog({ title, children, onClose, wide = false }) {
  return (
    <div className="expense-dialog-backdrop" role="presentation" onMouseDown={onClose}>
      <section
        className={`expense-dialog ${wide ? "wide" : ""}`}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header>
          <h3>{title}</h3>
          <button type="button" className="expense-icon-button" onClick={onClose} aria-label="Close dialog">
            <FiX />
          </button>
        </header>
        {children}
      </section>
    </div>
  );
}

function ExpenseForm({
  categories,
  initialExpense,
  submitting,
  saveError,
  onCancel,
  onSave,
  onCategoryCreated,
  vendorId,
}) {
  const [form, setForm] = useState(() => initialExpense
    ? {
        expenseDate: initialExpense.expenseDate,
        categoryId: initialExpense.categoryId,
        amountRupees: (initialExpense.amountPaise / 100).toFixed(2).replace(/\.00$/, ""),
        notes: initialExpense.notes || "",
      }
    : emptyExpenseForm());
  const [newCategory, setNewCategory] = useState("");
  const [creatingCategory, setCreatingCategory] = useState(false);
  const [error, setError] = useState("");
  const activeCategories = categories.filter((category) => category.status === "ACTIVE");

  async function addCategory() {
    if (!newCategory.trim()) return setError("Enter a category name");
    setCreatingCategory(true);
    setError("");
    try {
      const payload = await expenseRequest(vendorId, "/categories", {
        method: "POST",
        body: { name: newCategory },
      });
      const category = payload.data.category;
      onCategoryCreated(category);
      setForm((current) => ({ ...current, categoryId: category.id }));
      setNewCategory("");
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setCreatingCategory(false);
    }
  }

  function submit(event) {
    event.preventDefault();
    const amountPaise = parseRupeesToPaise(form.amountRupees);
    if (!form.expenseDate) return setError("Choose the expense date");
    if (!form.categoryId) return setError("Choose a category");
    if (!amountPaise) return setError("Enter a valid amount greater than zero, with up to 2 decimal places");
    setError("");
    onSave({
      expenseDate: form.expenseDate,
      categoryId: form.categoryId,
      amountPaise,
      notes: form.notes,
    });
  }

  return (
    <form className="expense-form" onSubmit={submit}>
      {(error || saveError) && (
        <div className="expense-message error" role="alert">{error || saveError}</div>
      )}
      <div className="expense-form-grid">
        <label>
          Expense Date
          <input
            type="date"
            max={getIstTodayKey()}
            value={form.expenseDate}
            onChange={(event) => setForm({ ...form, expenseDate: event.target.value })}
            required
          />
        </label>
        <label>
          Category
          <select
            value={form.categoryId}
            onChange={(event) => setForm({ ...form, categoryId: event.target.value })}
            required
          >
            <option value="">Select category</option>
            {activeCategories.map((category) => (
              <option key={category.id} value={category.id}>{category.name}</option>
            ))}
          </select>
        </label>
        <label>
          Amount (₹)
          <input
            type="text"
            inputMode="decimal"
            placeholder="0.00"
            value={form.amountRupees}
            onChange={(event) => setForm({ ...form, amountRupees: event.target.value })}
            required
          />
        </label>
        <label className="expense-field-wide">
          Notes <span>Optional</span>
          <textarea
            maxLength={500}
            rows={3}
            placeholder="What was this expense for?"
            value={form.notes}
            onChange={(event) => setForm({ ...form, notes: event.target.value })}
          />
        </label>
      </div>

      <div className="expense-inline-category">
        <span>Category not listed?</span>
        <div>
          <input
            value={newCategory}
            maxLength={100}
            placeholder="New category name"
            onChange={(event) => setNewCategory(event.target.value)}
          />
          <button type="button" onClick={addCategory} disabled={creatingCategory || !newCategory.trim()}>
            {creatingCategory ? "Adding..." : "Add & Select"}
          </button>
        </div>
      </div>

      <footer className="expense-form-actions">
        <button type="button" className="expense-button secondary" onClick={onCancel}>Cancel</button>
        <button type="submit" className="expense-button primary" disabled={submitting}>
          {submitting ? "Saving..." : initialExpense ? "Save Changes" : "Add Expense"}
        </button>
      </footer>
    </form>
  );
}

function ManageCategories({ categories, vendorId, onChanged, onClose }) {
  const [newName, setNewName] = useState("");
  const [editingId, setEditingId] = useState("");
  const [editingName, setEditingName] = useState("");
  const [busyId, setBusyId] = useState("");
  const [error, setError] = useState("");

  async function run(path, options, busyKey) {
    setBusyId(busyKey);
    setError("");
    try {
      await expenseRequest(vendorId, path, options);
      setEditingId("");
      setEditingName("");
      setNewName("");
      await onChanged();
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusyId("");
    }
  }

  function archive(category) {
    if (!window.confirm(`Archive “${category.name}”? Existing expenses will keep this category.`)) return;
    run(`/categories/${encodeURIComponent(category.customCategoryId)}/archive`, { method: "POST" }, category.id);
  }

  const defaults = categories.filter((category) => category.type === "DEFAULT");
  const custom = categories.filter((category) => category.type === "CUSTOM");

  return (
    <Dialog title="Manage Categories" onClose={onClose} wide>
      <div className="expense-category-manager">
        {error && <div className="expense-message error" role="alert">{error}</div>}
        <form
          className="expense-category-add"
          onSubmit={(event) => {
            event.preventDefault();
            if (newName.trim()) run("/categories", { method: "POST", body: { name: newName } }, "new");
          }}
        >
          <input
            value={newName}
            maxLength={100}
            placeholder="Add a custom category"
            onChange={(event) => setNewName(event.target.value)}
          />
          <button className="expense-button primary" disabled={!newName.trim() || busyId === "new"}>
            <FiPlus /> {busyId === "new" ? "Adding..." : "Add"}
          </button>
        </form>

        <section>
          <h4>Built-in Categories</h4>
          <div className="expense-category-list default">
            {defaults.map((category) => <span key={category.id}>{category.name}</span>)}
          </div>
        </section>

        <section>
          <h4>Custom Categories</h4>
          {custom.length === 0 ? (
            <p className="expense-empty compact">No custom categories yet.</p>
          ) : (
            <div className="expense-category-list custom">
              {custom.map((category) => (
                <div key={category.id} className={category.status === "ARCHIVED" ? "archived" : ""}>
                  {editingId === category.id ? (
                    <input value={editingName} maxLength={100} onChange={(event) => setEditingName(event.target.value)} />
                  ) : (
                    <span><strong>{category.name}</strong><small>{category.status === "ARCHIVED" ? "Archived" : "Active"}</small></span>
                  )}
                  <div>
                    {editingId === category.id ? (
                      <>
                        <button
                          type="button"
                          className="expense-small-button"
                          disabled={!editingName.trim() || busyId === category.id}
                          onClick={() => run(
                            `/categories/${encodeURIComponent(category.customCategoryId)}`,
                            { method: "PATCH", body: { name: editingName } },
                            category.id
                          )}
                        >Save</button>
                        <button type="button" className="expense-icon-button" onClick={() => setEditingId("")}><FiX /></button>
                      </>
                    ) : (
                      <>
                        <button
                          type="button"
                          className="expense-icon-button"
                          aria-label={`Rename ${category.name}`}
                          onClick={() => { setEditingId(category.id); setEditingName(category.name); }}
                        ><FiEdit3 /></button>
                        {category.status === "ACTIVE" ? (
                          <button
                            type="button"
                            className="expense-icon-button danger"
                            aria-label={`Archive ${category.name}`}
                            disabled={busyId === category.id}
                            onClick={() => archive(category)}
                          ><FiArchive /></button>
                        ) : (
                          <button
                            type="button"
                            className="expense-icon-button"
                            aria-label={`Restore ${category.name}`}
                            disabled={busyId === category.id}
                            onClick={() => run(
                              `/categories/${encodeURIComponent(category.customCategoryId)}/restore`,
                              { method: "POST" },
                              category.id
                            )}
                          ><FiRotateCcw /></button>
                        )}
                      </>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </Dialog>
  );
}

export default function ExpenseManagementDashboard({ vendorId }) {
  const [month, setMonth] = useState(getIstMonthKey());
  const [categoryId, setCategoryId] = useState("");
  const [page, setPage] = useState(1);
  const [categories, setCategories] = useState([]);
  const [expenses, setExpenses] = useState([]);
  const [summary, setSummary] = useState({ totalAmountPaise: 0, expenseCount: 0, categories: [] });
  const [pagination, setPagination] = useState({ page: 1, pages: 1, total: 0 });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [refreshKey, setRefreshKey] = useState(0);
  const [editingExpense, setEditingExpense] = useState(null);
  const [showExpenseForm, setShowExpenseForm] = useState(false);
  const [showCategories, setShowCategories] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [formSaveError, setFormSaveError] = useState("");
  const [exporting, setExporting] = useState(false);

  const activeCategories = useMemo(
    () => categories.filter((category) => category.status === "ACTIVE"),
    [categories]
  );

  useEffect(() => {
    if (!vendorId) return undefined;
    const controller = new AbortController();
    setLoading(true);
    setError("");
    const filters = { month, categoryId, page, limit: 20 };
    Promise.all([
      expenseRequest(vendorId, "/categories?includeArchived=true", { signal: controller.signal }),
      expenseRequest(vendorId, expenseQuery(filters), { signal: controller.signal }),
      expenseRequest(vendorId, `/summary${expenseQuery({ month, categoryId })}`, { signal: controller.signal }),
    ])
      .then(([categoryPayload, expensePayload, summaryPayload]) => {
        setCategories(categoryPayload.data.categories || []);
        setExpenses(expensePayload.data.expenses || []);
        setPagination(expensePayload.data.pagination || { page: 1, pages: 1, total: 0 });
        setSummary(summaryPayload.data || { totalAmountPaise: 0, expenseCount: 0, categories: [] });
      })
      .catch((requestError) => {
        if (requestError.name !== "AbortError") setError(requestError.message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [vendorId, month, categoryId, page, refreshKey]);

  function refresh() {
    setRefreshKey((value) => value + 1);
  }

  async function saveExpense(body) {
    setSubmitting(true);
    setFormSaveError("");
    setError("");
    try {
      await expenseRequest(vendorId, editingExpense ? `/${editingExpense.id}` : "", {
        method: editingExpense ? "PATCH" : "POST",
        body,
      });
      setNotice(editingExpense ? "Expense updated" : "Expense added");
      setShowExpenseForm(false);
      setEditingExpense(null);
      setPage(1);
      refresh();
    } catch (requestError) {
      setFormSaveError(requestError.message);
    } finally {
      setSubmitting(false);
    }
  }

  async function removeExpense(expense) {
    if (!window.confirm(`Delete the ${formatExpenseCurrency(expense.amountPaise)} expense for ${expense.categoryName}?`)) return;
    setError("");
    try {
      await expenseRequest(vendorId, `/${expense.id}`, { method: "DELETE" });
      setNotice("Expense deleted. Its audit history has been retained.");
      refresh();
    } catch (requestError) {
      setError(requestError.message);
    }
  }

  async function exportCsv() {
    setExporting(true);
    setError("");
    try {
      await downloadExpenseCsv(vendorId, { month, categoryId });
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setExporting(false);
    }
  }

  return (
    <main className="expense-dashboard">
      <section className="expense-hero">
        <div>
          <span>Expense Management</span>
          <h2>Everyday expenses, kept simple</h2>
          <p>Record business spending and understand where this month’s money went.</p>
        </div>
        <div className="expense-total-card">
          <span>Selected Month</span>
          <strong>{formatExpenseCurrency(summary.totalAmountPaise)}</strong>
          <small>{summary.expenseCount} {summary.expenseCount === 1 ? "expense" : "expenses"}</small>
        </div>
      </section>

      {(error || notice) && (
        <div className={`expense-message ${error ? "error" : "success"}`} role={error ? "alert" : "status"}>
          <span>{error || notice}</span>
          <button type="button" onClick={() => { setError(""); setNotice(""); }}><FiX /></button>
        </div>
      )}

      <section className="expense-toolbar">
        <label>
          Month
          <input type="month" value={month} onChange={(event) => { setMonth(event.target.value); setPage(1); }} />
        </label>
        <label>
          Category
          <select value={categoryId} onChange={(event) => { setCategoryId(event.target.value); setPage(1); }}>
            <option value="">All categories</option>
            {activeCategories.map((category) => <option key={category.id} value={category.id}>{category.name}</option>)}
          </select>
        </label>
        <div className="expense-toolbar-actions">
          <button type="button" className="expense-button secondary" onClick={() => setShowCategories(true)}>
            <FiSettings /> Manage Categories
          </button>
          <button type="button" className="expense-button secondary" onClick={exportCsv} disabled={exporting}>
            <FiDownload /> {exporting ? "Exporting..." : "Export CSV"}
          </button>
          <button
            type="button"
            className="expense-button primary"
            onClick={() => { setEditingExpense(null); setFormSaveError(""); setShowExpenseForm(true); }}
          >
            <FiPlus /> Add Expense
          </button>
        </div>
      </section>

      <section className="expense-summary-section">
        <div className="expense-section-heading">
          <div><span>Monthly Summary</span><h3>Spending by category</h3></div>
          <button type="button" className="expense-icon-button" onClick={refresh} aria-label="Refresh expenses"><FiRefreshCw /></button>
        </div>
        {summary.categories.length === 0 ? (
          <p className="expense-empty compact">No expenses match these filters.</p>
        ) : (
          <div className="expense-summary-grid">
            {summary.categories.map((category) => (
              <article key={category.categoryId}>
                <span>{category.categoryName}</span>
                <strong>{formatExpenseCurrency(category.totalAmountPaise)}</strong>
                <small>{category.expenseCount} {category.expenseCount === 1 ? "entry" : "entries"}</small>
              </article>
            ))}
          </div>
        )}
      </section>

      <section className="expense-history-section">
        <div className="expense-section-heading">
          <div><span>Expense History</span><h3>{pagination.total} recorded expenses</h3></div>
        </div>
        {loading ? (
          <div className="expense-loading"><FiRefreshCw /> Loading expenses...</div>
        ) : expenses.length === 0 ? (
          <div className="expense-empty">
            <strong>No expenses recorded</strong>
            <span>Add your first expense for the selected month.</span>
          </div>
        ) : (
          <div className="expense-history-list">
            {expenses.map((expense) => (
              <article key={expense.id}>
                <div className="expense-history-date">
                  <strong>{formatExpenseDate(expense.expenseDate)}</strong>
                  <span>{expense.categoryName}</span>
                </div>
                <div className="expense-history-notes">{expense.notes || "No notes"}</div>
                <strong className="expense-history-amount">{formatExpenseCurrency(expense.amountPaise)}</strong>
                <div className="expense-history-actions">
                  <button
                    type="button"
                    className="expense-icon-button"
                    aria-label={`Edit ${expense.categoryName} expense`}
                    onClick={() => { setEditingExpense(expense); setFormSaveError(""); setShowExpenseForm(true); }}
                  ><FiEdit3 /></button>
                  <button
                    type="button"
                    className="expense-icon-button danger"
                    aria-label={`Delete ${expense.categoryName} expense`}
                    onClick={() => removeExpense(expense)}
                  ><FiTrash2 /></button>
                </div>
              </article>
            ))}
          </div>
        )}
        {pagination.pages > 1 && (
          <nav className="expense-pagination" aria-label="Expense history pages">
            <button type="button" disabled={page <= 1} onClick={() => setPage((value) => value - 1)}>Previous</button>
            <span>Page {pagination.page} of {pagination.pages}</span>
            <button type="button" disabled={page >= pagination.pages} onClick={() => setPage((value) => value + 1)}>Next</button>
          </nav>
        )}
      </section>

      <button
        type="button"
        className="expense-mobile-add"
        onClick={() => { setEditingExpense(null); setFormSaveError(""); setShowExpenseForm(true); }}
      ><FiPlus /> Add Expense</button>

      {showExpenseForm && (
        <Dialog title={editingExpense ? "Edit Expense" : "Add Expense"} onClose={() => setShowExpenseForm(false)}>
          <ExpenseForm
            vendorId={vendorId}
            categories={categories}
            initialExpense={editingExpense}
            submitting={submitting}
            saveError={formSaveError}
            onCancel={() => setShowExpenseForm(false)}
            onSave={saveExpense}
            onCategoryCreated={(category) => setCategories((current) => [...current, category])}
          />
        </Dialog>
      )}
      {showCategories && (
        <ManageCategories
          categories={categories}
          vendorId={vendorId}
          onChanged={async () => refresh()}
          onClose={() => setShowCategories(false)}
        />
      )}
    </main>
  );
}

