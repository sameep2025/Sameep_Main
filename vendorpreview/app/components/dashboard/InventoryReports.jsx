"use client";

import { useEffect, useRef, useState } from "react";
import { FiAlertTriangle, FiBox, FiDownload, FiSearch } from "react-icons/fi";
import { downloadInventoryReportCsv, getInventoryReport } from "./inventoryApi";
import { formatInventoryCurrencyPaise } from "./inventoryUi.mjs";

const REPORTS = [
  { id: "current-stock", label: "Current Stock" },
  { id: "low-stock", label: "Low / Negative Stock" },
];

const PENDING_REPORTS = ["Stock Movements", "Service Consumption", "Retail Sales & Usage"];

const STATUS_LABELS = {
  NEGATIVE: "Negative",
  OUT_OF_STOCK: "Out of Stock",
  LOW_STOCK: "Low Stock",
  IN_STOCK: "In Stock",
};

function packageEquivalent(row) {
  if (!Number.isFinite(Number(row.packageEquivalent))) return "Not configured";
  return `${Number(row.packageEquivalent).toLocaleString("en-IN", { maximumFractionDigits: 2 })} ${row.packageLabel || "packages"}`;
}

function ReportRow({ row, reportType }) {
  return (
    <article className={`inventory-report-row ${row.archived ? "archived" : ""}`}>
      <header>
        <div><strong>{row.productName}</strong><span>{row.category || "Uncategorised"} · {row.baseUnit}</span></div>
        <div className="inventory-report-badges"><span className={`stock-${row.stockStatus.toLowerCase()}`}>{STATUS_LABELS[row.stockStatus]}</span>{row.archived ? <span className="archived">Archived</span> : null}</div>
      </header>
      {reportType === "current-stock" ? (
        <div className="inventory-report-metrics">
          <div><span>Current stock</span><strong>{Number(row.quantityBaseUnits).toLocaleString("en-IN")} {row.baseUnit}</strong><small>{packageEquivalent(row)}</small></div>
          <div><span>WAC / {row.baseUnit}</span><strong>{row.weightedAverageUnitCostPaise === null ? "Unknown" : formatInventoryCurrencyPaise(row.weightedAverageUnitCostPaise)}</strong><small>{row.costState === "KNOWN" ? "Weighted-average cost" : "Cost not available"}</small></div>
          <div><span>Inventory value</span><strong>{row.totalInventoryValuePaise === null ? "Unknown" : formatInventoryCurrencyPaise(row.totalInventoryValuePaise)}</strong><small>Current quantity × WAC</small></div>
          <div><span>Minimum threshold</span><strong>{row.thresholdConfigured ? `${Number(row.minimumStockThresholdBaseUnits).toLocaleString("en-IN")} ${row.baseUnit}` : "Not configured"}</strong><small>{STATUS_LABELS[row.stockStatus]}</small></div>
        </div>
      ) : (
        <div className="inventory-report-metrics low-stock">
          <div><span>Current stock</span><strong>{Number(row.quantityBaseUnits).toLocaleString("en-IN")} {row.baseUnit}</strong></div>
          <div><span>Minimum threshold</span><strong>{row.thresholdConfigured ? `${Number(row.minimumStockThresholdBaseUnits).toLocaleString("en-IN")} ${row.baseUnit}` : "Not configured"}</strong></div>
          <div><span>Suggested replenishment</span><strong>{row.suggestedReplenishmentBaseUnits === null ? "Not available" : `${Number(row.suggestedReplenishmentBaseUnits).toLocaleString("en-IN")} ${row.baseUnit}`}</strong></div>
        </div>
      )}
    </article>
  );
}

export default function InventoryReports({ vendorId, categories = [] }) {
  const [reportType, setReportType] = useState("current-stock");
  const [filters, setFilters] = useState({ search: "", category: "", status: "ALL", stockStatus: "" });
  const filtersRef = useRef(filters);
  filtersRef.current = filters;
  const [report, setReport] = useState(null);
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState("");

  async function load(signal) {
    setLoading(true);
    setError("");
    try {
      setReport(await getInventoryReport(vendorId, reportType, filters, { signal }));
    } catch (requestError) {
      if (requestError?.name !== "AbortError") setError(requestError.message);
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError("");
    getInventoryReport(vendorId, reportType, filtersRef.current, { signal: controller.signal })
      .then(setReport)
      .catch((requestError) => {
        if (requestError?.name !== "AbortError") setError(requestError.message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [vendorId, reportType]);

  async function exportCsv() {
    setExporting(true);
    setError("");
    try {
      await downloadInventoryReportCsv(vendorId, reportType, filters);
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setExporting(false);
    }
  }

  const setFilter = (field, value) => setFilters((current) => ({ ...current, [field]: value }));

  return (
    <section className="inventory-section inventory-reports">
      <div className="inventory-section-heading"><div><span>INVENTORY REPORTS</span><h3>Stock Reports</h3></div><button type="button" className="inventory-button secondary" disabled={exporting || loading} onClick={exportCsv}><FiDownload /> {exporting ? "Exporting..." : "Export CSV"}</button></div>
      <div className="inventory-report-navigation">
        {REPORTS.map((item) => <button type="button" key={item.id} className={reportType === item.id ? "active" : ""} onClick={() => setReportType(item.id)}>{item.label}</button>)}
      </div>
      <form className="inventory-filter-grid products" onSubmit={(event) => { event.preventDefault(); load(); }}>
        <label><span>Product</span><input value={filters.search} onChange={(event) => setFilter("search", event.target.value)} placeholder="Search product" /></label>
        <label><span>Category</span><select value={filters.category} onChange={(event) => setFilter("category", event.target.value)}><option value="">All categories</option>{categories.map((category) => <option key={category}>{category}</option>)}</select></label>
        <label><span>Product status</span><select value={filters.status} onChange={(event) => setFilter("status", event.target.value)}><option value="ALL">Active and archived</option><option value="ACTIVE">Active</option><option value="ARCHIVED">Archived</option></select></label>
        {reportType === "low-stock" ? <label><span>Stock status</span><select value={filters.stockStatus} onChange={(event) => setFilter("stockStatus", event.target.value)}><option value="">All low / negative</option><option value="NEGATIVE">Negative</option><option value="OUT_OF_STOCK">Out of Stock</option><option value="LOW_STOCK">Low Stock</option></select></label> : null}
        <button className="inventory-button primary" type="submit"><FiSearch /> Apply</button>
      </form>
      {error ? <div className="inventory-banner error"><FiAlertTriangle /><span>{error}</span></div> : null}
      {report ? <div className="inventory-report-summary"><div><span>Products</span><strong>{report.summary.productCount}</strong></div>{reportType === "current-stock" ? <><div><span>Known inventory value</span><strong>{formatInventoryCurrencyPaise(report.summary.knownInventoryValuePaise)}</strong></div><div><span>Unknown costs</span><strong>{report.summary.unknownCostProductCount}</strong></div></> : null}</div> : null}
      {loading ? <div className="inventory-empty">Loading report...</div> : report?.rows?.length ? <div className="inventory-report-list">{report.rows.map((row) => <ReportRow key={row.productId} row={row} reportType={reportType} />)}</div> : <div className="inventory-empty"><FiBox /><strong>No products match this report</strong><span>Change the filters or update stock thresholds.</span></div>}
      <div className="inventory-pending-reports"><strong>Upcoming reports</strong><div>{PENDING_REPORTS.map((label) => <span key={label}>{label}<small>Pending</small></span>)}</div></div>
    </section>
  );
}
