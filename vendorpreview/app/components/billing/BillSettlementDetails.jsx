import styles from "./BillSettlementDetails.module.css";

const currency = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const STATUS_LABELS = {
  UNPAID: "Unpaid",
  PARTIALLY_PAID: "Partially Paid",
  PAID: "Paid",
  CANCELLED: "Cancelled",
};

function formatPaise(value) {
  const paise = Number(value);
  return Number.isSafeInteger(paise) && paise >= 0 ? currency.format(paise / 100) : "-";
}

function formatDateTime(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "-";
  return new Intl.DateTimeFormat("en-IN", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "Asia/Kolkata",
  }).format(date);
}

function formatMode(value) {
  return {
    CASH: "Cash",
    ONLINE: "Online",
    CARD: "Card",
    SPLIT: "Split",
  }[String(value || "").toUpperCase()] || "Payment";
}

function formatCollector(value) {
  if (!value) return "Not recorded";
  const name = String(value.actorName || "").trim();
  const designation = String(value.designation || "").trim();
  return [name || value.actorType || "Not recorded", designation].filter(Boolean).join(" · ");
}

function SplitBreakdown({ payment }) {
  if (payment?.paymentMode !== "SPLIT") return null;
  const breakdown = payment.paymentBreakdown || {};
  const parts = [
    ["Cash", breakdown.cashAmountPaise],
    ["Online", breakdown.onlineAmountPaise],
    ["Card", breakdown.cardAmountPaise],
  ].filter(([, amount]) => Number(amount) > 0);

  return (
    <span className={styles.breakdown}>
      {parts.map(([label, amount]) => `${label} ${formatPaise(amount)}`).join(" + ")}
    </span>
  );
}

export default function BillSettlementDetails({
  settlement,
  showCollector = false,
  variant = "public",
}) {
  if (!settlement) return null;
  const payments = Array.isArray(settlement.payments) ? settlement.payments : [];
  const status = String(settlement.paymentStatus || "").toUpperCase();
  const isCancelled = status === "CANCELLED";

  return (
    <section
      className={`${styles.panel} ${variant === "internal" ? styles.internal : ""}`}
      aria-label="Payment settlement details"
    >
      <div className={styles.headingRow}>
        <div>
          <p className={styles.eyebrow}>Payment status</p>
          <h2 className={styles.heading}>{STATUS_LABELS[status] || "Payment details"}</h2>
        </div>
        <span className={`${styles.status} ${styles[`status${status}`] || ""}`}>
          {STATUS_LABELS[status] || status}
        </span>
      </div>

      <div className={styles.summary}>
        <div><span>Final payable</span><strong>{formatPaise(settlement.payablePaise)}</strong></div>
        <div><span>Amount received</span><strong>{formatPaise(settlement.receivedPaise)}</strong></div>
        <div>
          <span>{isCancelled ? "Active outstanding" : "Outstanding"}</span>
          <strong>{formatPaise(isCancelled ? 0 : settlement.outstandingPaise)}</strong>
        </div>
      </div>

      {isCancelled ? (
        <p className={styles.cancelledNote}>
          This bill is cancelled. Previous collections shown below are historical and do not indicate a refund.
        </p>
      ) : null}

      {payments.length > 0 ? (
        <div className={styles.history}>
          <h3>Payment history</h3>
          {payments.map((payment, index) => (
            <div className={styles.payment} key={`${payment.collectedAt || "payment"}-${index}`}>
              <div className={styles.paymentMain}>
                <strong>{formatPaise(payment.amountPaise)}</strong>
                <span>{formatMode(payment.paymentMode)}</span>
                <SplitBreakdown payment={payment} />
              </div>
              <div className={styles.paymentMeta}>
                <span>{formatDateTime(payment.collectedAt)}</span>
                {showCollector ? <span>Collected By: {formatCollector(payment.collectedBy)}</span> : null}
              </div>
            </div>
          ))}
        </div>
      ) : (
        <p className={styles.emptyHistory}>No payment has been collected yet.</p>
      )}
    </section>
  );
}
