"use client";

import { useEffect, useRef, useState } from "react";
import { FiArrowLeft, FiCheck, FiGift, FiLoader, FiRefreshCw, FiShield, FiSmartphone } from "react-icons/fi";
import Link from "next/link";
import { API_BASE_URL } from "../../../config";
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
  normalizePublicId,
  secondsUntil,
  validateCampaignForm,
} from "./campaignRegistrationUi.mjs";
import "./campaignRegistration.css";

const EMPTY_FORM = {
  customerName: "",
  mobile: "",
  birthdayMonthDay: "",
  anniversaryMonthDay: "",
  consentAccepted: false,
  whatsappConfirmationConsent: false,
};

function Offer({ reward, compact = false }) {
  if (!reward) return null;
  const loyalty = reward.type === "LOYALTY_REWARD";
  return (
    <div className={`campaign-offer${compact ? " compact" : ""}`}>
      <span className="campaign-offer-icon"><FiGift aria-hidden="true" /></span>
      <div>
        <strong>
          {loyalty
            ? `₹${Number(reward.equivalentMonetaryValue || reward.loyaltyPoints || 0).toLocaleString("en-IN")} Welcome Loyalty Rewards`
            : `${Number(reward.discountPercent || 0).toLocaleString("en-IN")}% Welcome Discount`}
        </strong>
        {loyalty ? <p>{Number(reward.loyaltyPoints || 0).toLocaleString("en-IN")} loyalty points</p> : null}
        <dl>
          <div><dt>Valid from</dt><dd>{formatDisplayDate(reward.validFromDate)}</dd></div>
          <div><dt>Valid until</dt><dd>{formatDisplayDate(reward.validUntilDate)}</dd></div>
        </dl>
      </div>
    </div>
  );
}

function Brand({ campaign, logoFailed, setLogoFailed }) {
  const name = campaign?.business?.name || "YNOT Business";
  const logo = String(campaign?.business?.logoUrl || "").trim();
  return (
    <header className="campaign-brand">
      {logo && !logoFailed ? (
        // Vendor logos are remote, vendor-configured URLs that are not known at build time.
        // eslint-disable-next-line @next/next/no-img-element
        <img src={logo} alt={`${name} logo`} onError={() => setLogoFailed(true)} />
      ) : (
        <span className="campaign-logo-fallback" aria-hidden="true">{name.charAt(0).toUpperCase()}</span>
      )}
      <div><span>Welcome to</span><strong>{name}</strong></div>
    </header>
  );
}

function StatusCard({ icon, title, children, action }) {
  return (
    <section className="campaign-status-card" aria-live="polite">
      <span className="campaign-status-icon">{icon}</span>
      <h1>{title}</h1>
      <p>{children}</p>
      {action}
    </section>
  );
}

export default function CampaignRegistration({ publicId }) {
  const normalizedPublicId = normalizePublicId(publicId);
  const apiRef = useRef(null);
  if (!apiRef.current) apiRef.current = createCampaignApi({ baseUrl: API_BASE_URL });
  const requestGateRef = useRef(createRequestGate());
  const verifyGateRef = useRef(createRequestGate());
  const resendGateRef = useRef(createRequestGate());
  const [campaign, setCampaign] = useState(null);
  const [phase, setPhase] = useState("loading");
  const [form, setForm] = useState(EMPTY_FORM);
  const [attempt, setAttempt] = useState(null);
  const [boundRegistration, setBoundRegistration] = useState(null);
  const [otp, setOtp] = useState("");
  const [result, setResult] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [logoFailed, setLogoFailed] = useState(false);
  const [clock, setClock] = useState(Date.now());

  const loadCampaign = async () => {
    if (!normalizedPublicId) {
      setPhase("not-found");
      return;
    }
    setPhase("loading");
    setError("");
    const controller = new AbortController();
    try {
      const data = await apiRef.current.details(normalizedPublicId, { signal: controller.signal });
      setCampaign(data?.campaign || null);
      setPhase(data?.campaign?.registrationAvailable ? "form" : "unavailable");
    } catch (requestError) {
      if (requestError?.name === "AbortError") return;
      setError(friendlyCampaignError(requestError, "We could not load this campaign."));
      setPhase(requestError?.status === 404 ? "not-found" : "load-error");
    }
    return () => controller.abort();
  };

  useEffect(() => {
    let disposed = false;
    const controller = new AbortController();
    if (!normalizedPublicId) {
      setPhase("not-found");
      return () => controller.abort();
    }
    apiRef.current.details(normalizedPublicId, { signal: controller.signal })
      .then((data) => {
        if (disposed) return;
        setCampaign(data?.campaign || null);
        setPhase(data?.campaign?.registrationAvailable ? "form" : "unavailable");
      })
      .catch((requestError) => {
        if (disposed || requestError?.name === "AbortError") return;
        setError(friendlyCampaignError(requestError, "We could not load this campaign."));
        setPhase(requestError?.status === 404 ? "not-found" : "load-error");
      });
    return () => {
      disposed = true;
      controller.abort();
    };
  }, [normalizedPublicId]);

  useEffect(() => {
    if (phase !== "otp") return undefined;
    const timer = window.setInterval(() => setClock(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [phase]);

  const updateForm = (field, value) => {
    setForm((current) => ({ ...current, [field]: value }));
    setError("");
  };

  const runGuarded = async (gate, action, onSuccess) => {
    setBusy(true);
    setError("");
    try {
      const run = await gate.run(action);
      if (!run.skipped) onSuccess(run.value);
    } catch (requestError) {
      setError(friendlyCampaignError(requestError));
      if ([
        "campaign_registration_unavailable",
        "campaign_configuration_changed",
        "campaign_registration_closed",
        "campaign_registration_paused",
      ].includes(requestError?.code)) {
        setPhase("unavailable");
      }
    } finally {
      setBusy(false);
    }
  };

  const submitOtpRequest = async (event) => {
    event.preventDefault();
    const validationError = validateCampaignForm(form);
    if (validationError) return setError(validationError);
    const registrationData = buildRegistrationData(form, new Date().toISOString());
    return runGuarded(
      requestGateRef.current,
      () => apiRef.current.requestOtp(normalizedPublicId, registrationData),
      (data) => {
        setAttempt(data?.attempt || null);
        setBoundRegistration(registrationData);
        setOtp("");
        setClock(Date.now());
        setPhase("otp");
      }
    );
  };

  const resendOtp = () => runGuarded(
    resendGateRef.current,
    () => apiRef.current.resendOtp(normalizedPublicId, attempt?.attemptId, boundRegistration),
    (data) => {
      setAttempt(data?.attempt || attempt);
      setClock(Date.now());
    }
  );

  const verifyOtp = async (event) => {
    event.preventDefault();
    if (!/^\d{6}$/.test(otp)) return setError("Enter the six-digit OTP.");
    return runGuarded(
      verifyGateRef.current,
      () => apiRef.current.verifyRegistration(normalizedPublicId, attempt?.attemptId, otp, boundRegistration),
      (data) => {
        setResult(data?.registration || null);
        setPhase("success");
      }
    );
  };

  const editDetails = () => {
    setAttempt(null);
    setBoundRegistration(null);
    setOtp("");
    setError("");
    setPhase("form");
  };

  const resendSeconds = secondsUntil(attempt?.resendAvailableAt, clock);
  const expirySeconds = secondsUntil(attempt?.expiresAt, clock);

  return (
    <main className="campaign-page">
      <div className="campaign-atmosphere" aria-hidden="true"><span /><span /><span /></div>
      <div className="campaign-shell">
        {campaign ? <Brand campaign={campaign} logoFailed={logoFailed} setLogoFailed={setLogoFailed} /> : null}

        {phase === "loading" ? (
          <StatusCard icon={<FiLoader className="campaign-spin" />} title="Loading campaign">Please wait a moment.</StatusCard>
        ) : null}

        {phase === "load-error" ? (
          <StatusCard icon={<FiRefreshCw />} title="Unable to load campaign" action={<button type="button" onClick={loadCampaign}>Try again</button>}>
            {error}
          </StatusCard>
        ) : null}

        {phase === "not-found" ? (
          <StatusCard icon={<FiGift />} title="Campaign not found">This campaign link is invalid or no longer available.</StatusCard>
        ) : null}

        {phase === "unavailable" && campaign ? (
          <>
            <section className="campaign-intro compact">
              <span className="campaign-eyebrow">A special welcome from {campaign.business?.name}</span>
              <h1>{campaign.name}</h1>
              {campaign.description ? <p>{campaign.description}</p> : null}
            </section>
            <Offer reward={campaign.reward} compact />
            <StatusCard icon={<FiShield />} title="Registration unavailable">
              {error || campaignAvailabilityMessage(campaign)}
            </StatusCard>
          </>
        ) : null}

        {phase === "form" && campaign ? (
          <>
            <section className="campaign-intro">
              <span className="campaign-eyebrow">A special welcome offer</span>
              <h1>{campaign.name}</h1>
              {campaign.description ? <p>{campaign.description}</p> : null}
            </section>
            <Offer reward={campaign.reward} />
            <form className="campaign-form" onSubmit={submitOtpRequest} noValidate>
              <div className="campaign-form-heading"><h2>Register in a minute</h2><p>We will verify your mobile number with an OTP.</p></div>
              <label>
                <span>Full name</span>
                <input autoComplete="name" maxLength={100} value={form.customerName} onChange={(event) => updateForm("customerName", event.target.value)} placeholder="Your full name" />
              </label>
              <label>
                <span>Mobile number</span>
                <div className="campaign-mobile-input"><b>+91</b><input aria-label="Mobile number" autoComplete="tel-national" inputMode="numeric" value={form.mobile} onChange={(event) => updateForm("mobile", formatMobileInput(event.target.value))} placeholder="98765 43210" /></div>
              </label>
              <div className="campaign-date-grid">
                <label><span>Birthday <small>Optional</small></span><input aria-label="Birthday MM/DD" inputMode="numeric" value={form.birthdayMonthDay} onChange={(event) => updateForm("birthdayMonthDay", formatMonthDayInput(event.target.value))} placeholder="MM/DD" /></label>
                <label><span>Anniversary <small>Optional</small></span><input aria-label="Anniversary MM/DD" inputMode="numeric" value={form.anniversaryMonthDay} onChange={(event) => updateForm("anniversaryMonthDay", formatMonthDayInput(event.target.value))} placeholder="MM/DD" /></label>
              </div>
              <label className="campaign-checkbox"><input type="checkbox" checked={form.consentAccepted} onChange={(event) => updateForm("consentAccepted", event.target.checked)} /><span>{campaign.consent?.text || "I consent to register for this campaign."}</span></label>
              {campaign.whatsappConfirmationAvailable ? (
                <label className="campaign-checkbox optional"><input type="checkbox" checked={form.whatsappConfirmationConsent} onChange={(event) => updateForm("whatsappConfirmationConsent", event.target.checked)} /><span>Send me a WhatsApp confirmation for this registration. <small>Optional</small></span></label>
              ) : null}
              {error ? <p className="campaign-error" role="alert">{error}</p> : null}
              <button className="campaign-primary" type="submit" disabled={busy}>{busy ? <><FiLoader className="campaign-spin" /> Sending OTP…</> : <>Continue with OTP <FiSmartphone /></>}</button>
              <p className="campaign-privacy"><FiShield /> Your details are used only for this campaign registration.</p>
            </form>
          </>
        ) : null}

        {phase === "otp" && campaign ? (
          <section className="campaign-form campaign-otp-card">
            <span className="campaign-step">Step 2 of 2</span>
            <FiSmartphone className="campaign-phone-icon" aria-hidden="true" />
            <h1>Verify your mobile</h1>
            <p>Enter the six-digit OTP sent to <strong>{maskMobile(boundRegistration?.mobile)}</strong>.</p>
            <form onSubmit={verifyOtp}>
              <label><span>One-time password</span><input className="campaign-otp-input" aria-label="Six-digit OTP" autoComplete="one-time-code" inputMode="numeric" maxLength={6} value={otp} onChange={(event) => { setOtp(event.target.value.replace(/\D/g, "").slice(0, 6)); setError(""); }} placeholder="••••••" /></label>
              {error ? <p className="campaign-error" role="alert">{error}</p> : null}
              <button className="campaign-primary" type="submit" disabled={busy || expirySeconds === 0}>{busy ? <><FiLoader className="campaign-spin" /> Verifying…</> : "Verify & Register"}</button>
            </form>
            <div className="campaign-otp-actions">
              <button type="button" onClick={resendOtp} disabled={busy || resendSeconds > 0 || Number(attempt?.remainingSends) <= 0}>{resendSeconds > 0 ? `Resend in ${resendSeconds}s` : "Resend OTP"}</button>
              <button type="button" onClick={editDetails}><FiArrowLeft /> Edit details</button>
            </div>
            <p className="campaign-expiry">{expirySeconds > 0 ? `OTP expires in ${Math.ceil(expirySeconds / 60)} min` : "OTP expired. Edit details to request a new OTP."}</p>
          </section>
        ) : null}

        {phase === "success" && result ? (
          <section className="campaign-success" aria-live="polite">
            <span className="campaign-success-icon"><FiCheck /></span>
            <span className="campaign-eyebrow">{result.outcome === "ALREADY_REGISTERED" ? "Registration confirmed" : "You are all set"}</span>
            <h1>{result.outcome === "ALREADY_REGISTERED" ? "You are already registered for this campaign." : "Registration Successful!"}</h1>
            <p>Thank you, <strong>{result.customerName}</strong>.</p>
            <p>Welcome to {result.businessName}.</p>
            <p className="campaign-confirmed-campaign">{result.campaignName}</p>
            <Offer reward={result.reward} compact />
            {result.outcome === "ALREADY_REGISTERED" ? <p className="campaign-original-date">Originally registered on {formatDisplayDate(result.registeredAt, { hour: "numeric", minute: "2-digit" })}. No additional reward was issued.</p> : <p className="campaign-welcome-note">We look forward to welcoming you.</p>}
            <Link className="campaign-primary" href="/">Visit Business Website</Link>
          </section>
        ) : null}

        <footer className="campaign-footer">Powered by <strong>YNOT</strong></footer>
      </div>
    </main>
  );
}
