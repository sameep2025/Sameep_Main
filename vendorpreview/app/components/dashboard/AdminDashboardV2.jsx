"use client";

import { useEffect, useRef, useState } from "react";
import {
  LuCalendarDays,
  LuIndianRupee,
  LuReceiptText,
  LuRefreshCw,
  LuTrendingDown,
  LuTrendingUp,
} from "react-icons/lu";
import { API_BASE_URL } from "../../../config";
import { getVendorAuthHeaders } from "../../utils/vendorAuth";
import RevenueTrendChart from "./RevenueTrendChart.jsx";
import MonthEndForecastCard from "./MonthEndForecastCard.jsx";
import BusinessInsights from "./BusinessInsights.jsx";
import { normalizeTrendPoint } from "./revenueAnalytics.mjs";
import {
  buildYesterdayComparison,
  finiteNumberOrNull,
  getIstDateKey,
  getLastSevenDaysIstRange,
  getYesterdayIstDateKey,
} from "./dashboardV2Utils.mjs";
import AdminDashboardV2Sidebar, { DashboardNavIcon } from "./AdminDashboardV2Sidebar.jsx";
import "./AdminDashboardV2.css";

const currency = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  maximumFractionDigits: 0,
});

const QUICK_ACTIONS = [
  { id: "quick-billing", desktopLabel: "Quick Billing", mobileLabel: "Billing" },
  { id: "appointments", desktopLabel: "Appointments", mobileLabel: "Bookings" },
  { id: "revenues", desktopLabel: "Revenues", mobileLabel: "Revenue" },
  { id: "expenses", desktopLabel: "Expenses", mobileLabel: "Expenses" },
];

function formatMetric(value, formatter = (number) => number.toLocaleString("en-IN")) {
  return value === null ? "Unavailable" : formatter(value);
}

function Comparison({ today, yesterday, available }) {
  if (!available) return <p className="admin-v2-comparison unavailable">Comparison unavailable</p>;
  const comparison = buildYesterdayComparison(today, yesterday);
  if (comparison.status === "both-zero") {
    return <p className="admin-v2-comparison">Yesterday {currency.format(0)} · No change</p>;
  }
  if (comparison.status === "yesterday-zero") {
    return <p className="admin-v2-comparison positive">Yesterday {currency.format(0)} · Net collection started today</p>;
  }
  if (comparison.status !== "comparable") {
    return <p className="admin-v2-comparison unavailable">Comparison unavailable</p>;
  }
  const Icon = comparison.direction === "down" ? LuTrendingDown : LuTrendingUp;
  const directionLabel = comparison.direction === "same" ? "No change" : `${comparison.direction === "up" ? "higher" : "lower"} than yesterday`;
  return (
    <p className={`admin-v2-comparison ${comparison.direction}`}>
      {comparison.direction !== "same" ? <Icon aria-hidden="true" /> : null}
      Yesterday {currency.format(yesterday)} · <strong>{Math.abs(comparison.percentage).toFixed(1)}%</strong> {directionLabel}
    </p>
  );
}

export default function AdminDashboardV2({
  active,
  vendorId,
  navigationGroups,
  businessName,
  logoUrl,
  operator,
  overviewAllowed = true,
  permissionsLoaded = true,
  noScreenAccess = false,
  onLogout,
}) {
  const [summary, setSummary] = useState(null);
  const [summaryStatus, setSummaryStatus] = useState("idle");
  const [summaryLoadedKey, setSummaryLoadedKey] = useState("");
  const [summaryRetry, setSummaryRetry] = useState(0);
  const [trend, setTrend] = useState([]);
  const [trendStatus, setTrendStatus] = useState("idle");
  const [trendLoadedKey, setTrendLoadedKey] = useState("");
  const [trendRetry, setTrendRetry] = useState(0);
  const [appointments, setAppointments] = useState(null);
  const [appointmentsStatus, setAppointmentsStatus] = useState("idle");
  const [appointmentsLoadedKey, setAppointmentsLoadedKey] = useState("");
  const [appointmentsRetry, setAppointmentsRetry] = useState(0);
  const [selectedTrendDate, setSelectedTrendDate] = useState("");
  const [drawerOpen, setDrawerOpen] = useState(false);
  const loadedSummaryRef = useRef("");
  const loadedTrendRef = useRef("");
  const loadedAppointmentsRef = useRef("");

  useEffect(() => {
    if (!active || !vendorId || !overviewAllowed || !permissionsLoaded) return undefined;
    const requestKey = `${vendorId}:${summaryRetry}`;
    if (loadedSummaryRef.current === requestKey) return undefined;
    loadedSummaryRef.current = requestKey;
    const controller = new AbortController();
    let settled = false;
    fetch(`${API_BASE_URL}/api/vendor/dashboard/summary?vendorId=${encodeURIComponent(vendorId)}`, {
      cache: "no-store",
      headers: getVendorAuthHeaders(vendorId),
      signal: controller.signal,
    })
      .then(async (response) => {
        const payload = await response.json().catch(() => ({}));
        if (!response.ok || payload?.success === false) throw new Error("Dashboard summary unavailable");
        return payload?.data || null;
      })
      .then((data) => {
        if (!controller.signal.aborted) {
          settled = true;
          setSummary(data);
          setSummaryStatus("ready");
          setSummaryLoadedKey(requestKey);
        }
      })
      .catch((error) => {
        if (error?.name !== "AbortError" && !controller.signal.aborted) {
          settled = true;
          setSummary(null);
          setSummaryStatus("error");
          setSummaryLoadedKey(requestKey);
        }
      });
    return () => {
      controller.abort();
      if (!settled && loadedSummaryRef.current === requestKey) loadedSummaryRef.current = "";
    };
  }, [active, overviewAllowed, permissionsLoaded, vendorId, summaryRetry]);

  useEffect(() => {
    if (!active || !vendorId || !overviewAllowed || !permissionsLoaded) return undefined;
    const requestKey = `${vendorId}:${trendRetry}`;
    if (loadedTrendRef.current === requestKey) return undefined;
    loadedTrendRef.current = requestKey;
    const controller = new AbortController();
    let settled = false;
    const range = getLastSevenDaysIstRange();
    const params = new URLSearchParams({ vendorId, ...range });
    fetch(`${API_BASE_URL}/api/vendor/dashboard/daily-trend?${params.toString()}`, {
      cache: "no-store",
      headers: getVendorAuthHeaders(vendorId),
      signal: controller.signal,
    })
      .then(async (response) => {
        const payload = await response.json().catch(() => ({}));
        if (!response.ok || payload?.success === false) throw new Error("Revenue trend unavailable");
        return Array.isArray(payload?.data) ? payload.data.map(normalizeTrendPoint) : [];
      })
      .then((points) => {
        if (!controller.signal.aborted) {
          settled = true;
          setTrend(points);
          const todayKey = getIstDateKey();
          setSelectedTrendDate(points.some((point) => point.date === todayKey) ? todayKey : points.at(-1)?.date || "");
          setTrendStatus("ready");
          setTrendLoadedKey(requestKey);
        }
      })
      .catch((error) => {
        if (error?.name !== "AbortError" && !controller.signal.aborted) {
          settled = true;
          setTrend([]);
          setSelectedTrendDate("");
          setTrendStatus("error");
          setTrendLoadedKey(requestKey);
        }
      });
    return () => {
      controller.abort();
      if (!settled && loadedTrendRef.current === requestKey) loadedTrendRef.current = "";
    };
  }, [active, overviewAllowed, permissionsLoaded, vendorId, trendRetry]);

  useEffect(() => {
    if (!active || !vendorId || !overviewAllowed || !permissionsLoaded) return undefined;
    const requestKey = `${vendorId}:${appointmentsRetry}`;
    if (loadedAppointmentsRef.current === requestKey) return undefined;
    loadedAppointmentsRef.current = requestKey;
    const controller = new AbortController();
    let settled = false;
    fetch(`${API_BASE_URL}/api/enquiries/appointments/today?vendorId=${encodeURIComponent(vendorId)}`, {
      cache: "no-store",
      headers: getVendorAuthHeaders(vendorId),
      signal: controller.signal,
    })
      .then(async (response) => {
        const payload = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error("Appointments unavailable");
        return Array.isArray(payload?.appointments) ? payload.appointments.length : 0;
      })
      .then((count) => {
        if (!controller.signal.aborted) {
          settled = true;
          setAppointments(count);
          setAppointmentsStatus("ready");
          setAppointmentsLoadedKey(requestKey);
        }
      })
      .catch((error) => {
        if (error?.name !== "AbortError" && !controller.signal.aborted) {
          settled = true;
          setAppointments(null);
          setAppointmentsStatus("error");
          setAppointmentsLoadedKey(requestKey);
        }
      });
    return () => {
      controller.abort();
      if (!settled && loadedAppointmentsRef.current === requestKey) loadedAppointmentsRef.current = "";
    };
  }, [active, overviewAllowed, permissionsLoaded, vendorId, appointmentsRetry]);

  const todayNetCollected = finiteNumberOrNull(summary?.todayNetCollected);
  const todayBills = finiteNumberOrNull(summary?.todayOrders);
  const monthNetCollected = finiteNumberOrNull(summary?.monthNetCollected);
  const averageBillValue = finiteNumberOrNull(summary?.avgBillValue);
  const yesterdayKey = getYesterdayIstDateKey();
  const yesterdayPoint = trend.find((point) => point.date === yesterdayKey);
  const yesterdayNetCollected = trendStatus === "ready"
    ? finiteNumberOrNull(yesterdayPoint?.netCollected ?? 0)
    : null;
  const navigationItems = navigationGroups.flatMap((group) => group.items);
  const authorizedNavigationItems = navigationItems.filter((item) => !item.locked);
  const quickActions = QUICK_ACTIONS.map((action) => {
    const navigationItem = navigationItems.find((item) => item.id === action.id);
    return navigationItem ? { ...action, ...navigationItem } : null;
  }).filter(Boolean);
  const profitLossItem = navigationItems.find((item) => item.id === "profit-loss");
  const profitLossAction = !profitLossItem?.locked ? profitLossItem?.onSelect : undefined;
  const visibleSummaryStatus = summaryLoadedKey === `${vendorId}:${summaryRetry}` ? summaryStatus : "loading";
  const visibleTrendStatus = trendLoadedKey === `${vendorId}:${trendRetry}` ? trendStatus : "loading";
  const visibleAppointmentsStatus = appointmentsLoadedKey === `${vendorId}:${appointmentsRetry}` ? appointmentsStatus : "loading";

  return (
    <div className="admin-v2-layout">
      <AdminDashboardV2Sidebar
        groups={navigationGroups}
        businessName={businessName}
        logoUrl={logoUrl}
        operator={operator}
        onDrawerOpenChange={setDrawerOpen}
        onLogout={onLogout}
      />
      <main className="admin-v2-main">
        <header className="admin-v2-welcome">
          <div>
            <span className="admin-v2-eyebrow">Business overview</span>
            <h1>Today at a glance</h1>
          </div>
          <span className="admin-v2-date">{new Date().toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kolkata" })}</span>
        </header>

        {active && !drawerOpen ? (
          <nav className="admin-v2-quick-toolbar" aria-label="Quick Actions">
            {quickActions.map((item) => (
              <button
                type="button"
                key={item.id}
                className={item.locked ? "locked" : ""}
                disabled={item.locked}
                aria-disabled={item.locked ? "true" : undefined}
                onClick={item.locked ? undefined : item.onSelect}
              >
                <span className="admin-v2-quick-toolbar-icon"><DashboardNavIcon name={item.icon} /></span>
                <span className="admin-v2-quick-toolbar-desktop-label">{item.desktopLabel}</span>
                <span className="admin-v2-quick-toolbar-mobile-label">{item.mobileLabel}</span>
              </button>
            ))}
          </nav>
        ) : null}

        {!permissionsLoaded ? (
          <section className="admin-v2-access-state" role="status">
            <h2>Loading your dashboard access...</h2>
          </section>
        ) : null}

        {permissionsLoaded && !overviewAllowed ? (
          <section className="admin-v2-access-state" role="status">
            <h2>{noScreenAccess ? "No dashboard access assigned" : "Dashboard overview is restricted"}</h2>
            <p>
              {noScreenAccess
                ? "Please contact the business owner to request access."
                : "Choose an authorized module below or from the Menu."}
            </p>
            {!noScreenAccess ? (
              <div className="admin-v2-authorized-shortcuts" aria-label="Authorized modules">
                {authorizedNavigationItems.map((item) => (
                  <button type="button" key={item.id} onClick={item.onSelect}>
                    <span className="admin-v2-nav-icon"><DashboardNavIcon name={item.icon} /></span>
                    <span>{item.label}</span>
                  </button>
                ))}
              </div>
            ) : null}
          </section>
        ) : null}

        {permissionsLoaded && overviewAllowed ? <section className="admin-v2-primary-card" aria-label="Today's payment collections">
          <div className="admin-v2-primary-icon"><LuIndianRupee aria-hidden="true" /></div>
          <div>
            <span>Today&apos;s Payment Collections</span>
            <strong>{visibleSummaryStatus === "loading" ? "Loading..." : formatMetric(todayNetCollected, (value) => currency.format(value))}</strong>
            <Comparison
              today={todayNetCollected}
              yesterday={yesterdayNetCollected}
              available={visibleSummaryStatus === "ready" && visibleTrendStatus === "ready"}
            />
          </div>
          {visibleSummaryStatus === "error" ? (
            <button type="button" className="admin-v2-retry" onClick={() => setSummaryRetry((value) => value + 1)}>
              <LuRefreshCw aria-hidden="true" /> Retry
            </button>
          ) : null}
        </section> : null}

        {permissionsLoaded && overviewAllowed ? <section className="admin-v2-kpi-grid" aria-label="Dashboard metrics">
          <article><LuReceiptText aria-hidden="true" /><span>Today&apos;s Bills</span><strong>{visibleSummaryStatus === "loading" ? "..." : formatMetric(todayBills)}</strong></article>
          <article><LuCalendarDays aria-hidden="true" /><span>Today&apos;s Appointments</span><strong>{visibleAppointmentsStatus === "loading" ? "..." : formatMetric(appointments)}</strong>{visibleAppointmentsStatus === "error" ? <button type="button" onClick={() => setAppointmentsRetry((value) => value + 1)}>Retry</button> : null}</article>
          <article><LuTrendingUp aria-hidden="true" /><span>Month Payment Collections</span><strong>{visibleSummaryStatus === "loading" ? "..." : formatMetric(monthNetCollected, (value) => currency.format(value))}</strong></article>
          <article><LuIndianRupee aria-hidden="true" /><span>Average Bill Value</span><strong>{visibleSummaryStatus === "loading" ? "..." : formatMetric(averageBillValue, (value) => currency.format(value))}</strong></article>
        </section> : null}

        {permissionsLoaded && overviewAllowed ? (
          <BusinessInsights key={vendorId} active={active} vendorId={vendorId} />
        ) : null}

        {permissionsLoaded && overviewAllowed && profitLossAction ? <MonthEndForecastCard
          active={active}
          vendorId={vendorId}
          onViewFullProfitLoss={profitLossAction}
        /> : null}

        {permissionsLoaded && overviewAllowed ? <section className="admin-v2-panel admin-v2-trend-panel">
          <div className="admin-v2-section-heading">
            <div><span>Collection trend</span><h2>Last Seven Days Payment Collections</h2></div>
            {visibleTrendStatus === "error" ? <button type="button" className="admin-v2-retry" onClick={() => setTrendRetry((value) => value + 1)}><LuRefreshCw aria-hidden="true" /> Retry</button> : null}
          </div>
          {visibleTrendStatus === "loading" ? <p className="admin-v2-panel-state">Loading revenue trend...</p> : null}
          {visibleTrendStatus === "error" ? <p className="admin-v2-panel-state error">Revenue trend could not be loaded.</p> : null}
          {visibleTrendStatus === "ready" && trend.length === 0 ? <p className="admin-v2-panel-state">No revenue activity in the last seven days.</p> : null}
          {visibleTrendStatus === "ready" && trend.length > 0 ? (
            <RevenueTrendChart
              points={trend}
              selectedKey={selectedTrendDate}
              onSelect={setSelectedTrendDate}
              ariaLabel="Last seven days payment collections"
              defaultType="line"
            />
          ) : null}
        </section> : null}

      </main>
    </div>
  );
}
