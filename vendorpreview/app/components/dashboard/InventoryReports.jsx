"use client";

import { useEffect, useRef, useState } from "react";
import { FiAlertTriangle, FiBox, FiDownload, FiSearch } from "react-icons/fi";
import { downloadInventoryReportCsv, getInventoryReport } from "./inventoryApi";
import {
  formatInventoryCurrencyPaise,
  getInventoryReportRowKey,
  getServiceProductBreakdown,
  getServiceProductRowKey,
  isInventoryReportCurrent,
} from "./inventoryUi.mjs";

const REPORTS = [
  { id: "current-stock", label: "Current Stock" },
  { id: "low-stock", label: "Low / Negative Stock" },
  { id: "product-consumption", label: "Product Consumption" },
  { id: "service-consumption", label: "Service-wise Consumption" },
  { id: "retail-sales", label: "Retail Product Sales" },
];

const PENDING_REPORTS = [];

const PERIOD_OPTIONS = [
  { value: "today", label: "Today" },
  { value: "this_month", label: "This Month" },
  { value: "last_month", label: "Last Month" },
  { value: "custom", label: "Custom Date Range" },
];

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

function currentIstDates() {
  const shifted = new Date(Date.now() + (330 * 60 * 1000));
  const year = shifted.getUTCFullYear();
  const month = String(shifted.getUTCMonth() + 1).padStart(2, "0");
  const day = String(shifted.getUTCDate()).padStart(2, "0");
  return { today: `${year}-${month}-${day}`, monthStart: `${year}-${month}-01` };
}

function quantity(value, unit) {
  return `${Number(value || 0).toLocaleString("en-IN")} ${unit}`;
}

function ReportRow({ row, reportType }) {
  if (reportType === "retail-sales") {
    const costDescription = row.costState === "PARTIAL"
      ? `${quantity(row.knownCostQuantityBaseUnits, row.baseUnit)} costed; ${quantity(row.unknownCostQuantityBaseUnits, row.baseUnit)} unknown`
      : row.costState === "UNKNOWN" ? "Historical cost unavailable" : "Historical recorded cost";
    return (
      <article className={`inventory-report-row ${row.archived ? "archived" : ""}`}>
        <header>
          <div><strong>{row.productName}</strong><span>{row.category || "Uncategorised"} · {row.baseUnit} · {row.sellingPackage}</span></div>
          <div className="inventory-report-badges">
            {row.archived ? <span className="archived">Archived</span> : row.productStatus === "HISTORICAL" ? <span className="archived">Historical</span> : null}
            {!row.financialComplete ? <span className="warning">Financial allocation incomplete</span> : null}
            {!row.costComplete ? <span className="warning">Cost incomplete</span> : null}
          </div>
        </header>
        <div className="inventory-report-metrics retail-sales">
          <div><span>Quantity sold</span><strong>{Number(row.quantityPackages || 0).toLocaleString("en-IN")} package(s)</strong><small>{quantity(row.quantityBaseUnits, row.baseUnit)} · {Number(row.distinctBillCount || 0).toLocaleString("en-IN")} bill(s)</small></div>
          <div><span>Gross sales</span><strong>{formatInventoryCurrencyPaise(row.grossSalesPaise)}</strong><small>Before allocated discounts</small></div>
          <div><span>Allocated discounts</span><strong>{row.allocatedDiscountsPaise === null ? "Unavailable" : formatInventoryCurrencyPaise(row.allocatedDiscountsPaise)}</strong><small>{row.financialComplete ? "Revenue Dashboard allocation" : "Historical allocation incomplete"}</small></div>
          <div><span>Net sales</span><strong>{row.netSalesPaise === null ? "Unavailable" : formatInventoryCurrencyPaise(row.netSalesPaise)}</strong><small>Gross less allocated discounts</small></div>
          <div><span>Recorded cost</span><strong>{row.recordedInventoryCostPaise === null ? "Unknown" : formatInventoryCurrencyPaise(row.recordedInventoryCostPaise)}</strong><small>{costDescription}{row.recordedInventoryCostPaise === null && row.knownInventoryCostPaise > 0 ? ` · ${formatInventoryCurrencyPaise(row.knownInventoryCostPaise)} known` : ""}</small></div>
          <div><span>Gross profit</span><strong>{row.grossProfitPaise === null ? "Unavailable" : formatInventoryCurrencyPaise(row.grossProfitPaise)}</strong><small>Net sales less recorded cost</small></div>
        </div>
      </article>
    );
  }
  if (reportType === "service-consumption") {
    const breakdown = getServiceProductBreakdown(row);
    const attributionIssues = Array.isArray(row.attributionIssues)
      ? row.attributionIssues.filter(Boolean).join(". ")
      : "";
    return (
      <details className={`inventory-report-row inventory-service-report-row ${row.attributionAvailable ? "" : "unallocated"}`}>
        <summary>
          <div className="inventory-service-report-title">
            <strong>{row.serviceName}</strong>
            <span>{row.servicePathLabel || "Service category/path unavailable"}</span>
          </div>
          <div><span>Service units</span><strong>{row.serviceUnitsPerformed === null ? "Unavailable" : Number(row.serviceUnitsPerformed).toLocaleString("en-IN")}</strong></div>
          <div><span>Recorded cost</span><strong>{row.recordedConsumptionCostPaise === null ? "Unknown" : formatInventoryCurrencyPaise(row.recordedConsumptionCostPaise)}</strong></div>
          <span className="inventory-service-report-expand">View products</span>
        </summary>
        {!row.attributionAvailable ? <div className="inventory-report-attribution-warning"><FiAlertTriangle /><span>{attributionIssues || "Historical service attribution is unavailable."} The quantity remains included in report totals.</span></div> : null}
        <div className="inventory-service-product-breakdown">
          {breakdown.state === "available" ? breakdown.products.map((product, index) => (
            <div key={getServiceProductRowKey(product, index)}>
              <div><strong>{product.productName}</strong><span>{product.productStatus === "ARCHIVED" ? "Archived · " : ""}{product.baseUnit}</span></div>
              <div><span>Consumed</span><strong>{quantity(product.quantityBaseUnits, product.baseUnit)}</strong></div>
              <div><span>Recorded cost</span><strong>{product.recordedConsumptionCostPaise === null ? "Unknown" : formatInventoryCurrencyPaise(product.recordedConsumptionCostPaise)}</strong><small>{product.costState === "PARTIAL" ? `${quantity(product.knownCostQuantityBaseUnits, product.baseUnit)} costed; ${quantity(product.unknownCostQuantityBaseUnits, product.baseUnit)} unknown` : product.costState === "UNKNOWN" ? "Historical cost unavailable" : "Historical recorded cost"}</small></div>
            </div>
          )) : <div className="inventory-report-breakdown-unavailable"><FiAlertTriangle /><span>{breakdown.state === "missing" ? "Product breakdown is missing from the report response." : "No product consumption breakdown is available for this service."}</span></div>}
        </div>
      </details>
    );
  }
  if (reportType === "product-consumption") {
    const costDescription = row.costState === "PARTIAL"
      ? `${quantity(row.knownCostQuantityBaseUnits, row.baseUnit)} costed; ${quantity(row.unknownCostQuantityBaseUnits, row.baseUnit)} unknown`
      : row.costState === "UNKNOWN" ? "Historical cost unavailable" : "Historical recorded cost";
    return (
      <article className={`inventory-report-row ${row.archived ? "archived" : ""}`}>
        <header>
          <div><strong>{row.productName}</strong><span>{row.category || "Uncategorised"} · {row.baseUnit}</span></div>
          <div className="inventory-report-badges">{row.archived ? <span className="archived">Archived</span> : row.productStatus === "HISTORICAL" ? <span className="archived">Historical</span> : null}</div>
        </header>
        <div className="inventory-report-metrics consumption">
          <div><span>Total consumed</span><strong>{quantity(row.quantityBaseUnits, row.baseUnit)}</strong><small>Applied service consumption</small></div>
          <div><span>Distinct bills</span><strong>{Number(row.distinctBillCount || 0).toLocaleString("en-IN")}</strong><small>{Number(row.movementCount || 0).toLocaleString("en-IN")} ledger movement(s)</small></div>
          <div><span>Recorded cost</span><strong>{row.recordedConsumptionCostPaise === null ? "Unknown" : formatInventoryCurrencyPaise(row.recordedConsumptionCostPaise)}</strong><small>{costDescription}</small></div>
        </div>
      </article>
    );
  }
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

export default function InventoryReports({ vendorId, categories = [], products = [] }) {
  const initialDates = currentIstDates();
  const [reportType, setReportType] = useState("current-stock");
  const [filters, setFilters] = useState({
    search: "",
    category: "",
    status: "ALL",
    stockStatus: "",
    period: "this_month",
    from: initialDates.monthStart,
    to: initialDates.today,
    productId: "",
  });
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
    setReport(null);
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
  const consumptionReport = reportType === "product-consumption";
  const serviceConsumptionReport = reportType === "service-consumption";
  const retailSalesReport = reportType === "retail-sales";
  const datedConsumptionReport = consumptionReport || serviceConsumptionReport || retailSalesReport;
  const activeReport = isInventoryReportCurrent(report, reportType) ? report : null;
  const consumptionQuantities = activeReport?.summary?.quantityTotalsByUnit || {};
  const selectReport = (nextReportType) => {
    if (nextReportType === reportType) return;
    setReport(null);
    setLoading(true);
    setError("");
    setReportType(nextReportType);
  };

  return (
    <section className="inventory-section inventory-reports">
      <div className="inventory-section-heading"><div><span>INVENTORY REPORTS</span><h3>Inventory Reports</h3></div><button type="button" className="inventory-button secondary" disabled={exporting || loading} onClick={exportCsv}><FiDownload /> {exporting ? "Exporting..." : "Export CSV"}</button></div>
      <div className="inventory-report-navigation">
        {REPORTS.map((item) => <button type="button" key={item.id} className={reportType === item.id ? "active" : ""} onClick={() => selectReport(item.id)}>{item.label}</button>)}
      </div>
      <form className="inventory-filter-grid products" onSubmit={(event) => { event.preventDefault(); load(); }}>
        {datedConsumptionReport ? <>
          <label><span>Period</span><select value={filters.period} onChange={(event) => setFilter("period", event.target.value)}>{PERIOD_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</select></label>
          {filters.period === "custom" ? <><label><span>From</span><input className="inventory-date-input" type="date" value={filters.from} max={filters.to || initialDates.today} onChange={(event) => setFilter("from", event.target.value)} required /></label><label><span>To</span><input className="inventory-date-input" type="date" value={filters.to} min={filters.from} max={initialDates.today} onChange={(event) => setFilter("to", event.target.value)} required /></label></> : null}
          {serviceConsumptionReport ? <label><span>Service</span><input value={filters.service || ""} onChange={(event) => setFilter("service", event.target.value)} placeholder="Search service" /></label> : null}
          <label><span>Product</span><select value={filters.productId} onChange={(event) => setFilter("productId", event.target.value)}><option value="">All products</option>{products.map((product) => <option key={product.id} value={product.id}>{product.name}{product.status === "ARCHIVED" ? " (Archived)" : ""}</option>)}</select></label>
          {serviceConsumptionReport ? <label><span>Service category / path</span><input value={filters.serviceCategory || ""} onChange={(event) => setFilter("serviceCategory", event.target.value)} placeholder="Search category or path" /></label> : <label><span>Category</span><select value={filters.category} onChange={(event) => setFilter("category", event.target.value)}><option value="">All categories</option>{categories.map((category) => <option key={category}>{category}</option>)}</select></label>}
        </> : <>
          <label><span>Product</span><input value={filters.search} onChange={(event) => setFilter("search", event.target.value)} placeholder="Search product" /></label>
          <label><span>Category</span><select value={filters.category} onChange={(event) => setFilter("category", event.target.value)}><option value="">All categories</option>{categories.map((category) => <option key={category}>{category}</option>)}</select></label>
          <label><span>Product status</span><select value={filters.status} onChange={(event) => setFilter("status", event.target.value)}><option value="ALL">Active and archived</option><option value="ACTIVE">Active</option><option value="ARCHIVED">Archived</option></select></label>
          {reportType === "low-stock" ? <label><span>Stock status</span><select value={filters.stockStatus} onChange={(event) => setFilter("stockStatus", event.target.value)}><option value="">All low / negative</option><option value="NEGATIVE">Negative</option><option value="OUT_OF_STOCK">Out of Stock</option><option value="LOW_STOCK">Low Stock</option></select></label> : null}
        </>}
        <button className="inventory-button primary" type="submit"><FiSearch /> Apply</button>
      </form>
      {error ? <div className="inventory-banner error"><FiAlertTriangle /><span>{error}</span></div> : null}
      {activeReport ? <div className="inventory-report-summary">
        {serviceConsumptionReport ? <>
          <div><span>Services</span><strong>{activeReport.summary.serviceCount}</strong></div>
          <div><span>Service units</span><strong>{activeReport.summary.serviceUnitsPerformed}</strong></div>
          {["ml", "g", "pcs"].map((unit) => <div key={unit}><span>Consumed ({unit})</span><strong>{Number(consumptionQuantities[unit] || 0).toLocaleString("en-IN")}</strong></div>)}
          <div><span>Recorded known cost</span><strong>{formatInventoryCurrencyPaise(activeReport.summary.knownRecordedConsumptionCostPaise)}</strong></div>
          <div><span>Unallocated movements</span><strong>{activeReport.summary.unallocatedMovementCount}</strong></div>
        </> : retailSalesReport ? <>
          <div><span>Products</span><strong>{activeReport.summary.productCount}</strong></div>
          {["ml", "g", "pcs"].map((unit) => <div key={unit}><span>Sold ({unit})</span><strong>{Number(consumptionQuantities[unit] || 0).toLocaleString("en-IN")}</strong></div>)}
          <div><span>Gross sales</span><strong>{formatInventoryCurrencyPaise(activeReport.summary.grossSalesPaise)}</strong></div>
          <div><span>Allocated discounts</span><strong>{activeReport.summary.allocatedDiscountsPaise === null ? "Unavailable" : formatInventoryCurrencyPaise(activeReport.summary.allocatedDiscountsPaise)}</strong></div>
          <div><span>Net sales</span><strong>{activeReport.summary.netSalesPaise === null ? "Unavailable" : formatInventoryCurrencyPaise(activeReport.summary.netSalesPaise)}</strong></div>
          <div><span>Known inventory cost</span><strong>{formatInventoryCurrencyPaise(activeReport.summary.knownInventoryCostPaise)}</strong></div>
          <div><span>Gross profit</span><strong>{activeReport.summary.grossProfitPaise === null ? "Unavailable" : formatInventoryCurrencyPaise(activeReport.summary.grossProfitPaise)}</strong></div>
        </> : <>
          <div><span>Products</span><strong>{activeReport.summary.productCount}</strong></div>
          {reportType === "current-stock" ? <>
            <div><span>Known inventory value</span><strong>{formatInventoryCurrencyPaise(activeReport.summary.knownInventoryValuePaise)}</strong></div>
            <div><span>Unknown costs</span><strong>{activeReport.summary.unknownCostProductCount}</strong></div>
          </> : consumptionReport ? <>
            <div><span>Distinct bills</span><strong>{activeReport.summary.distinctBillCount}</strong></div>
            {["ml", "g", "pcs"].map((unit) => <div key={unit}><span>Consumed ({unit})</span><strong>{Number(consumptionQuantities[unit] || 0).toLocaleString("en-IN")}</strong></div>)}
            <div><span>Recorded known cost</span><strong>{formatInventoryCurrencyPaise(activeReport.summary.knownRecordedConsumptionCostPaise)}</strong></div>
            <div><span>Unknown costs</span><strong>{activeReport.summary.unknownCostProductCount}</strong></div>
          </> : null}
        </>}
      </div> : null}
      {loading ? <div className="inventory-empty">Loading report...</div> : activeReport?.rows?.length ? <div className="inventory-report-list">{activeReport.rows.map((row, index) => <ReportRow key={getInventoryReportRowKey(reportType, row, index)} row={row} reportType={reportType} />)}</div> : <div className="inventory-empty"><FiBox /><strong>{retailSalesReport ? "No retail product sales match this report" : datedConsumptionReport ? "No service consumption matches this report" : "No products match this report"}</strong><span>{datedConsumptionReport ? "Change the period or report filters." : "Change the filters or update stock thresholds."}</span></div>}
      {PENDING_REPORTS.length ? <div className="inventory-pending-reports"><strong>Upcoming reports</strong><div>{PENDING_REPORTS.map((label) => <span key={label}>{label}<small>Pending</small></span>)}</div></div> : null}
    </section>
  );
}
