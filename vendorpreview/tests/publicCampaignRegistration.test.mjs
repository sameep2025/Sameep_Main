import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  buildRegistrationData,
  campaignAvailabilityMessage,
  createCampaignApi,
  createRequestGate,
  formatDisplayDate,
  formatMobileInput,
  formatMonthDayInput,
  friendlyCampaignError,
  maskMobile,
  normalizeMobile,
  normalizePublicId,
  secondsUntil,
  validateCampaignForm,
} from "../app/campaign/[publicId]/campaignRegistrationUi.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (relativePath) => fs.readFileSync(path.join(root, relativePath), "utf8");
const publicId = "cmp_aaaaaaaaaaaaaaaaaaaaaaaa";

function response(body, { status = 200, headers = {} } = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name) => headers[String(name).toLowerCase()] || null },
    json: async () => body,
  };
}

function validForm(overrides = {}) {
  return {
    customerName: "  Asha   Rao ",
    mobile: "9876543210",
    birthdayMonthDay: "02/29",
    anniversaryMonthDay: "",
    consentAccepted: true,
    whatsappConfirmationConsent: false,
    ...overrides,
  };
}

test("public identifiers, Indian mobiles and occasion inputs follow backend semantics", () => {
  assert.equal(normalizePublicId(publicId.toUpperCase()), publicId);
  assert.equal(normalizePublicId("not-an-id"), "");
  assert.equal(normalizeMobile("+91 98765 43210"), "9876543210");
  assert.equal(normalizeMobile("5876543210"), "");
  assert.equal(formatMobileInput("+91 98765 43210"), "9876543210");
  assert.equal(formatMonthDayInput("0229"), "02/29");
  assert.equal(validateCampaignForm(validForm()), "");
  assert.match(validateCampaignForm(validForm({ customerName: "" })), /full name/i);
  assert.match(validateCampaignForm(validForm({ mobile: "123" })), /10-digit/);
  assert.match(validateCampaignForm(validForm({ birthdayMonthDay: "02/30" })), /valid calendar/);
  assert.match(validateCampaignForm(validForm({ consentAccepted: false })), /consent/);
});

test("registration payload contains only the approved backend fields", () => {
  const payload = buildRegistrationData(validForm({ whatsappConfirmationConsent: true }), "2027-01-15T10:00:00.000Z");
  assert.deepEqual(payload, {
    customerName: "Asha Rao",
    mobile: "9876543210",
    birthdayMonthDay: "02/29",
    anniversaryMonthDay: "",
    consent: { accepted: true, consentedAt: "2027-01-15T10:00:00.000Z" },
    whatsappConfirmationConsent: true,
  });
  for (const forbidden of ["vendorId", "customerId", "reward", "verified", "registrationTimestamp"]) {
    assert.equal(Object.hasOwn(payload, forbidden), false);
  }
});

test("campaign API reuses exact CA-P2B paths and omits credentials", async () => {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    if (url.endsWith("/otp/request")) return response({ data: { attempt: { attemptId: "opaque" } } }, { status: 201 });
    if (url.endsWith("/otp/resend")) return response({ data: { attempt: { attemptId: "opaque" } } });
    if (url.endsWith("/otp/verify-register")) return response({ data: { registration: { outcome: "NEWLY_REGISTERED" } } });
    return response({ data: { campaign: { publicId } } });
  };
  const api = createCampaignApi({ baseUrl: "https://api.example/", fetchImpl });
  const registrationData = buildRegistrationData(validForm(), "2027-01-15T10:00:00.000Z");

  await api.details(publicId);
  await api.requestOtp(publicId, registrationData);
  await api.resendOtp(publicId, "opaque", registrationData);
  await api.verifyRegistration(publicId, "opaque", "123456", registrationData);

  assert.deepEqual(calls.map(({ url }) => url), [
    `https://api.example/api/public/campaigns/${publicId}`,
    `https://api.example/api/public/campaigns/${publicId}/otp/request`,
    `https://api.example/api/public/campaigns/${publicId}/otp/resend`,
    `https://api.example/api/public/campaigns/${publicId}/otp/verify-register`,
  ]);
  assert.equal(calls.every(({ options }) => options.cache === "no-store" && options.credentials === "omit"), true);
  assert.deepEqual(JSON.parse(calls[1].options.body), registrationData);
  assert.deepEqual(JSON.parse(calls[2].options.body), { attemptId: "opaque", registrationData });
  assert.deepEqual(JSON.parse(calls[3].options.body), { attemptId: "opaque", otp: "123456", registrationData });
});

test("creating the API client does not send an OTP or any other request", () => {
  let calls = 0;
  createCampaignApi({ fetchImpl: async () => { calls += 1; return response({}); } });
  assert.equal(calls, 0);
});

test("request gate prevents repeated clicks from creating duplicate requests", async () => {
  const gate = createRequestGate();
  let requests = 0;
  let release;
  const pending = new Promise((resolve) => { release = resolve; });
  const action = async () => { requests += 1; await pending; return "complete"; };
  const first = gate.run(action);
  const second = await gate.run(action);
  assert.deepEqual(second, { skipped: true });
  assert.equal(requests, 1);
  release();
  assert.deepEqual(await first, { skipped: false, value: "complete" });
  assert.equal(gate.active, false);
});

test("lost-response retry submits an identical verification payload", async () => {
  const bodies = [];
  let count = 0;
  const api = createCampaignApi({
    fetchImpl: async (_url, options) => {
      bodies.push(options.body);
      count += 1;
      if (count === 1) throw new TypeError("connection reset");
      return response({ data: { registration: { outcome: "ALREADY_REGISTERED" } } });
    },
  });
  const registrationData = buildRegistrationData(validForm(), "2027-01-15T10:00:00.000Z");
  await assert.rejects(() => api.verifyRegistration(publicId, "opaque", "123456", registrationData), (error) => error.network === true);
  const retried = await api.verifyRegistration(publicId, "opaque", "123456", registrationData);
  assert.equal(retried.registration.outcome, "ALREADY_REGISTERED");
  assert.equal(bodies.length, 2);
  assert.equal(bodies[0], bodies[1]);
});

test("campaign lifecycle and customer-facing errors remain safe", () => {
  assert.match(campaignAvailabilityMessage({ availability: "SCHEDULED", registrationStartDate: "2027-01-15T00:00:00.000Z" }), /15 January 2027/);
  assert.match(campaignAvailabilityMessage({ availability: "PAUSED" }), /temporarily/);
  assert.match(campaignAvailabilityMessage({ availability: "EXPIRED" }), /closed/);
  assert.match(campaignAvailabilityMessage({ availability: "UNAVAILABLE" }), /currently unavailable/);
  assert.equal(friendlyCampaignError({ code: "campaign_otp_invalid" }), "The OTP is incorrect. Please try again.");
  assert.doesNotMatch(friendlyCampaignError({ status: 500, message: "MongoServerError secret" }), /Mongo|secret/);
  assert.equal(maskMobile("9876543210"), "+91 98••• ••210");
  assert.equal(secondsUntil("2027-01-15T10:01:00.000Z", Date.parse("2027-01-15T10:00:00.000Z")), 60);
  assert.equal(formatDisplayDate("2027-01-15T00:00:00.000Z"), "15 January 2027");
});

test("route is additive, refresh-safe and excludes homepage/session behavior", () => {
  const page = read("app/campaign/[publicId]/page.jsx");
  const component = read("app/campaign/[publicId]/CampaignRegistration.jsx");
  const chrome = read("app/AppChrome.jsx");
  assert.match(page, /export const dynamic = "force-dynamic"/);
  assert.match(page, /<CampaignRegistration publicId=\{publicId\}/);
  assert.match(chrome, /pathname\.startsWith\("\/campaign\/"\)/);
  assert.doesNotMatch(component, /localStorage|sessionStorage|authToken|userData/);
  assert.doesNotMatch(component, /dangerouslySetInnerHTML/);
  assert.doesNotMatch(component, /useVendor|setVendorInfo/);
  assert.match(component, /useEffect\(\(\) => \{[\s\S]*?apiRef\.current\.details/);
  assert.match(component, /onSubmit=\{submitOtpRequest\}/);
});

test("form and OTP screen retain accessibility, autofill and conditional consent", () => {
  const component = read("app/campaign/[publicId]/CampaignRegistration.jsx");
  assert.match(component, /autoComplete="name"/);
  assert.match(component, /autoComplete="tel-national"/);
  assert.match(component, /autoComplete="one-time-code"/);
  assert.match(component, /inputMode="numeric"/);
  assert.match(component, /campaign\.whatsappConfirmationAvailable \?/);
  assert.match(component, /aria-label="Birthday MM\/DD"/);
  assert.match(component, /role="alert"/);
  assert.match(component, /disabled=\{busy/);
  assert.match(component, /No additional reward was issued/);
  assert.match(component, /result\.campaignName/);
  assert.match(component, /Visit Business Website/);
});

test("loyalty and percentage offers use authoritative reward snapshots", () => {
  const component = read("app/campaign/[publicId]/CampaignRegistration.jsx");
  assert.match(component, /reward\.type === "LOYALTY_REWARD"/);
  assert.match(component, /equivalentMonetaryValue \|\| reward\.loyaltyPoints/);
  assert.match(component, /loyalty points/);
  assert.match(component, /reward\.discountPercent/);
  assert.doesNotMatch(component, /cashback|wallet balance|voucher code|coupon code/i);
  assert.match(component, /result\.reward/);
  assert.match(component, /result\.registeredAt/);
});

test("campaign CSS covers compact mobile, desktop and reduced-motion layouts", () => {
  const css = read("app/campaign/[publicId]/campaignRegistration.css");
  assert.match(css, /width:min\(100%,680px\)/);
  assert.match(css, /@media \(max-width:520px\)/);
  assert.match(css, /@media \(max-width:340px\)/);
  assert.match(css, /min-height:100dvh/);
  assert.match(css, /env\(safe-area-inset-bottom\)/);
  assert.match(css, /min-width:0/);
  assert.match(css, /@media \(prefers-reduced-motion:reduce\)/);
  assert.match(css, /min-height:48px/);
});
