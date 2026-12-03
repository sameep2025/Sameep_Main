import StaffPerformanceMetrics from "./StaffPerformanceMetrics";
import { splitStaffPerformanceRows } from "./staffPerformancePresentation.mjs";

const currency = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  maximumFractionDigits: 2,
});

export default function StaffPerformanceList({
  rows = [],
  fallbackLabel = "Stylist",
  showMonthlyTarget = true,
}) {
  const { assigned, unassigned } = splitStaffPerformanceRows(rows);
  const unassignedSummary = unassigned.reduce(
    (summary, row) => ({
      sales: summary.sales + Number(row.netRevenue ?? row.revenue ?? 0),
      services: summary.services + Number(row.services || 0),
      customers: summary.customers + Number(row.customersAttended || 0),
    }),
    { sales: 0, services: 0, customers: 0 }
  );

  return (
    <>
      {assigned.length ? (
        <div className="staff-performance-list">
          {assigned.map((row, index) => (
            <StaffPerformanceMetrics
              key={row._id || row.stylist || index}
              row={row}
              fallbackName={`${fallbackLabel} ${index + 1}`}
              showMonthlyTarget={showMonthlyTarget}
            />
          ))}
        </div>
      ) : null}

      {unassigned.length ? (
        <section className="staff-unassigned-sales" aria-label="Sales without stylist assignment">
          <strong>Sales without stylist assignment</strong>
          <div className="staff-unassigned-sales-row">
            <span><small>Sales</small>{currency.format(unassignedSummary.sales)}</span>
            <span><small>Customers</small>{unassignedSummary.customers}</span>
            <span><small>Services</small>{unassignedSummary.services}</span>
          </div>
        </section>
      ) : null}
    </>
  );
}
