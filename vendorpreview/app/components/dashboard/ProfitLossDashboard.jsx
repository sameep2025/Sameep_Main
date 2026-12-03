"use client";

import { useEffect, useState } from "react";
import { FiAlertTriangle, FiRefreshCw, FiTrendingDown, FiTrendingUp } from "react-icons/fi";
import { API_BASE_URL } from "../../../config";
import { getVendorAuthHeaders } from "../../utils/vendorAuth";
import {
  formatProfitLossCurrency,
  getProfitLossMonthKey,
  warningMessage,
} from "./profitLossUi.mjs";
import "./RevenuePanels.css";
import "./ProfitLossDashboard.css";

const EMPTY_REPORT = {
  period: {},
  revenue: { earnedRevenuePaise: 0, completedBillCount: 0 },
  inventory: { knownInventoryCostPaise: 0 },
  staff: { fullMonthlySalaryPaise: 0, estimatedIncentivePaise: 0, missingSalaryStaff: [] },
  expenses: { totalAmountPaise: 0, categories: [] },
  result: { estimatedProfitLossPaise: 0, estimatedMarginPercent: null, status: "COMPLETE_ESTIMATE" },
  warnings: [],
};

export default function ProfitLossDashboard({ vendorId }) {
  const [month, setMonth] = useState(getProfitLossMonthKey());
  const [report, setReport] = useState(EMPTY_REPORT);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [refreshKey, setRefreshKey] = useState(0);

  useEffect(() => {
    if (!vendorId) return undefined;
    const controller = new AbortController();
    const query = new URLSearchParams({ vendorId: String(vendorId), month });
    fetch(`${API_BASE_URL}/api/vendor/dashboard/profit-loss?${query}`, {
      cache: "no-store",
      signal: controller.signal,
      headers: getVendorAuthHeaders(vendorId),
    })
      .then(async (response) => {
        const payload = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(payload?.message || "Unable to load profit and loss");
        return payload;
      })
      .then((payload) => setReport(payload.data || EMPTY_REPORT))
      .catch((requestError) => {
        if (requestError.name !== "AbortError") setError(requestError.message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [vendorId, month, refreshKey]);

  const changeMonth = (event) => {
    setLoading(true);
    setError("");
    setMonth(event.target.value);
  };

  const refreshReport = () => {
    setLoading(true);
    setError("");
    setRefreshKey((value) => value + 1);
  };

  const profit = Number(report.result?.estimatedProfitLossPaise || 0);
  const incomplete = report.result?.status === "INCOMPLETE_ESTIMATE";
  const costs = [
    { label: "Inventory Cost", value: report.inventory?.knownInventoryCostPaise || 0 },
    { label: "Full Monthly Salaries", value: report.staff?.fullMonthlySalaryPaise || 0 },
    { label: "Estimated Incentives", value: report.staff?.estimatedIncentivePaise || 0 },
    { label: "Operating Expenses", value: report.expenses?.totalAmountPaise || 0 },
  ];

  return (
    <section className="revenue-panel profit-loss-panel">
      <header className="profit-loss-header">
        <div>
          <div className="revenue-panel-title">Estimated Profit &amp; Loss</div>
          <div className="revenue-panel-subtitle">
            Revenue and recognized costs for the selected month. This is not a future-sales forecast.
          </div>
        </div>
        <div className="profit-loss-filter">
          <label htmlFor="profit-loss-month">Month</label>
          <input
            id="profit-loss-month"
            type="month"
            max={getProfitLossMonthKey()}
            value={month}
            onChange={changeMonth}
          />
          <button type="button" onClick={refreshReport} aria-label="Refresh report">
            <FiRefreshCw />
          </button>
        </div>
      </header>

      {error ? <div className="profit-loss-error" role="alert">{error}</div> : null}
      {loading ? (
        <div className="revenue-panel-loading">Loading estimated profit and loss...</div>
      ) : (
        <>
          <div className={`profit-loss-position ${profit < 0 ? "loss" : "profit"} ${incomplete ? "incomplete" : ""}`}>
            <div className="profit-loss-position-icon">
              {profit < 0 ? <FiTrendingDown /> : <FiTrendingUp />}
            </div>
            <div>
              <span>{report.result?.label || "Estimated Profit or Loss"}</span>
              <strong>{formatProfitLossCurrency(profit)}</strong>
              <small>{incomplete ? "Incomplete Estimate" : profit < 0 ? "Estimated Loss" : "Estimated Profit"}</small>
            </div>
            <div className="profit-loss-margin">
              <span>Margin</span>
              <strong>
                {report.result?.estimatedMarginPercent === null
                  ? "Not available"
                  : `${report.result.estimatedMarginPercent}%`}
              </strong>
            </div>
          </div>

          <div className="profit-loss-summary-grid">
            <article>
              <span>Revenue excluding GST</span>
              <strong>{formatProfitLossCurrency(report.revenue?.earnedRevenuePaise)}</strong>
              <small>{report.revenue?.completedBillCount || 0} completed bills</small>
            </article>
            {costs.map((cost) => (
              <article key={cost.label}>
                <span>{cost.label}</span>
                <strong>-{formatProfitLossCurrency(cost.value)}</strong>
              </article>
            ))}
          </div>

          <div className="profit-loss-breakdown">
            <div><span>Revenue excluding GST</span><strong>{formatProfitLossCurrency(report.revenue?.earnedRevenuePaise)}</strong></div>
            {costs.map((cost) => (
              <div key={cost.label}><span>{cost.label}</span><strong>-{formatProfitLossCurrency(cost.value)}</strong></div>
            ))}
            <div className="total"><span>{report.result?.label || "Estimated Position"}</span><strong>{formatProfitLossCurrency(profit)}</strong></div>
          </div>

          {report.expenses?.categories?.length ? (
            <div className="profit-loss-expenses">
              <h3>Operating expenses by category</h3>
              <div>
                {report.expenses.categories.map((category) => (
                  <span key={category.categoryId}>
                    {category.categoryName} <strong>{formatProfitLossCurrency(category.totalAmountPaise)}</strong>
                  </span>
                ))}
              </div>
            </div>
          ) : null}

          {report.warnings?.length ? (
            <div className="profit-loss-warnings">
              <h3><FiAlertTriangle /> Please note</h3>
              {report.warnings.map((warning, index) => (
                <p key={`${warning.code}-${index}`}>{warningMessage(warning, report)}</p>
              ))}
            </div>
          ) : null}
        </>
      )}
    </section>
  );
}

