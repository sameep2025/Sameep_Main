export function parseMoneyInputToPaise(value) {
  const text = String(value ?? "").trim();
  if (!text || !/^\d+(?:\.\d{0,2})?$/.test(text)) {
    return { valid: false, paise: null };
  }
  const [rupees, fraction = ""] = text.split(".");
  const paise = Number(rupees) * 100 + Number(fraction.padEnd(2, "0"));
  return Number.isSafeInteger(paise)
    ? { valid: true, paise }
    : { valid: false, paise: null };
}

export function formatPaise(paise) {
  return (Math.max(Number(paise) || 0, 0) / 100).toFixed(2);
}

export function resolvePartialPayment({ enabled, amountInput, payablePaise }) {
  const payable = Number.isSafeInteger(payablePaise) && payablePaise >= 0 ? payablePaise : 0;
  const parsed = enabled ? parseMoneyInputToPaise(amountInput) : { valid: true, paise: payable };
  if (!parsed.valid) {
    return { valid: false, error: "Enter a valid amount with at most two decimal places." };
  }
  if (parsed.paise > payable) {
    return { valid: false, error: "Amount received cannot exceed the final payable amount." };
  }
  const outstandingPaise = payable - parsed.paise;
  return {
    valid: true,
    amountReceivedPaise: parsed.paise,
    outstandingPaise,
    paymentStatus: parsed.paise === 0 && payable > 0
      ? "UNPAID"
      : outstandingPaise > 0 ? "PARTIALLY_PAID" : "PAID",
  };
}

export function paymentStatusLabel(status) {
  if (status === "UNPAID") return "Unpaid";
  if (status === "PARTIALLY_PAID") return "Partially Paid";
  return "Fully Paid";
}

export function createPaymentIdempotencyKey(billingSessionId) {
  const random = typeof globalThis.crypto?.randomUUID === "function"
    ? globalThis.crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  return `collection:${billingSessionId}:${random}`;
}
