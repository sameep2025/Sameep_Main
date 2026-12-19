"use client";

import { useEffect, useRef, useState } from "react";
import { API_BASE_URL } from "../../../config";
import { getVendorAuthHeaders } from "../../utils/vendorAuth";
import BillSettlementDetails from "../billing/BillSettlementDetails";
import "./CancelledBills.css";

const currency = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

function formatPaise(value) {
  const paise = Number(value);
  return currency.format(Number.isSafeInteger(paise) ? paise / 100 : 0);
}

function formatDateTime(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Not recorded";
  return new Intl.DateTimeFormat("en-IN", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "Asia/Kolkata",
  }).format(date);
}

function formatReason(value) {
  const reason = String(value || "").trim();
  if (!reason) return "Not recorded";
  return reason.toLowerCase().replaceAll("_", " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function CancelledBillDetail({ detail, loading, error, onClose }) {
  return (
    <div className="cancelled-bill-modal-backdrop" role="presentation" onMouseDown={onClose}>
      <section
        className="cancelled-bill-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Cancelled bill details"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="cancelled-bill-modal-header">
          <div>
            <span>Read-only bill details</span>
            <h3>{detail ? `Bill #${String(detail.billId || "").slice(0, 8)}` : "Cancelled Bill"}</h3>
          </div>
          <button type="button" onClick={onClose} aria-label="Close bill details">Close</button>
        </div>
        {loading ? <div className="cancelled-bills-state">Loading bill details...</div> : null}
        {error ? <div className="cancelled-bills-state error">{error}</div> : null}
        {detail && !loading ? (
          <div className="cancelled-bill-modal-body">
            <div className="cancelled-bill-detail-grid">
              <div><span>Customer</span><strong>{detail.customer?.label || "Walk-in"}</strong></div>
              <div><span>Original bill date</span><strong>{formatDateTime(detail.completedAt)}</strong></div>
              <div><span>Cancellation date</span><strong>{formatDateTime(detail.cancellation?.cancelledAt)}</strong></div>
              <div><span>Cancellation reason</span><strong>{formatReason(detail.cancellation?.reason)}</strong></div>
            </div>
            {detail.cancellation?.note ? (
              <p className="cancelled-bill-note">{detail.cancellation.note}</p>
            ) : null}
            <div className="cancelled-bill-items">
              <h4>Bill items</h4>
              {(detail.items || []).map((item, index) => (
                <div className="cancelled-bill-item" key={`${item.itemId || item.name || "item"}-${index}`}>
                  <span>{item.name || "Item"}{Number(item.qty) > 1 ? ` × ${item.qty}` : ""}</span>
                  <strong>{currency.format(Number(item.finalPrice ?? item.price ?? 0))}</strong>
                </div>
              ))}
            </div>
            <BillSettlementDetails settlement={detail.settlement} showCollector variant="internal" />
          </div>
        ) : null}
      </section>
    </div>
  );
}

export default function CancelledBills({ vendorId, from, to, periodLabel }) {
  const [rows, setRows] = useState([]);
  const [summary, setSummary] = useState({ totalCancelledBills: 0, totalCancelledBillValuePaise: 0 });
  const [nextCursor, setNextCursor] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState("");
  const [detailState, setDetailState] = useState({ open: false, loading: false, error: "", detail: null });
  const requestSequence = useRef(0);

  const loadPage = async ({ cursor = "", append = false } = {}) => {
    if (!vendorId || !from || !to) return;
    const sequence = ++requestSequence.current;
    if (append) setLoadingMore(true);
    else setLoading(true);
    setError("");
    try {
      const params = new URLSearchParams({ vendorId, from, to, limit: "20" });
      if (cursor) params.set("cursor", cursor);
      const response = await fetch(`${API_BASE_URL}/api/vendor/dashboard/cancelled-bills?${params}`, {
        cache: "no-store",
        headers: getVendorAuthHeaders(vendorId),
      });
      const json = await response.json().catch(() => null);
      if (!response.ok || !json?.success) throw new Error(json?.message || "Unable to load cancelled bills");
      if (sequence !== requestSequence.current) return;
      setRows((current) => append ? [...current, ...(json.data || [])] : (json.data || []));
      setSummary(json.summary || { totalCancelledBills: 0, totalCancelledBillValuePaise: 0 });
      setNextCursor(json.pagination?.nextCursor || null);
    } catch (loadError) {
      if (sequence === requestSequence.current) setError(loadError.message || "Unable to load cancelled bills");
    } finally {
      if (sequence === requestSequence.current) {
        setLoading(false);
        setLoadingMore(false);
      }
    }
  };

  useEffect(() => {
    setRows([]);
    setNextCursor(null);
    loadPage();
    return () => {
      requestSequence.current += 1;
    };
  }, [vendorId, from, to]); // eslint-disable-line react-hooks/exhaustive-deps

  const openDetails = async (billId) => {
    setDetailState({ open: true, loading: true, error: "", detail: null });
    try {
      const response = await fetch(`${API_BASE_URL}/api/billing/${encodeURIComponent(billId)}/vendor-detail`, {
        cache: "no-store",
        headers: getVendorAuthHeaders(vendorId),
      });
      const json = await response.json().catch(() => null);
      if (!response.ok || !json?.success) throw new Error(json?.message || "Unable to load bill details");
      setDetailState({ open: true, loading: false, error: "", detail: json.data });
    } catch (detailError) {
      setDetailState({ open: true, loading: false, error: detailError.message, detail: null });
    }
  };

  return (
    <section className="cancelled-bills-panel" aria-label={`Cancelled bills for ${periodLabel}`}>
      <div className="cancelled-bills-summary">
        <div><span>Total Cancelled Bills</span><strong>{summary.totalCancelledBills || 0}</strong></div>
        <div><span>Total Cancelled Bill Value</span><strong>{formatPaise(summary.totalCancelledBillValuePaise)}</strong></div>
      </div>
      <p className="cancelled-bills-caption">{periodLabel} · Values show original final payable amounts, not refunds or lost revenue.</p>
      {loading ? <div className="cancelled-bills-state">Loading cancelled bills...</div> : null}
      {error && !loading ? (
        <div className="cancelled-bills-state error">{error}<button type="button" onClick={() => loadPage()}>Retry</button></div>
      ) : null}
      {!loading && !error && rows.length === 0 ? (
        <div className="cancelled-bills-state">No bills were cancelled during the selected period.</div>
      ) : null}
      {!loading && rows.length > 0 ? (
        <div className="cancelled-bills-table-wrap">
          <table className="cancelled-bills-table">
            <thead><tr><th>Bill</th><th>Customer</th><th>Original bill</th><th>Cancelled</th><th>Final amount</th><th>Received</th><th>Cancellation</th><th>Details</th></tr></thead>
            <tbody>{rows.map((bill) => (
              <tr key={bill.billId}>
                <td data-label="Bill"><strong>#{String(bill.billId).slice(0, 8)}</strong><span className="cancelled-bill-badge">Cancelled</span></td>
                <td data-label="Customer">{bill.customerName || "Walk-in"}<small>{bill.customerMobile || "Not recorded"}</small></td>
                <td data-label="Original bill">{formatDateTime(bill.originalBillAt)}</td>
                <td data-label="Cancelled">{formatDateTime(bill.cancelledAt)}</td>
                <td data-label="Final amount">{formatPaise(bill.finalBillAmountPaise)}</td>
                <td data-label="Received">{formatPaise(bill.receivedBeforeCancellationPaise)}</td>
                <td data-label="Cancellation">{formatReason(bill.cancellationReason)}<small>By: {bill.cancelledBy?.label || "Not recorded"}</small></td>
                <td data-label="Details"><button type="button" className="cancelled-bill-view" onClick={() => openDetails(bill.billId)}>View Details</button></td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      ) : null}
      {nextCursor ? <button type="button" className="cancelled-bills-more" disabled={loadingMore} onClick={() => loadPage({ cursor: nextCursor, append: true })}>{loadingMore ? "Loading..." : "Load More"}</button> : null}
      {detailState.open ? <CancelledBillDetail {...detailState} onClose={() => setDetailState({ open: false, loading: false, error: "", detail: null })} /> : null}
    </section>
  );
}
