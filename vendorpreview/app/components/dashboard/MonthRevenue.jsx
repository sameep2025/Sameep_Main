"use client";

import { useEffect, useState } from "react";
import { API_BASE_URL } from "../../../config";
import RevenueSnapshot from "./RevenueSnapshot";
import StaffPerformanceList from "./StaffPerformanceList";
import RetailSalesPerformance from "./RetailSalesPerformance";
import StylistReconciliationWarning from "./StylistReconciliationWarning";
import PrepaidRevenueSummary from "./PrepaidRevenueSummary";
import CancelledBills from "./CancelledBills";
import {
  createCompleteStylistReconciliation,
  normalizeStylistPerformanceResponse,
} from "./stylistReconciliation.mjs";
import { getIstMonthToDateRange } from "./revenueDateRanges.mjs";
import { calculateRevenueAverages, getMonthKey } from "./revenueAnalytics.mjs";
import RevenuePeriodAnalytics from "./RevenuePeriodAnalytics";
import { getVendorAuthHeaders } from "../../utils/vendorAuth";
import { mergeUpcomingPlansIntoPerformanceRows } from "./staffPerformancePresentation.mjs";
import "./RevenuePanels.css";

const currencyFmt = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  maximumFractionDigits: 0,
});
const averageCurrencyFmt = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

function getNumber(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function getMonthSnapshotFileName() {
  const date = new Date();
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  return `ynot-revenue-report-${year}-${month}.png`;
}

function createEmptyRevenueSummary() {
  return {
    totalBills: 0,
    billValue: 0,
    salesRevenue: 0,
    discountsGiven: 0,
    rewardsRedeemed: 0,
    netCollected: 0,
    paymentCollections: 0,
    totalOutstanding: 0,
    onlineCollected: 0,
    cashCollected: 0,
    cardCollected: 0,
    notRecordedCollected: 0,
    totalDistributed: 0,
    prepaidReporting: {},
  };
}

function normalizeRevenueSummary(source) {
  const summary = source || {};
  return {
    totalBills: getNumber(summary.totalBills),
    billValue: getNumber(summary.billValue),
    salesRevenue: getNumber(summary.salesRevenue ?? summary.netBillValue),
    discountsGiven: getNumber(summary.discountsGiven),
    rewardsRedeemed: getNumber(summary.rewardsRedeemed),
    paymentCollections: getNumber(summary.paymentCollections ?? summary.netCollected),
    netCollected: getNumber(summary.paymentCollections ?? summary.netCollected),
    totalOutstanding: getNumber(summary.totalOutstanding),
    onlineCollected: getNumber(summary.onlineCollected),
    cashCollected: getNumber(summary.cashCollected),
    cardCollected: getNumber(summary.cardCollected),
    notRecordedCollected: getNumber(summary.notRecordedCollected),
    totalDistributed: getNumber(summary.pointsDistributed),
    prepaidReporting: summary.prepaidReporting || {},
  };
}

export default function MonthRevenue({
  vendorId,
  businessName = "Your Business",
  hrEnabled = true,
  hrLabelSingular = "Stylist",
  hrPerformanceTitle = "Stylist Performance",
}) {
  const [activeSection, setActiveSection] = useState("revenue");
  const [summary, setSummary] = useState(() => createEmptyRevenueSummary());
  const [loading, setLoading] = useState(true);
  const [stylists, setStylists] = useState([]);
  const [retailSales, setRetailSales] = useState([]);
  const [stylistReconciliation, setStylistReconciliation] = useState(
    createCompleteStylistReconciliation
  );
  const [loadingStylists, setLoadingStylists] = useState(true);
  const [showSnapshot, setShowSnapshot] = useState(false);
  const monthAverages = calculateRevenueAverages({
    grossBillValue: summary.billValue,
    netCollected: summary.netCollected,
    completedBills: summary.totalBills,
  });
  const reportingRange = getIstMonthToDateRange();
  const monthLabel = new Date().toLocaleDateString("en-IN", {
    month: "long",
    year: "numeric",
    timeZone: "Asia/Kolkata",
  });

  useEffect(() => {
    if (!hrEnabled && activeSection === "stylists") {
      setActiveSection("revenue");
    }
  }, [hrEnabled, activeSection]);

  useEffect(() => {
    if (!vendorId) {
      setSummary(createEmptyRevenueSummary());
      setLoading(false);
      setStylists([]);
      setRetailSales([]);
      setStylistReconciliation(createCompleteStylistReconciliation());
      setLoadingStylists(false);
      return;
    }

    let cancelled = false;

    const loadRevenue = async () => {
      try {
        setLoading(true);
        const { from, to } = getIstMonthToDateRange();
        const query = `vendorId=${encodeURIComponent(vendorId)}&from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`;
        const summaryRes = await fetch(`${API_BASE_URL}/api/vendor/dashboard/bills-summary?${query}`, {
          cache: "no-store",
          headers: getVendorAuthHeaders(vendorId),
        });

        if (!summaryRes.ok) {
          throw new Error("Failed to load month revenue");
        }

        const summaryJson = await summaryRes.json();

        if (!cancelled) {
          setSummary(normalizeRevenueSummary(summaryJson?.data));
        }
      } catch (error) {
        console.error("Failed to fetch month revenue", error);
        if (!cancelled) {
          setSummary(createEmptyRevenueSummary());
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    };

    const loadStylists = async () => {
      if (!hrEnabled) {
        if (!cancelled) {
          setStylists([]);
          setRetailSales([]);
          setStylistReconciliation(createCompleteStylistReconciliation());
          setLoadingStylists(false);
        }
        return;
      }

      try {
        setLoadingStylists(true);
        const headers = getVendorAuthHeaders(vendorId);
        const [res, resourcesRes] = await Promise.all([
          fetch(
            `${API_BASE_URL}/api/vendor/dashboard/stylist-performance?vendorId=${encodeURIComponent(vendorId)}&range=mtd`,
            { cache: "no-store", headers }
          ),
          fetch(
            `${API_BASE_URL}/api/vendor-resources?vendorId=${encodeURIComponent(vendorId)}`,
            { cache: "no-store", headers }
          ).catch(() => null),
        ]);

        if (!res.ok) {
          throw new Error(`Failed to load ${hrLabelSingular.toLowerCase()} performance`);
        }

        const json = await res.json();
        const normalized = normalizeStylistPerformanceResponse(json);
        const resources = resourcesRes?.ok ? await resourcesRes.json() : [];

        if (!cancelled) {
          setStylists(mergeUpcomingPlansIntoPerformanceRows(normalized.data, resources));
          setRetailSales(normalized.retailSales);
          setStylistReconciliation(normalized.reconciliation);
        }
      } catch (error) {
        console.error(`Failed to fetch ${hrLabelSingular.toLowerCase()} performance`, error);
        if (!cancelled) {
          setStylists([]);
          setRetailSales([]);
          setStylistReconciliation(createCompleteStylistReconciliation());
        }
      } finally {
        if (!cancelled) {
          setLoadingStylists(false);
        }
      }
    };

    loadRevenue();
    loadStylists();

    return () => {
      cancelled = true;
    };
  }, [vendorId, hrEnabled, hrLabelSingular]);

  return (
    <section className="revenue-panel">
      <RevenueSnapshot
        isOpen={showSnapshot}
        onClose={() => setShowSnapshot(false)}
        businessName={businessName}
        title={`${new Date().toLocaleDateString("en-IN", {
          month: "long",
          year: "numeric",
        })} Revenue Summary`}
        periodLabel={`As of ${new Date().toLocaleDateString("en-IN", {
          day: "2-digit",
          month: "long",
          year: "numeric",
        })}`}
        summary={summary}
        fileName={getMonthSnapshotFileName()}
      />

      <div className="revenue-panel-header revenue-context-header">
        <div>
          <div className="revenue-panel-title">This Month Revenue — {monthLabel}</div>
          <div className="revenue-panel-subtitle">Sales revenue, collections and completed bills for the current month.</div>
        </div>
        {activeSection === "revenue" ? (
          <button type="button" className="revenue-snapshot-trigger" onClick={() => setShowSnapshot(true)}>
            Revenue Snapshot
          </button>
        ) : null}
      </div>
      <div className="revenue-panel-tabs">
        <button
          type="button"
          className={`revenue-panel-tab ${activeSection === "revenue" ? "active" : ""}`}
          onClick={() => setActiveSection("revenue")}
        >
          Revenue
        </button>
        {hrEnabled ? (
          <button
            type="button"
            className={`revenue-panel-tab ${activeSection === "stylists" ? "active" : ""}`}
            onClick={() => setActiveSection("stylists")}
          >
            {hrPerformanceTitle}
          </button>
        ) : null}
        <button
          type="button"
          className={`revenue-panel-tab ${activeSection === "cancelled" ? "active" : ""}`}
          onClick={() => setActiveSection("cancelled")}
        >
          Cancelled Bills
        </button>
      </div>

      {activeSection === "revenue" ? (
        loading ? (
          <div className="revenue-panel-loading">Loading monthly revenue...</div>
        ) : (
          <>
            <div className="revenue-panel-stat-grid">
              <div className="revenue-panel-stat-card">
                <div className="revenue-panel-stat-label">Sales Revenue</div>
                <div className="revenue-panel-stat-value">
                  {currencyFmt.format(summary.salesRevenue || 0)}
                </div>
              </div>
              <div className="revenue-panel-stat-card">
                <div className="revenue-panel-stat-label">Discounts Given</div>
                <div className="revenue-panel-stat-value">
                  {currencyFmt.format(summary.discountsGiven || 0)}
                </div>
              </div>
              <div className="revenue-panel-stat-card">
                <div className="revenue-panel-stat-label">Rewards Redeemed</div>
                <div className="revenue-panel-stat-value">
                  {currencyFmt.format(summary.rewardsRedeemed || 0)}
                </div>
              </div>
              <div className="revenue-panel-stat-card">
                <div className="revenue-panel-stat-label">Payment Collections</div>
                <div className="revenue-panel-stat-value">
                  {currencyFmt.format(summary.paymentCollections || 0)}
                </div>
              </div>
              <div className="revenue-panel-stat-card">
                <div className="revenue-panel-stat-label">Total Outstanding · All dates</div>
                <div className="revenue-panel-stat-value">
                  {currencyFmt.format(summary.totalOutstanding || 0)}
                </div>
              </div>
              <div className="revenue-panel-stat-card">
                <div className="revenue-panel-stat-label">Bills This Month</div>
                <div className="revenue-panel-stat-value">{summary.totalBills}</div>
              </div>
              <div className="revenue-panel-stat-card">
                <div className="revenue-panel-stat-label">Points Distributed</div>
                <div className="revenue-panel-stat-value">{summary.totalDistributed}</div>
              </div>
              <div className="revenue-panel-stat-card">
                <div className="revenue-panel-stat-label">Average Bill Value</div>
                <div className="revenue-panel-stat-value">{averageCurrencyFmt.format(monthAverages.averageBillValue)}</div>
              </div>
              <div className="revenue-panel-stat-card">
                <div className="revenue-panel-stat-label">Average Collection</div>
                <div className="revenue-panel-stat-value">{averageCurrencyFmt.format(monthAverages.averageCollection)}</div>
              </div>
            </div>

            <PrepaidRevenueSummary reporting={summary.prepaidReporting} />

            <div className="revenue-panel-payment-breakdown">
              <div className="revenue-panel-payment-title">Payment Breakdown</div>
              <div className="revenue-panel-payment-row">
                <span>UPI / Online</span>
                <strong>{currencyFmt.format(summary.onlineCollected || 0)}</strong>
              </div>
              <div className="revenue-panel-payment-row">
                <span>Cash</span>
                <strong>{currencyFmt.format(summary.cashCollected || 0)}</strong>
              </div>
              <div className="revenue-panel-payment-row">
                <span>Card</span>
                <strong>{currencyFmt.format(summary.cardCollected || 0)}</strong>
              </div>
              <div className="revenue-panel-payment-row">
                <span>Not Recorded</span>
                <strong>{currencyFmt.format(summary.notRecordedCollected || 0)}</strong>
              </div>
            </div>

            <div className="revenue-panel-section">
              <RevenuePeriodAnalytics
                vendorId={vendorId}
                monthKey={getMonthKey()}
                periodLabel={new Date().toLocaleDateString("en-IN", { month: "long", year: "numeric", timeZone: "Asia/Kolkata" })}
                defaultChartType="line"
              />
            </div>
          </>
        )
      ) : activeSection === "cancelled" ? (
        <CancelledBills
          vendorId={vendorId}
          from={reportingRange.from}
          to={reportingRange.to}
          periodLabel={monthLabel}
        />
      ) : (
        <div className="revenue-panel-section">
          <div className="revenue-panel-section-title">{hrPerformanceTitle}</div>
          <StylistReconciliationWarning reconciliation={stylistReconciliation} />
          {loadingStylists ? (
            <div className="revenue-panel-loading">{`Loading ${hrLabelSingular.toLowerCase()} performance...`}</div>
          ) : stylists.length === 0 ? (
            <div className="revenue-panel-empty">
              {stylistReconciliation.complete
                ? `No ${hrLabelSingular.toLowerCase()} performance data available for this month.`
                : `No reconciled ${hrLabelSingular.toLowerCase()} performance data is available for this month.`}
            </div>
          ) : (
            <StaffPerformanceList rows={stylists} fallbackLabel={hrLabelSingular} />
          )}
          <RetailSalesPerformance rows={retailSales} />
        </div>
      )}
    </section>
  );
}
