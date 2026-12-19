"use client";

import { useEffect, useRef, useState } from "react";
import { API_BASE_URL } from "../../../config";
import { getVendorAuthHeaders } from "../../utils/vendorAuth";
import {
  createPaymentIdempotencyKey,
  formatPaise,
  parseMoneyInputToPaise,
} from "../../_Explore/partialPaymentUi.mjs";
import "./OutstandingPayments.css";

function formatDate(value) {
  if (!value) return "-";
  return new Intl.DateTimeFormat("en-IN", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "Asia/Kolkata",
  }).format(new Date(value));
}

function customerLabel(customer = {}) {
  if (customer.name && customer.mobile) return `${customer.name} · ${customer.mobile}`;
  return customer.name || customer.mobile || "Anonymous walk-in";
}

function splitText(payment) {
  if (payment.paymentMode !== "SPLIT") return "";
  const breakdown = payment.paymentBreakdown || {};
  return [
    ["Cash", breakdown.cashAmountPaise],
    ["UPI", breakdown.onlineAmountPaise],
    ["Card", breakdown.cardAmountPaise],
  ].filter(([, amount]) => Number(amount) > 0)
    .map(([label, amount]) => `${label} ₹${formatPaise(amount)}`)
    .join(" · ");
}

export default function OutstandingPayments({
  vendorId,
  open,
  onClose,
  onCollectionComplete,
  customerFilter = null,
}) {
  const [items, setItems] = useState([]);
  const [page, setPage] = useState(1);
  const [pagination, setPagination] = useState({ page: 1, pages: 1, total: 0 });
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [selected, setSelected] = useState(null);
  const [detail, setDetail] = useState(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [collecting, setCollecting] = useState(false);
  const [collectionError, setCollectionError] = useState("");
  const [amountInput, setAmountInput] = useState("");
  const [method, setMethod] = useState("ONLINE");
  const [cashInput, setCashInput] = useState("0.00");
  const [onlineInput, setOnlineInput] = useState("0.00");
  const [cardInput, setCardInput] = useState("0.00");
  const requestRef = useRef(0);
  const detailRequestRef = useRef(0);
  const paymentIntentRef = useRef({ signature: "", key: "" });

  async function loadList(nextPage = page, nextSearch = search) {
    const requestId = ++requestRef.current;
    setLoading(true);
    setError("");
    try {
      const params = new URLSearchParams({
        vendorId: String(vendorId),
        page: String(nextPage),
        limit: "20",
      });
      if (nextSearch) params.set("search", nextSearch);
      if (customerFilter?.id) params.set("customerId", customerFilter.id);
      const response = await fetch(`${API_BASE_URL}/api/billing/outstanding?${params}`, {
        cache: "no-store",
        headers: getVendorAuthHeaders(vendorId),
      });
      const body = await response.json().catch(() => null);
      if (!response.ok || !body?.success) throw new Error(body?.message || "Unable to load outstanding payments.");
      if (requestId !== requestRef.current) return;
      setItems(body.data || []);
      setPagination(body.pagination || { page: nextPage, pages: 1, total: 0 });
    } catch (loadError) {
      if (requestId === requestRef.current) setError(loadError.message || "Unable to load outstanding payments.");
    } finally {
      if (requestId === requestRef.current) setLoading(false);
    }
  }

  async function loadDetail(bill) {
    const requestId = ++detailRequestRef.current;
    setSelected(bill);
    setDetail(null);
    setDetailLoading(true);
    setCollectionError("");
    try {
      const response = await fetch(`${API_BASE_URL}/api/billing/${bill.billId}/settlement`, {
        cache: "no-store",
        headers: getVendorAuthHeaders(vendorId),
      });
      const body = await response.json().catch(() => null);
      if (!response.ok || !body?.success) throw new Error(body?.message || "Unable to load payment history.");
      if (requestId !== detailRequestRef.current) return;
      setDetail(body.data);
      setAmountInput(formatPaise(body.data.outstandingPaise));
      setMethod("ONLINE");
      setCashInput("0.00");
      setOnlineInput(formatPaise(body.data.outstandingPaise));
      setCardInput("0.00");
      paymentIntentRef.current = { signature: "", key: "" };
    } catch (detailError) {
      if (requestId === detailRequestRef.current) {
        setCollectionError(detailError.message || "Unable to load payment history.");
      }
    } finally {
      if (requestId === detailRequestRef.current) setDetailLoading(false);
    }
  }

  useEffect(() => {
    if (!open || !vendorId) return;
    setPage(1);
    setSearch("");
    setSearchInput(customerFilter?.label || "");
    setSelected(null);
    setDetail(null);
    loadList(1, "");
    return () => {
      requestRef.current += 1;
      detailRequestRef.current += 1;
    };
    // Loading is intentionally tied to opening and applied search/page actions.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, vendorId, customerFilter?.id, customerFilter?.label]);

  if (!open) return null;

  const outstandingPaise = Number(detail?.outstandingPaise ?? selected?.outstandingPaise ?? 0);
  const parsedAmount = parseMoneyInputToPaise(amountInput);
  const amountPaise = parsedAmount.valid ? parsedAmount.paise : null;
  const remainingPaise = amountPaise === null ? outstandingPaise : Math.max(outstandingPaise - amountPaise, 0);

  function setSingleMethod(nextMethod) {
    setMethod(nextMethod);
    setCashInput(nextMethod === "CASH" ? amountInput : "0.00");
    setOnlineInput(nextMethod === "ONLINE" ? amountInput : "0.00");
    setCardInput(nextMethod === "CARD" ? amountInput : "0.00");
    setCollectionError("");
  }

  async function collectPayment() {
    if (!detail || collecting) return;
    if (!parsedAmount.valid || amountPaise <= 0 || amountPaise > outstandingPaise) {
      setCollectionError("Enter a positive amount up to the current outstanding balance.");
      return;
    }
    let paymentBreakdown;
    if (method === "SPLIT") {
      const cash = parseMoneyInputToPaise(cashInput);
      const online = parseMoneyInputToPaise(onlineInput);
      const card = parseMoneyInputToPaise(cardInput);
      if (!cash.valid || !online.valid || !card.valid ||
          cash.paise + online.paise + card.paise !== amountPaise ||
          [cash.paise, online.paise, card.paise].filter((value) => value > 0).length < 2) {
        setCollectionError("Split amounts must use at least two methods and equal the collection amount.");
        return;
      }
      paymentBreakdown = {
        cashAmountPaise: cash.paise,
        onlineAmountPaise: online.paise,
        cardAmountPaise: card.paise,
      };
    } else {
      paymentBreakdown = {
        cashAmountPaise: method === "CASH" ? amountPaise : 0,
        onlineAmountPaise: method === "ONLINE" ? amountPaise : 0,
        cardAmountPaise: method === "CARD" ? amountPaise : 0,
      };
    }
    const signature = JSON.stringify({ billId: detail.billId, amountPaise, method, paymentBreakdown });
    if (paymentIntentRef.current.signature !== signature) {
      paymentIntentRef.current = {
        signature,
        key: createPaymentIdempotencyKey(detail.billId),
      };
    }
    setCollecting(true);
    setCollectionError("");
    try {
      const response = await fetch(`${API_BASE_URL}/api/billing/${detail.billId}/payments`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...getVendorAuthHeaders(vendorId) },
        body: JSON.stringify({
          amountPaise,
          paymentMode: method,
          paymentBreakdown,
          idempotencyKey: paymentIntentRef.current.key,
        }),
      });
      const body = await response.json().catch(() => null);
      if (!response.ok || !body?.success) throw new Error(body?.message || "Payment collection failed.");
      paymentIntentRef.current = { signature: "", key: "" };
      const updated = body.data.settlement;
      setSelected((current) => current ? { ...current, ...updated } : current);
      await Promise.all([
        loadList(page, search),
        loadDetail({ ...selected, ...updated, billId: detail.billId }),
      ]);
      onCollectionComplete?.(updated);
    } catch (collectError) {
      setCollectionError(`${collectError.message || "Payment collection failed."} Refresh the balance before retrying if another device may have collected payment.`);
    } finally {
      setCollecting(false);
    }
  }

  return (
    <div className="outstanding-payments-backdrop" role="presentation">
      <section className="outstanding-payments-panel" role="dialog" aria-modal="true" aria-label="Outstanding Payments">
        <header>
          <div><span>Quick Billing</span><h2>Outstanding Payments</h2></div>
          <button type="button" onClick={onClose} aria-label="Close outstanding payments">×</button>
        </header>
        <form className="outstanding-search" onSubmit={(event) => {
          event.preventDefault();
          setSearch(searchInput.trim());
          setPage(1);
          loadList(1, searchInput.trim());
        }}>
          <input
            value={searchInput}
            onChange={(event) => setSearchInput(event.target.value)}
            placeholder="Search bill, customer or mobile"
            aria-label="Search outstanding payments"
          />
          <button type="submit">Search</button>
        </form>
        {customerFilter?.id ? (
          <p className="outstanding-customer-filter">
            Showing outstanding bills for {customerFilter.label || "selected customer"}
          </p>
        ) : null}
        {error ? <div className="outstanding-error" role="alert">{error} <button type="button" onClick={() => loadList()}>Retry</button></div> : null}
        <div className="outstanding-layout">
          <div className="outstanding-list">
            {loading ? <p>Loading outstanding bills...</p> : null}
            {!loading && !items.length ? <p>No active outstanding bills found.</p> : null}
            {items.map((bill) => (
              <article key={bill.billId} className={selected?.billId === bill.billId ? "selected" : ""}>
                <div className="outstanding-bill-head"><strong>#{bill.billId.slice(-8)}</strong><span>{formatDate(bill.completedAt)}</span></div>
                <p>{customerLabel(bill.customer)}</p>
                <div className="outstanding-money-grid">
                  <span>Payable <b>₹{formatPaise(bill.payablePaise)}</b></span>
                  <span>Received <b>₹{formatPaise(bill.receivedPaise)}</b></span>
                  <span>Outstanding <b>₹{formatPaise(bill.outstandingPaise)}</b></span>
                </div>
                <div className="outstanding-card-actions">
                  <span>{bill.paymentStatus === "UNPAID" ? "Unpaid" : "Partially Paid"}</span>
                  <button type="button" onClick={() => loadDetail(bill)}>Collect Payment</button>
                  <button type="button" onClick={() => loadDetail(bill)}>History</button>
                </div>
              </article>
            ))}
            {pagination.pages > 1 ? <div className="outstanding-pagination">
              <button type="button" disabled={page <= 1 || loading} onClick={() => { const next = page - 1; setPage(next); loadList(next, search); }}>Previous</button>
              <span>Page {page} of {pagination.pages}</span>
              <button type="button" disabled={page >= pagination.pages || loading} onClick={() => { const next = page + 1; setPage(next); loadList(next, search); }}>Next</button>
            </div> : null}
          </div>
          {selected ? <aside className="outstanding-detail">
            {detailLoading ? <p>Loading payment history...</p> : null}
            {!detailLoading && !detail && collectionError ? <div className="outstanding-error" role="alert">
              {collectionError}
              <button type="button" onClick={() => loadDetail(selected)}>Retry</button>
            </div> : null}
            {detail ? <>
              <div className="outstanding-detail-summary">
                <h3>Bill #{detail.billId.slice(-8)}</h3>
                <span>{customerLabel(detail.customer)}</span>
                <div><span>Original payable</span><b>₹{formatPaise(detail.payablePaise)}</b></div>
                <div><span>Already received</span><b>₹{formatPaise(detail.receivedPaise)}</b></div>
                <div><span>Outstanding</span><b>₹{formatPaise(detail.outstandingPaise)}</b></div>
              </div>
              {detail.outstandingPaise > 0 && detail.paymentStatus !== "CANCELLED" ? <div className="outstanding-collect-form">
                <label>Collection Amount<input inputMode="decimal" value={amountInput} onChange={(event) => { setAmountInput(event.target.value); paymentIntentRef.current = { signature: "", key: "" }; }} /></label>
                <div className="outstanding-methods">{[["ONLINE", "UPI"], ["CASH", "Cash"], ["CARD", "Card"], ["SPLIT", "Split"]].map(([value, label]) => <button type="button" className={method === value ? "active" : ""} key={value} onClick={() => setSingleMethod(value)}>{label}</button>)}</div>
                {method === "SPLIT" ? <div className="outstanding-split">
                  <label>Cash<input inputMode="decimal" value={cashInput} onChange={(event) => setCashInput(event.target.value)} /></label>
                  <label>UPI<input inputMode="decimal" value={onlineInput} onChange={(event) => setOnlineInput(event.target.value)} /></label>
                  <label>Card<input inputMode="decimal" value={cardInput} onChange={(event) => setCardInput(event.target.value)} /></label>
                </div> : null}
                <div className="outstanding-remaining"><span>Remaining after collection</span><b>₹{formatPaise(remainingPaise)}</b></div>
                {collectionError ? <div className="outstanding-error" role="alert">
                  {collectionError}
                  <button type="button" onClick={() => loadDetail(selected)}>Refresh Balance</button>
                </div> : null}
                <button className="outstanding-collect-button" type="button" disabled={collecting} onClick={collectPayment}>{collecting ? "Collecting..." : "Collect Payment"}</button>
              </div> : null}
              <div className="outstanding-history"><h3>Payment History</h3>{!detail.payments?.length ? <p>No payments recorded yet.</p> : detail.payments.map((payment) => <div key={payment.id}><div><b>₹{formatPaise(payment.amountPaise)}</b><span>{payment.paymentMode === "ONLINE" ? "UPI" : payment.paymentMode}</span></div><small>{formatDate(payment.collectedAt)} · {payment.collectedBy?.actorName || "Not recorded"}</small>{splitText(payment) ? <small>{splitText(payment)}</small> : null}</div>)}</div>
            </> : null}
          </aside> : null}
        </div>
      </section>
    </div>
  );
}
