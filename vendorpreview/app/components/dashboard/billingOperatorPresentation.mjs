export function formatBillingOperator(billedBy) {
  if (!billedBy) return "Not recorded";
  if (billedBy.actorType === "ADMIN") return "YNOT Admin";
  if (billedBy.actorType === "OWNER") return "Owner";
  return String(billedBy.actorName || "").trim() || "Not recorded";
}
