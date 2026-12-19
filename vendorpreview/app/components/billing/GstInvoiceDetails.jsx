import styles from "./GstInvoiceDetails.module.css";
import BillSettlementDetails from "./BillSettlementDetails";

const rupee = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

function formatPaise(value) {
  const paise = Number(value);
  return Number.isSafeInteger(paise) && paise >= 0 ? rupee.format(paise / 100) : "-";
}

function formatInvoiceDate(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("en-IN", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "Asia/Kolkata",
  }).format(date);
}

function normalizeWebsite(value) {
  const raw = String(value || "").trim();
  if (!raw) return "";

  try {
    const url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
    return ["http:", "https:"].includes(url.protocol) ? url.toString() : "";
  } catch {
    return "";
  }
}

function displayWebsite(value) {
  return String(value || "")
    .replace(/^https?:\/\//i, "")
    .replace(/\/$/, "");
}

function TaxRow({ label, value, strong = false, negative = false, hideWhenZero = false }) {
  const amount = Number(value);
  if (!Number.isSafeInteger(amount) || amount < 0 || (hideWhenZero && amount === 0)) return null;
  return (
    <div className={`${styles.totalRow} ${strong ? styles.strongRow : ""}`}>
      <span>{label}</span>
      <strong>{negative ? "-" : ""}{formatPaise(amount)}</strong>
    </div>
  );
}

function getItemMetadata(data, index) {
  const item = Array.isArray(data?.items) ? data.items[index] : null;
  if (!item) return [];

  const metadata = [];
  const hierarchy = String(item.hierarchy || "").trim();
  const staffName = String(item.resourceName || item.staffName || "").trim();
  if (hierarchy && hierarchy !== String(item.name || "").trim()) metadata.push(hierarchy);
  if (staffName) metadata.push(`Staff: ${staffName}`);
  return metadata;
}

export default function GstInvoiceDetails({ data, invoice: providedInvoice, sample = false, poweredByUrl = "" }) {
  const invoice = data?.gstInvoice || providedInvoice;
  if (!invoice) return null;

  const totals = invoice.totals || {};
  const prepaidSettlement = data?.prepaidSettlement || null;
  const isCancelled = data?.status === "CANCELLED";
  const isTestDocument = sample || invoice.documentMode === "TEST";
  const isNonTaxDocument = invoice.documentMode === "NON_TAX_INVOICE";
  const documentTitle = isTestDocument
    ? "GST Test Record"
    : isNonTaxDocument
      ? "GST Calculation Statement"
      : "GST Tax Invoice";
  const customerName = String(data?.customer?.name || "Customer").trim();
  const customerPhone = String(data?.customer?.phone || "").trim();
  const vendorPhone = String(data?.vendor?.phone || "").trim();
  const vendorLogoUrl = String(data?.vendor?.logoUrl || "").trim();
  const vendorWebsiteUrl = normalizeWebsite(data?.vendor?.websiteUrl);
  const vendorWebsiteLabel = displayWebsite(vendorWebsiteUrl);
  const publishedBusinessName = String(data?.vendor?.businessName || "").trim();
  const legalBusinessName = String(invoice.supplier?.legalName || "").trim();
  const primaryBusinessName = publishedBusinessName || legalBusinessName || "Business";
  const showLegalBusinessName = Boolean(
    legalBusinessName &&
    legalBusinessName.localeCompare(primaryBusinessName, undefined, { sensitivity: "base" }) !== 0
  );
  const membershipPlanName = String(data?.membership?.planName || "").trim();
  const pointsEarned = Number(data?.totals?.pointsEarned || 0);
  const pointsRedeemed = Number(data?.totals?.pointsRedeemed || 0);
  const loyaltyBalance = Number(data?.totals?.balance);

  return (
    <main className={styles.page}>
      <article className={styles.invoice} aria-label="GST invoice details">
        {isCancelled ? <div className={styles.cancelledBanner}>Cancelled bill</div> : null}
        <header className={styles.businessHeader}>
          <div className={styles.businessIdentity}>
            {vendorLogoUrl ? (
              // Vendor logos can be hosted on vendor-configured external domains.
              // eslint-disable-next-line @next/next/no-img-element
              <img
                className={styles.businessLogo}
                src={vendorLogoUrl}
                alt={`${primaryBusinessName} logo`}
              />
            ) : null}
            <div>
              <h1>{primaryBusinessName}</h1>
            </div>
          </div>
          <div className={styles.businessMeta}>
            {showLegalBusinessName ? <span>Legal name: {legalBusinessName}</span> : null}
            <span>{invoice.supplier?.registeredAddress}</span>
            {vendorPhone ? <a href={`tel:${vendorPhone}`}>{vendorPhone}</a> : null}
            {vendorWebsiteUrl ? (
              <a href={vendorWebsiteUrl} target="_blank" rel="noreferrer">
                {vendorWebsiteLabel}
              </a>
            ) : null}
            <strong>GSTIN: {invoice.supplier?.gstin}</strong>
          </div>
        </header>

        <section className={styles.documentHeader}>
          <div>
            <p className={styles.documentTitle}>{documentTitle}</p>
            <strong className={styles.invoiceNumber}>{invoice.invoiceNumber}</strong>
          </div>
          <div className={styles.documentMeta}>
            <span>{formatInvoiceDate(invoice.invoiceIssueDate)}</span>
            <span>Place of supply: State code {invoice.placeOfSupply?.stateCode}</span>
            {isTestDocument ? <strong>Non-production test record · Not a tax invoice</strong> : null}
            {isNonTaxDocument ? <strong>Not a tax invoice</strong> : null}
          </div>
        </section>

        <section className={styles.customer}>
          <span className={styles.label}>Bill to</span>
          <strong>{customerName}</strong>
          {customerPhone ? <span>{customerPhone}</span> : null}
        </section>

        <section className={styles.itemTable} aria-label="Invoice items">
          <div className={styles.itemHeader}>
            <span>Description</span><span>Qty</span><span>Unit price</span><span>Line total</span>
          </div>
          {(invoice.items || []).map((item, index) => {
            const metadata = getItemMetadata(data, index);
            return (
              <div className={styles.itemRow} key={`${invoice.invoiceNumber}-${index}`}>
                <div className={styles.itemDescription}>
                  <strong>{item.name}</strong>
                  <span>{Number(item.gstRateBps) / 100}% GST</span>
                  {metadata.map((value) => <span key={value}>{value}</span>)}
                </div>
                <span className={styles.quantity} data-label="Qty">{item.quantity}</span>
                <span className={styles.amount} data-label="Unit price">{formatPaise(item.unitPricePaise)}</span>
                <strong className={styles.amount} data-label="Line total">{formatPaise(item.grossAmountPaise)}</strong>
              </div>
            );
          })}
        </section>

        <div className={styles.pricingNote}>
          {invoice.pricingMode === "inclusive"
            ? "GST is included in the item prices shown above."
            : "GST is added to the taxable item prices shown above."}
        </div>

        <section className={styles.summary}>
          <TaxRow label="Services subtotal" value={totals.grossAmountPaise} />
          <TaxRow
            label={membershipPlanName ? `Membership discount · ${membershipPlanName}` : "Membership discount"}
            value={totals.membershipDiscountPaise}
            negative
            hideWhenZero
          />
          <TaxRow label="Manual discount" value={totals.manualDiscountPaise} negative hideWhenZero />
          <TaxRow label="Loyalty redemption" value={totals.loyaltyRedemptionPaise} negative hideWhenZero />
          <TaxRow label="Taxable value" value={totals.taxableValuePaise} />
          <TaxRow label="CGST" value={totals.cgstPaise} hideWhenZero />
          <TaxRow label="SGST" value={totals.sgstPaise} hideWhenZero />
          <TaxRow label="UTGST" value={totals.utgstPaise} hideWhenZero />
          <TaxRow label="IGST" value={totals.igstPaise} hideWhenZero />
          <TaxRow label="Total GST" value={totals.totalGstPaise} />
          <TaxRow label="Invoice total" value={totals.invoiceTotalPaise} strong />
          {prepaidSettlement ? (
            <>
              <div className={styles.totalRow}>
                <span>
                  {prepaidSettlement.paymentMode === "PREPAID_VALUE"
                    ? `Prepaid Wallet ${isCancelled ? "Restored" : "Redeemed"}`
                    : `Prepaid Package ${isCancelled ? "Restored" : "Redeemed"}`}
                </span>
                <strong>
                  {prepaidSettlement.paymentMode === "PREPAID_VALUE"
                    ? formatPaise(prepaidSettlement.redeemedAmountPaise)
                    : `${Number(prepaidSettlement.redeemedQuantity || 0)} session(s)${prepaidSettlement.redeemedItemName ? ` - ${prepaidSettlement.redeemedItemName}` : ""}`}
                </strong>
              </div>
              {prepaidSettlement.paymentMode === "PREPAID_VALUE" &&
              Number.isSafeInteger(Number(prepaidSettlement.remainingAmountPaiseAfterRedemption)) &&
              Number(prepaidSettlement.remainingAmountPaiseAfterRedemption) >= 0 ? (
                <div className={styles.totalRow}>
                  <span>Remaining Wallet Balance</span>
                  <strong>{formatPaise(prepaidSettlement.remainingAmountPaiseAfterRedemption)}</strong>
                </div>
              ) : prepaidSettlement.paymentMode === "PREPAID_SESSIONS" &&
                Number.isSafeInteger(Number(prepaidSettlement.remainingQuantityAfterRedemption)) &&
                Number(prepaidSettlement.remainingQuantityAfterRedemption) >= 0 ? (
                <div className={styles.totalRow}>
                  <span>Remaining Package Sessions</span>
                  <strong>{Number(prepaidSettlement.remainingQuantityAfterRedemption)}</strong>
                </div>
              ) : null}
              <div className={`${styles.totalRow} ${styles.payable}`}>
                <span>Balance Due</span>
                <strong>{formatPaise(prepaidSettlement.balanceDuePaise)}</strong>
              </div>
            </>
          ) : (
            <div className={`${styles.totalRow} ${styles.payable}`}>
              <span>Final amount paid</span>
              <strong>{formatPaise(totals.customerPayablePaise)}</strong>
            </div>
          )}
        </section>

        <BillSettlementDetails settlement={data?.settlement} />

        <section className={styles.loyalty}>
          <span>Points earned: <strong>{pointsEarned}</strong></span>
          {pointsRedeemed > 0 ? (
            <span>Points redeemed: <strong>{pointsRedeemed}</strong></span>
          ) : null}
          {Number.isFinite(loyaltyBalance) ? (
            <span>Current balance: <strong>{loyaltyBalance} points</strong></span>
          ) : null}
        </section>

        <footer className={styles.footer}>
          <span>Thank you for visiting.</span>
          {poweredByUrl ? <a href={poweredByUrl}>Powered by YNOT</a> : <span>Powered by YNOT</span>}
        </footer>
      </article>
    </main>
  );
}
