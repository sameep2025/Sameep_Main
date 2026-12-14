"use client";

import { useEffect, useState } from "react";
import { API_BASE_URL } from "../../../config";
import { buildCustomerDirectoryProfilePatch, formatCustomerMonthDayInput } from "../../_Explore/quickBillingCustomerProfile.mjs";
import { getVendorAuthHeaders } from "../../utils/vendorAuth";
import CustomerMigrationPanel from "./CustomerMigrationPanel";
import CustomerMarketingSelection from "./CustomerMarketingSelection";

const PAGE_LIMIT = 20;

async function readJson(response) {
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data?.success === false) {
    throw new Error(data?.message || "Unable to load customers");
  }
  return data;
}

function displayPhone(value) {
  const digits = String(value || "").replace(/\D/g, "");
  return digits.length === 10 ? digits : value || "Mobile unavailable";
}

function consentLabel(status) {
  if (status === "OPTED_IN") return "Opted in";
  if (status === "OPTED_OUT") return "Opted out";
  return "Consent not recorded";
}

export default function MyCustomersDirectory({ vendorId }) {
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState("");
  const [offset, setOffset] = useState(0);
  const [directory, setDirectory] = useState({ items: [], pagination: { total: 0, limit: PAGE_LIMIT, offset: 0 } });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [editing, setEditing] = useState(null);
  const [draft, setDraft] = useState(null);
  const [editError, setEditError] = useState("");
  const [saving, setSaving] = useState(false);
  const [retryKey, setRetryKey] = useState(0);
  useEffect(() => {
    if (!vendorId) return undefined;
    const controller = new AbortController();
    const params = new URLSearchParams({
      vendorId,
      limit: String(PAGE_LIMIT),
      offset: String(offset),
    });
    if (search) params.set("search", search);

    setLoading(true);
    setError("");
    fetch(`${API_BASE_URL}/api/vendor/dashboard/customer-directory?${params.toString()}`, {
      cache: "no-store",
      headers: getVendorAuthHeaders(vendorId),
      signal: controller.signal,
    })
      .then(readJson)
      .then((data) => setDirectory({
        items: Array.isArray(data?.data?.items) ? data.data.items : [],
        pagination: data?.data?.pagination || { total: 0, limit: PAGE_LIMIT, offset },
      }))
      .catch((requestError) => {
        if (requestError.name !== "AbortError") {
          setError(requestError.message || "Unable to load customers");
          setDirectory({ items: [], pagination: { total: 0, limit: PAGE_LIMIT, offset } });
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [vendorId, search, offset, retryKey]);

  function submitSearch(event) {
    event.preventDefault();
    setOffset(0);
    setSearch(query.trim());
  }

  function clearSearch() {
    setQuery("");
    setSearch("");
    setOffset(0);
  }

  function openEdit(customer) {
    const values = {
      name: customer.name || "",
      birthdayMonthDay: customer.birthdayMonthDay || "",
      anniversaryMonthDay: customer.anniversaryMonthDay || "",
    };
    setEditing(customer);
    setDraft(values);
    setEditError("");
  }

  function closeEdit() {
    if (saving) return;
    setEditing(null);
    setDraft(null);
    setEditError("");
  }

  async function saveEdit(event) {
    event.preventDefault();
    const validation = buildCustomerDirectoryProfilePatch({ current: draft, loaded: editing });
    if (!validation.valid) {
      setEditError(validation.error);
      return;
    }
    if (!Object.keys(validation.patch).length) {
      closeEdit();
      return;
    }

    setSaving(true);
    setEditError("");
    try {
      const data = await readJson(await fetch(`${API_BASE_URL}/api/vendor/dashboard/customer-directory`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", ...getVendorAuthHeaders(vendorId) },
        body: JSON.stringify({
          vendorId,
          customerId: editing.customerId || "",
          phone: editing.phone || "",
          ...validation.patch,
        }),
      }));
      const updated = data?.data || {};
      setDirectory((current) => ({
        ...current,
        items: current.items.map((customer) => (
          customer.associationKey === editing.associationKey
            ? { ...customer, ...updated, hasProfile: true }
            : customer
        )),
      }));
      setEditing(null);
      setDraft(null);
      setRetryKey((value) => value + 1);
    } catch (requestError) {
      setEditError(requestError.message || "Unable to update customer");
    } finally {
      setSaving(false);
    }
  }

  const total = Number(directory.pagination?.total || 0);
  const currentOffset = Number(directory.pagination?.offset || 0);
  const currentLimit = Number(directory.pagination?.limit || PAGE_LIMIT);
  const first = total ? currentOffset + 1 : 0;
  const last = Math.min(currentOffset + directory.items.length, total);
  return (
    <div className="customer-directory">
      <div className="customer-analytics-section-head customer-directory-head">
        <div>
          <div className="customer-analytics-section-title">My Customers</div>
          <div className="customer-analytics-section-subtitle">
            All customers associated with this business, independent of the analytics date range.
          </div>
        </div>
        <strong className="customer-directory-count">{total.toLocaleString("en-IN")} customers</strong>
      </div>

      <CustomerMigrationPanel vendorId={vendorId} onImported={() => { setOffset(0); setRetryKey((value) => value + 1); }} />

      <CustomerMarketingSelection
        key={`${vendorId}|${search}`}
        vendorId={vendorId}
        filters={{ search }}
        matchingCount={total}
        onConsentUpdated={() => setRetryKey((value) => value + 1)}
      >
        {({ isSelected, toggleSelection }) => (
          <>
            <form className="customer-directory-search" onSubmit={submitSearch} role="search">
              <label htmlFor="customer-directory-search">Search customers</label>
              <div>
                <input
                  id="customer-directory-search"
                  type="search"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder="Name or mobile number"
                />
                <button type="submit">Search</button>
                {(query || search) ? <button type="button" className="secondary" onClick={clearSearch}>Clear</button> : null}
              </div>
            </form>

            {error ? (
              <div className="revenue-panel-empty customer-directory-error">
                <span>{error}</span>
                <button type="button" onClick={() => setRetryKey((value) => value + 1)}>Retry</button>
              </div>
            ) : loading ? (
              <div className="revenue-panel-loading">Loading customers...</div>
            ) : directory.items.length ? (
              <div className="customer-directory-list">
                {directory.items.map((customer) => (
                  <article className="customer-directory-row" key={customer.associationKey}>
                    <input
                      type="checkbox"
                      className="customer-marketing-checkbox"
                      aria-label={`Select ${customer.name || customer.phone || "customer"}`}
                      checked={isSelected(customer.associationKey)}
                      onChange={() => toggleSelection(customer.associationKey)}
                    />
                    <div className="customer-directory-identity">
                      <strong>{customer.name || "Customer"}</strong>
                      <span>{displayPhone(customer.phone)}</span>
                      <em className={`customer-consent-status ${String(customer.marketingConsentStatus || "UNKNOWN").toLowerCase()}`}>
                        {consentLabel(customer.marketingConsentStatus)}
                      </em>
                    </div>
                    <div className="customer-directory-occasion">
                      <span>Birthday</span><strong>{customer.birthdayMonthDay || "-"}</strong>
                    </div>
                    <div className="customer-directory-occasion">
                      <span>Anniversary</span><strong>{customer.anniversaryMonthDay || "-"}</strong>
                    </div>
                    <button type="button" className="customer-directory-edit" onClick={() => openEdit(customer)}>Edit</button>
                  </article>
                ))}
              </div>
            ) : (
              <div className="revenue-panel-empty">
                {search ? "No customers match this search." : "No associated customers yet."}
              </div>
            )}

            {!loading && !error && total > 0 ? (
              <div className="customer-directory-pagination">
                <span>Showing {first}-{last} of {total.toLocaleString("en-IN")}</span>
                <div>
                  <button type="button" disabled={currentOffset === 0} onClick={() => setOffset(Math.max(0, currentOffset - currentLimit))}>Previous</button>
                  <button type="button" disabled={!directory.pagination?.hasMore} onClick={() => setOffset(currentOffset + currentLimit)}>Next</button>
                </div>
              </div>
            ) : null}
          </>
        )}
      </CustomerMarketingSelection>

      {editing && draft ? (
        <div className="customer-directory-modal-overlay" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) closeEdit(); }}>
          <form className="customer-directory-modal" onSubmit={saveEdit} role="dialog" aria-modal="true" aria-labelledby="customer-directory-edit-title">
            <div>
              <h3 id="customer-directory-edit-title">Edit customer</h3>
              <p>{displayPhone(editing.phone)} · Mobile number cannot be changed here.</p>
            </div>
            <label>
              <span>Name</span>
              <input value={draft.name} maxLength={100} onChange={(event) => setDraft((current) => ({ ...current, name: event.target.value }))} />
            </label>
            <div className="customer-directory-date-grid">
              <label>
                <span>Birthday <small>(MM/DD)</small></span>
                <input inputMode="numeric" placeholder="MM/DD" value={draft.birthdayMonthDay} onChange={(event) => setDraft((current) => ({ ...current, birthdayMonthDay: formatCustomerMonthDayInput(event.target.value) }))} />
              </label>
              <label>
                <span>Anniversary <small>(MM/DD)</small></span>
                <input inputMode="numeric" placeholder="MM/DD" value={draft.anniversaryMonthDay} onChange={(event) => setDraft((current) => ({ ...current, anniversaryMonthDay: formatCustomerMonthDayInput(event.target.value) }))} />
              </label>
            </div>
            {editError ? <p className="customer-directory-edit-error" role="alert">{editError}</p> : null}
            <div className="customer-directory-modal-actions">
              <button type="button" className="secondary" onClick={closeEdit} disabled={saving}>Cancel</button>
              <button type="submit" disabled={saving}>{saving ? "Saving..." : "Save customer"}</button>
            </div>
          </form>
        </div>
      ) : null}

    </div>
  );
}
