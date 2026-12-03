import { getAverageServiceValue } from "./staffPerformanceMath.mjs";
import {
  getTargetProgress,
  getUpcomingTargetSummary,
  shouldShowEstimatedIncentive,
} from "./staffPerformancePresentation.mjs";
import "./StaffPerformanceMetrics.css";

const currencyFmt = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  maximumFractionDigits: 2,
});
const wholeCurrencyFmt = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  maximumFractionDigits: 0,
});

export default function StaffPerformanceMetrics({
  row,
  fallbackName,
  showMonthlyTarget = true,
}) {
  const netRevenue = Number(row?.netRevenue ?? row?.revenue ?? 0);
  const services = Number(row?.services || 0);
  const customers = Number.isFinite(Number(row?.customersAttended))
    ? Number(row.customersAttended)
    : null;
  const averageServiceValue = getAverageServiceValue(netRevenue, services);
  const incentive = row?.incentive || null;
  const targetProgress = getTargetProgress(incentive);
  const upcomingTarget = getUpcomingTargetSummary(row?.upcomingIncentivePlan);
  const showEstimatedIncentive = shouldShowEstimatedIncentive(incentive);
  const stylistName = row?.stylist || fallbackName;

  return (
    <article className="staff-performance-row">
      <div className="staff-performance-heading">
        <span className="staff-performance-avatar" aria-hidden="true">
          <svg viewBox="0 0 24 24" focusable="false">
            <path d="M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm-7 8a7 7 0 0 1 14 0" />
          </svg>
        </span>
        <h3 className="staff-performance-name">{stylistName}</h3>
      </div>

      <div className="staff-performance-primary">
        <div className="staff-performance-sales"><span>Total Sales</span><strong>{currencyFmt.format(netRevenue)}</strong></div>
        <div><span>Customers</span><strong>{customers === null ? "—" : customers}</strong></div>
        <div><span>Services</span><strong>{services}</strong></div>
        <div><span>Avg. Service Value</span><strong>{averageServiceValue === null ? "—" : currencyFmt.format(averageServiceValue)}</strong></div>
      </div>

      {showMonthlyTarget ? (
        targetProgress ? (
          <section className="staff-target-progress" aria-label="Monthly target progress">
            <div className="staff-target-heading">
              <strong>Monthly Sales Target</strong>
              <b>{targetProgress.achievementPercentage.toLocaleString("en-IN", { maximumFractionDigits: 2 })}%</b>
            </div>
            <div
              className="staff-target-track"
              role="progressbar"
              aria-valuemin="0"
              aria-valuemax="100"
              aria-valuenow={targetProgress.progressBarPercentage}
            >
              <span
                style={{
                  width: `${targetProgress.progressBarPercentage}%`,
                  minWidth: targetProgress.progressBarPercentage > 0 ? "6px" : 0,
                }}
              />
            </div>
            <div className="staff-target-summary">
              <span>{currencyFmt.format(targetProgress.achievedSales)} of {currencyFmt.format(targetProgress.target)}</span>
              <span>
                {targetProgress.remaining > 0
                  ? `${currencyFmt.format(targetProgress.remaining)} to reach your target`
                  : "Target achieved"}
              </span>
            </div>
            {showEstimatedIncentive ? (
              <div className="staff-estimated-incentive">
                <span>Estimated Incentive</span>
                <strong>{currencyFmt.format(Number(incentive.estimatedIncentive))}</strong>
              </div>
            ) : null}
            {incentive?.estimateSuppressed ? (
              <p>Unavailable because some bill revenue could not be reconciled reliably.</p>
            ) : null}
          </section>
        ) : upcomingTarget ? (
          <section className="staff-target-progress staff-target-upcoming" aria-label="Upcoming monthly target">
            <div className="staff-target-heading">
              <strong>Monthly Sales Target</strong>
              <b>Starts {upcomingTarget.effectiveMonthLabel}</b>
            </div>
            <div
              className="staff-target-track staff-target-track-upcoming"
              role="progressbar"
              aria-label={`Starts ${upcomingTarget.effectiveMonthLabel}`}
              aria-valuemin="0"
              aria-valuemax="100"
              aria-valuenow="0"
            >
              <span style={{ width: "0%" }} />
            </div>
            <div className="staff-target-summary">
              <span>Upcoming target</span>
              <strong>{wholeCurrencyFmt.format(upcomingTarget.target)}</strong>
            </div>
          </section>
        ) : (
          <p className="staff-target-empty">Monthly target not configured.</p>
        )
      ) : null}
    </article>
  );
}
