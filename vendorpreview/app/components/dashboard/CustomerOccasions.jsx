"use client";

import { useEffect, useState } from "react";
import { API_BASE_URL } from "../../../config";
import { getVendorAuthHeaders } from "../../utils/vendorAuth";
import CustomerMarketingSelection from "./CustomerMarketingSelection";

const PAGE_LIMIT = 20;
const OCCASION_FILTERS = [
  { value: "ALL", label: "All" },
  { value: "BIRTHDAY", label: "Birthdays" },
  { value: "ANNIVERSARY", label: "Anniversaries" },
];
const DATE_FILTERS = [
  { value: 1, label: "Today" },
  { value: 7, label: "Next 7 Days" },
  { value: 15, label: "Next 15 Days" },
  { value: 30, label: "Next 30 Days" },
];

async function readJson(response) {
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data?.success === false) {
    throw new Error(data?.message || "Unable to load upcoming occasions");
  }
  return data;
}

function daysLabel(days) {
  if (days === 0) return "Today";
  if (days === 1) return "Tomorrow";
  return `In ${days} days`;
}

function formatOccasionDate(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value || ""));
  if (!match) return "-";
  return new Intl.DateTimeFormat("en-IN", { day: "2-digit", month: "short", timeZone: "UTC" })
    .format(new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]))));
}

function consentLabel(status) {
  if (status === "OPTED_IN") return "Opted in";
  if (status === "OPTED_OUT") return "Opted out";
  return "Consent not recorded";
}

export default function CustomerOccasions({ vendorId }) {
  const [occasionType, setOccasionType] = useState("ALL");
  const [upcomingDays, setUpcomingDays] = useState(7);
  const [offset, setOffset] = useState(0);
  const [data, setData] = useState({
    items: [],
    counts: { customers: 0, occasions: 0 },
    pagination: { total: 0, limit: PAGE_LIMIT, offset: 0 },
  });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [retryKey, setRetryKey] = useState(0);

  useEffect(() => {
    if (!vendorId) return undefined;
    const controller = new AbortController();
    const params = new URLSearchParams({
      vendorId,
      occasionType,
      upcomingDays: String(upcomingDays),
      limit: String(PAGE_LIMIT),
      offset: String(offset),
    });
    fetch(`${API_BASE_URL}/api/vendor/dashboard/customer-occasions?${params.toString()}`, {
      cache: "no-store",
      headers: getVendorAuthHeaders(vendorId),
      signal: controller.signal,
    })
      .then(readJson)
      .then((response) => setData(response?.data || {}))
      .catch((requestError) => {
        if (requestError.name !== "AbortError") {
          setError(requestError.message || "Unable to load upcoming occasions");
          setData({ items: [], counts: { customers: 0, occasions: 0 }, pagination: { total: 0, limit: PAGE_LIMIT, offset } });
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [vendorId, occasionType, upcomingDays, offset, retryKey]);

  function changeOccasionType(value) {
    if (value === occasionType) return;
    setLoading(true);
    setError("");
    setOccasionType(value);
    setOffset(0);
  }

  function changeUpcomingDays(value) {
    if (value === upcomingDays) return;
    setLoading(true);
    setError("");
    setUpcomingDays(value);
    setOffset(0);
  }

  function changeOffset(value) {
    setLoading(true);
    setError("");
    setOffset(value);
  }

  function retry() {
    setLoading(true);
    setError("");
    setRetryKey((value) => value + 1);
  }

  const items = Array.isArray(data.items) ? data.items : [];
  const customerCount = Number(data.counts?.customers || 0);
  const occasionCount = Number(data.counts?.occasions || 0);
  const currentOffset = Number(data.pagination?.offset || 0);
  const currentLimit = Number(data.pagination?.limit || PAGE_LIMIT);
  const first = occasionCount ? currentOffset + 1 : 0;
  const last = Math.min(currentOffset + items.length, occasionCount);
  const selectionFilters = {
    directoryView: "occasions",
    occasionType,
    upcomingDays,
  };

  return (
    <div className="customer-occasions">
      <div className="customer-analytics-section-head customer-directory-head">
        <div>
          <div className="customer-analytics-section-title">Birthdays &amp; Anniversaries</div>
          <div className="customer-analytics-section-subtitle">Upcoming customer occasions in IST, independent of analytics dates.</div>
        </div>
        <div className="customer-occasion-counts">
          <strong>{customerCount.toLocaleString("en-IN")} customers</strong>
          <span>{occasionCount.toLocaleString("en-IN")} occasions</span>
        </div>
      </div>

      <div className="customer-occasion-filters" aria-label="Occasion filters">
        <div>
          {OCCASION_FILTERS.map((option) => (
            <button key={option.value} type="button" className={occasionType === option.value ? "active" : ""} onClick={() => changeOccasionType(option.value)}>
              {option.label}
            </button>
          ))}
        </div>
        <div>
          {DATE_FILTERS.map((option) => (
            <button key={option.value} type="button" className={upcomingDays === option.value ? "active" : ""} onClick={() => changeUpcomingDays(option.value)}>
              {option.label}
            </button>
          ))}
        </div>
      </div>

      <CustomerMarketingSelection
        key={`${vendorId}|${occasionType}|${upcomingDays}`}
        vendorId={vendorId}
        filters={selectionFilters}
        matchingCount={customerCount}
        onConsentUpdated={retry}
      >
        {({ isSelected, toggleSelection }) => (
          <>
            {error ? (
              <div className="revenue-panel-empty customer-directory-error">
                <span>{error}</span>
                <button type="button" onClick={retry}>Retry</button>
              </div>
            ) : loading ? (
              <div className="revenue-panel-loading">Loading upcoming occasions...</div>
            ) : items.length ? (
              <div className="customer-occasion-list">
                {items.map((occasion) => (
                  <article className="customer-occasion-row" key={`${occasion.associationKey}:${occasion.occasionType}`}>
                    <input
                      type="checkbox"
                      className="customer-marketing-checkbox"
                      aria-label={`Select ${occasion.name || occasion.phone || "customer"}`}
                      checked={isSelected(occasion.associationKey)}
                      onChange={() => toggleSelection(occasion.associationKey)}
                    />
                    <div className="customer-directory-identity">
                      <strong>{occasion.name || "Customer"}</strong>
                      <span>{occasion.phone || "Mobile unavailable"}</span>
                      <em className={`customer-consent-status ${String(occasion.marketingConsentStatus || "UNKNOWN").toLowerCase()}`}>
                        {consentLabel(occasion.marketingConsentStatus)}
                      </em>
                    </div>
                    <div className="customer-occasion-type">
                      <span>{occasion.occasionLabel}</span>
                      <strong>{formatOccasionDate(occasion.occurrenceDate)}</strong>
                    </div>
                    <strong className={Number(occasion.daysRemaining) <= 1 ? "customer-occasion-remaining soon" : "customer-occasion-remaining"}>
                      {daysLabel(Number(occasion.daysRemaining))}
                    </strong>
                  </article>
                ))}
              </div>
            ) : (
              <div className="revenue-panel-empty">No birthdays or anniversaries match these filters.</div>
            )}

            {!loading && !error && occasionCount > 0 ? (
              <div className="customer-directory-pagination">
                <span>Showing {first}-{last} of {occasionCount.toLocaleString("en-IN")} occasions</span>
                <div>
                  <button type="button" disabled={currentOffset === 0} onClick={() => changeOffset(Math.max(0, currentOffset - currentLimit))}>Previous</button>
                  <button type="button" disabled={!data.pagination?.hasMore} onClick={() => changeOffset(currentOffset + currentLimit)}>Next</button>
                </div>
              </div>
            ) : null}
          </>
        )}
      </CustomerMarketingSelection>
    </div>
  );
}
