"use client";

import { useEffect, useRef, useState } from "react";
import { LuChartNoAxesColumnIncreasing, LuRefreshCw, LuUsers } from "react-icons/lu";
import { API_BASE_URL } from "../../../config";
import { getVendorAuthHeaders } from "../../utils/vendorAuth";
import {
  clampPercentage,
  DEFAULT_INSIGHTS_PERIOD,
  formatInsightsCurrency,
  getInsightsPeriod,
} from "./businessInsightsUi.mjs";
import "./BusinessInsights.css";

const PERIOD_OPTIONS = [
  { id: "today", label: "Today" },
  { id: "month", label: "This Month" },
];

function CustomerMetric({ label, value, suffix = "" }) {
  return (
    <div className="business-insights-customer-metric">
      <span>{label}</span>
      <strong>{Number(value || 0).toLocaleString("en-IN")}{suffix}</strong>
    </div>
  );
}

export default function BusinessInsights({ active, vendorId }) {
  const [period, setPeriod] = useState(DEFAULT_INSIGHTS_PERIOD);
  const [data, setData] = useState(null);
  const [status, setStatus] = useState("idle");
  const [loadedKey, setLoadedKey] = useState("");
  const [retryVersion, setRetryVersion] = useState(0);
  const requestVersionRef = useRef(0);

  useEffect(() => {
    if (!active || !vendorId) return undefined;
    const requestVersion = requestVersionRef.current + 1;
    requestVersionRef.current = requestVersion;
    const controller = new AbortController();
    const requestKey = `${vendorId}:${retryVersion}`;

    fetch(`${API_BASE_URL}/api/vendor/dashboard/glance-analytics?vendorId=${encodeURIComponent(vendorId)}`, {
      cache: "no-store",
      headers: getVendorAuthHeaders(vendorId),
      signal: controller.signal,
    })
      .then(async (response) => {
        const payload = await response.json().catch(() => ({}));
        if (!response.ok || payload?.success === false) {
          throw new Error(payload?.message || "Business insights unavailable");
        }
        return payload?.data || null;
      })
      .then((nextData) => {
        if (!controller.signal.aborted && requestVersionRef.current === requestVersion) {
          setData(nextData);
          setStatus("ready");
          setLoadedKey(requestKey);
        }
      })
      .catch((error) => {
        if (
          error?.name !== "AbortError" &&
          !controller.signal.aborted &&
          requestVersionRef.current === requestVersion
        ) {
          setData(null);
          setStatus("error");
          setLoadedKey(requestKey);
        }
      });

    return () => {
      controller.abort();
      if (requestVersionRef.current === requestVersion) requestVersionRef.current += 1;
    };
  }, [active, vendorId, retryVersion]);

  const requestKey = `${vendorId}:${retryVersion}`;
  const visibleStatus = loadedKey === requestKey ? status : "loading";
  const selected = visibleStatus === "ready" ? getInsightsPeriod(data, period) : null;
  const customers = selected?.customers;
  const categorySales = selected?.categorySales;
  const newPercentage = clampPercentage(customers?.newCustomerPercentage);
  const existingPercentage = customers?.totalCustomers > 0 ? 100 - newPercentage : 0;

  return (
    <section className="business-insights" aria-labelledby="business-insights-title">
      <header className="business-insights-header">
        <div>
          <span>Performance mix</span>
          <h2 id="business-insights-title">Business Insights</h2>
        </div>
        <div className="business-insights-period" role="group" aria-label="Business insights period">
          {PERIOD_OPTIONS.map((option) => (
            <button
              type="button"
              key={option.id}
              className={period === option.id ? "active" : ""}
              aria-pressed={period === option.id}
              onClick={() => setPeriod(option.id)}
            >
              {option.label}
            </button>
          ))}
        </div>
      </header>

      {visibleStatus === "loading" ? (
        <p className="business-insights-state" role="status">Loading business insights...</p>
      ) : null}
      {visibleStatus === "error" ? (
        <div className="business-insights-state error" role="alert">
          <span>Business insights could not be loaded.</span>
          <button type="button" onClick={() => setRetryVersion((value) => value + 1)}>
            <LuRefreshCw aria-hidden="true" /> Retry
          </button>
        </div>
      ) : null}

      {visibleStatus === "ready" && selected ? (
        <div className="business-insights-grid">
          <article className="business-insights-card customer-insights-card">
            <div className="business-insights-card-heading">
              <LuUsers aria-hidden="true" />
              <div><span>Customer Analytics</span><h3>Customers served</h3></div>
            </div>
            <div className="business-insights-customer-grid">
              <CustomerMetric label="Total Customers" value={customers?.totalCustomers} />
              <CustomerMetric label="New Customers" value={customers?.newCustomers} />
              <CustomerMetric label="Existing Customers" value={customers?.existingCustomers} />
              <CustomerMetric label="New Customer" value={newPercentage} suffix="%" />
            </div>
            <div
              className="business-insights-customer-bar"
              aria-label={`${newPercentage}% new customers and ${existingPercentage}% existing customers`}
            >
              <span className="new" style={{ width: `${newPercentage}%` }} />
              <span className="existing" style={{ width: `${existingPercentage}%` }} />
            </div>
            <div className="business-insights-bar-key">
              <span><i className="new" />New</span>
              <span><i className="existing" />Existing</span>
            </div>
            <p className="business-insights-note">Includes identified billing customers only.</p>
          </article>

          <article className="business-insights-card category-insights-card">
            <div className="business-insights-card-heading category-heading">
              <LuChartNoAxesColumnIncreasing aria-hidden="true" />
              <div><span>Sales by Main Category</span><h3>{formatInsightsCurrency(categorySales?.totalSalesValue)}</h3></div>
            </div>
            {categorySales?.categories?.length ? (
              <div className="business-insights-category-list">
                {categorySales.categories.map((category) => {
                  const percentage = clampPercentage(category.contributionPercentage);
                  return (
                    <div className="business-insights-category" key={category.key}>
                      <div>
                        <strong title={category.name}>{category.name}</strong>
                        <span>{formatInsightsCurrency(category.salesAmount)} · {percentage.toLocaleString("en-IN")}%</span>
                      </div>
                      <div className="business-insights-category-track" aria-hidden="true">
                        <span style={{ width: `${percentage}%` }} />
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <p className="business-insights-empty">No completed sales in this period.</p>
            )}
            {categorySales?.reconciliation?.complete === false ? (
              <p className="business-insights-note warning">
                Some historical sales could not be fully attributed to menu categories.
              </p>
            ) : null}
          </article>
        </div>
      ) : null}
      {visibleStatus === "ready" && !selected ? (
        <p className="business-insights-state error">Business insights data is unavailable.</p>
      ) : null}
    </section>
  );
}
