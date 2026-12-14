"use client";

import { useState } from "react";
import { API_BASE_URL } from "../../../config";
import { getVendorAuthHeaders } from "../../utils/vendorAuth";
import WhatsappCampaignComposer from "./WhatsappCampaignComposer";

async function readJson(response) {
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data?.success === false) {
    throw new Error(data?.message || "Unable to update marketing selection");
  }
  return data;
}

function operationKey() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

export default function CustomerMarketingSelection({
  vendorId,
  filters,
  matchingCount,
  onConsentUpdated,
  children,
}) {
  const [selectionMode, setSelectionMode] = useState("EXPLICIT");
  const [selectedKeys, setSelectedKeys] = useState(() => new Set());
  const [excludedKeys, setExcludedKeys] = useState(() => new Set());
  const [allMatchingCount, setAllMatchingCount] = useState(0);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [consentPreview, setConsentPreview] = useState(null);
  const [consentConfirmed, setConsentConfirmed] = useState(false);
  const [consentOperationKey, setConsentOperationKey] = useState("");
  const [campaignOpen, setCampaignOpen] = useState(false);

  function buildSelection(modeOverride) {
    const mode = modeOverride || selectionMode;
    return {
      mode,
      segment: "directory",
      filters: { ...filters },
      selectedCustomerIds: [],
      excludedCustomerIds: [],
      selectedRecipientKeys: mode === "EXPLICIT" ? [...selectedKeys] : [],
      excludedRecipientKeys: mode === "ALL_MATCHING" ? [...excludedKeys] : [],
    };
  }

  function clearSelection() {
    setSelectionMode("EXPLICIT");
    setSelectedKeys(new Set());
    setExcludedKeys(new Set());
    setAllMatchingCount(0);
    setConsentPreview(null);
    setConsentConfirmed(false);
    setConsentOperationKey("");
  }

  function isSelected(key) {
    return selectionMode === "ALL_MATCHING" ? !excludedKeys.has(key) : selectedKeys.has(key);
  }

  function toggleSelection(key) {
    setConsentPreview(null);
    setConsentConfirmed(false);
    if (selectionMode === "ALL_MATCHING") {
      setExcludedKeys((current) => {
        const next = new Set(current);
        if (next.has(key)) next.delete(key);
        else next.add(key);
        return next;
      });
      return;
    }
    setSelectedKeys((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  async function requestConsentPreview(selection = buildSelection()) {
    const data = await readJson(await fetch(
      `${API_BASE_URL}/api/vendor/whatsapp-marketing/${encodeURIComponent(vendorId)}/marketing-consents/bulk-preview`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", ...getVendorAuthHeaders(vendorId) },
        body: JSON.stringify({ selection }),
      }
    ));
    return data?.data?.counts || {};
  }

  async function selectAllMatching() {
    setBusy(true);
    setMessage("");
    try {
      const counts = await requestConsentPreview(buildSelection("ALL_MATCHING"));
      setSelectionMode("ALL_MATCHING");
      setSelectedKeys(new Set());
      setExcludedKeys(new Set());
      setAllMatchingCount(Number(counts.selected || 0));
      setConsentPreview(null);
    } catch (error) {
      setMessage(error.message || "Unable to select matching customers");
    } finally {
      setBusy(false);
    }
  }

  async function reviewConsent() {
    setBusy(true);
    setMessage("");
    try {
      setConsentPreview(await requestConsentPreview());
      setConsentConfirmed(false);
      setConsentOperationKey(operationKey());
    } catch (error) {
      setMessage(error.message || "Unable to review consent");
    } finally {
      setBusy(false);
    }
  }

  async function confirmBulkConsent() {
    if (!consentConfirmed || !consentOperationKey) return;
    setBusy(true);
    setMessage("");
    try {
      const data = await readJson(await fetch(
        `${API_BASE_URL}/api/vendor/whatsapp-marketing/${encodeURIComponent(vendorId)}/marketing-consents/bulk`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", ...getVendorAuthHeaders(vendorId) },
          body: JSON.stringify({
            selection: buildSelection(),
            permissionConfirmed: true,
            operationKey: consentOperationKey,
          }),
        }
      ));
      const counts = data?.data?.operation?.counts || {};
      setMessage(`Consent recorded for ${Number(counts.consentRecorded || 0)} customer${Number(counts.consentRecorded || 0) === 1 ? "" : "s"}. ${Number(counts.optedOut || 0)} opted out and ${Number(counts.failed || 0)} failed.`);
      setConsentPreview(null);
      setConsentConfirmed(false);
      onConsentUpdated?.();
    } catch (error) {
      setMessage(error.message || "Unable to confirm consent");
    } finally {
      setBusy(false);
    }
  }

  const selectedCount = selectionMode === "ALL_MATCHING"
    ? Math.max(allMatchingCount - excludedKeys.size, 0)
    : selectedKeys.size;

  return (
    <>
      <div className="customer-marketing-toolbar customer-directory-marketing-toolbar">
        <div>
          <strong>Marketing recipients</strong>
          <span>{selectedCount} selected</span>
        </div>
        <button type="button" onClick={selectAllMatching} disabled={busy || matchingCount === 0}>
          {busy ? "Working..." : "Select All Matching"}
        </button>
        <button type="button" onClick={clearSelection} disabled={selectedCount === 0}>Deselect All</button>
        <button type="button" onClick={reviewConsent} disabled={busy || selectedCount === 0}>Review Consent</button>
        <button type="button" className="primary" onClick={() => setCampaignOpen(true)} disabled={selectedCount === 0}>
          Create Marketing Campaign
        </button>
      </div>
      <p className="customer-directory-selection-note">
        Changing filters resets the current selection. Select All Matching covers every matching page, up to the existing 500-recipient campaign limit.
      </p>
      {message ? <p className="customer-migration-message" role="status">{message}</p> : null}

      {children({ isSelected, toggleSelection })}

      {consentPreview ? (
        <div className="customer-directory-modal-overlay" role="presentation">
          <section className="customer-directory-modal customer-consent-modal" role="dialog" aria-modal="true" aria-labelledby="bulk-consent-title">
            <div>
              <h3 id="bulk-consent-title">Review Marketing Consent</h3>
              <p>Only confirm customers who previously agreed to receive promotional WhatsApp messages.</p>
            </div>
            <div className="customer-consent-summary">
              <span>Total selected<strong>{Number(consentPreview.selected || 0)}</strong></span>
              <span>Already opted in<strong>{Number(consentPreview.alreadyOptedIn || 0)}</strong></span>
              <span>Consent not recorded<strong>{Number(consentPreview.consentNotRecorded || 0)}</strong></span>
              <span>Opted out / invalid<strong>{Number(consentPreview.optedOut || 0) + Number(consentPreview.invalid || 0)}</strong></span>
              <span>Final eligible after confirmation<strong>{Number(consentPreview.finalEligible || 0)}</strong></span>
            </div>
            <label className="customer-migration-confirm">
              <input type="checkbox" checked={consentConfirmed} onChange={(event) => setConsentConfirmed(event.target.checked)} />
              <span>I confirm that the selected customers requiring consent have previously agreed to receive promotional WhatsApp messages from my business.</span>
            </label>
            <div className="customer-directory-modal-actions">
              <button type="button" className="secondary" disabled={busy} onClick={() => { setConsentPreview(null); setConsentConfirmed(false); }}>Cancel</button>
              <button type="button" disabled={busy || !consentConfirmed} onClick={confirmBulkConsent}>
                {busy ? "Confirming..." : "Confirm Consent"}
              </button>
            </div>
          </section>
        </div>
      ) : null}

      {campaignOpen ? (
        <WhatsappCampaignComposer
          vendorId={vendorId}
          initialSelection={buildSelection()}
          onClose={() => setCampaignOpen(false)}
        />
      ) : null}
    </>
  );
}
