import "./RetailSalesPerformance.css";

const currency = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  maximumFractionDigits: 2,
});

export default function RetailSalesPerformance({ rows = [] }) {
  if (!rows.length) return null;
  return (
    <section className="retail-sales-performance" aria-label="Retail sales by staff">
      <div className="retail-sales-title">Retail Sales by Staff</div>
      <p>Retail attribution is shown separately and does not change service performance.</p>
      <div className="retail-sales-list">
        {rows.map((row) => (
          <article key={row._id || row.staff}>
            <strong>{row.staff || "Unassigned"}</strong>
            <span>{Number(row.productsSold || 0).toLocaleString("en-IN", { maximumFractionDigits: 2 })} allocated product{Number(row.productsSold) === 1 ? "" : "s"} · {row.bills || 0} bill{Number(row.bills) === 1 ? "" : "s"}</span>
            <div><span>Gross {currency.format(Number(row.grossRevenue || 0))}</span><span>Discounts {currency.format(Number(row.allocatedDiscounts || 0))}</span><strong>Net {currency.format(Number(row.netRevenue || row.revenue || 0))}</strong></div>
          </article>
        ))}
      </div>
    </section>
  );
}
