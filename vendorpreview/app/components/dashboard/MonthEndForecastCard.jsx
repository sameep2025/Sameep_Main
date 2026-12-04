"use client";

import { useEffect, useRef, useState } from "react";
import { LuArrowRight, LuChevronDown, LuRefreshCw, LuTriangleAlert } from "react-icons/lu";
import { API_BASE_URL } from "../../../config";
import { getVendorAuthHeaders } from "../../utils/vendorAuth";
import { formatProfitLossCurrency, warningMessage } from "./profitLossUi.mjs";
import { calculateMonthEndForecast, getIstMonthContext } from "./monthEndForecast.mjs";

const REASON_MESSAGES = {
  INVALID_REPORTING_PERIOD: "The P&L reporting period is unavailable.",
  CURRENT_MONTH_REPORT_REQUIRED: "A current-month P&L report is required for this outlook.",
  FINANCIAL_FIELDS_MISSING: "Required P&L revenue values are unavailable.",
  FINANCIAL_RECONCILIATION_FAILED: "The financial totals could not be reconciled safely.",
  FORECAST_AMOUNT_OUT_OF_RANGE: "The forecast exceeds the supported amount range.",
};

export default function MonthEndForecastCard({ active, vendorId, onViewFullProfitLoss }) {
  const [refreshKey, setRefreshKey] = useState(0);
  const [state, setState] = useState({ status: "idle", vendorId: "", report: null, message: "" });
  const requestIdRef = useRef(0);

  useEffect(() => {
    if (!active || !vendorId) return undefined;
    const requestId = requestIdRef.current + 1;
    requestIdRef.current = requestId;
    const controller = new AbortController();
    const month = getIstMonthContext().monthKey;
    const params = new URLSearchParams({ vendorId: String(vendorId), month });
    fetch(`${API_BASE_URL}/api/vendor/dashboard/profit-loss?${params.toString()}`, {
      cache: "no-store",
      headers: getVendorAuthHeaders(vendorId),
      signal: controller.signal,
    })
      .then(async (response) => {
        const payload = await response.json().catch(() => ({}));
        if (!response.ok || payload?.success === false) {
          throw new Error(payload?.message || "Unable to load the month-end outlook");
        }
        return payload?.data;
      })
      .then((report) => {
        if (!controller.signal.aborted && requestIdRef.current === requestId) {
          setState({ status: "ready", vendorId: String(vendorId), report, message: "" });
        }
      })
      .catch((error) => {
        if (error?.name !== "AbortError" && requestIdRef.current === requestId) {
          setState({ status: "error", vendorId: String(vendorId), report: null, message: error.message });
        }
      });

    return () => controller.abort();
  }, [active, vendorId, refreshKey]);

  const visibleState = state.vendorId === String(vendorId || "")
    ? state
    : { status: "loading", vendorId: String(vendorId || ""), report: null, message: "" };
  const forecast = visibleState.status === "ready"
    ? calculateMonthEndForecast(visibleState.report)
    : null;
  const warnings = forecast?.warnings || [];
  const badgeLabel = forecast?.status === "READY" ? forecast.label : "Recorded Data";
  const refresh = () => {
    if (visibleState.status !== "loading") {
      setState((current) => ({ ...current, status: "loading" }));
      setRefreshKey((value) => value + 1);
    }
  };
  const viewFull = (
    <button type="button" className="admin-v2-forecast-link" onClick={onViewFullProfitLoss}>
      View Full P&amp;L <LuArrowRight aria-hidden="true" />
    </button>
  );

  return (
    <section className="admin-v2-forecast-card" aria-labelledby="monthly-financials-title">
      <header className="admin-v2-forecast-header">
        <div>
          <span>Recorded position and estimate</span>
          <h2 id="monthly-financials-title">Monthly Financials</h2>
        </div>
        <div className="admin-v2-forecast-actions">
          <span className="admin-v2-forecast-badge">{badgeLabel}</span>
          <button
            type="button"
            className="admin-v2-forecast-refresh"
            onClick={refresh}
            disabled={visibleState.status === "loading"}
            aria-label="Refresh month-end outlook"
          >
            <LuRefreshCw aria-hidden="true" />
          </button>
        </div>
      </header>

      {visibleState.status === "loading" || visibleState.status === "idle" ? (
        <p className="admin-v2-forecast-state">Loading monthly financials...</p>
      ) : null}

      {visibleState.status === "error" ? (
        <div className="admin-v2-forecast-unavailable" role="alert">
          <LuTriangleAlert aria-hidden="true" />
          <div><strong>Outlook unavailable</strong><p>{visibleState.message}</p>{viewFull}</div>
        </div>
      ) : null}

      {visibleState.status === "ready" && forecast?.status === "UNAVAILABLE" ? (
        <div className="admin-v2-forecast-unavailable">
          <LuTriangleAlert aria-hidden="true" />
          <div>
            <strong>Outlook unavailable</strong>
            <p>{REASON_MESSAGES[forecast.reason] || "Earned revenue is not complete enough to project safely."}</p>
            {warnings.length ? (
              <ul>{warnings.map((warning, index) => (
                <li key={`${warning.code || "warning"}-${index}`}>{warningMessage(warning, visibleState.report)}</li>
              ))}</ul>
            ) : null}
            {viewFull}
          </div>
        </div>
      ) : null}

      {visibleState.status === "ready" && forecast?.status === "READY" ? (
        <>
          <div className="admin-v2-financial-primary-grid">
            <div>
              <span>MTD Earned Revenue</span>
              <strong>{formatProfitLossCurrency(forecast.source.earnedRevenuePaise)}</strong>
            </div>
            <div>
              <span>Known Costs</span>
              <strong>{formatProfitLossCurrency(forecast.knownCostsPaise)}</strong>
            </div>
            <div className={`current-profit-loss ${forecast.currentTone}`}>
              <span>Current P&amp;L <small>(Recorded Data)</small></span>
              <strong>{formatProfitLossCurrency(forecast.currentProfitLossPaise)}</strong>
            </div>
          </div>

          <div className="admin-v2-financial-cost-grid" aria-label="Known cost breakdown">
            <div><span>Full Monthly Salaries</span><strong>{forecast.availability.fullMonthlySalaryPaise
              ? formatProfitLossCurrency(forecast.source.fullMonthlySalaryPaise)
              : "Not available"}</strong></div>
            <div><span>Recorded Operating Expenses</span><strong>{forecast.availability.operatingExpensesPaise
              ? formatProfitLossCurrency(forecast.source.operatingExpensesPaise)
              : "Not available"}</strong></div>
            <div><span>Known Inventory Consumption Cost</span><strong>{forecast.availability.knownInventoryCostPaise
              ? formatProfitLossCurrency(forecast.source.knownInventoryCostPaise)
              : "Not available"}</strong></div>
            {forecast.source.estimatedIncentivePaise > 0 ? (
              <div><span>Current Estimated Incentives</span><strong>{formatProfitLossCurrency(forecast.source.estimatedIncentivePaise)}</strong></div>
            ) : null}
          </div>

          <div className="admin-v2-financial-projection-row">
            <div><span>Projected Month-End Revenue</span><strong>{formatProfitLossCurrency(forecast.projectedEarnedRevenuePaise)}</strong></div>
            <div className={forecast.tone}><span>Projected Month-End P&amp;L</span><strong>{formatProfitLossCurrency(forecast.projectedProfitLossPaise)}</strong></div>
            <small>Estimates based on recorded costs</small>
          </div>

          <p className="admin-v2-forecast-period">{forecast.context.monthLabel} · As of {forecast.context.asOfDate}</p>

          <details className="admin-v2-forecast-details">
            <summary>Warnings &amp; assumptions <LuChevronDown aria-hidden="true" /></summary>
            <div>
              <p>
                <span>Projected known inventory cost{forecast.inventoryIncomplete ? " (known portion only)" : ""}</span>
                <strong>{forecast.availability.knownInventoryCostPaise
                  ? `-${formatProfitLossCurrency(forecast.projectedInventoryCostPaise)}`
                  : "Not available"}</strong>
              </p>
              <p><span>Projected margin</span><strong>{forecast.projectedMarginPercent === null ? "Not available" : `${forecast.projectedMarginPercent}%`}</strong></p>
              {forecast.unknownCostMovementCount !== null && forecast.unknownCostMovementCount > 0 ? (
                <p><span>Inventory movements with unknown cost</span><strong>{forecast.unknownCostMovementCount.toLocaleString("en-IN")}</strong></p>
              ) : null}
              <small>Only recorded or configured costs are included. Missing costs are excluded, not treated as confirmed zero. Future operating expenses and future incentive liabilities are not projected.</small>
              {forecast.context.earlyMonth ? (
                <p className="admin-v2-forecast-volatility"><LuTriangleAlert aria-hidden="true" /> Early-month estimates can change significantly as more activity is recorded.</p>
              ) : null}
              {warnings.length ? (
                <ul>{warnings.map((warning, index) => (
                  <li key={`${warning.code || "warning"}-${index}`}>{warningMessage(warning, visibleState.report)}</li>
                ))}</ul>
              ) : null}
            </div>
          </details>
          <div className="admin-v2-forecast-footer">{viewFull}</div>
        </>
      ) : null}
    </section>
  );
}
