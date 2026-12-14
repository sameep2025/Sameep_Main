"use client";
import { useState, useEffect, useRef } from "react";
import { useSearchParams } from "next/navigation";
import { useVendor } from "./context/VendorContext";
import { API_BASE_URL } from "../config";

import Explore from "./_Explore/Explore";
import Header from "./Header/Header";
import Root from "./Root/RootSection";
import About from "./About/About";
import Contact from "./Contact/Contact";
import Load from "./Load/Load";
import Portal from "./Portal/Portal";
import OffersRewardsPopup from "./components/OffersRewardsPopup";
import ScrollToTop from "./components/ScrollToTop";
import {
  buildVendorPreviewPageViewPayload,
  shouldTrackVendorPageViewOnce,
  trackVendorPreviewPageView,
} from "./utils/siteAnalytics";
import { useRuntimeTeluguPreviewTranslation } from "./utils/runtimeTranslation";
import {
  createSessionRevalidationTracker,
  isRecentIntentionalLogout,
} from "./utils/sessionRevalidation.mjs";

function normalizePreviewTemplateKey(value) {
  const normalized = String(value || "").trim().toLowerCase();
  return ["classic", "modern", "catalog", "astrology", "nurseries", "ecommerce", "premium_light"].includes(normalized) ? normalized : "";
}

export default function Home() {
  const searchParams = useSearchParams();
  const activeTemplate = String(searchParams.get("template") || "").trim().toLowerCase();
  const { vendorInfo } = useVendor();
  const previewRootRef = useRef(null);
  const [defaultTemplateKey, setDefaultTemplateKey] = useState("classic");
  const effectiveTemplateKey =
    normalizePreviewTemplateKey(activeTemplate) ||
    normalizePreviewTemplateKey(vendorInfo?.selectedTemplateKey) ||
    normalizePreviewTemplateKey(defaultTemplateKey) ||
    "classic";
  const isImmersiveTemplate = effectiveTemplateKey !== "classic";
  const [loading, setLoading] = useState(true);
  const [checkingSession, setCheckingSession] = useState(true);
  const [sessionAllowed, setSessionAllowed] = useState(() => {
    if (typeof window === "undefined") return false;
    return Boolean(localStorage.getItem("authToken"));
  });
  const [popupAuthCheckComplete, setPopupAuthCheckComplete] = useState(false);
  const [suppressPopupAutoOpen, setSuppressPopupAutoOpen] = useState(false);
  const sessionRevalidationRef = useRef(null);
  if (!sessionRevalidationRef.current) {
    sessionRevalidationRef.current = createSessionRevalidationTracker();
  }
  const currentVendorId =
    vendorInfo?.vendorId ||
    vendorInfo?._id ||
    vendorInfo?.vendor?._id ||
    "";

  useEffect(() => {
    let cancelled = false;

    async function loadDefaultTemplate() {
      try {
        const response = await fetch(`${API_BASE_URL}/api/preview-templates/default`, {
          cache: "no-store",
        });
        const data = await response.json();
        if (!cancelled) {
          setDefaultTemplateKey(normalizePreviewTemplateKey(data?.key) || "classic");
        }
      } catch {
        if (!cancelled) {
          setDefaultTemplateKey("classic");
        }
      }
    }

    loadDefaultTemplate();
    return () => {
      cancelled = true;
    };
  }, []);


useEffect(() => {
  let intervalId;
  let disposed = false;
  const tracker = sessionRevalidationRef.current;

  const checkSession = async ({ blocking = false } = {}) => {
    const token = localStorage.getItem("authToken");
    const request = tracker.begin(token, { blocking });
    const user = localStorage.getItem("userData");
    const parsedUser = user ? JSON.parse(user) : null;
    const isCurrentRequest = () =>
      !disposed && tracker.isCurrent(request, localStorage.getItem("authToken"));

    if (request.blocking) {
      setCheckingSession(true);
    }

    // no session → allow public view
    if (!token) {
      if (!isCurrentRequest()) return;
      const sessionEnded = tracker.clearObservedSession();
      if (sessionEnded && !isRecentIntentionalLogout(localStorage)) {
        setSessionAllowed(false);
        window.dispatchEvent(
          new CustomEvent("session-expired", { detail: { reason: "token_removed" } })
        );
      }
      setSessionAllowed(true);
      setCheckingSession(false);
      return;
    }

    if (parsedUser?.isAdmin) {
      if (!isCurrentRequest()) return;
      setSessionAllowed(true);
      setCheckingSession(false);
      return;
    }

    try {
      const res = await fetch(
        `${process.env.NEXT_PUBLIC_API_BASE_URL}/api/customers/session-status-token`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ token }),
        }
      );
      const data = await res.json().catch(() => ({}));

      if (!isCurrentRequest()) return;

      if (res.ok && data?.status === "active") {
        setSessionAllowed(true);
      } else if (
        res.status === 401 ||
        res.status === 403 ||
        ["no_session", "expired", "revoked", "invalid_token", "invalid_payload"].includes(data?.status)
      ) {
        localStorage.removeItem("authToken");
        localStorage.removeItem("userData");
        tracker.clearObservedSession();
        setSessionAllowed(false);
        window.dispatchEvent(
          new CustomEvent("session-expired", { detail: { reason: "invalid" } })
        );
      } else {
        setSessionAllowed(Boolean(localStorage.getItem("authToken")));
      }
    } catch {
      if (isCurrentRequest()) {
        setSessionAllowed(Boolean(localStorage.getItem("authToken")));
      }
    } finally {
      if (isCurrentRequest()) {
        setCheckingSession(false);
      }
    }
  };

  // 🔁 1. Run immediately on load
  checkSession({ blocking: true });

  // 🔁 2. Run every 10 seconds
  intervalId = setInterval(() => checkSession(), 10_000);

  // 🔁 3. Run after login/logout
  const onStorage = () => {
    checkSession();
  };

  window.addEventListener("storage", onStorage);

  // 🧹 cleanup
  return () => {
    disposed = true;
    tracker.invalidate();
    clearInterval(intervalId);
    window.removeEventListener("storage", onStorage);
  };
}, []);

useEffect(() => {
  const vendorId = currentVendorId;

  if (!vendorId || typeof window === "undefined") {
    setSuppressPopupAutoOpen(false);
    setPopupAuthCheckComplete(true);
    return undefined;
  }

  let cancelled = false;

  const verifyCurrentVendorSession = async () => {
    setPopupAuthCheckComplete(false);

    try {
      const currentVendorId = String(vendorId);
      const sessionVendorId = localStorage.getItem("vendorSessionVendorId");
      const vendorToken = localStorage.getItem(`vendorToken:${currentVendorId}`);

      if (!vendorToken || (sessionVendorId && sessionVendorId !== currentVendorId)) {
        if (!cancelled) {
          setSuppressPopupAutoOpen(false);
          setPopupAuthCheckComplete(true);
        }
        return;
      }

      const response = await fetch(`${API_BASE_URL}/api/customers/session-status-token`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: vendorToken }),
      });
      const data = await response.json().catch(() => ({}));

      if (!cancelled) {
        setSuppressPopupAutoOpen(response.ok && data?.status === "active");
        setPopupAuthCheckComplete(true);
      }
    } catch {
      if (!cancelled) {
        setSuppressPopupAutoOpen(false);
        setPopupAuthCheckComplete(true);
      }
    }
  };

  verifyCurrentVendorSession();

  const handleAuthChange = () => {
    verifyCurrentVendorSession();
  };

  window.addEventListener("storage", handleAuthChange);
  window.addEventListener("auth-changed", handleAuthChange);
  window.addEventListener("session-expired", handleAuthChange);
  window.addEventListener("focus", handleAuthChange);

  return () => {
    cancelled = true;
    window.removeEventListener("storage", handleAuthChange);
    window.removeEventListener("auth-changed", handleAuthChange);
    window.removeEventListener("session-expired", handleAuthChange);
    window.removeEventListener("focus", handleAuthChange);
  };
}, [currentVendorId]);

useRuntimeTeluguPreviewTranslation({
  enabled: String(vendorInfo?.languagePreference || "").trim().toLowerCase() === "te",
  rootRef: previewRootRef,
  ready: !loading,
});

useEffect(() => {
  const vendorId = currentVendorId;
  if (!vendorId) return;
  if (!shouldTrackVendorPageViewOnce(vendorId)) return;

  const payload = buildVendorPreviewPageViewPayload(vendorId);
  trackVendorPreviewPageView(API_BASE_URL, payload);
}, [currentVendorId]);
if (checkingSession) {
  return <Load />; // reuse your loader
}

if (!sessionAllowed) {
  return null; // or show login modal / message
}

  return (
    <div>
      {/* Loader overlay */}
      {loading && <Load />}

      {/* IMPORTANT:
          visibility:hidden keeps DOM in place
          so anchor scrolling still works */}
      <div
        ref={previewRootRef}
        lang={String(vendorInfo?.languagePreference || "").trim().toLowerCase() === "te" ? "te" : "en"}
        style={{ visibility: loading ? "hidden" : "visible" }}
      >

        {/* HEADER */}
{!isImmersiveTemplate ? <Header /> : null}
<Explore onReady={() => setLoading(false)} />
{!isImmersiveTemplate ? <Root /> : null}
{!isImmersiveTemplate ? <About /> : null}
{!isImmersiveTemplate ? <Contact /> : null}


	<ScrollToTop />
  <OffersRewardsPopup
    vendorId={currentVendorId}
    businessName={vendorInfo?.businessName || ""}
    templateKey={effectiveTemplateKey}
    enabled={!loading && popupAuthCheckComplete}
    suppressAutoOpen={suppressPopupAutoOpen}
  />
	        {/* GLOBAL PORTAL */}
	        <Portal />
      </div>
    </div>
  );
}
