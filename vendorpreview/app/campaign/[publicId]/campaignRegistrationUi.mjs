const PUBLIC_ID_PATTERN = /^cmp_[a-f0-9]{24}$/;
const MOBILE_PATTERN = /^[6-9]\d{9}$/;
const MONTH_DAY_PATTERN = /^(0[1-9]|1[0-2])\/(0[1-9]|[12]\d|3[01])$/;
const DAYS_IN_MONTH = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

export function normalizePublicId(value) {
  const normalized = String(value || "").trim().toLowerCase();
  return PUBLIC_ID_PATTERN.test(normalized) ? normalized : "";
}

export function normalizeMobile(value) {
  let digits = String(value || "").replace(/\D/g, "");
  if (digits.length === 12 && digits.startsWith("91")) digits = digits.slice(2);
  return MOBILE_PATTERN.test(digits) ? digits : "";
}

export function formatMobileInput(value) {
  let digits = String(value || "").replace(/\D/g, "");
  if (digits.startsWith("91") && digits.length > 10) digits = digits.slice(2);
  return digits.slice(0, 10);
}

export function formatMonthDayInput(value) {
  const digits = String(value || "").replace(/\D/g, "").slice(0, 4);
  return digits.length > 2 ? `${digits.slice(0, 2)}/${digits.slice(2)}` : digits;
}

export function validateMonthDay(value, label) {
  const normalized = String(value || "").trim();
  if (!normalized) return "";
  if (!MONTH_DAY_PATTERN.test(normalized)) return `${label} must use MM/DD`;
  const [month, day] = normalized.split("/").map(Number);
  return day <= DAYS_IN_MONTH[month - 1] ? "" : `${label} is not a valid calendar date`;
}

export function validateCampaignForm(form = {}) {
  const name = String(form.customerName || "").normalize("NFKC").trim().replace(/\s+/g, " ");
  if (!name) return "Enter your full name.";
  if (name.length > 100) return "Full name must be 100 characters or fewer.";
  if (!normalizeMobile(form.mobile)) return "Enter a valid 10-digit Indian mobile number.";
  const birthdayError = validateMonthDay(form.birthdayMonthDay, "Birthday");
  if (birthdayError) return birthdayError;
  const anniversaryError = validateMonthDay(form.anniversaryMonthDay, "Anniversary");
  if (anniversaryError) return anniversaryError;
  if (form.consentAccepted !== true) return "Please accept the campaign registration consent.";
  return "";
}

export function buildRegistrationData(form, consentedAt) {
  return {
    customerName: String(form.customerName || "").normalize("NFKC").trim().replace(/\s+/g, " "),
    mobile: normalizeMobile(form.mobile),
    birthdayMonthDay: String(form.birthdayMonthDay || "").trim(),
    anniversaryMonthDay: String(form.anniversaryMonthDay || "").trim(),
    consent: {
      accepted: true,
      consentedAt,
    },
    whatsappConfirmationConsent: form.whatsappConfirmationConsent === true,
  };
}

export function secondsUntil(value, now = Date.now()) {
  const timestamp = new Date(value || 0).getTime();
  if (!Number.isFinite(timestamp)) return 0;
  return Math.max(0, Math.ceil((timestamp - now) / 1000));
}

export function formatDisplayDate(value, options = {}) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Not specified";
  return new Intl.DateTimeFormat("en-IN", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "Asia/Kolkata",
    ...options,
  }).format(date);
}

export function maskMobile(value) {
  const mobile = normalizeMobile(value);
  return mobile ? `+91 ${mobile.slice(0, 2)}••• ••${mobile.slice(-3)}` : "+91 ••••• •••••";
}

export function campaignAvailabilityMessage(campaign) {
  const availability = String(campaign?.availability || campaign?.status || "").toUpperCase();
  if (availability === "SCHEDULED") {
    return `Registrations open on ${formatDisplayDate(campaign.registrationStartDate)}.`;
  }
  if (availability === "PAUSED") return "Registrations are temporarily unavailable.";
  if (availability === "EXPIRED") return "Registrations for this campaign have closed.";
  return "Campaign registration is currently unavailable.";
}

const FRIENDLY_ERRORS = {
  campaign_not_found: "We could not find this campaign.",
  campaign_origin_mismatch: "This campaign is not available on this business website.",
  campaign_registration_unavailable: "Campaign registration is currently unavailable.",
  campaign_registration_invalid: "Please review your registration details.",
  campaign_registration_fields_forbidden: "Please review your registration details.",
  campaign_otp_invalid: "The OTP is incorrect. Please try again.",
  campaign_otp_expired: "This OTP has expired. Request a new OTP to continue.",
  campaign_otp_resend_cooldown: "Please wait before requesting another OTP.",
  campaign_otp_resend_limit: "The OTP send limit has been reached. Please try again later.",
  campaign_otp_provider_limit: "The OTP send limit has been reached. Please try again later.",
  campaign_otp_attempt_limit: "Too many incorrect attempts. Request a new OTP to continue.",
  campaign_otp_binding_changed: "Your registration details changed. Request a new OTP to continue.",
  campaign_verification_binding_changed: "Your registration details changed. Request a new OTP to continue.",
  campaign_configuration_changed: "This campaign was updated. Please restart registration.",
  campaign_registration_closed: "Registrations for this campaign have closed.",
  campaign_registration_paused: "Registrations are temporarily unavailable.",
  campaign_otp_delivery_failed: "We could not send the OTP. Please try again.",
  campaign_otp_delivery_uncertain: "OTP delivery could not be confirmed. Please try again shortly.",
  rate_limited: "Too many attempts. Please wait and try again.",
  request_too_large: "The submitted information is too large.",
};

export function friendlyCampaignError(error, fallback = "Something went wrong. Please try again.") {
  if (error?.network) return "Network unavailable. Check your connection and try again.";
  return FRIENDLY_ERRORS[error?.code] || (error?.status >= 500 ? "The service is temporarily unavailable. Please try again." : fallback);
}

export function createRequestGate() {
  let active = false;
  return {
    get active() {
      return active;
    },
    async run(action) {
      if (active) return { skipped: true };
      active = true;
      try {
        return { skipped: false, value: await action() };
      } finally {
        active = false;
      }
    },
  };
}

export function createCampaignApi({ baseUrl = "", fetchImpl = fetch } = {}) {
  const root = String(baseUrl || "").replace(/\/$/, "");

  async function request(path, options = {}) {
    let response;
    try {
      response = await fetchImpl(`${root}${path}`, {
        cache: "no-store",
        credentials: "omit",
        ...options,
        headers: {
          ...(options.body ? { "Content-Type": "application/json" } : {}),
          ...(options.headers || {}),
        },
      });
    } catch (cause) {
      const error = new Error("Network request failed", { cause });
      error.network = true;
      throw error;
    }
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error("Campaign request failed");
      error.status = response.status;
      error.code = payload?.code || "campaign_request_failed";
      error.retryAfterSeconds = Number(response.headers?.get?.("retry-after")) || 0;
      throw error;
    }
    return payload?.data;
  }

  const campaignPath = (publicId) => `/api/public/campaigns/${encodeURIComponent(normalizePublicId(publicId) || publicId)}`;
  return {
    details(publicId, options = {}) {
      return request(campaignPath(publicId), { signal: options.signal });
    },
    requestOtp(publicId, registrationData) {
      return request(`${campaignPath(publicId)}/otp/request`, {
        method: "POST",
        body: JSON.stringify(registrationData),
      });
    },
    resendOtp(publicId, attemptId, registrationData) {
      return request(`${campaignPath(publicId)}/otp/resend`, {
        method: "POST",
        body: JSON.stringify({ attemptId, registrationData }),
      });
    },
    verifyRegistration(publicId, attemptId, otp, registrationData) {
      return request(`${campaignPath(publicId)}/otp/verify-register`, {
        method: "POST",
        body: JSON.stringify({ attemptId, otp, registrationData }),
      });
    },
  };
}
