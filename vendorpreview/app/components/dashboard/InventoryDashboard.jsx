"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  FiActivity,
  FiAlertTriangle,
  FiArchive,
  FiBox,
  FiCheckCircle,
  FiClipboard,
  FiEdit3,
  FiPlus,
  FiRefreshCw,
  FiSearch,
  FiTrendingDown,
  FiX,
} from "react-icons/fi";
import { getInventoryBillDetail, inventoryQuery, inventoryRequest } from "./inventoryApi";
import InventoryDateInput from "./InventoryDateInput";
import InventoryServiceMapping from "./InventoryServiceMapping";
import InventoryReports from "./InventoryReports";
import {
  INVENTORY_TABS,
  MOVEMENT_LABELS,
  calculateExpectedStock,
  calculateStockReceipt,
  createInventoryOperationKey,
  formatInventoryCurrencyPaise,
  formatInventoryDate,
  getInventoryActivityDateLimits,
  getInventoryQuantityLabel,
  getSimilarProductWarning,
  getStockPresentation,
  isPositiveWholeNumber,
} from "./inventoryUi.mjs";
import "./InventoryDashboard.css";

const EMPTY_PRODUCT = {
  name: "",
  category: "",
  baseUnit: "ml",
  packageSizeBaseUnits: "",
  packageLabel: "",
  lowStockThresholdBaseUnits: "0",
  retailEnabled: false,
  retailPriceRupees: "",
  gstPercent: "0",
  hsn: "",
};

function toProductForm(product) {
  if (!product) return EMPTY_PRODUCT;
  return {
    name: product.name || "",
    category: product.category || "",
    baseUnit: product.baseUnit || "ml",
    packageSizeBaseUnits: String(product.packageSizeBaseUnits ?? ""),
    packageLabel: product.packageLabel || "",
    lowStockThresholdBaseUnits: String(product.lowStockThresholdBaseUnits ?? 0),
    retailEnabled: product.retailEnabled === true,
    retailPriceRupees:
      product.retailPricePaise === null || product.retailPricePaise === undefined
        ? ""
        : String(product.retailPricePaise / 100),
    gstPercent: String(Number(product.gstRateBps || 0) / 100),
    hsn: product.hsn || "",
  };
}

function ProductForm({ product, products, saving, onCancel, onSave }) {
  const [form, setForm] = useState(() => toProductForm(product));
  const [error, setError] = useState("");
  const warning = getSimilarProductWarning(form.name, products, product?.id);

  function update(field, value) {
    setForm((current) => ({ ...current, [field]: value }));
  }

  function submit(event) {
    event.preventDefault();
    setError("");
    if (!form.name.trim()) return setError("Product name is required.");
    if (!isPositiveWholeNumber(form.packageSizeBaseUnits) || Number(form.packageSizeBaseUnits) > 1_000_000) {
      return setError("Package size must be a whole number from 1 to 1,000,000.");
    }
    const lowStock = Number(form.lowStockThresholdBaseUnits || 0);
    if (!Number.isSafeInteger(lowStock) || lowStock < 0 || lowStock > 10_000_000) {
      return setError("Low-stock threshold must be a whole number from 0 to 10,000,000.");
    }
    const retailRupees = Number(form.retailPriceRupees);
    if (form.retailEnabled && (!Number.isFinite(retailRupees) || retailRupees < 0 || retailRupees > 1_000_000)) {
      return setError("Retail price is required and cannot exceed ₹10,00,000.");
    }
    const gstPercent = Number(form.gstPercent || 0);
    if (!Number.isFinite(gstPercent) || gstPercent < 0 || gstPercent > 100) {
      return setError("GST rate must be between 0% and 100%.");
    }
    onSave({
      name: form.name.trim(),
      category: form.category.trim(),
      baseUnit: form.baseUnit,
      packageSizeBaseUnits: Number(form.packageSizeBaseUnits),
      packageLabel: form.packageLabel.trim(),
      lowStockThresholdBaseUnits: lowStock,
      retailEnabled: form.retailEnabled,
      retailPricePaise: form.retailEnabled ? Math.round(retailRupees * 100) : null,
      gstRateBps: Math.round(gstPercent * 100),
      hsn: form.hsn.trim(),
    }).catch((saveError) => setError(saveError.message));
  }

  return (
    <form className="inventory-form" onSubmit={submit}>
      <div className="inventory-panel-heading">
        <div>
          <span>PRODUCT CATALOG</span>
          <h3>{product ? "Edit Product" : "Add Product"}</h3>
        </div>
        <button type="button" className="inventory-icon-button" onClick={onCancel} aria-label="Close product form"><FiX /></button>
      </div>
      <div className="inventory-form-grid">
        <label className="inventory-field inventory-field-wide">
          <span>Product Name *</span>
          <input value={form.name} maxLength={160} onChange={(event) => update("name", event.target.value)} autoFocus />
        </label>
        {warning ? <div className="inventory-inline-warning inventory-field-wide">{warning}</div> : null}
        <label className="inventory-field">
          <span>Category</span>
          <input value={form.category} maxLength={100} onChange={(event) => update("category", event.target.value)} placeholder="Hair care" />
        </label>
        <label className="inventory-field">
          <span>Base Unit *</span>
          <select value={form.baseUnit} onChange={(event) => update("baseUnit", event.target.value)}>
            <option value="ml">ml</option><option value="g">g</option><option value="pcs">pcs</option>
          </select>
        </label>
        <label className="inventory-field">
          <span>Package Size *</span>
          <input type="number" inputMode="numeric" min="1" max="1000000" value={form.packageSizeBaseUnits} onChange={(event) => update("packageSizeBaseUnits", event.target.value)} />
        </label>
        <label className="inventory-field">
          <span>Package Label</span>
          <input value={form.packageLabel} maxLength={80} onChange={(event) => update("packageLabel", event.target.value)} placeholder="bottle, tube, box" />
        </label>
        <label className="inventory-field">
          <span>Low Stock Threshold</span>
          <input type="number" inputMode="numeric" min="0" max="10000000" value={form.lowStockThresholdBaseUnits} onChange={(event) => update("lowStockThresholdBaseUnits", event.target.value)} />
        </label>
        <label className="inventory-field">
          <span>GST Rate (%)</span>
          <input type="number" inputMode="decimal" min="0" max="100" step="0.01" value={form.gstPercent} onChange={(event) => update("gstPercent", event.target.value)} />
        </label>
        <label className="inventory-field">
          <span>HSN Code</span>
          <input inputMode="numeric" maxLength={8} value={form.hsn} onChange={(event) => update("hsn", event.target.value.replace(/\D/g, ""))} placeholder="4, 6 or 8 digits" />
        </label>
        <label className="inventory-toggle inventory-field-wide">
          <input type="checkbox" checked={form.retailEnabled} onChange={(event) => update("retailEnabled", event.target.checked)} />
          <span>Available for Retail Sale</span>
        </label>
        {form.retailEnabled ? (
          <label className="inventory-field inventory-field-wide">
            <span>Retail Selling Price per Package (₹) *</span>
            <input type="number" inputMode="decimal" min="0" max="1000000" step="0.01" value={form.retailPriceRupees} onChange={(event) => update("retailPriceRupees", event.target.value)} />
          </label>
        ) : null}
      </div>
      {error ? <div className="inventory-error" role="alert">{error}</div> : null}
      <div className="inventory-form-actions">
        <button type="button" className="inventory-button secondary" onClick={onCancel}>Cancel</button>
        <button type="submit" className="inventory-button primary" disabled={saving}>{saving ? "Saving..." : "Save Product"}</button>
      </div>
    </form>
  );
}

function ProductDetails({ product, onClose, onEdit, onOperation, onArchive }) {
  const stock = getStockPresentation(product);
  return (
    <div className="inventory-form">
      <div className="inventory-panel-heading">
        <div><span>PRODUCT DETAILS</span><h3>{product.name}</h3></div>
        <button type="button" className="inventory-icon-button" onClick={onClose} aria-label="Close product details"><FiX /></button>
      </div>
      <div className={`inventory-detail-stock ${stock.tone}`}><span>Current Stock</span><strong>{stock.primary}</strong><small>{stock.secondary}</small></div>
      <dl className="inventory-detail-list">
        <div><dt>Category</dt><dd>{product.category || "Not set"}</dd></div>
        <div><dt>Package</dt><dd>{product.packageSizeBaseUnits.toLocaleString("en-IN")} {product.baseUnit} per {product.packageLabel || "package"}</dd></div>
        <div><dt>Low-stock threshold</dt><dd>{product.lowStockThresholdBaseUnits.toLocaleString("en-IN")} {product.baseUnit}</dd></div>
        <div><dt>Cost state</dt><dd>{product.stock.costState}</dd></div>
        <div><dt>Average unit cost</dt><dd>{product.stock.averageUnitCostPaise === null ? "Unknown" : `${formatInventoryCurrencyPaise(product.stock.averageUnitCostPaise)} per ${product.baseUnit}`}</dd></div>
        <div><dt>Retail sale</dt><dd>{product.retailEnabled ? formatInventoryCurrencyPaise(product.retailPricePaise) : "Disabled"}</dd></div>
        <div><dt>GST / HSN</dt><dd>{Number(product.gstRateBps || 0) / 100}%{product.hsn ? ` · ${product.hsn}` : ""}</dd></div>
        <div><dt>Status</dt><dd>{product.status}</dd></div>
      </dl>
      <div className="inventory-detail-actions">
        <button className="inventory-button secondary" type="button" onClick={onEdit}><FiEdit3 /> Edit</button>
        {product.status === "ACTIVE" ? <button className="inventory-button primary" type="button" onClick={() => onOperation("receipt")}><FiPlus /> Add Stock</button> : null}
        <button className="inventory-button secondary" type="button" onClick={onArchive}><FiArchive /> {product.status === "ARCHIVED" ? "Restore" : "Archive"}</button>
      </div>
    </div>
  );
}

function OperationPanel({ type, initialProduct, products, onClose, onComplete }) {
  const [productId, setProductId] = useState(initialProduct?.id || "");
  const [form, setForm] = useState({
    quantity: "",
    packages: "",
    costRupees: "",
    supplierName: "",
    invoiceReference: "",
    direction: "OUT",
    reason: "",
    notes: "",
    actualDate: getInventoryActivityDateLimits().max,
  });
  const [preview, setPreview] = useState(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [operationKey] = useState(() => createInventoryOperationKey(type));
  const activityDateLimits = useMemo(() => getInventoryActivityDateLimits(), []);
  const product = products.find((item) => item.id === productId) || initialProduct || null;
  const packageCalculation = calculateStockReceipt(product, form.packages, form.costRupees);
  const maximumPackageQuantity = product?.packageSizeBaseUnits
    ? Math.floor(10_000_000 / Number(product.packageSizeBaseUnits))
    : 10_000_000;
  const currentStock = Number(product?.stock?.quantityBaseUnits || 0);
  const labels = {
    opening: "Enter Opening Stock",
    receipt: "Add Stock",
    adjustment: "Stock Adjustment",
    check: "Physical Stock Check",
    usage: "Record Usage",
  };

  function update(field, value) {
    setForm((current) => ({ ...current, [field]: value }));
    if (type === "check") setPreview(null);
  }

  function openDatePicker(event) {
    const input = event.currentTarget;
    if (typeof input.showPicker !== "function") return;
    try {
      input.showPicker();
    } catch (pickerError) {
      void pickerError;
    }
  }

  function validateCommon() {
    if (!product) throw new Error("Select a product.");
    if (["adjustment", "check", "usage"].includes(type) && !isPositiveWholeNumber(form.quantity)) {
      if (type === "check" && Number(form.quantity) === 0) return;
      throw new Error("Enter a valid whole-number quantity.");
    }
    if (["adjustment", "check", "usage"].includes(type) && !form.reason.trim()) {
      throw new Error("Reason is required.");
    }
    if (["opening", "receipt"].includes(type) && !isPositiveWholeNumber(form.packages)) {
      throw new Error("Enter a valid whole number of packages.");
    }
    if (type === "opening" && packageCalculation.quantityBaseUnits > 10_000_000) {
      throw new Error("Total stock cannot exceed 10,000,000 base units.");
    }
    if (type === "opening" && form.costRupees !== "" && (!Number.isFinite(Number(form.costRupees)) || Number(form.costRupees) < 0 || Number(form.costRupees) > 1_000_000)) {
      throw new Error("Initial cost cannot exceed ₹10,00,000 per package.");
    }
    if (type === "receipt" && (!Number.isFinite(Number(form.costRupees)) || Number(form.costRupees) < 0 || Number(form.costRupees) > 1_000_000)) {
      throw new Error("Purchase cost is required and cannot exceed ₹10,00,000 per package.");
    }
  }

  async function previewCheck() {
    try {
      validateCommon();
      setSubmitting(true);
      setError("");
      const result = await inventoryRequest(product.vendorId, `/products/${product.id}/stock-checks/preview`, {
        method: "POST",
        body: { physicalCountBaseUnits: Number(form.quantity) },
      });
      setPreview(result.data);
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setSubmitting(false);
    }
  }

  async function submit(event) {
    event.preventDefault();
    try {
      validateCommon();
      if (type === "check" && !preview) return previewCheck();
      if (type === "opening" && !window.confirm(`Record ${Number(form.packages).toLocaleString("en-IN")} ${product.packageLabel || "package"}${Number(form.packages) === 1 ? "" : "s"} (${packageCalculation.quantityBaseUnits.toLocaleString("en-IN")} ${product.baseUnit}) as opening stock?`)) return;
      setSubmitting(true);
      setError("");
      let path;
      let body;
      if (type === "opening") {
        path = `/products/${product.id}/opening-stock`;
        body = {
          quantityBaseUnits: packageCalculation.quantityBaseUnits,
          purchaseCostPerPackagePaise: form.costRupees === "" ? null : Math.round(Number(form.costRupees) * 100),
          notes: form.notes,
        };
      } else if (type === "receipt") {
        path = `/products/${product.id}/stock-receipts`;
        body = {
          packageQuantity: Number(form.packages),
          purchaseCostPerPackagePaise: Math.round(Number(form.costRupees) * 100),
          supplierName: form.supplierName,
          invoiceReference: form.invoiceReference,
          notes: form.notes,
          actualPurchaseDate: form.actualDate || undefined,
        };
      } else if (type === "adjustment") {
        path = `/products/${product.id}/adjustments`;
        body = {
          direction: form.direction,
          quantityBaseUnits: Number(form.quantity),
          reason: form.reason,
          notes: form.notes,
          actualActivityDate: form.actualDate || undefined,
        };
      } else if (type === "usage") {
        path = `/products/${product.id}/usage`;
        body = {
          quantityBaseUnits: Number(form.quantity),
          reason: form.reason,
          notes: form.notes,
          actualUsageDate: form.actualDate || undefined,
        };
      } else {
        path = `/products/${product.id}/stock-checks/confirm`;
        body = {
          physicalCountBaseUnits: Number(form.quantity),
          expectedBalanceVersion: preview.expectedBalanceVersion,
          reason: form.reason,
          notes: form.notes,
          actualCountDate: form.actualDate || undefined,
        };
      }
      await inventoryRequest(product.vendorId, path, {
        method: "POST",
        body,
        idempotencyKey: operationKey,
      });
      onComplete(`${labels[type]} completed.`);
    } catch (requestError) {
      if (requestError.code === "stale_stock_check") {
        setPreview(null);
        setError("Stock changed after your preview. Review the latest quantity and preview the check again.");
        onComplete("", { keepOpen: true, refreshOnly: true });
      } else {
        setError(requestError.message);
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form className="inventory-form" onSubmit={submit}>
      <div className="inventory-panel-heading">
        <div><span>STOCK OPERATION</span><h3>{labels[type]}</h3></div>
        <button type="button" className="inventory-icon-button" onClick={onClose} aria-label="Close operation"><FiX /></button>
      </div>
      <label className="inventory-field">
        <span>Product *</span>
        <select value={productId} onChange={(event) => setProductId(event.target.value)} disabled={Boolean(initialProduct)}>
          <option value="">Select product</option>
          {products.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select>
      </label>
      {product ? (
        <div className="inventory-current-stock">
          <span>Current stock</span><strong>{getStockPresentation(product).primary}</strong>
        </div>
      ) : null}
      {type === "receipt" ? (
        <>
          <div className="inventory-form-grid">
            <label className="inventory-field"><span>Packages Purchased *</span><input type="number" inputMode="numeric" min="1" value={form.packages} onChange={(event) => update("packages", event.target.value)} /></label>
            <label className="inventory-field"><span>Cost per Package (₹) *</span><input type="number" inputMode="decimal" min="0" max="1000000" step="0.01" value={form.costRupees} onChange={(event) => update("costRupees", event.target.value)} /></label>
            <label className="inventory-field"><span>Supplier Name</span><input maxLength={160} value={form.supplierName} onChange={(event) => update("supplierName", event.target.value)} /></label>
            <label className="inventory-field"><span>Invoice / Reference</span><input maxLength={120} value={form.invoiceReference} onChange={(event) => update("invoiceReference", event.target.value)} /></label>
          </div>
          {product ? <div className="inventory-calculation"><span>Total added: <strong>{packageCalculation.quantityBaseUnits.toLocaleString("en-IN")} {product.baseUnit}</strong></span><span>Purchase value: <strong>₹{packageCalculation.totalPurchaseRupees.toLocaleString("en-IN", { maximumFractionDigits: 2 })}</strong></span></div> : null}
        </>
      ) : type === "opening" ? (
        <>
          <label className="inventory-field">
            <span>Number of Packages *</span>
            <input type="number" inputMode="numeric" min="1" max={maximumPackageQuantity} value={form.packages} onChange={(event) => update("packages", event.target.value)} />
            {product ? <small className="inventory-field-hint">Package size: {product.packageSizeBaseUnits.toLocaleString("en-IN")} {product.baseUnit} per {product.packageLabel || "package"}</small> : null}
          </label>
          <label className="inventory-field"><span>Initial Cost per {product?.packageLabel || "Package"} (₹) — optional</span><input type="number" inputMode="decimal" min="0" max="1000000" step="0.01" value={form.costRupees} onChange={(event) => update("costRupees", event.target.value)} /></label>
          {product && isPositiveWholeNumber(form.packages) ? <div className="inventory-calculation inventory-opening-preview"><span>Total opening stock: <strong>{packageCalculation.quantityBaseUnits.toLocaleString("en-IN")} {product.baseUnit}</strong></span><span>Total stock value: <strong>{form.costRupees === "" ? "Cost not provided" : `₹${packageCalculation.totalPurchaseRupees.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`}</strong></span></div> : null}
        </>
      ) : (
        <label className="inventory-field">
          <span>{getInventoryQuantityLabel(type, product)} *</span>
          <input type="number" inputMode="numeric" min={type === "check" ? "0" : "1"} max="10000000" value={form.quantity} onChange={(event) => update("quantity", event.target.value)} />
        </label>
      )}
      {type === "adjustment" ? <label className="inventory-field"><span>Adjustment Type *</span><select value={form.direction} onChange={(event) => update("direction", event.target.value)}><option value="IN">Increase</option><option value="OUT">Decrease</option></select></label> : null}
      {["adjustment", "check", "usage"].includes(type) ? <label className="inventory-field"><span>Reason *</span><input maxLength={240} value={form.reason} onChange={(event) => update("reason", event.target.value)} /></label> : null}
      {type !== "opening" ? <label className="inventory-field"><span>Actual Activity Date</span><InventoryDateInput value={form.actualDate} min={activityDateLimits.min} max={activityDateLimits.max} onClick={openDatePicker} onChange={(event) => update("actualDate", event.target.value)} /></label> : null}
      <label className="inventory-field"><span>Notes</span><textarea rows="3" maxLength={500} value={form.notes} onChange={(event) => update("notes", event.target.value)} /></label>
      {product && ["adjustment", "usage"].includes(type) && isPositiveWholeNumber(form.quantity) ? <div className="inventory-calculation"><span>Expected stock</span><strong>{calculateExpectedStock(currentStock, type === "adjustment" ? form.direction : "OUT", form.quantity).toLocaleString("en-IN")} {product.baseUnit}</strong></div> : null}
      {preview ? <div className="inventory-check-preview"><strong>Review discrepancy</strong><span>System stock: {preview.currentQuantityBaseUnits.toLocaleString("en-IN")}</span><span>Physical count: {preview.physicalCountBaseUnits.toLocaleString("en-IN")}</span><span>Difference: {preview.differenceBaseUnits > 0 ? "+" : ""}{preview.differenceBaseUnits.toLocaleString("en-IN")}</span><small>Confirming records an auditable stock check, including a zero difference.</small></div> : null}
      {error ? <div className="inventory-error" role="alert">{error}</div> : null}
      <div className="inventory-form-actions">
        <button type="button" className="inventory-button secondary" onClick={onClose}>Cancel</button>
        <button type="submit" className="inventory-button primary" disabled={submitting}>{submitting ? "Please wait..." : type === "check" && !preview ? "Preview Difference" : type === "check" ? "Confirm Stock Check" : labels[type]}</button>
      </div>
    </form>
  );
}

function HistoryView({ rows, loading, filters, pagination, products, onFilter, onPage, onViewBill }) {
  return (
    <section className="inventory-section">
      <div className="inventory-section-heading"><div><span>IMMUTABLE LEDGER</span><h3>Stock History</h3></div></div>
      <form className="inventory-filter-grid inventory-history-filters" onSubmit={(event) => { event.preventDefault(); onFilter(); }}>
        <label className="inventory-history-filter-product"><span>Product</span><select value={filters.productId} onChange={(event) => filters.set("productId", event.target.value)}><option value="">All products</option>{products.map((product) => <option key={product.id} value={product.id}>{product.name}</option>)}</select></label>
        <label className="inventory-history-filter-movement"><span>Movement</span><select value={filters.movementType} onChange={(event) => filters.set("movementType", event.target.value)}><option value="">All movements</option>{Object.entries(MOVEMENT_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
        <label className="inventory-history-filter-from"><span>From</span><InventoryDateInput value={filters.from} onChange={(event) => filters.set("from", event.target.value)} /></label>
        <label className="inventory-history-filter-to"><span>To</span><InventoryDateInput value={filters.to} onChange={(event) => filters.set("to", event.target.value)} /></label>
        <button className="inventory-button primary" type="submit"><FiSearch /> Apply</button>
      </form>
      {loading ? <div className="inventory-empty">Loading stock history...</div> : rows.length ? (
        <div className="inventory-history-list">
          {rows.map((movement) => (
            <article className="inventory-history-row" key={movement.id}>
              <div className={`inventory-movement-icon ${movement.quantityDeltaBaseUnits < 0 ? "out" : "in"}`}>{movement.quantityDeltaBaseUnits < 0 ? <FiTrendingDown /> : <FiActivity />}</div>
              <div className="inventory-history-main"><strong>{movement.product.name || "Product"}</strong><span>{MOVEMENT_LABELS[movement.movementType] || movement.movementType}</span><small>{formatInventoryDate(movement.postedAt, true)}{movement.actualActivityAt && movement.actualActivityAt !== movement.postedAt ? ` · Activity ${formatInventoryDate(movement.actualActivityAt)}` : ""}</small>{movement.reason ? <small>{movement.reason}</small> : null}{movement.source.supplierName || movement.source.invoiceReference ? <small>{[movement.source.supplierName, movement.source.invoiceReference].filter(Boolean).join(" · ")}</small> : null}</div>
              <div className="inventory-history-quantity"><strong>{movement.quantityDeltaBaseUnits > 0 ? "+" : ""}{movement.quantityDeltaBaseUnits.toLocaleString("en-IN")} {movement.product.baseUnit}</strong><span>{movement.quantityBeforeBaseUnits.toLocaleString("en-IN")} → {movement.quantityAfterBaseUnits.toLocaleString("en-IN")}</span>{movement.cost.knownMovementCostPaise !== null ? <small>{formatInventoryCurrencyPaise(movement.cost.knownMovementCostPaise)}</small> : <small>Cost unknown</small>}</div>
              {["SERVICE_CONSUMPTION", "RETAIL_SALE"].includes(movement.movementType) && movement.source?.billingSessionId ? (
                <button type="button" className="inventory-view-bill" onClick={() => onViewBill(movement)}>View Bill</button>
              ) : null}
            </article>
          ))}
        </div>
      ) : <div className="inventory-empty"><FiClipboard /><strong>No stock movements found</strong><span>Completed stock operations will appear here.</span></div>}
      <div className="inventory-pagination"><button type="button" disabled={pagination.page <= 1} onClick={() => onPage(pagination.page - 1)}>Previous</button><span>Page {pagination.page} of {Math.max(1, pagination.pages)}</span><button type="button" disabled={pagination.page >= pagination.pages} onClick={() => onPage(pagination.page + 1)}>Next</button></div>
    </section>
  );
}

function InventoryBillModal({ movement, bill, loading, error, onClose }) {
  if (!movement) return null;
  const money = (value) => formatInventoryCurrencyPaise(Math.round(Number(value || 0) * 100));
  const itemType = (item) => item.itemType === "PRODUCT"
    ? "Retail Product"
    : item.itemType === "PACKAGE" ? "Package" : "Service";
  const itemStaff = (item) => {
    const allocations = Array.isArray(item.staffAllocations) && item.staffAllocations.length
      ? item.staffAllocations
      : item.retailStaffAllocations || [];
    if (allocations.length) {
      return allocations
        .map((allocation) => `${allocation.resourceName || "Staff"} ${Number(allocation.allocationPercent ?? allocation.allocationBps / 100)}%`)
        .join(", ");
    }
    return item.resourceName || item.retailStaffName || "Unassigned";
  };
  const movements = Array.isArray(bill?.inventoryMovements) && bill.inventoryMovements.length
    ? bill.inventoryMovements
    : [{
        ...movement,
        knownMovementCostPaise: movement.cost?.knownMovementCostPaise ?? null,
        breakdown: [],
      }];
  const billReference = bill?.gstInvoice?.invoiceNumber || String(bill?.billingSessionId || movement.source.billingSessionId).slice(-8).toUpperCase();
  return (
    <div className="inventory-bill-modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <section className="inventory-bill-modal" role="dialog" aria-modal="true" aria-labelledby="inventory-bill-title">
        <header><div><span>ORIGINATING BILL</span><h3 id="inventory-bill-title">Bill {billReference}</h3></div><button type="button" onClick={onClose} aria-label="Close bill details"><FiX /></button></header>
        {loading ? <div className="inventory-empty">Loading bill details...</div> : error ? <div className="inventory-banner error"><FiAlertTriangle /><span>{error}</span></div> : bill ? (
          <>
            <div className="inventory-bill-summary">
              <div><span>Date</span><strong>{formatInventoryDate(bill.completedAt || bill.createdAt, true)}</strong></div>
              <div><span>Customer</span><strong>{bill.customer?.name || "Walk-in"}</strong>{bill.customer?.phone ? <small>{bill.customer.phone}</small> : null}</div>
              <div><span>Status</span><strong>{bill.status || "COMPLETED"}</strong></div>
              <div><span>Payment</span><strong>{bill.paymentMode || "Not recorded"}</strong></div>
              <div><span>Bill amount</span><strong>{money(bill.totals?.billValue)}</strong></div>
              <div><span>Discount</span><strong>{money(bill.totals?.discountAmount)}</strong></div>
              <div><span>Final amount paid</span><strong>{money(bill.totals?.netCollected)}</strong></div>
            </div>
            <div className="inventory-bill-items">
              <h4>Bill Items</h4>
              {(bill.items || []).length ? (bill.items || []).map((item, index) => (
                <article key={`${item.itemId || item.name}-${index}`}>
                  <div><strong>{item.name || "Historical item"}</strong><span>{itemType(item)} · {itemStaff(item)}</span></div>
                  <div><span>{Number(item.qty || 0).toLocaleString("en-IN")} × {money(item.price)}</span><strong>{money(item.finalLineAmount ?? item.total)}</strong></div>
                </article>
              )) : <p>Bill item snapshots are unavailable for this historical bill.</p>}
            </div>
            <div className="inventory-bill-movements">
              <h4>Inventory Movements</h4>
              {movements.map((row, index) => {
                const highlighted = String(row.id || "") === String(movement.id || "");
                const cost = row.knownMovementCostPaise ?? row.cost?.knownMovementCostPaise ?? null;
                return (
                  <article className={highlighted ? "highlighted" : ""} key={row.id || `${row.movementType}-${index}`}>
                    <div className="inventory-bill-movement-head"><div><strong>{row.product?.name || "Historical product"}</strong><span>{MOVEMENT_LABELS[row.movementType] || row.movementType}</span></div>{highlighted ? <em>Opened movement</em> : null}</div>
                    <div className="inventory-bill-movement-values"><strong>{Number(row.quantityDeltaBaseUnits || 0).toLocaleString("en-IN")} {row.product?.baseUnit || ""}</strong><span>Stock {Number(row.quantityBeforeBaseUnits || 0).toLocaleString("en-IN")} → {Number(row.quantityAfterBaseUnits || 0).toLocaleString("en-IN")}</span><span>{cost === null ? "Recorded cost unavailable" : `Recorded cost ${formatInventoryCurrencyPaise(cost)}`}</span></div>
                    {(row.breakdown || []).length ? <div className="inventory-bill-movement-breakdown">{row.breakdown.map((entry, entryIndex) => <div key={`${entry.lineKey || entry.lineIndex}-${entryIndex}`}><span>{row.movementType === "SERVICE_CONSUMPTION" ? `${entry.serviceName || "Historical service"} × ${entry.serviceQuantity}` : `${entry.productName || row.product?.name} · ${entry.quantityPackages} ${entry.packageLabel}`}</span><strong>{Number(entry.quantityBaseUnits || 0).toLocaleString("en-IN")} {entry.baseUnit}</strong></div>)}</div> : null}
                  </article>
                );
              })}
            </div>
          </>
        ) : null}
      </section>
    </div>
  );
}

export default function InventoryDashboard({ vendorId }) {
  const [tab, setTab] = useState("overview");
  const [settings, setSettings] = useState(null);
  const [summary, setSummary] = useState(null);
  const [recent, setRecent] = useState([]);
  const [products, setProducts] = useState([]);
  const [productOptions, setProductOptions] = useState([]);
  const [productPagination, setProductPagination] = useState({ page: 1, pages: 1, total: 0, limit: 12 });
  const [productFilters, setProductFilters] = useState({ search: "", category: "", status: "ACTIVE", stock: "" });
  const [history, setHistory] = useState([]);
  const [historyPagination, setHistoryPagination] = useState({ page: 1, pages: 1, total: 0, limit: 20 });
  const [historyFilters, setHistoryFilters] = useState({ productId: "", movementType: "", from: "", to: "" });
  const [loading, setLoading] = useState(true);
  const [sectionLoading, setSectionLoading] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [editor, setEditor] = useState(null);
  const [detail, setDetail] = useState(null);
  const [operation, setOperation] = useState(null);
  const [saving, setSaving] = useState(false);
  const [billMovement, setBillMovement] = useState(null);
  const [billDetail, setBillDetail] = useState(null);
  const [billDetailLoading, setBillDetailLoading] = useState(false);
  const [billDetailError, setBillDetailError] = useState("");
  const checklistKey = `ynot-inventory-checklist-dismissed:${vendorId}`;
  const [checklistDismissed, setChecklistDismissed] = useState(false);

  const activeProductOptions = useMemo(
    () => productOptions.filter((product) => product.status === "ACTIVE"),
    [productOptions]
  );
  const categories = useMemo(
    () => [...new Set([...productOptions, ...products].map((product) => product.category).filter(Boolean))].sort(),
    [productOptions, products]
  );

  async function loadProducts(page = 1, filters = productFilters) {
    const stockFlag = filters.stock === "low" ? { lowStock: true } : filters.stock === "negative" ? { negativeStock: true } : {};
    const response = await inventoryRequest(vendorId, `/products${inventoryQuery({ page, limit: 12, search: filters.search, category: filters.category, status: filters.status, ...stockFlag })}`);
    setProducts(response.data || []);
    setProductPagination(response.pagination || { page, pages: 1, total: 0, limit: 12 });
  }

  async function loadProductOptions() {
    const first = await inventoryRequest(vendorId, "/products?status=ALL&page=1&limit=100");
    const remainingPages = Array.from(
      { length: Math.max(0, Number(first.pagination?.pages || 1) - 1) },
      (_, index) => index + 2
    );
    const remaining = await Promise.all(
      remainingPages.map((page) => inventoryRequest(vendorId, `/products?status=ALL&page=${page}&limit=100`))
    );
    const rows = [first, ...remaining].flatMap((response) => response.data || []);
    setProductOptions(rows.map((product) => ({ ...product, vendorId })));
  }

  async function loadHistory(page = 1, filters = historyFilters) {
    const response = await inventoryRequest(vendorId, `/history${inventoryQuery({ ...filters, page, limit: 20 })}`);
    setHistory(response.data || []);
    setHistoryPagination(response.pagination || { page, pages: 1, total: 0, limit: 20 });
  }

  async function refreshDashboard() {
    const [settingsResponse, summaryResponse, recentResponse] = await Promise.all([
      inventoryRequest(vendorId, "/settings"),
      inventoryRequest(vendorId, "/summary"),
      inventoryRequest(vendorId, "/history?limit=5&page=1"),
    ]);
    setSettings(settingsResponse.data);
    setSummary(summaryResponse.data);
    setRecent(recentResponse.data || []);
    await loadProductOptions();
  }

  async function refreshAll() {
    await Promise.all([refreshDashboard(), loadProducts(productPagination.page), loadHistory(historyPagination.page)]);
  }

  const initializeInventoryRef = useRef(null);
  initializeInventoryRef.current = async () => {
    await Promise.all([refreshDashboard(), loadProducts(1), loadHistory(1)]);
  };

  useEffect(() => {
    if (!vendorId) return;
    setChecklistDismissed(localStorage.getItem(`ynot-inventory-checklist-dismissed:${vendorId}`) === "true");
    setLoading(true);
    setError("");
    initializeInventoryRef.current()
      .catch((loadError) => setError(loadError.message))
      .finally(() => setLoading(false));
  }, [vendorId]);

  useEffect(() => {
    if (!billMovement) return undefined;
    const previousOverflow = document.body.style.overflow;
    const onKeyDown = (event) => {
      if (event.key === "Escape") {
        setBillMovement(null);
        setBillDetail(null);
        setBillDetailError("");
      }
    };
    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [billMovement]);

  function updateHistoryFilter(field, value) {
    setHistoryFilters((current) => ({ ...current, [field]: value }));
  }

  async function viewOriginatingBill(movement) {
    setBillMovement(movement);
    setBillDetail(null);
    setBillDetailError("");
    setBillDetailLoading(true);
    try {
      setBillDetail(await getInventoryBillDetail(vendorId, movement.source.billingSessionId));
    } catch (requestError) {
      setBillDetailError(requestError.message || "The originating bill is unavailable.");
    } finally {
      setBillDetailLoading(false);
    }
  }

  async function transitionSettings(action) {
    if (action === "pause" && !window.confirm("Pause automatic inventory tracking? Products and manual stock operations will remain available.")) return;
    try {
      setSectionLoading(true);
      setError("");
      const response = await inventoryRequest(vendorId, `/settings/${action}`, { method: "POST" });
      setSettings(response.data);
      setNotice(action === "activate" ? "Inventory activated." : action === "pause" ? "Inventory paused." : "Inventory resumed.");
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setSectionLoading(false);
    }
  }

  async function saveProduct(payload) {
    setSaving(true);
    try {
      await inventoryRequest(vendorId, editor?.product ? `/products/${editor.product.id}` : "/products", {
        method: editor?.product ? "PATCH" : "POST",
        body: payload,
      });
      setEditor(null);
      setNotice(editor?.product ? "Product updated." : "Product added.");
      await refreshAll();
    } finally {
      setSaving(false);
    }
  }

  async function toggleArchive(product) {
    const restoring = product.status === "ARCHIVED";
    if (!restoring && !window.confirm(`Archive ${product.name}? Stock and history will be preserved.`)) return;
    try {
      await inventoryRequest(vendorId, `/products/${product.id}/${restoring ? "restore" : "archive"}`, { method: "POST" });
      setNotice(restoring ? "Product restored." : "Product archived.");
      await refreshAll();
    } catch (requestError) {
      setError(requestError.message);
    }
  }

  function openOperation(type, product = null) {
    setOperation({ type, product: product ? { ...product, vendorId } : null });
  }

  async function completeOperation(message, options = {}) {
    if (message) setNotice(message);
    await refreshAll();
    if (!options.keepOpen) setOperation(null);
  }

  function productAction(product, action) {
    if (!action) return;
    if (action === "view") setDetail(product);
    else if (action === "edit") setEditor({ product });
    else if (action === "history") { setHistoryFilters((current) => ({ ...current, productId: product.id })); setTab("history"); loadHistory(1, { ...historyFilters, productId: product.id }).catch((requestError) => setError(requestError.message)); }
    else if (action === "archive") toggleArchive(product);
    else openOperation(action, product);
  }

  if (loading) return <div className="inventory-loading"><FiRefreshCw className="inventory-spin" /> Loading inventory...</div>;

  return (
    <div className="inventory-dashboard">
      <header className="inventory-hero">
        <div><span className="inventory-eyebrow">INVENTORY MANAGEMENT</span><h2>Know what is on your shelf.</h2><p>Manage products, purchases, adjustments and usage from one simple workspace.</p></div>
        <div className={`inventory-status ${String(settings?.status || "DISABLED").toLowerCase()}`}><span>Status</span><strong>{settings?.status || "DISABLED"}</strong></div>
      </header>

      {error ? <div className="inventory-banner error" role="alert"><FiAlertTriangle /> <span>{error}</span><button onClick={() => setError("")} aria-label="Dismiss error"><FiX /></button></div> : null}
      {notice ? <div className="inventory-banner success" role="status"><FiCheckCircle /> <span>{notice}</span><button onClick={() => setNotice("")} aria-label="Dismiss message"><FiX /></button></div> : null}

      <nav className="inventory-tabs" aria-label="Inventory sections">
        {INVENTORY_TABS.map((item) => <button key={item.id} className={tab === item.id ? "active" : ""} onClick={() => setTab(item.id)}>{item.label}{item.comingSoon ? <small>Soon</small> : null}</button>)}
      </nav>

      {tab === "overview" ? (
        <div className="inventory-overview">
          {settings?.status === "DISABLED" ? (
            <section className="inventory-activation-card">
              <div className="inventory-activation-icon"><FiBox /></div>
              <div><span>START WITH YOUR PRODUCT CATALOG</span><h3>Activate inventory when you are ready</h3><p>Set up products, stock and service mappings before activation. Automatic service consumption and retail sales deductions begin only after inventory is activated.</p></div>
              <button className="inventory-button primary" disabled={sectionLoading} onClick={() => transitionSettings("activate")}>Activate Inventory</button>
            </section>
          ) : (
            <section className="inventory-status-card">
              <div><strong>Inventory is {settings.status === "PAUSED" ? "paused" : "active"}</strong><p>{settings.status === "PAUSED" ? "Products, balances and history are preserved. Manual stock operations remain available, while automatic billing deductions are paused." : "Completed Quick Billing services and retail product sales update stock automatically."}</p></div>
              <button className="inventory-button secondary" disabled={sectionLoading} onClick={() => transitionSettings(settings.status === "PAUSED" ? "resume" : "pause")}>{settings.status === "PAUSED" ? "Resume Inventory" : "Pause Inventory"}</button>
            </section>
          )}

          <section className="inventory-metrics">
            <article><FiBox /><span>Active Products</span><strong>{summary?.activeProducts || 0}</strong></article>
            <article><FiActivity /><span>Known Stock Value</span><strong>{formatInventoryCurrencyPaise(summary?.knownStockValuationPaise)}</strong>{summary?.valuationComplete === false ? <small>Incomplete · {summary.unknownCostProducts} product cost{summary.unknownCostProducts === 1 ? "" : "s"} unknown</small> : <small>All positive stock costs known</small>}</article>
            <article className={summary?.lowStockProducts ? "warning" : ""}><FiAlertTriangle /><span>Low Stock</span><strong>{summary?.lowStockProducts || 0}</strong></article>
            <article className={summary?.negativeStockProducts ? "danger" : ""}><FiTrendingDown /><span>Negative Stock</span><strong>{summary?.negativeStockProducts || 0}</strong></article>
          </section>

          <section className="inventory-section">
            <div className="inventory-section-heading"><div><span>FAST WORKFLOWS</span><h3>Quick Actions</h3></div></div>
            <div className="inventory-quick-actions">
              <button onClick={() => setEditor({ product: null })}><FiPlus /><strong>Add Product</strong></button>
              <button disabled={!activeProductOptions.length} onClick={() => openOperation("receipt")}><FiBox /><strong>Add Stock</strong></button>
              <button disabled={!activeProductOptions.length} onClick={() => openOperation("adjustment")}><FiEdit3 /><strong>Adjustment</strong></button>
              <button disabled={!activeProductOptions.length} onClick={() => openOperation("check")}><FiClipboard /><strong>Stock Check</strong></button>
              <button disabled={!activeProductOptions.length} onClick={() => openOperation("usage")}><FiTrendingDown /><strong>Record Usage</strong></button>
              <button onClick={() => setTab("history")}><FiActivity /><strong>View History</strong></button>
            </div>
          </section>

          {!checklistDismissed ? (
            <section className="inventory-checklist">
              <div className="inventory-section-heading"><div><span>OPTIONAL GUIDE</span><h3>Inventory Setup</h3></div><button className="inventory-icon-button" onClick={() => { localStorage.setItem(checklistKey, "true"); setChecklistDismissed(true); }} aria-label="Dismiss setup checklist"><FiX /></button></div>
              {[
                ["Activate Inventory", settings?.status !== "DISABLED"],
                ["Add your first product", Number(summary?.activeProducts || 0) > 0],
                ["Enter opening stock or receive stock", Number(summary?.initializedProducts || 0) > 0],
              ].map(([label, done, future]) => <div className={done ? "done" : ""} key={label}><span>{done ? <FiCheckCircle /> : <span className="inventory-step-dot" />}</span><strong>{label}</strong>{future ? <small>{future}</small> : null}</div>)}
            </section>
          ) : <button className="inventory-reopen-checklist" onClick={() => { localStorage.removeItem(checklistKey); setChecklistDismissed(false); }}>Show setup checklist</button>}

          <section className="inventory-section">
            <div className="inventory-section-heading"><div><span>LATEST MOVEMENTS</span><h3>Recent Activity</h3></div><button className="inventory-text-button" onClick={() => setTab("history")}>View all</button></div>
            {recent.length ? <div className="inventory-recent-list">{recent.map((item) => <div key={item.id}><span className={item.quantityDeltaBaseUnits < 0 ? "out" : "in"}>{item.quantityDeltaBaseUnits > 0 ? "+" : ""}{item.quantityDeltaBaseUnits.toLocaleString("en-IN")}</span><div><strong>{item.product.name}</strong><small>{MOVEMENT_LABELS[item.movementType] || item.movementType}{item.reason ? ` · ${item.reason}` : ""}</small></div><time>{formatInventoryDate(item.postedAt)}</time></div>)}</div> : <div className="inventory-empty compact">No stock activity yet.</div>}
          </section>
        </div>
      ) : null}

      {tab === "products" ? (
        <section className="inventory-section">
          <div className="inventory-section-heading"><div><span>PRODUCT CATALOG</span><h3>Products</h3></div><button className="inventory-button primary" onClick={() => setEditor({ product: null })}><FiPlus /> Add Product</button></div>
          <form className="inventory-filter-grid products" onSubmit={(event) => { event.preventDefault(); setSectionLoading(true); loadProducts(1).catch((requestError) => setError(requestError.message)).finally(() => setSectionLoading(false)); }}>
            <label><span>Search</span><input value={productFilters.search} onChange={(event) => setProductFilters((current) => ({ ...current, search: event.target.value }))} placeholder="Product name" /></label>
            <label><span>Category</span><select value={productFilters.category} onChange={(event) => setProductFilters((current) => ({ ...current, category: event.target.value }))}><option value="">All categories</option>{categories.map((category) => <option key={category}>{category}</option>)}</select></label>
            <label><span>Stock</span><select value={productFilters.stock} onChange={(event) => setProductFilters((current) => ({ ...current, stock: event.target.value }))}><option value="">All stock</option><option value="low">Low stock</option><option value="negative">Negative stock</option></select></label>
            <label><span>Status</span><select value={productFilters.status} onChange={(event) => setProductFilters((current) => ({ ...current, status: event.target.value }))}><option value="ACTIVE">Active</option><option value="ARCHIVED">Archived</option><option value="ALL">All</option></select></label>
            <button className="inventory-button primary" type="submit"><FiSearch /> Apply</button>
          </form>
          {sectionLoading ? <div className="inventory-empty">Loading products...</div> : products.length ? <div className="inventory-product-list">{products.map((product) => {
            const stock = getStockPresentation(product);
            return <article className={`inventory-product-row ${product.status === "ARCHIVED" ? "archived" : ""}`} key={product.id}><div className="inventory-product-mark"><FiBox /></div><div className="inventory-product-main"><div><strong>{product.name}</strong>{product.category ? <span>{product.category}</span> : null}</div><small>{product.packageSizeBaseUnits.toLocaleString("en-IN")} {product.baseUnit} per {product.packageLabel || "package"} · {product.retailEnabled ? "Retail enabled" : "Not for retail"}</small></div><div className={`inventory-stock-value ${stock.tone}`}><strong>{stock.primary}</strong><span>{stock.secondary}</span></div><div className="inventory-product-status"><span className={product.status.toLowerCase()}>{product.status}</span>{stock.tone === "low" ? <small>Low stock</small> : null}</div><select className="inventory-action-select" aria-label={`Actions for ${product.name}`} value="" onChange={(event) => productAction(product, event.target.value)}><option value="">Actions</option><option value="view">View Details</option><option value="edit">Edit Product</option>{product.status === "ACTIVE" ? <><option value="receipt">Add Stock</option><option value="adjustment">Stock Adjustment</option><option value="check">Stock Check</option><option value="usage">Record Usage</option>{!product.stock.initialized ? <option value="opening">Enter Opening Stock</option> : null}</> : null}<option value="history">View History</option><option value="archive">{product.status === "ARCHIVED" ? "Restore" : "Archive"}</option></select></article>;
          })}</div> : <div className="inventory-empty"><FiBox /><strong>No products found</strong><span>Add a product or change your filters.</span></div>}
          <div className="inventory-pagination"><button disabled={productPagination.page <= 1} onClick={() => loadProducts(productPagination.page - 1)}>Previous</button><span>Page {productPagination.page} of {Math.max(1, productPagination.pages)} · {productPagination.total} products</span><button disabled={productPagination.page >= productPagination.pages} onClick={() => loadProducts(productPagination.page + 1)}>Next</button></div>
        </section>
      ) : null}

      {tab === "history" ? <HistoryView rows={history} loading={sectionLoading} filters={{ ...historyFilters, set: updateHistoryFilter }} pagination={historyPagination} products={productOptions} onFilter={() => { setSectionLoading(true); loadHistory(1).catch((requestError) => setError(requestError.message)).finally(() => setSectionLoading(false)); }} onPage={(page) => loadHistory(page).catch((requestError) => setError(requestError.message))} onViewBill={viewOriginatingBill} /> : null}

      {tab === "mapping" ? <InventoryServiceMapping vendorId={vendorId} products={productOptions} onNotice={setNotice} onError={setError} /> : null}

      {tab === "reports" ? <InventoryReports vendorId={vendorId} categories={categories} products={productOptions} /> : null}

      {editor ? <div className="inventory-panel-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setEditor(null); }}><aside className="inventory-panel"><ProductForm product={editor.product} products={productOptions} saving={saving} onCancel={() => setEditor(null)} onSave={saveProduct} /></aside></div> : null}
      {detail ? <div className="inventory-panel-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setDetail(null); }}><aside className="inventory-panel"><ProductDetails product={detail} onClose={() => setDetail(null)} onEdit={() => { setDetail(null); setEditor({ product: detail }); }} onOperation={(type) => { setDetail(null); openOperation(type, detail); }} onArchive={() => { setDetail(null); toggleArchive(detail); }} /></aside></div> : null}
      {operation ? <div className="inventory-panel-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setOperation(null); }}><aside className="inventory-panel"><OperationPanel key={`${operation.type}:${operation.product?.id || "select"}`} type={operation.type} initialProduct={operation.product} products={activeProductOptions} onClose={() => setOperation(null)} onComplete={completeOperation} /></aside></div> : null}
      <InventoryBillModal movement={billMovement} bill={billDetail} loading={billDetailLoading} error={billDetailError} onClose={() => { setBillMovement(null); setBillDetail(null); setBillDetailError(""); }} />
    </div>
  );
}
