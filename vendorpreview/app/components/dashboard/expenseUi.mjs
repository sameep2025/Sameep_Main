export const MAX_EXPENSE_RUPEES = 1_000_000_000;

function istParts(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  return Object.fromEntries(parts.map((part) => [part.type, part.value]));
}

export function getIstTodayKey(date = new Date()) {
  const parts = istParts(date);
  return `${parts.year}-${parts.month}-${parts.day}`;
}

export function getIstMonthKey(date = new Date()) {
  const parts = istParts(date);
  return `${parts.year}-${parts.month}`;
}

export function parseRupeesToPaise(value) {
  const normalized = String(value ?? "").trim();
  if (!/^\d+(?:\.\d{1,2})?$/.test(normalized)) return null;
  const [rupees, paise = ""] = normalized.split(".");
  const amount = Number(rupees) * 100 + Number(paise.padEnd(2, "0"));
  return Number.isSafeInteger(amount) && amount > 0 && amount <= MAX_EXPENSE_RUPEES * 100
    ? amount
    : null;
}

export function formatExpenseCurrency(amountPaise) {
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: Number(amountPaise) % 100 === 0 ? 0 : 2,
  }).format(Number(amountPaise || 0) / 100);
}

export function formatExpenseDate(dateKey) {
  const [year, month, day] = String(dateKey || "").split("-").map(Number);
  if (!year || !month || !day) return String(dateKey || "");
  return new Intl.DateTimeFormat("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "Asia/Kolkata",
  }).format(new Date(Date.UTC(year, month - 1, day, 12)));
}

export function emptyExpenseForm(date = new Date()) {
  return { expenseDate: getIstTodayKey(date), categoryId: "", amountRupees: "", notes: "" };
}

