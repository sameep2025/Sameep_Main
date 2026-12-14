"use client";

import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { API_BASE_URL } from "../../../config";
import { getVendorAuthHeaders, getVendorAuthMethod } from "../../utils/vendorAuth";

function subscribe(callback) {
  window.addEventListener("auth-changed", callback);
  window.addEventListener("storage", callback);
  return () => {
    window.removeEventListener("auth-changed", callback);
    window.removeEventListener("storage", callback);
  };
}

async function readJson(response) {
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data?.success === false) throw new Error(data?.message || "Customer migration request failed");
  return data;
}

function formatDate(value) {
  if (!value) return "-";
  return new Date(value).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" });
}

async function downloadResponse(response, fallbackName) {
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new Error(data?.message || "Download failed");
  }
  const blob = await response.blob();
  const disposition = response.headers.get("content-disposition") || "";
  const name = disposition.match(/filename="?([^";]+)"?/i)?.[1] || fallbackName;
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

export default function CustomerMigrationPanel({ vendorId, onImported }) {
  const authMethod = useSyncExternalStore(subscribe, () => getVendorAuthMethod(vendorId), () => "");
  const [history, setHistory] = useState({ items: [], summary: {} });
  const [historyError, setHistoryError] = useState("");
  const [file, setFile] = useState(null);
  const [preview, setPreview] = useState(null);
  const [reason, setReason] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [finalResult, setFinalResult] = useState(null);

  const isAdminImpersonation = authMethod === "ADMIN_IMPERSONATION";

  const loadHistory = useCallback(async () => {
    const data = await readJson(await fetch(
      `${API_BASE_URL}/api/vendor/dashboard/customer-import/${encodeURIComponent(vendorId)}/history`,
      { cache: "no-store", headers: getVendorAuthHeaders(vendorId) }
    ));
    setHistory(data?.data || { items: [], summary: {} });
  }, [vendorId]);

  useEffect(() => {
    if (!vendorId || !isAdminImpersonation) return;
    loadHistory().catch((error) => setHistoryError(error.message || "Unable to load import history"));
  }, [vendorId, isAdminImpersonation, loadHistory]);

  if (!isAdminImpersonation) return null;

  async function downloadTemplate() {
    setMessage("");
    try {
      await downloadResponse(await fetch(
        `${API_BASE_URL}/api/vendor/dashboard/customer-import/${encodeURIComponent(vendorId)}/template.xlsx`,
        { headers: getVendorAuthHeaders(vendorId) }
      ), "ynot-customer-import-template.xlsx");
    } catch (error) {
      setMessage(error.message);
    }
  }

  async function validateFile() {
    if (!file) return setMessage("Choose the completed customer template first.");
    setBusy(true);
    setMessage("");
    try {
      const body = new FormData();
      body.append("file", file);
      const data = await readJson(await fetch(
        `${API_BASE_URL}/api/vendor/dashboard/customer-import/${encodeURIComponent(vendorId)}/preview`,
        { method: "POST", headers: getVendorAuthHeaders(vendorId), body }
      ));
      setPreview(data.data);
      setFinalResult(null);
      setReason("");
      setConfirmed(false);
    } catch (error) {
      setPreview(null);
      setMessage(error.message);
    } finally {
      setBusy(false);
    }
  }

  async function confirmImport() {
    if (!preview || !confirmed) return;
    setBusy(true);
    setMessage("");
    try {
      const data = await readJson(await fetch(
        `${API_BASE_URL}/api/vendor/dashboard/customer-import/${encodeURIComponent(vendorId)}/previews/${encodeURIComponent(preview.previewId)}/confirm`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", ...getVendorAuthHeaders(vendorId) },
          body: JSON.stringify({
            confirmationToken: preview.confirmationToken,
            confirmGenuineCustomers: true,
            reason: reason.trim(),
          }),
        }
      ));
      setMessage(`Import ${String(data?.data?.status || "completed").toLowerCase().replaceAll("_", " ")}.`);
      setFinalResult({ batch: data?.data || {}, previewId: preview.previewId });
      setPreview(null);
      setFile(null);
      await loadHistory();
      onImported?.();
    } catch (error) {
      setMessage(error.message);
    } finally {
      setBusy(false);
    }
  }

  async function downloadErrors(previewId = preview?.previewId) {
    try {
      await downloadResponse(await fetch(
        `${API_BASE_URL}/api/vendor/dashboard/customer-import/${encodeURIComponent(vendorId)}/previews/${encodeURIComponent(previewId)}/errors.csv`,
        { headers: getVendorAuthHeaders(vendorId) }
      ), "customer-import-errors.csv");
    } catch (error) {
      setMessage(error.message);
    }
  }

  const summary = preview?.summary || {};
  const previousImports = Number(preview?.importSummary?.totalSuccessfulImports ?? history.summary?.totalSuccessfulImports ?? 0);

  return (
    <section className="customer-migration" aria-labelledby="customer-migration-title">
      <div className="customer-migration-head">
        <div>
          <span className="customer-migration-admin-badge">YNOT Admin only</span>
          <h3 id="customer-migration-title">Customer Migration</h3>
          <p>Import genuine existing customers without creating bills, rewards, consent, or messages.</p>
        </div>
        <button type="button" className="secondary" onClick={downloadTemplate}>Download Template</button>
      </div>

      <div className="customer-migration-summary">
        <div><span>First successful import</span><strong>{formatDate(history.summary?.firstSuccessfulImportAt)}</strong></div>
        <div><span>Last successful import</span><strong>{formatDate(history.summary?.lastSuccessfulImportAt)}</strong></div>
        <div><span>Successful imports</span><strong>{Number(history.summary?.totalSuccessfulImports || 0)}</strong></div>
        <div><span>Customers introduced</span><strong>{Number(history.summary?.totalNewVendorCustomers || 0).toLocaleString("en-IN")}</strong></div>
      </div>

      <div className="customer-migration-upload">
        <label>
          <span>Upload completed .xlsx template</span>
          <input type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange={(event) => { setFile(event.target.files?.[0] || null); setPreview(null); setMessage(""); }} />
        </label>
        <button type="button" onClick={validateFile} disabled={busy || !file}>{busy ? "Validating..." : "Validate & Preview"}</button>
      </div>

      {preview ? (
        <div className="customer-migration-preview">
          <h4>Validation Preview</h4>
          <div className="customer-migration-counts">
            <span>Total rows<strong>{summary.totalRows || 0}</strong></span>
            <span>New customers<strong>{summary.newVendorCustomers || 0}</strong></span>
            <span>To enrich<strong>{summary.existingCustomersToEnrich || 0}</strong></span>
            <span>No changes<strong>{summary.unchangedCustomers || 0}</strong></span>
            <span>Duplicates<strong>{summary.duplicateRows || 0}</strong></span>
            <span>Invalid<strong>{summary.invalidRows || 0}</strong></span>
          </div>
          {preview.errors?.length ? (
            <div className="customer-migration-errors">
              <div><strong>Rows requiring correction</strong><button type="button" onClick={() => downloadErrors()}>Download Error Report</button></div>
              {preview.errors.slice(0, 5).map((row) => <p key={`${row.rowNumber}-${row.message}`}>Row {row.rowNumber}: {row.message}</p>)}
            </div>
          ) : null}
          {previousImports > 0 ? (
            <label className="customer-migration-reason">
              <span>Reason for this additional import</span>
              <textarea value={reason} maxLength={500} onChange={(event) => setReason(event.target.value)} required placeholder="Explain why another migration is required" />
            </label>
          ) : null}
          <label className="customer-migration-confirm">
            <input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} />
            <span>I confirm this data represents genuine existing customers of this business.</span>
          </label>
          <button type="button" className="primary" onClick={confirmImport} disabled={busy || !confirmed || (previousImports > 0 && !reason.trim())}>
            {busy ? "Importing..." : "Confirm Customer Import"}
          </button>
        </div>
      ) : null}

      {message ? <p className="customer-migration-message" role="status">{message}</p> : null}

      {finalResult ? (
        <div className="customer-migration-final">
          <strong>Final persisted results</strong>
          <span>{Number(finalResult.batch.counts?.newVendorCustomers || 0)} new</span>
          <span>{Number(finalResult.batch.counts?.enrichedProfiles || 0)} enriched</span>
          <span>{Number(finalResult.batch.counts?.unchangedRecords || 0)} unchanged</span>
          <span>{Number(finalResult.batch.counts?.failedRows || 0)} failed</span>
          {(Number(finalResult.batch.counts?.invalidRows || 0) > 0 || Number(finalResult.batch.counts?.failedRows || 0) > 0) ? (
            <button type="button" onClick={() => downloadErrors(finalResult.previewId)}>Download Error Report</button>
          ) : null}
        </div>
      ) : null}

      <details className="customer-migration-history">
        <summary>Import History</summary>
        {historyError ? <p>{historyError}</p> : history.items?.length ? history.items.map((item) => (
          <article key={item._id}>
            <div><strong>{item.originalFilename}</strong><span>{formatDate(item.createdAt)}</span></div>
            <div><span>{String(item.status || "").replaceAll("_", " ")}</span><span>{item.adminActorName || "YNOT Admin"}</span><span>{Number(item.counts?.newVendorCustomers || 0)} new</span></div>
            {item.reason ? <p>{item.reason}</p> : null}
          </article>
        )) : <p>No customer imports yet.</p>}
      </details>
    </section>
  );
}
