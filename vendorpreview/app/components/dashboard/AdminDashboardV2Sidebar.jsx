"use client";

import { useEffect, useRef, useState } from "react";
import {
  LuBadgePercent,
  LuCalendarCheck,
  LuCalendar,
  LuChartNoAxesCombined,
  LuChevronLeft,
  LuChevronRight,
  LuClipboardList,
  LuCreditCard,
  LuFileText,
  LuGift,
  LuIndianRupee,
  LuList,
  LuLock,
  LuLogOut,
  LuMegaphone,
  LuMenu,
  LuMessageCircle,
  LuPackage,
  LuReceipt,
  LuStore,
  LuUser,
  LuUserRoundSearch,
  LuUsers,
  LuWallet,
  LuX,
} from "react-icons/lu";
import { getBusinessInitials } from "./dashboardV2Utils.mjs";

const NAV_ICONS = {
  analytics: LuChartNoAxesCombined,
  attendance: LuCalendarCheck,
  billing: LuReceipt,
  calendar: LuCalendar,
  campaigns: LuMegaphone,
  customers: LuUserRoundSearch,
  enquiries: LuMessageCircle,
  expenses: LuWallet,
  gst: LuFileText,
  inventory: LuPackage,
  loyalty: LuGift,
  marketing: LuMegaphone,
  membership: LuBadgePercent,
  menu: LuList,
  passcode: LuLock,
  profile: LuUser,
  profit: LuChartNoAxesCombined,
  revenue: LuIndianRupee,
  staff: LuUsers,
  subscription: LuCreditCard,
  whatsapp: LuMessageCircle,
};

export function DashboardNavIcon({ name }) {
  const Icon = NAV_ICONS[name] || LuClipboardList || LuStore;
  return <Icon aria-hidden="true" />;
}

export default function AdminDashboardV2Sidebar({
  groups,
  businessName,
  logoUrl,
  operator,
  onDrawerOpenChange,
  onLogout,
}) {
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [desktopCollapsed, setDesktopCollapsed] = useState(false);
  const [failedLogoUrl, setFailedLogoUrl] = useState("");
  const openButtonRef = useRef(null);
  const closeButtonRef = useRef(null);
  const displayBusinessName = String(businessName || "").trim() || "Your Business";
  const normalizedLogoUrl = String(logoUrl || "").trim();
  const showLogo = normalizedLogoUrl && failedLogoUrl !== normalizedLogoUrl;
  const operatorName = String(operator?.name || "").trim();
  const operatorType = String(operator?.type || "").trim().toUpperCase();
  const operatorDesignation = String(
    operator?.designation || (operatorType === "ADMIN" ? "YNOT Admin" : operatorType === "OWNER" ? "Owner" : "")
  ).trim();
  const operatorTitle = [operatorName, operatorDesignation].filter(Boolean).join(" · ");
  const updateDrawerOpen = (open) => {
    setDrawerOpen(open);
    onDrawerOpenChange?.(open);
  };

  useEffect(() => {
    if (!drawerOpen) return undefined;
    const previousOverflow = document.body.style.overflow;
    const openButton = openButtonRef.current;
    const dashboardOverlay = openButton?.closest(".new-dashboard-overlay");
    const previousOverlayOverflow = dashboardOverlay?.style.overflowY || "";
    document.body.style.overflow = "hidden";
    if (dashboardOverlay) dashboardOverlay.style.overflowY = "hidden";
    closeButtonRef.current?.focus();

    const handleKeyDown = (event) => {
      if (event.key === "Escape") {
        setDrawerOpen(false);
        onDrawerOpenChange?.(false);
      }
      if (event.key !== "Tab") return;
      const drawer = document.getElementById("admin-v2-navigation");
      const focusable = Array.from(drawer?.querySelectorAll("button:not([disabled])") || []);
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      if (dashboardOverlay) dashboardOverlay.style.overflowY = previousOverlayOverflow;
      window.removeEventListener("keydown", handleKeyDown);
      openButton?.focus();
    };
  }, [drawerOpen, onDrawerOpenChange]);

  const navigate = (item) => {
    if (item.locked) return;
    updateDrawerOpen(false);
    item.onSelect();
  };

  return (
    <div className={`admin-v2-sidebar-host ${desktopCollapsed ? "collapsed" : ""}`}>
      <button
        ref={openButtonRef}
        type="button"
        className="admin-v2-mobile-menu-button"
        aria-label="Open dashboard navigation"
        aria-expanded={drawerOpen}
        aria-controls="admin-v2-navigation"
        onClick={() => updateDrawerOpen(true)}
      >
        <LuMenu aria-hidden="true" />
        <span>Menu</span>
      </button>

      {drawerOpen ? (
        <button
          type="button"
          className="admin-v2-drawer-backdrop"
          aria-label="Close dashboard navigation"
          onClick={() => updateDrawerOpen(false)}
        />
      ) : null}

      <aside
        id="admin-v2-navigation"
        className={`admin-v2-sidebar ${drawerOpen ? "open" : ""}`}
        aria-label="Admin dashboard navigation"
        role={drawerOpen ? "dialog" : undefined}
        aria-modal={drawerOpen ? "true" : undefined}
      >
        <div className="admin-v2-sidebar-heading">
          <div className="admin-v2-sidebar-brand-section">
            <div className="admin-v2-sidebar-brand">
              <div className="admin-v2-business-logo">
                {showLogo ? (
                  // Vendor logos use runtime URLs, so Next Image cannot preconfigure their hosts.
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={normalizedLogoUrl}
                    alt={`${displayBusinessName} logo`}
                    onError={() => setFailedLogoUrl(normalizedLogoUrl)}
                  />
                ) : (
                  <span aria-hidden="true">{getBusinessInitials(displayBusinessName)}</span>
                )}
              </div>
              <div className="admin-v2-business-copy">
                <strong title={displayBusinessName}>{displayBusinessName}</strong>
                <small>Business Dashboard</small>
              </div>
            </div>
          </div>
          <div className="admin-v2-sidebar-control-section">
            <button
              ref={closeButtonRef}
              type="button"
              className="admin-v2-sidebar-close"
              aria-label="Close dashboard navigation"
              onClick={() => updateDrawerOpen(false)}
            >
              <LuX aria-hidden="true" />
            </button>
            <button
              type="button"
              className="admin-v2-sidebar-collapse"
              aria-label={desktopCollapsed ? "Expand dashboard sidebar" : "Collapse dashboard sidebar"}
              aria-pressed={desktopCollapsed}
              onClick={() => setDesktopCollapsed((current) => !current)}
            >
              {desktopCollapsed ? <LuChevronRight aria-hidden="true" /> : <LuChevronLeft aria-hidden="true" />}
            </button>
          </div>
        </div>

        <nav className="admin-v2-sidebar-scroll">
          {groups.map((group) => (
            <section key={group.id} className="admin-v2-nav-group">
              <h2>{group.label}</h2>
              {group.items.map((item) => (
                <button
                  type="button"
                  key={item.id}
                  className={item.locked ? "locked" : ""}
                  title={desktopCollapsed ? `${item.label}${item.locked ? " (access restricted)" : ""}` : undefined}
                  aria-disabled={item.locked ? "true" : undefined}
                  disabled={item.locked}
                  onClick={() => navigate(item)}
                >
                  <span className="admin-v2-nav-icon"><DashboardNavIcon name={item.icon} /></span>
                  <span className="admin-v2-nav-label">{item.label}</span>
                  {item.locked ? <LuLock className="admin-v2-nav-lock" aria-label="Access restricted" /> : null}
                </button>
              ))}
            </section>
          ))}
        </nav>
        {onLogout ? (
          <div className="admin-v2-sidebar-footer">
            {operatorName ? (
              <div className="admin-v2-operator-identity" title={operatorTitle} aria-label={`Logged in as ${operatorTitle}`}>
                <span className="admin-v2-operator-icon"><LuUser aria-hidden="true" /></span>
                <span className="admin-v2-operator-copy">
                  <strong>{operatorName}</strong>
                  {operatorDesignation ? <small>{operatorDesignation}</small> : null}
                </span>
              </div>
            ) : null}
            <button type="button" onClick={onLogout} title={desktopCollapsed ? "Logout" : undefined}>
              <LuLogOut aria-hidden="true" />
              <span>Logout</span>
            </button>
          </div>
        ) : null}
      </aside>
    </div>
  );
}
