const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export const EMPTY_CAMPAIGN_FORM = Object.freeze({
  name: "",
  description: "",
  registrationStartDate: "",
  registrationEndDate: "",
  rewardType: "PERCENTAGE_DISCOUNT",
  loyaltyPoints: "",
  discountPercent: "",
  rewardValidFromDate: "",
  rewardValidUntilDate: "",
  whatsappConfirmationEnabled: false,
});

export function campaignToForm(campaign) {
  if (!campaign) return { ...EMPTY_CAMPAIGN_FORM };
  return {
    name: campaign.name || "",
    description: campaign.description || "",
    registrationStartDate: campaign.registrationStartDate || "",
    registrationEndDate: campaign.registrationEndDate || "",
    rewardType: campaign.rewardType || "PERCENTAGE_DISCOUNT",
    loyaltyPoints: campaign.loyaltyPoints ?? "",
    discountPercent: campaign.discountPercent ?? "",
    rewardValidFromDate: campaign.rewardValidFromDate || "",
    rewardValidUntilDate: campaign.rewardValidUntilDate || "",
    // Dispatch is not available until CA-P4, so the dashboard cannot present this as active.
    whatsappConfirmationEnabled: false,
  };
}

export function validateCampaignForm(form, { loyaltyEnabled = true } = {}) {
  if (!String(form.name || "").trim()) return "Campaign name is required.";
  for (const [field, label] of [
    ["registrationStartDate", "Registration start date"],
    ["registrationEndDate", "Registration end date"],
    ["rewardValidFromDate", "Reward valid-from date"],
    ["rewardValidUntilDate", "Reward valid-until date"],
  ]) {
    if (!DATE_PATTERN.test(String(form[field] || ""))) return `${label} is required.`;
  }
  if (form.registrationEndDate < form.registrationStartDate) {
    return "Registration end date cannot be before its start date.";
  }
  if (form.rewardValidUntilDate < form.rewardValidFromDate) {
    return "Reward valid-until date cannot be before its valid-from date.";
  }
  if (form.rewardType === "LOYALTY_REWARD") {
    if (!loyaltyEnabled) return "Enable Loyalty before creating a Loyalty Reward campaign.";
    const points = Number(form.loyaltyPoints);
    if (!Number.isSafeInteger(points) || points <= 0) return "Loyalty points must be a positive whole number.";
  } else {
    const percent = Number(form.discountPercent);
    if (!Number.isFinite(percent) || percent <= 0 || percent > 100 || Math.round(percent * 100) !== percent * 100) {
      return "Discount must be greater than 0 and at most 100, with up to two decimals.";
    }
  }
  return "";
}

export function campaignPayload(form, { editing, locked } = {}) {
  const common = {
    name: String(form.name || "").normalize("NFKC").trim(),
    description: String(form.description || "").normalize("NFKC").trim(),
    registrationEndDate: form.registrationEndDate,
  };
  if (editing && locked) return common;
  return {
    ...common,
    registrationStartDate: form.registrationStartDate,
    rewardType: form.rewardType,
    loyaltyPoints: form.rewardType === "LOYALTY_REWARD" ? Number(form.loyaltyPoints) : null,
    discountPercent: form.rewardType === "PERCENTAGE_DISCOUNT" ? Number(form.discountPercent) : null,
    rewardValidFromDate: form.rewardValidFromDate,
    rewardValidUntilDate: form.rewardValidUntilDate,
    whatsappConfirmationEnabled: form.whatsappConfirmationEnabled === true,
  };
}

export function campaignRewardLabel(campaign) {
  return campaign.rewardType === "LOYALTY_REWARD"
    ? `${Number(campaign.loyaltyPoints || 0).toLocaleString("en-IN")} loyalty points`
    : `${Number(campaign.discountPercent || 0).toLocaleString("en-IN")}% welcome discount`;
}

export function campaignStatusLabel(status) {
  const value = String(status || "").toUpperCase();
  return value ? `${value.charAt(0)}${value.slice(1).toLowerCase()}` : "Unavailable";
}

export function formatCampaignDate(value) {
  const match = String(value || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return "Not available";
  return new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kolkata" })
    .format(new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 12)));
}

export function formatRegistrationTime(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Not available";
  return new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
}

export function displayCampaignMetric(value) {
  return value === null || value === undefined ? "Unavailable" : Number(value).toLocaleString("en-IN");
}

export function registrationCustomerType(value) {
  return value === "NEW_BUSINESS_CUSTOMER" ? "New customer" : "Existing customer";
}

export function safePublicCampaignUrl(value) {
  try {
    const url = new URL(String(value || ""));
    const local = url.hostname === "localhost" || url.hostname.endsWith(".localhost");
    if ((!local && url.protocol !== "https:") || (local && url.protocol !== "http:")) return "";
    return url.toString();
  } catch {
    return "";
  }
}
