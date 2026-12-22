"use client";

import { useEffect, useRef, useState, Suspense } from "react";
import { useSearchParams } from "next/navigation";
import { API_BASE_URL } from "../../config";
import {
  extractEmbeddedSignupSessionInfo,
  getMetaEmbeddedSignupDiagnostics,
  hasCompleteEmbeddedSignupResult,
  parseMetaEmbeddedSignupMessage,
} from "../utils/whatsappEmbeddedSignup";
import "./whatsapp-connect.css";

const FACEBOOK_SDK_SRC = "https://connect.facebook.net/en_US/sdk.js";
const IS_DEVELOPMENT = process.env.NODE_ENV !== "production";
const SIGNUP_MODE_STANDARD = "standard";
const SIGNUP_MODE_COEXISTENCE_TEST = "coexistence_test";
const SIGNUP_MODE_WABA_ONLY_DIAGNOSTIC = "waba_only_diagnostic";
const TEST_BACKEND_API_URL = "https://newsameep-backend.go-kar.net";
const COEXISTENCE_FINISH_EVENT = "FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING";
const COEXISTENCE_MANUAL_COMPLETION = "manual_identifiers";
const MANUAL_FALLBACK_DELAY_MS = 10000;

function logMetaDiagnostic(message, details = {}) {
  if (!IS_DEVELOPMENT) return;
  console.info(message, details);
}

function logCompletionReadiness({ authCode, sessionInfo }) {
  const readiness = {
    authCodeReceived: Boolean(authCode),
    sessionInfoReceived: Boolean(sessionInfo),
    wabaIdReceived: Boolean(sessionInfo?.wabaId),
    phoneNumberIdReceived: Boolean(sessionInfo?.phoneNumberId),
    readyToCallBackend: hasCompleteEmbeddedSignupResult({ code: authCode, sessionInfo }),
  };

  logMetaDiagnostic("YNOT Meta completion readiness", readiness);
  return readiness;
}

function parseApiError(res, payload, fallback) {
  const message = payload?.message || fallback;
  console.error("WhatsApp Connect API error", {
    status: res.status,
    statusText: res.statusText,
    message,
    code: payload?.code,
  });
  const error = new Error(message);
  error.code = payload?.code || "";
  error.httpStatus = res.status;
  return error;
}

async function readApiResponse(res, fallback) {
  const payload = await res.json().catch(() => ({}));
  if (!res.ok || !payload?.success) {
    throw parseApiError(res, payload, fallback);
  }
  return payload;
}

function loadFacebookSdk({ appId, graphApiVersion }) {
  return new Promise((resolve, reject) => {
    if (typeof window === "undefined") {
      reject(new Error("Meta setup must run in the browser"));
      return;
    }

    if (window.FB) {
      window.FB.init({
        appId,
        autoLogAppEvents: true,
        xfbml: false,
        version: graphApiVersion,
      });
      resolve(window.FB);
      return;
    }

    window.fbAsyncInit = function initFacebookSdk() {
      window.FB.init({
        appId,
        autoLogAppEvents: true,
        xfbml: false,
        version: graphApiVersion,
      });
      resolve(window.FB);
    };

    const existingScript = document.getElementById("facebook-jssdk");
    if (existingScript) {
      existingScript.addEventListener("load", () => {
        if (window.FB) resolve(window.FB);
      }, { once: true });
      existingScript.addEventListener("error", () => {
        reject(new Error("Unable to load Meta setup"));
      }, { once: true });
      return;
    }

    const script = document.createElement("script");
    script.id = "facebook-jssdk";
    script.src = FACEBOOK_SDK_SRC;
    script.async = true;
    script.defer = true;
    script.onerror = () => reject(new Error("Unable to load Meta setup"));
    document.body.appendChild(script);
  });
}

function getFrontendMetaConfig() {
  return {
    appId: process.env.NEXT_PUBLIC_META_APP_ID || "",
    embeddedSignupConfigId: process.env.NEXT_PUBLIC_META_WHATSAPP_CONFIG_ID || "",
    coexistenceEmbeddedSignupConfigId:
      process.env.NEXT_PUBLIC_META_WHATSAPP_COEXISTENCE_CONFIG_ID || "",
    graphApiVersion: process.env.NEXT_PUBLIC_META_GRAPH_API_VERSION || "v26.0",
  };
}

function logMetaEmbeddedSignupDiagnostic({ metaConfig, loginOptions }) {
  if (typeof window === "undefined") return;

  logMetaDiagnostic("[Meta Embedded Signup Diagnostic]", {
    pageOrigin: window.location.origin,
    pagePathname: window.location.pathname,
    pageSearchPresent: Boolean(window.location.search),
    pageHrefWithoutQuery: `${window.location.origin}${window.location.pathname}`,
    explicitRedirectUri: loginOptions.redirect_uri || null,
    configId: metaConfig?.embeddedSignupConfigId || "",
    responseType: loginOptions.response_type || "",
  });
}

function isWabaOnlyDiagnosticAllowed() {
  if (typeof window === "undefined") return false;
  const hostname = window.location.hostname.toLowerCase();
  return (
    hostname === "localhost" ||
    hostname === "127.0.0.1" ||
    hostname === "sameep.app" ||
    hostname.endsWith(".sameep.app")
  );
}

function isSameepTestEnvironment() {
  if (typeof window === "undefined") return false;
  const hostname = window.location.hostname.toLowerCase();
  return hostname === "sameep.app" || hostname.endsWith(".sameep.app");
}

function isCoexistenceInspectionAllowed() {
  return (
    process.env.NEXT_PUBLIC_META_WHATSAPP_COEXISTENCE_INSPECTION_ENABLED === "true" &&
    API_BASE_URL === TEST_BACKEND_API_URL &&
    isSameepTestEnvironment()
  );
}

function buildSignupMetadata(payload) {
  const session = extractEmbeddedSignupSessionInfo(payload);
  return {
    event: String(payload?.event || ""),
    businessId: session.businessId || "",
    wabaId: session.wabaId || "",
    phoneNumberIdPresent: Boolean(session.phoneNumberId),
  };
}

function buildCoexistenceMetadata(payload) {
  const session = extractEmbeddedSignupSessionInfo(payload);
  return {
    event: String(payload?.event || ""),
    businessId: session.businessId || "",
    wabaId: session.wabaId || "",
    phoneNumberId: session.phoneNumberId || "",
  };
}

function WhatsappConnectContent() {
  const searchParams = useSearchParams();
  const connectToken = searchParams.get("connectToken") || "";
  const completionStartedRef = useRef(false);
  const coexistenceAttemptCounterRef = useRef(0);
  const activeCoexistenceAttemptRef = useRef(null);
  const coexistenceCompletionRef = useRef({ attemptId: 0, status: "idle" });
  const completeCoexistenceConnectionRef = useRef(null);
  const activeSignupModeRef = useRef(SIGNUP_MODE_STANDARD);
  const coexistenceInspectionRef = useRef(false);
  const [status, setStatus] = useState("Preparing");
  const [error, setError] = useState("");
  const [metaConfig, setMetaConfig] = useState(null);
  const [returnUrl, setReturnUrl] = useState("");
  const [authCode, setAuthCode] = useState("");
  const [sessionInfo, setSessionInfo] = useState(null);
  const [successMessage, setSuccessMessage] = useState("");
  const [coexistenceAuthCode, setCoexistenceAuthCode] = useState("");
  const [coexistenceMetadata, setCoexistenceMetadata] = useState(null);
  const [coexistenceDiagnostic, setCoexistenceDiagnostic] = useState(null);
  const [coexistenceDiagnosticError, setCoexistenceDiagnosticError] = useState("");
  const [coexistenceDiagnosticLoading, setCoexistenceDiagnosticLoading] = useState(false);
  const [showManualCompletion, setShowManualCompletion] = useState(false);
  const [manualWabaId, setManualWabaId] = useState("");
  const [manualPhoneNumberId, setManualPhoneNumberId] = useState("");
  const [manualCompletionError, setManualCompletionError] = useState("");
  const [wabaOnlyMetadata, setWabaOnlyMetadata] = useState(null);
  const [showWabaOnlyDiagnostic, setShowWabaOnlyDiagnostic] = useState(false);
  const [coexistenceInspectionEnabled, setCoexistenceInspectionEnabled] = useState(false);
  const hasCompleteCoexistenceMetadata = Boolean(
    coexistenceMetadata?.wabaId && coexistenceMetadata?.phoneNumberId
  );

  const completeCoexistenceConnection = async ({ metadata, completionMethod }) => {
    const attempt = activeCoexistenceAttemptRef.current;
    const completion = coexistenceCompletionRef.current;
    if (
      !attempt ||
      !attempt.codeReceived ||
      completion.attemptId !== attempt.id ||
      completion.status !== "idle" ||
      !coexistenceAuthCode
    ) {
      return;
    }

    coexistenceCompletionRef.current = { attemptId: attempt.id, status: "submitting" };
    setShowManualCompletion(false);
    setCoexistenceDiagnosticLoading(true);
    setCoexistenceDiagnosticError("");
    setManualCompletionError("");
    setCoexistenceDiagnostic(null);
    setStatus("Verifying");

    try {
      const res = await fetch(
        `${API_BASE_URL}/api/vendor/whatsapp-business/meta/coexistence/complete`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            connectToken,
            code: coexistenceAuthCode,
            wabaId: metadata.wabaId,
            phoneNumberId: metadata.phoneNumberId,
            event: metadata.event || "",
            completionMethod,
            signupData: completionMethod
              ? {}
              : {
                  business_id: metadata.businessId,
                  waba_id: metadata.wabaId,
                  phone_number_id: metadata.phoneNumberId,
                },
          }),
        }
      );
      const payload = await readApiResponse(
        res,
        "Unable to complete WhatsApp Business App Coexistence onboarding"
      );

      if (activeCoexistenceAttemptRef.current?.id !== attempt.id) return;
      coexistenceCompletionRef.current = { attemptId: attempt.id, status: "completed" };
      setCoexistenceDiagnostic(payload.data || null);
      setStatus("Connected");
      setSuccessMessage(
        "WhatsApp Business App Coexistence was verified and saved. Billing remains disabled until the remaining setup checks are completed."
      );
      setReturnUrl(payload.returnUrl || returnUrl || "");
    } catch (err) {
      if (activeCoexistenceAttemptRef.current?.id !== attempt.id) return;
      coexistenceCompletionRef.current = { attemptId: attempt.id, status: "failed" };
      console.error("Coexistence completion failed", {
        code: err?.code || "meta_coexistence_completion_failed",
      });
      setStatus("Error");
      const message =
        err?.code === "meta_code_exchange_failed" || err?.code === "meta_coexistence_token_missing"
          ? "Meta authorization is no longer valid. Start the existing-number connection again to obtain fresh authorization."
          : "YNOT could not verify the Coexistence connection. Start the existing-number connection again before retrying; your current WhatsApp billing route was not changed.";
      setCoexistenceDiagnosticError(message);
      if (completionMethod === COEXISTENCE_MANUAL_COMPLETION) {
        setManualCompletionError(message);
      }
    } finally {
      if (activeCoexistenceAttemptRef.current?.id === attempt.id) {
        setCoexistenceDiagnosticLoading(false);
      }
    }
  };

  completeCoexistenceConnectionRef.current = completeCoexistenceConnection;

  useEffect(() => {
    setShowWabaOnlyDiagnostic(isWabaOnlyDiagnosticAllowed());
    const inspectionEnabled = isCoexistenceInspectionAllowed();
    coexistenceInspectionRef.current = inspectionEnabled;
    setCoexistenceInspectionEnabled(inspectionEnabled);
  }, []);

  useEffect(() => {
    let cancelled = false;

    async function loadConfig() {
      if (!connectToken) {
        setError("WhatsApp setup link is missing or expired. Please start again from your dashboard.");
        setStatus("Error");
        return;
      }

      try {
        setStatus("Preparing");
        const res = await fetch(
          `${API_BASE_URL}/api/vendor/whatsapp-business/meta/config?connectToken=${encodeURIComponent(connectToken)}`,
          { cache: "no-store" }
        );
        const payload = await readApiResponse(res, "Unable to load WhatsApp setup");
        const frontendConfig = getFrontendMetaConfig();
        const config = {
          appId: frontendConfig.appId || payload.data?.appId || "",
          embeddedSignupConfigId:
            frontendConfig.embeddedSignupConfigId ||
            payload.data?.embeddedSignupConfigId ||
            "",
          coexistenceEmbeddedSignupConfigId:
            frontendConfig.coexistenceEmbeddedSignupConfigId ||
            payload.data?.coexistenceEmbeddedSignupConfigId ||
            "",
          isCoexistenceOnboardingEnabled:
            payload.data?.isCoexistenceOnboardingEnabled === true,
          graphApiVersion:
            frontendConfig.graphApiVersion ||
            payload.data?.graphApiVersion ||
            "v26.0",
          isEmbeddedSignupConfigured:
            Boolean(frontendConfig.appId || payload.data?.appId) &&
            Boolean(frontendConfig.embeddedSignupConfigId || payload.data?.embeddedSignupConfigId),
        };

        if (!cancelled) {
          setMetaConfig(config);
          setReturnUrl(payload.data?.returnUrl || "");
          if (!config.isEmbeddedSignupConfigured) {
            setStatus("Error");
            setError("Meta Embedded Signup is not configured for this environment.");
          } else {
            setStatus("Ready");
          }
        }
      } catch (err) {
        if (!cancelled) {
          console.error("WhatsApp setup config failed", err);
          setStatus("Error");
          setError("Unable to prepare WhatsApp setup. Please try again from your dashboard.");
        }
      }
    }

    loadConfig();

    return () => {
      cancelled = true;
    };
  }, [connectToken]);

  useEffect(() => {
    const handleMessage = (event) => {
      const diagnostics = getMetaEmbeddedSignupDiagnostics(event);
      if (diagnostics) {
        logMetaDiagnostic("Meta Embedded Signup message received", diagnostics);

        if (!diagnostics.originAccepted) {
          logMetaDiagnostic("Meta Embedded Signup message rejected by origin check", {
            origin: diagnostics.origin,
          });
        }
      }

      const payload = parseMetaEmbeddedSignupMessage(event);
      if (!payload) return;

      logMetaDiagnostic("Meta Embedded Signup session event", {
        event: payload.event,
        hasData: Boolean(payload.data),
      });

      if (activeSignupModeRef.current === SIGNUP_MODE_WABA_ONLY_DIAGNOSTIC) {
        const metadata = buildSignupMetadata(payload);
        setWabaOnlyMetadata(metadata);
        setStatus(
          metadata.wabaId || metadata.businessId
            ? "WABA-Only Metadata Received"
            : "WABA-Only Test Event"
        );
        setError("");
        setSuccessMessage(
          "WABA-only diagnostic event received. No backend call was made and no YNOT WhatsApp settings were saved."
        );
        return;
      }

      if (
        activeSignupModeRef.current === SIGNUP_MODE_COEXISTENCE_TEST &&
        (payload.event === "FINISH" ||
          payload.event === COEXISTENCE_FINISH_EVENT)
      ) {
        const attempt = activeCoexistenceAttemptRef.current;
        if (!attempt || coexistenceCompletionRef.current.status !== "idle") {
          return;
        }
        const metadata = buildCoexistenceMetadata(payload);
        setCoexistenceMetadata(metadata);
        setShowManualCompletion(false);
        setManualCompletionError("");
        setStatus(
          coexistenceInspectionRef.current
            ? "Inspection Complete"
            : "Signup details received"
        );
        setError("");
        setSuccessMessage(
          coexistenceInspectionRef.current
            ? "Coexistence inspection completed in Meta. No completion data was submitted to YNOT and no WhatsApp settings were saved."
            : "Coexistence signup completed in Meta. YNOT is verifying the WABA, phone, and app subscription before saving the disabled connection."
        );
        return;
      }

      if (payload.event === "FINISH") {
        const nextSessionInfo = extractEmbeddedSignupSessionInfo(payload);
        setSessionInfo(nextSessionInfo);

        if (!nextSessionInfo.phoneNumberId) {
          setStatus("Waiting for phone number details");
          setError("Meta signup completed. YNOT is waiting for phone number details.");
        }
      }

      if (payload.event === "CANCEL" || payload.event === "ERROR") {
        if (activeSignupModeRef.current === SIGNUP_MODE_COEXISTENCE_TEST) {
          setStatus("Test Closed");
          setError("");
          setSuccessMessage(
            "Coexistence signup was closed in Meta. This test flow is not connected to the YNOT backend, so no WhatsApp settings were saved or changed."
          );
          return;
        }

        setStatus("Error");
        setError("WhatsApp Business setup was not completed. Please try again when you are ready.");
      }
    };

    window.addEventListener("message", handleMessage);
    return () => window.removeEventListener("message", handleMessage);
  }, []);

  useEffect(() => {
    async function completeConnection() {
      if (completionStartedRef.current) return;
      const readiness = logCompletionReadiness({ authCode, sessionInfo });

      if (!readiness.readyToCallBackend) {
        if (authCode && !sessionInfo) {
          setStatus("Waiting for signup details");
          setError("Meta authorization received. YNOT is waiting for signup details.");
        } else if (sessionInfo?.wabaId && !sessionInfo.phoneNumberId) {
          setStatus("Waiting for phone number details");
          setError("Meta signup completed. YNOT is waiting for phone number details.");
        } else if (sessionInfo && !authCode) {
          setStatus("Waiting for Meta authorization");
          setError("WhatsApp account details received. YNOT is waiting for Meta authorization.");
        }
        return;
      }

      try {
        completionStartedRef.current = true;
        setStatus("Verifying");
        setError("");
        logMetaDiagnostic("Calling YNOT Meta completion endpoint", {
          connectTokenPresent: Boolean(connectToken),
          authorizationCodePresent: Boolean(authCode),
          wabaIdPresent: Boolean(sessionInfo?.wabaId),
          phoneNumberIdPresent: Boolean(sessionInfo?.phoneNumberId),
        });

        const res = await fetch(`${API_BASE_URL}/api/vendor/whatsapp-business/meta/complete`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            connectToken,
            code: authCode,
            wabaId: sessionInfo.wabaId,
            phoneNumberId: sessionInfo.phoneNumberId,
            signupData: sessionInfo,
          }),
        });

        const payload = await readApiResponse(
          res,
          "Unable to complete WhatsApp Business connection"
        );

        logMetaDiagnostic("YNOT Meta completion response", {
          httpStatus: res.status,
          success: Boolean(payload?.success),
          message: payload?.message || "",
          code: payload?.code || "",
        });

        setStatus("Connected");
        setSuccessMessage("WhatsApp Business connected successfully. You can close this tab and return to your vendor dashboard.");
        setReturnUrl(payload.returnUrl || returnUrl || "");
      } catch (err) {
        console.error("WhatsApp setup completion failed", err);
        setStatus("Error");
        setError(
          "Your WhatsApp Business connection could not be completed. YNOT will continue sending bills from the YNOT WhatsApp number."
        );
      }
    }

    completeConnection();
  }, [authCode, connectToken, returnUrl, sessionInfo]);

  useEffect(() => {
    if (
      coexistenceInspectionEnabled ||
      !coexistenceAuthCode ||
      !hasCompleteCoexistenceMetadata
    ) {
      return;
    }

    completeCoexistenceConnectionRef.current?.({
      metadata: coexistenceMetadata,
      completionMethod: "",
    });
  }, [
    coexistenceAuthCode,
    coexistenceMetadata,
    coexistenceInspectionEnabled,
    hasCompleteCoexistenceMetadata,
  ]);

  useEffect(() => {
    setShowManualCompletion(false);
    if (
      coexistenceInspectionEnabled ||
      !coexistenceAuthCode ||
      hasCompleteCoexistenceMetadata ||
      activeSignupModeRef.current !== SIGNUP_MODE_COEXISTENCE_TEST ||
      coexistenceCompletionRef.current.status !== "idle"
    ) {
      return;
    }

    const timer = window.setTimeout(() => {
      if (
        activeCoexistenceAttemptRef.current?.codeReceived &&
        coexistenceCompletionRef.current.status === "idle"
      ) {
        setManualWabaId((current) => current || coexistenceMetadata?.wabaId || "");
        setManualPhoneNumberId(
          (current) => current || coexistenceMetadata?.phoneNumberId || ""
        );
        setShowManualCompletion(true);
        setStatus("Waiting for signup details");
      }
    }, MANUAL_FALLBACK_DELAY_MS);

    return () => window.clearTimeout(timer);
  }, [
    coexistenceAuthCode,
    coexistenceInspectionEnabled,
    coexistenceMetadata,
    hasCompleteCoexistenceMetadata,
  ]);

  const submitManualCompletion = (event) => {
    event.preventDefault();
    const wabaId = manualWabaId.trim();
    const phoneNumberId = manualPhoneNumberId.trim();

    if (!/^\d+$/.test(wabaId) || !/^\d+$/.test(phoneNumberId)) {
      setManualCompletionError("Enter valid numeric WABA and Phone Number IDs.");
      return;
    }

    completeCoexistenceConnection({
      metadata: {
        event: "",
        businessId: "",
        wabaId,
        phoneNumberId,
      },
      completionMethod: COEXISTENCE_MANUAL_COMPLETION,
    });
  };

  const startMetaSignup = async (signupMode = SIGNUP_MODE_STANDARD) => {
    if (!metaConfig?.isEmbeddedSignupConfigured) {
      setError("Meta Embedded Signup is not configured for this environment.");
      setStatus("Error");
      return;
    }

    if (
      signupMode === SIGNUP_MODE_COEXISTENCE_TEST &&
      ((!metaConfig?.isCoexistenceOnboardingEnabled && !coexistenceInspectionEnabled) ||
        !metaConfig?.coexistenceEmbeddedSignupConfigId)
    ) {
      setError("WhatsApp Business App Coexistence is not enabled for this environment.");
      setStatus("Error");
      return;
    }

    try {
      activeSignupModeRef.current = signupMode;
      completionStartedRef.current = false;
      const attemptId = coexistenceAttemptCounterRef.current + 1;
      coexistenceAttemptCounterRef.current = attemptId;
      activeCoexistenceAttemptRef.current =
        signupMode === SIGNUP_MODE_COEXISTENCE_TEST
          ? { id: attemptId, codeReceived: false }
          : null;
      coexistenceCompletionRef.current = { attemptId, status: "idle" };
      setAuthCode("");
      setSessionInfo(null);
      setCoexistenceAuthCode("");
      setCoexistenceMetadata(null);
      setCoexistenceDiagnostic(null);
      setCoexistenceDiagnosticError("");
      setCoexistenceDiagnosticLoading(false);
      setShowManualCompletion(false);
      setManualWabaId("");
      setManualPhoneNumberId("");
      setManualCompletionError("");
      setWabaOnlyMetadata(null);
      setSuccessMessage("");
      setStatus("Connecting");
      setError("");

      if (signupMode === SIGNUP_MODE_WABA_ONLY_DIAGNOSTIC) {
        const proceed = window.confirm(
          "TEST diagnostic only: Meta may create a real WABA if you proceed through signup. YNOT will not save the result or connect any phone number. Continue?"
        );
        if (!proceed) {
          activeSignupModeRef.current = SIGNUP_MODE_STANDARD;
          setStatus("Ready");
          return;
        }
      }

      const fb = await loadFacebookSdk({
        appId: metaConfig.appId,
        graphApiVersion: metaConfig.graphApiVersion,
      });
      const loginOptions =
        signupMode === SIGNUP_MODE_WABA_ONLY_DIAGNOSTIC
          ? {
              config_id: metaConfig.embeddedSignupConfigId,
              response_type: "code",
              override_default_response_type: true,
              extras: {
                version: "v4",
                sessionInfoVersion: "3",
                setup: {
                  featureType: "waba_onboarding_only",
                },
              },
            }
          : signupMode === SIGNUP_MODE_COEXISTENCE_TEST
          ? {
              config_id: metaConfig.coexistenceEmbeddedSignupConfigId,
              response_type: "code",
              override_default_response_type: true,
              extras: {
                version: "v4",
                sessionInfoVersion: "3",
                setup: {},
                featureType: "whatsapp_business_app_onboarding",
              },
            }
          : {
              config_id: metaConfig.embeddedSignupConfigId,
              response_type: "code",
              override_default_response_type: true,
              extras: { version: "v4" },
            };

      logMetaEmbeddedSignupDiagnostic({ metaConfig, loginOptions });
      if (signupMode === SIGNUP_MODE_COEXISTENCE_TEST && isSameepTestEnvironment()) {
        console.info("[YNOT COEXISTENCE LOGIN CONFIG]", {
          signupMode,
          activeSignupMode: activeSignupModeRef.current,
          config_id: loginOptions.config_id,
          extras: loginOptions.extras,
          response_type: loginOptions.response_type,
        });
      }

      fb.login(
        (response) => {
          const code = response?.authResponse?.code || "";
          logMetaDiagnostic("FB.login callback", {
            callbackReceived: Boolean(response),
            authorizationCodeReceived: signupMode === SIGNUP_MODE_STANDARD && Boolean(code),
            signupMode,
            status: response?.status || "",
          });

          if (signupMode === SIGNUP_MODE_COEXISTENCE_TEST) {
            if (activeCoexistenceAttemptRef.current?.id !== attemptId) return;
            if (code && !coexistenceInspectionEnabled) {
              activeCoexistenceAttemptRef.current.codeReceived = true;
              setCoexistenceAuthCode(code);
            }
            setStatus(coexistenceInspectionEnabled ? "Inspection Started" : "Test Started");
            setError("");
            setSuccessMessage(
              coexistenceInspectionEnabled
                ? "Coexistence inspection opened in Meta. Authorization and completion data will not be submitted to YNOT."
                : "Coexistence signup was opened in Meta. YNOT will save a disabled connection only after exact phone and app-subscription verification succeeds."
            );
            return;
          }

          if (signupMode === SIGNUP_MODE_WABA_ONLY_DIAGNOSTIC) {
            setStatus("WABA-Only Test Started");
            setError("");
            setSuccessMessage(
              "WABA-only signup diagnostic was opened in Meta. This unverified test will not connect to the YNOT backend or save WhatsApp settings."
            );
            return;
          }

          if (!code) {
            setStatus("Error");
            setError("WhatsApp Business setup was cancelled. Please try again when you are ready.");
            return;
          }

          setAuthCode(code);
        },
        loginOptions
      );
    } catch (err) {
      console.error("Meta SDK launch failed", err);
      setStatus("Error");
      setError("Unable to open Meta WhatsApp setup. Please try again.");
    }
  };

  return (
    <main className="whatsapp-connect-page">
      <section className="whatsapp-connect-card">
        <div className="whatsapp-connect-mark">Y</div>
        <p className="whatsapp-connect-kicker">YNOT WhatsApp Business</p>
        <h1>Connect Your WhatsApp Business</h1>
        <p className="whatsapp-connect-copy">
          Connect the WhatsApp Business number you want YNOT to use for bills and customer messages.
          Your number will be verified and connected securely through Meta.
        </p>

        <div className={`whatsapp-connect-status ${status.toLowerCase()}`}>
          {status}
        </div>

        {error && <div className="whatsapp-connect-error">{error}</div>}
        {successMessage && (
          <div className="whatsapp-connect-success">
            {successMessage}
            {returnUrl && (
              <a href={returnUrl} className="whatsapp-connect-return-link">
                Return to vendor dashboard
              </a>
            )}
          </div>
        )}

        <button
          type="button"
          className="whatsapp-connect-button whatsapp-connect-button-unavailable"
          disabled
          aria-disabled="true"
        >
          Connect New WhatsApp Number — Temporarily Unavailable
        </button>

        <button
          type="button"
          className="whatsapp-connect-button whatsapp-connect-button-secondary"
          disabled={
            status === "Connecting" ||
            status === "Verifying" ||
            status === "Connected" ||
            (!metaConfig?.isCoexistenceOnboardingEnabled && !coexistenceInspectionEnabled)
          }
          onClick={() => startMetaSignup(SIGNUP_MODE_COEXISTENCE_TEST)}
        >
          Connect Existing WhatsApp Business Number
        </button>

        {showManualCompletion ? (
          <form className="whatsapp-connect-manual-panel" onSubmit={submitManualCompletion}>
            <h2>Complete Connection Manually</h2>
            <p>
              If you have completed the WhatsApp Business setup on Meta but your connection is not
              progressing automatically, enter your WABA ID and Phone Number ID to complete the
              connection.
            </p>
            <div className="whatsapp-connect-manual-fields">
              <label>
                <span>WhatsApp Business Account ID (WABA ID)</span>
                <input
                  type="text"
                  inputMode="numeric"
                  pattern="[0-9]+"
                  autoComplete="off"
                  value={manualWabaId}
                  onChange={(event) => {
                    setManualWabaId(event.target.value);
                    setManualCompletionError("");
                  }}
                  disabled={coexistenceDiagnosticLoading}
                  required
                />
              </label>
              <label>
                <span>Phone Number ID</span>
                <input
                  type="text"
                  inputMode="numeric"
                  pattern="[0-9]+"
                  autoComplete="off"
                  value={manualPhoneNumberId}
                  onChange={(event) => {
                    setManualPhoneNumberId(event.target.value);
                    setManualCompletionError("");
                  }}
                  disabled={coexistenceDiagnosticLoading}
                  required
                />
              </label>
            </div>
            <p className="whatsapp-connect-manual-caution">
              Do not refresh or close this page until the connection is completed.
            </p>
            {manualCompletionError ? (
              <p className="whatsapp-connect-diagnostic-error" role="alert">
                {manualCompletionError}
              </p>
            ) : null}
            <button
              type="submit"
              className="whatsapp-connect-button whatsapp-connect-button-secondary whatsapp-connect-manual-submit"
              disabled={coexistenceDiagnosticLoading}
            >
              {coexistenceDiagnosticLoading ? "Validating..." : "Validate & Complete Connection"}
            </button>
          </form>
        ) : null}

        {coexistenceInspectionEnabled ||
        showManualCompletion ||
        coexistenceMetadata ||
        coexistenceDiagnostic ||
        coexistenceDiagnosticError ||
        coexistenceDiagnosticLoading ? (
          <div className="whatsapp-connect-diagnostic-panel whatsapp-connect-coexistence-panel">
            <p className="whatsapp-connect-warning">
              {coexistenceInspectionEnabled
                ? "TEST inspection only. Meta Embedded Signup may be viewed, but YNOT will not submit completion data, exchange the authorization code, or save WhatsApp settings."
                : "Coexistence onboarding verifies the existing WhatsApp Business App number and keeps billing disabled. YNOT will not register this phone number or generate a PIN."}
            </p>
            <div className="whatsapp-connect-metadata" aria-live="polite">
              <div>
                <span>Event</span>
                <strong>{coexistenceMetadata?.event || "Not provided"}</strong>
              </div>
              <div>
                <span>WABA ID</span>
                <strong>{coexistenceMetadata?.wabaId || "Not provided"}</strong>
              </div>
              <div>
                <span>Phone Number ID</span>
                <strong>{coexistenceMetadata?.phoneNumberId || "Not provided"}</strong>
              </div>
              <div>
                <span>Verification</span>
                <strong>
                  {coexistenceDiagnosticLoading
                    ? "Checking..."
                    : coexistenceDiagnostic?.isOnBizApp &&
                      coexistenceDiagnostic?.appSubscriptionVerified
                    ? "Phone and app subscription verified"
                    : coexistenceDiagnosticError
                    ? "Not verified"
                    : "Pending"}
                </strong>
              </div>
              {coexistenceDiagnostic ? (
                <>
                  <div>
                    <span>Platform Type</span>
                    <strong>{coexistenceDiagnostic.phone?.platformType || "Not provided"}</strong>
                  </div>
                  <div>
                    <span>Phone Status</span>
                    <strong>{coexistenceDiagnostic.phone?.status || "Not provided"}</strong>
                  </div>
                  <div>
                    <span>Code Verification</span>
                    <strong>
                      {coexistenceDiagnostic.phone?.codeVerificationStatus || "Not provided"}
                    </strong>
                  </div>
                  <div>
                    <span>On Business App</span>
                    <strong>
                      {coexistenceDiagnostic.isOnBizApp ? "Yes" : "No"}
                    </strong>
                  </div>
                </>
              ) : null}
            </div>
            {coexistenceDiagnosticError ? (
              <p className="whatsapp-connect-diagnostic-error">
                {coexistenceDiagnosticError}
              </p>
            ) : null}
          </div>
        ) : null}

        {showWabaOnlyDiagnostic ? (
          <div className="whatsapp-connect-diagnostic-panel">
            <p className="whatsapp-connect-warning">
              TEST diagnostic only. The unverified waba_onboarding_only Meta Support parameter
              may create a real WABA in Meta if you proceed. Do not enter or register a phone
              number.
            </p>
            <button
              type="button"
              className="whatsapp-connect-button whatsapp-connect-button-diagnostic"
              disabled={status === "Connecting" || status === "Verifying" || status === "Connected"}
              onClick={() => startMetaSignup(SIGNUP_MODE_WABA_ONLY_DIAGNOSTIC)}
            >
              TEST — WABA-Only Signup
            </button>
            {wabaOnlyMetadata ? (
              <div className="whatsapp-connect-metadata" aria-live="polite">
                <div>
                  <span>Event</span>
                  <strong>{wabaOnlyMetadata.event || "Not provided"}</strong>
                </div>
                <div>
                  <span>Business ID</span>
                  <strong>{wabaOnlyMetadata.businessId || "Not provided"}</strong>
                </div>
                <div>
                  <span>WABA ID</span>
                  <strong>{wabaOnlyMetadata.wabaId || "Not provided"}</strong>
                </div>
                <div>
                  <span>Phone Number ID</span>
                  <strong>{wabaOnlyMetadata.phoneNumberIdPresent ? "Present" : "Not present"}</strong>
                </div>
              </div>
            ) : null}
          </div>
        ) : null}

        <p className="whatsapp-connect-footnote">
          YNOT will continue using the current WhatsApp billing setup until your Meta connection
          and templates are fully ready.
        </p>
      </section>
    </main>
  );
}

export default function WhatsappConnectPage() {
  return (
    <Suspense fallback={<main className="whatsapp-connect-page">Preparing...</main>}>
      <WhatsappConnectContent />
    </Suspense>
  );
}
