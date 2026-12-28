const IST_OFFSET_MS = 330 * 60 * 1000;
const DATE_KEY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

function isValidDateKey(value) {
  const normalized = String(value || "").trim();
  const match = DATE_KEY_PATTERN.exec(normalized);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day;
}

function getIstDateKey(value = new Date()) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) throw new TypeError("Valid date required");
  return new Date(date.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
}

module.exports = { DATE_KEY_PATTERN, getIstDateKey, isValidDateKey };
