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
import { getIstTodayRange } from "./revenueDateRanges.mjs";
import { getVendorAuthHeaders } from "../../utils/vendorAuth";
import {
  mergeMonthlyIncentivesIntoPeriodRows,
  mergeUpcomingPlansIntoPerformanceRows,
} from "./staffPerformancePresentation.mjs";
import { formatBillingOperator } from "./billingOperatorPresentation.mjs";
import "./TodayRevenue.css";

const currencyFmt = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  maximumFractionDigits: 0,
});

function formatDateTime(value) {
  if (!value) return "-";

  const date = new Date(value);
  return date.toLocaleString("en-IN", {
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  });
}

function formatItemMeta(item) {
  const parts = [];

  if (Number(item?.qty || 0) > 0) {
    parts.push(`Qty ${item.qty}`);
  }

  if (Array.isArray(item?.nodePath) && item.nodePath.length > 0) {
    parts.push(item.nodePath.join(" / "));
  }

  return parts.join(" • ");
}

function formatItemResource(item) {
  return String(item?.resourceName || "").trim();
}

function getNumber(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function hasAmount(value) {
  return typeof value === "number" && Number.isFinite(value);
}

function formatNegativeCurrency(value) {
  return `-${currencyFmt.format(Math.abs(getNumber(value)))}`;
}

function getMembershipDiscountLabel(bill) {
  const planName = String(bill?.membership?.planName || "Membership").trim();
  const percentage = getNumber(bill?.membership?.discountPercentage);
  const suffix = percentage > 0 ? ` (${percentage}%)` : "";
  return `Membership Discount — ${planName}${suffix}`;
}

function getManualDiscountLabel(bill) {
  const percentage = getNumber(bill?.manualDiscountPercent);
  const suffix = percentage > 0 ? ` (${percentage}%)` : "";
  return `Additional Manual Discount${suffix}`;
}

function hasMembershipDiscountBreakdown(bill) {
  return getNumber(bill?.membershipDiscountAmount) > 0;
}

function getBillFinancials(bill) {
  const billValue = getNumber(bill?.billValue ?? bill?.grossAmount ?? bill?.netBillValue ?? bill?.total);
  const netBillValue = getNumber(bill?.netBillValue ?? bill?.total);
  const rewardsRedeemedValue = getNumber(bill?.rewardsRedeemedValue ?? bill?.redeemed);
  const netCollected = getNumber(
    bill?.netCollected ?? Math.max(netBillValue - rewardsRedeemedValue, 0)
  );

  return {
    discountAmount: hasAmount(bill?.discountAmount) ? getNumber(bill.discountAmount) : null,
    billValue,
    netBillValue,
    rewardsRedeemedValue,
    netCollected: Math.max(netCollected, 0),
  };
}

function getPaymentModeLabel(bill) {
  if (bill?.paymentMode === "SPLIT" && bill?.paymentBreakdown) {
    return [
      Number(bill.paymentBreakdown.cashAmountPaise) > 0
        ? `Cash ${currencyFmt.format(Number(bill.paymentBreakdown.cashAmountPaise) / 100)}` : "",
      Number(bill.paymentBreakdown.onlineAmountPaise) > 0
        ? `Online ${currencyFmt.format(Number(bill.paymentBreakdown.onlineAmountPaise) / 100)}` : "",
      Number(bill.paymentBreakdown.cardAmountPaise) > 0
        ? `Card ${currencyFmt.format(Number(bill.paymentBreakdown.cardAmountPaise) / 100)}` : "",
    ].filter(Boolean).join(" + ") || "Split Payment";
  }
  if (bill?.paymentModeLabel) return bill.paymentModeLabel;
  if (bill?.paymentMode === "ONLINE") return "Online";
  if (bill?.paymentMode === "CASH") return "Cash";
  if (bill?.paymentMode === "CARD") return "Card";
  if (bill?.paymentMode === "SPLIT") return "Split Payment";
  return "Not Recorded";
}

function getTodaySnapshotFileName() {
  const date = new Date();
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `ynot-revenue-report-${year}-${month}-${day}.png`;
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
    pointsDistributed: 0,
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
    pointsDistributed: getNumber(summary.pointsDistributed),
    prepaidReporting: summary.prepaidReporting || {},
  };
}

function TodayRevenue({
  vendorId,
  onBack,
  embedded = false,
  businessName = "Your Business",
  hrEnabled = true,
  hrLabelSingular = "Stylist",
  hrPerformanceTitle = "Stylist Performance",
}) {
  const [activeSection, setActiveSection] = useState("revenue");
  const [bills, setBills] = useState([]);
  const [summary, setSummary] = useState(() => createEmptyRevenueSummary());
  const [stylists, setStylists] = useState([]);
  const [retailSales, setRetailSales] = useState([]);
  const [stylistReconciliation, setStylistReconciliation] = useState(
    createCompleteStylistReconciliation
  );
  const [loadingRevenue, setLoadingRevenue] = useState(true);
  const [loadingStylists, setLoadingStylists] = useState(true);
  const [expandedBills, setExpandedBills] = useState({});
  const [showSnapshot, setShowSnapshot] = useState(false);

  useEffect(() => {
    if (!hrEnabled && activeSection === "stylists") {
      setActiveSection("revenue");
    }
  }, [hrEnabled, activeSection]);

  useEffect(() => {
    if (!vendorId) {
      setBills([]);
      setSummary(createEmptyRevenueSummary());
      setStylists([]);
      setRetailSales([]);
      setStylistReconciliation(createCompleteStylistReconciliation());
      setLoadingRevenue(false);
      setLoadingStylists(false);
      return;
    }

    let cancelled = false;

    const loadRevenue = async () => {
      try {
        setLoadingRevenue(true);
        const { from, to } = getIstTodayRange();
        const query = `vendorId=${encodeURIComponent(vendorId)}&from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`;
        const [summaryRes, billsRes] = await Promise.all([
          fetch(`${API_BASE_URL}/api/vendor/dashboard/bills-summary?${query}`, {
            cache: "no-store",
            headers: getVendorAuthHeaders(vendorId),
          }),
          fetch(`${API_BASE_URL}/api/vendor/dashboard/bills?${query}`, {
            cache: "no-store",
            headers: getVendorAuthHeaders(vendorId),
          }),
        ]);

        if (!summaryRes.ok || !billsRes.ok) {
          throw new Error("Failed to load today's revenue");
        }

        const summaryJson = await summaryRes.json();
        const billsJson = await billsRes.json();
        const rawBills = Array.isArray(billsJson)
          ? billsJson
          : Array.isArray(billsJson?.data)
            ? billsJson.data
            : [];

        const filteredBills = rawBills.filter(
          (bill) =>
            Array.isArray(bill?.items) &&
            bill.items.length > 0 &&
            Number(bill?.total || 0) > 0
        );

        if (!cancelled) {
          setSummary(normalizeRevenueSummary(summaryJson?.data));
          setBills(filteredBills);
        }
      } catch (err) {
        console.error("Failed to fetch today's bills", err);
        if (!cancelled) {
          setSummary(createEmptyRevenueSummary());
          setBills([]);
        }
      } finally {
        if (!cancelled) {
          setLoadingRevenue(false);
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
        const performanceUrl = `${API_BASE_URL}/api/vendor/dashboard/stylist-performance?vendorId=${encodeURIComponent(vendorId)}`;
        const [res, monthlyRes, resourcesRes] = await Promise.all([
          fetch(`${performanceUrl}&range=today`, { cache: "no-store", headers }),
          fetch(`${performanceUrl}&range=mtd`, { cache: "no-store", headers }).catch(() => null),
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
        const monthly = monthlyRes?.ok
          ? normalizeStylistPerformanceResponse(await monthlyRes.json())
          : { data: [] };
        const resources = resourcesRes?.ok ? await resourcesRes.json() : [];
        const rowsWithMonthlyTargets = mergeMonthlyIncentivesIntoPeriodRows(
          normalized.data,
          monthly.data
        );

        if (!cancelled) {
          setStylists(mergeUpcomingPlansIntoPerformanceRows(rowsWithMonthlyTargets, resources));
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

  useEffect(() => {
    setExpandedBills(
      bills.reduce((acc, bill) => {
        const key = bill.billId || `${bill.phone}-${bill.createdAt}`;
        acc[key] = true;
        return acc;
      }, {})
    );
  }, [bills]);

  const toggleBill = (billKey) => {
    setExpandedBills((prev) => ({
      ...prev,
      [billKey]: !prev[billKey],
    }));
  };

  const reportingRange = getIstTodayRange();
  const todayLabel = new Date().toLocaleDateString("en-IN", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "Asia/Kolkata",
  });

  return (
    <div className={`today-revenue-page ${embedded ? "today-revenue-page-embedded" : ""}`}>
      <RevenueSnapshot
        isOpen={showSnapshot}
        onClose={() => setShowSnapshot(false)}
        businessName={businessName}
        title="Today's Revenue Summary"
        periodLabel={new Date().toLocaleDateString("en-IN", {
          day: "2-digit",
          month: "long",
          year: "numeric",
        })}
        summary={summary}
        fileName={getTodaySnapshotFileName()}
      />

      {!embedded ? (
        <div className="today-revenue-header">
          {onBack ? (
            <button type="button" onClick={onBack} className="today-revenue-back-btn">
              Back
            </button>
          ) : null}
          <div>
            <div className="today-revenue-title">Today&apos;s Revenue — {todayLabel}</div>
            <div className="today-revenue-subtitle">
              Today&apos;s billing summary and bill-wise revenue details.
            </div>
          </div>
        </div>
      ) : null}

      {embedded ? (
        <div className="revenue-context-header">
          <div>
            <div className="today-revenue-title">Today&apos;s Revenue — {todayLabel}</div>
            <div className="today-revenue-subtitle">Sales revenue, collections and bill activity for today.</div>
          </div>
          {activeSection === "revenue" ? (
            <button type="button" className="revenue-snapshot-trigger" onClick={() => setShowSnapshot(true)}>
              Revenue Snapshot
            </button>
          ) : null}
        </div>
      ) : null}

      <div className="today-revenue-tabs">
        <button
          type="button"
          className={`today-revenue-tab ${activeSection === "revenue" ? "active" : ""}`}
          onClick={() => setActiveSection("revenue")}
        >
          Revenue
        </button>
        {hrEnabled ? (
          <button
            type="button"
            className={`today-revenue-tab ${activeSection === "stylists" ? "active" : ""}`}
            onClick={() => setActiveSection("stylists")}
          >
            {hrPerformanceTitle}
          </button>
        ) : null}
        <button
          type="button"
          className={`today-revenue-tab ${activeSection === "cancelled" ? "active" : ""}`}
          onClick={() => setActiveSection("cancelled")}
        >
          Cancelled Bills
        </button>
      </div>

      {activeSection === "revenue" ? (
        loadingRevenue ? (
          <div className="today-revenue-loading">
            <div className="today-revenue-spinner" />
          </div>
        ) : (
          <>
            <div className="today-revenue-section-title">Revenue</div>
            <div className="today-revenue-summary-grid">
              {[
                { label: "Sales Revenue", value: currencyFmt.format(summary.salesRevenue || 0) },
                { label: "Discounts Given", value: currencyFmt.format(summary.discountsGiven || 0) },
                { label: "Rewards Redeemed", value: currencyFmt.format(summary.rewardsRedeemed || 0) },
                { label: "Payment Collections", value: currencyFmt.format(summary.paymentCollections || 0) },
                { label: "Total Outstanding · All dates", value: currencyFmt.format(summary.totalOutstanding || 0) },
                { label: "Total Bills", value: summary.totalBills },
              ].map((card) => (
                <div key={card.label} className="today-revenue-summary-card">
                  <div className="today-revenue-summary-label">{card.label}</div>
                  <div className="today-revenue-summary-value">{card.value}</div>
                </div>
              ))}
            </div>

            <PrepaidRevenueSummary reporting={summary.prepaidReporting} />

            <div className="today-revenue-payment-breakdown">
              <div className="today-revenue-payment-title">Payment Breakdown</div>
              <div className="today-revenue-payment-row">
                <span>UPI / Online</span>
                <strong>{currencyFmt.format(summary.onlineCollected || 0)}</strong>
              </div>
              <div className="today-revenue-payment-row">
                <span>Cash</span>
                <strong>{currencyFmt.format(summary.cashCollected || 0)}</strong>
              </div>
              <div className="today-revenue-payment-row">
                <span>Card</span>
                <strong>{currencyFmt.format(summary.cardCollected || 0)}</strong>
              </div>
              <div className="today-revenue-payment-row">
                <span>Not Recorded</span>
                <strong>{currencyFmt.format(summary.notRecordedCollected || 0)}</strong>
              </div>
            </div>

            <div className="today-revenue-section-title">Bill List</div>
            {bills.length === 0 ? (
              <div className="today-revenue-empty">
                No valid bills found for today.
              </div>
            ) : (
              <div className="today-revenue-bills">
                {bills.map((bill) => {
                  const billKey = bill.billId || `${bill.phone}-${bill.createdAt}`;
                  const isExpanded = expandedBills[billKey] !== false;
                  const financials = getBillFinancials(bill);
                  const showDiscountBreakdown = hasMembershipDiscountBreakdown(bill);
                  const manualDiscountAmount = getNumber(bill.additionalManualDiscountAmount);
                  const totalDiscountAmount = getNumber(
                    bill.totalSavings ?? financials.discountAmount ?? 0
                  );

                  return (
                  <div key={billKey} className="today-revenue-bill-card">
                    <div className="today-revenue-bill-header">
                      <div className="today-revenue-bill-main">
                        <div className="today-revenue-bill-id">
                          Bill #{String(bill.billId || "").slice(0, 8)}
                        </div>
                        <div className="today-revenue-bill-phone">
                          {bill.customerLabel || bill.phone || "Walk-in"} • {formatDateTime(bill.createdAt)}
                        </div>
                        <div className="today-revenue-bill-phone">
                          Billed By: {formatBillingOperator(bill.billedBy)}
                        </div>
                        <div className="today-revenue-bill-chip-row">
                          <span className="today-revenue-bill-chip">
                            Bill Value {currencyFmt.format(financials.billValue)}
                          </span>
                          {financials.discountAmount !== null ? (
                            <span className="today-revenue-bill-chip">
                              Discount {currencyFmt.format(financials.discountAmount)}
                            </span>
                          ) : null}
                          <span className="today-revenue-bill-chip">
                            Redeemed {currencyFmt.format(financials.rewardsRedeemedValue)}
                          </span>
                          <span className="today-revenue-bill-chip">
                            Collected {currencyFmt.format(financials.netCollected)}
                          </span>
                          <span className="today-revenue-bill-chip">
                            Payment {getPaymentModeLabel(bill)}
                          </span>
                          <span className="today-revenue-bill-chip">Earned {Number(bill.earned || 0)}</span>
                          <span className="today-revenue-bill-chip">
                            {Array.isArray(bill.items) ? bill.items.length : 0} item(s)
                          </span>
                        </div>
                      </div>
                      <div className="today-revenue-bill-actions">
                        <div className="today-revenue-bill-total">
                          {currencyFmt.format(financials.netCollected)}
                        </div>
                        <button
                          type="button"
                          className="today-revenue-expand-btn"
                          onClick={() => toggleBill(billKey)}
                        >
                          {isExpanded ? "Hide items" : "Show items"}
                        </button>
                      </div>
                    </div>

                    {isExpanded && Array.isArray(bill.items) && bill.items.length > 0 ? (
                      <div className="today-revenue-items-section">
                        {showDiscountBreakdown ? (
                          <div className="today-revenue-discount-breakdown">
                            <div className="today-revenue-discount-title">Discount Breakdown</div>
                            <div className="today-revenue-discount-row">
                              <span>{getMembershipDiscountLabel(bill)}</span>
                              <strong>{formatNegativeCurrency(bill.membershipDiscountAmount)}</strong>
                            </div>
                            {manualDiscountAmount > 0 ? (
                              <div className="today-revenue-discount-row">
                                <span>{getManualDiscountLabel(bill)}</span>
                                <strong>{formatNegativeCurrency(manualDiscountAmount)}</strong>
                              </div>
                            ) : null}
                            <div className="today-revenue-discount-row today-revenue-discount-total">
                              <span>Total Discount</span>
                              <strong>{currencyFmt.format(totalDiscountAmount)}</strong>
                            </div>
                          </div>
                        ) : null}
                        <div className="today-revenue-items-title">Cart Items</div>
                        <div className="today-revenue-items-list">
                          {bill.items.map((item, index) => (
                            <div
                              key={`${bill.billId || bill.createdAt}-item-${item.itemId || item.name || index}`}
                              className="today-revenue-item-row"
                            >
                              <div>
                                <div className="today-revenue-item-name">{item.name || "Unnamed Item"}</div>
                                <div className="today-revenue-item-meta">{formatItemMeta(item)}</div>
                                {formatItemResource(item) ? (
                                  <div className="today-revenue-item-resource">
                                    Handled by {formatItemResource(item)}
                                  </div>
                                ) : null}
                              </div>
                              <div className="today-revenue-bill-total">
                                {currencyFmt.format(Number(item.total || item.price || 0))}
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    ) : null}
                  </div>
                )})}
              </div>
            )}
          </>
        )
      ) : activeSection === "cancelled" ? (
        <CancelledBills
          vendorId={vendorId}
          from={reportingRange.from}
          to={reportingRange.to}
          periodLabel={todayLabel}
        />
      ) : hrEnabled ? (
        loadingStylists ? (
          <div className="today-revenue-loading">
            <div className="today-revenue-spinner" />
          </div>
        ) : (
          <>
            <div className="today-revenue-section-title">{hrPerformanceTitle}</div>
            <StylistReconciliationWarning reconciliation={stylistReconciliation} />
            {stylists.length === 0 ? (
              <div className="today-revenue-empty">
                {stylistReconciliation.complete
                  ? `No ${hrLabelSingular.toLowerCase()} performance data available for today.`
                  : `No reconciled ${hrLabelSingular.toLowerCase()} performance data is available for today.`}
              </div>
            ) : (
              <StaffPerformanceList
                rows={stylists}
                fallbackLabel={hrLabelSingular}
              />
            )}
            <RetailSalesPerformance rows={retailSales} />
          </>
        )
      ) : null}
    </div>
  );
}

export default TodayRevenue;
