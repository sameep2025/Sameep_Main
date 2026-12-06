export const INVENTORY_TABS = [
  { id: "overview", label: "Overview" },
  { id: "products", label: "Products" },
  { id: "mapping", label: "Service Mapping" },
  { id: "history", label: "Stock History" },
  { id: "reports", label: "Reports" },
];

export const MOVEMENT_LABELS = {
  OPENING_STOCK: "Opening stock",
  STOCK_RECEIPT: "Stock received",
  STOCK_ADJUSTMENT: "Stock adjustment",
  STOCK_CHECK: "Stock check",
  STOCK_CHECK_IN: "Stock check increase",
  STOCK_CHECK_OUT: "Stock check decrease",
  MANUAL_USAGE: "Manual usage",
  SERVICE_CONSUMPTION: "Service consumption",
  RETAIL_SALE: "Retail sale",
};

export function createInventoryOperationKey(prefix = "inventory") {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `${prefix}:${crypto.randomUUID()}`;
  }
  return `${prefix}:${Date.now()}:${Math.random().toString(36).slice(2)}`;
}

export function formatInventoryCurrencyPaise(value) {
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 2,
  }).format(Number(value || 0) / 100);
}

export function formatInventoryDate(value, includeTime = false) {
  if (!value) return "-";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "-";
  return new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "2-digit",
    month: "short",
    year: "numeric",
    ...(includeTime ? { hour: "2-digit", minute: "2-digit" } : {}),
  }).format(date);
}

export function formatInventoryDateInput(value = new Date()) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function getInventoryActivityDateLimits(value = new Date()) {
  const today = value instanceof Date ? new Date(value) : new Date(value);
  if (Number.isNaN(today.getTime())) return { min: "", max: "" };
  const earliest = new Date(today);
  earliest.setDate(earliest.getDate() - 30);
  return {
    min: formatInventoryDateInput(earliest),
    max: formatInventoryDateInput(today),
  };
}

export function getInventoryQuantityLabel(operationType, product) {
  const unit = product?.baseUnit || "units";
  const labels = {
    adjustment: "Adjustment Quantity",
    check: "Physical Count",
    usage: "Quantity Used",
  };
  return `${labels[operationType] || "Quantity"} (${unit})`;
}

function pluralPackage(label, count) {
  const clean = String(label || "package").trim() || "package";
  return Math.abs(count) === 1 ? clean : `${clean}s`;
}

export function getStockPresentation(product) {
  const stock = product?.stock || {};
  const quantity = Number(stock.quantityBaseUnits || 0);
  const unit = product?.baseUnit || "units";
  if (!stock.initialized) {
    return { primary: "Stock Not Set Up", secondary: `0 ${unit}`, tone: "unset" };
  }
  if (quantity < 0) {
    return {
      primary: `${quantity.toLocaleString("en-IN")} ${unit}`,
      secondary: "Negative stock",
      tone: "negative",
    };
  }
  if (quantity === 0) {
    return { primary: "Out of Stock", secondary: `0 ${unit}`, tone: "empty" };
  }
  const packageSize = Number(product?.packageSizeBaseUnits || 0);
  const packages = Number(stock.packages ?? Math.trunc(quantity / packageSize));
  const remainder = Number(stock.remainderBaseUnits ?? quantity - packages * packageSize);
  const parts = [];
  if (packages) parts.push(`${packages.toLocaleString("en-IN")} ${pluralPackage(product?.packageLabel, packages)}`);
  if (remainder || !parts.length) parts.push(`${remainder.toLocaleString("en-IN")} ${unit}`);
  return {
    primary: parts.join(" + "),
    secondary: `${quantity.toLocaleString("en-IN")} ${unit}`,
    tone: quantity <= Number(product?.lowStockThresholdBaseUnits || 0) ? "low" : "normal",
  };
}

export function calculateStockReceipt(product, packageQuantity, costPerPackageRupees) {
  const packages = Number(packageQuantity);
  const packageSize = Number(product?.packageSizeBaseUnits || 0);
  const cost = Number(costPerPackageRupees);
  return {
    quantityBaseUnits:
      Number.isSafeInteger(packages) && packages > 0 && Number.isSafeInteger(packageSize)
        ? packages * packageSize
        : 0,
    totalPurchaseRupees: Number.isFinite(cost) && cost >= 0 && packages > 0 ? packages * cost : 0,
  };
}

export function calculateExpectedStock(current, direction, quantity) {
  const value = Number(quantity);
  if (!Number.isSafeInteger(value) || value < 0) return Number(current || 0);
  return Number(current || 0) + (direction === "IN" ? value : -value);
}

export function isPositiveWholeNumber(value) {
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0;
}

export function getMappingConsumptionError(value, baseUnit) {
  const quantity = Number(value);
  if (!Number.isSafeInteger(quantity) || quantity <= 0 || quantity > 10_000_000) {
    return `Enter a positive whole-number quantity in ${baseUnit || "base units"}.`;
  }
  return "";
}

export function isInventoryReportCurrent(report, reportType) {
  return Boolean(report && report.reportType === reportType);
}

export function getInventoryReportRowKey(reportType, row = {}, index = 0) {
  if (reportType === "service-consumption") {
    return row.serviceKey ||
      (row.serviceSource && row.serviceId ? `${row.serviceSource}:${row.serviceId}` : "") ||
      `service:${row.serviceName || "historical"}:${index}`;
  }
  return row.productId || `${reportType}:${row.productName || "historical"}:${index}`;
}

export function getServiceProductBreakdown(row = {}) {
  if (!Object.prototype.hasOwnProperty.call(row, "products") || !Array.isArray(row.products)) {
    return { state: "missing", products: [] };
  }
  if (!row.products.length) return { state: "empty", products: [] };
  return { state: "available", products: row.products };
}

export function getServiceProductRowKey(product = {}, index = 0) {
  return product.productId ||
    `product:${product.productName || "historical"}:${product.baseUnit || "unit"}:${index}`;
}

export function normalizedComparableName(value) {
  return String(value || "").normalize("NFKC").trim().replace(/\s+/g, " ").toLocaleLowerCase("en-IN");
}

export function getSimilarProductWarning(name, products = [], editingId = "") {
  const normalized = normalizedComparableName(name);
  if (!normalized || normalized.length < 3) return "";
  const words = normalized.split(" ");
  const similar = products.find((product) => {
    if (String(product.id) === String(editingId)) return false;
    const candidate = normalizedComparableName(product.name);
    return candidate !== normalized && words.some((word) => word.length >= 3 && candidate.includes(word));
  });
  return similar ? `A similar product already exists: ${similar.name}` : "";
}
