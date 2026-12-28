"use client";

import { useEffect, useRef, useState } from "react";
import {
  LuClipboard,
  LuDownload,
  LuExternalLink,
  LuFileDown,
  LuGift,
  LuPause,
  LuPencil,
  LuPlay,
  LuPlus,
  LuSearch,
  LuTrash2,
  LuUsers,
  LuX,
} from "react-icons/lu";
import {
  campaignQuery,
  campaignRequest,
  downloadCampaignQr,
  downloadCampaignRegistrations,
} from "./campaignApi";
import {
  campaignPayload,
  campaignRewardLabel,
  campaignStatusLabel,
  campaignToForm,
  displayCampaignMetric,
  formatCampaignDate,
  formatRegistrationTime,
  registrationCustomerType,
  safePublicCampaignUrl,
  validateCampaignForm,
} from "./campaignManagementUi.mjs";
import "./CampaignDashboard.css";

const PAGE_LIMIT = 12;

function Metric({ label, value }) {
  return <div className="campaign-metric"><strong>{displayCampaignMetric(value)}</strong><span>{label}</span></div>;
}

function CampaignForm({ campaign, loyaltyEnabled, onClose, onSaved }) {
  const [currentCampaign, setCurrentCampaign] = useState(campaign);
  const editing = Boolean(currentCampaign?.id);
  const locked = Number(currentCampaign?.successfulRegistrationCount || 0) > 0;
  const [form, setForm] = useState(() => campaignToForm(campaign));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const update = (field, value) => {
    setForm((current) => ({ ...current, [field]: value }));
    setError("");
  };

  async function submit(event) {
    event.preventDefault();
    const validationError = validateCampaignForm(form, { loyaltyEnabled });
    if (validationError) return setError(validationError);
    setSaving(true);
    setError("");
    try {
      const payload = campaignPayload(form, { editing, locked });
      const response = await campaignRequest(currentCampaign.vendorId, editing ? `/${currentCampaign.id}` : "", {
        method: editing ? "PATCH" : "POST",
        body: editing ? { ...payload, configurationVersion: currentCampaign.configurationVersion } : payload,
      });
      onSaved(response.data.campaign);
    } catch (requestError) {
      if (requestError.code === "campaign_version_conflict" && editing) {
        try {
          const refreshed = await campaignRequest(currentCampaign.vendorId, `/${currentCampaign.id}`);
          setCurrentCampaign({ ...refreshed.data.campaign, vendorId: currentCampaign.vendorId });
          setForm(campaignToForm(refreshed.data.campaign));
          setError("This campaign changed in another session. Review the refreshed values before saving again.");
          return;
        } catch {
          setError("The campaign changed and could not be refreshed. Close and try again.");
          return;
        }
      }
      setError(requestError.message || "Unable to save campaign");
    } finally {
      setSaving(false);
    }
  }

  const fieldLocked = locked && editing;
  return (
    <div className="campaign-dialog-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget && !saving) onClose(); }}>
      <form className="campaign-dialog" onSubmit={submit} role="dialog" aria-modal="true" aria-labelledby="campaign-form-title">
        <header><div><span>{editing ? "Campaign settings" : "New customer campaign"}</span><h2 id="campaign-form-title">{editing ? "Edit Campaign" : "Create Campaign"}</h2></div><button type="button" aria-label="Close campaign form" onClick={onClose} disabled={saving}><LuX /></button></header>
        <div className="campaign-dialog-scroll">
          {fieldLocked ? <div className="campaign-lock-note">Reward configuration and its original start date are locked after the first successful registration. Name, description and registration end date remain editable.</div> : null}
          <label><span>Campaign name</span><input maxLength={160} value={form.name} onChange={(event) => update("name", event.target.value)} /></label>
          <label><span>Description <small>Optional</small></span><textarea maxLength={2000} rows={3} value={form.description} onChange={(event) => update("description", event.target.value)} /></label>
          <fieldset disabled={fieldLocked}>
            <legend>Registration dates</legend>
            <div className="campaign-form-grid">
              <label><span>Starts</span><input type="date" value={form.registrationStartDate} onChange={(event) => update("registrationStartDate", event.target.value)} /></label>
              <label className={fieldLocked ? "campaign-field-editable" : ""}><span>Ends</span><input type="date" value={form.registrationEndDate} onChange={(event) => update("registrationEndDate", event.target.value)} disabled={false} /></label>
            </div>
          </fieldset>
          {fieldLocked ? <label><span>Registration end date</span><input type="date" value={form.registrationEndDate} onChange={(event) => update("registrationEndDate", event.target.value)} /></label> : null}
          <fieldset disabled={fieldLocked}>
            <legend>Welcome reward</legend>
            <div className="campaign-reward-choice">
              <label><input type="radio" name="rewardType" value="PERCENTAGE_DISCOUNT" checked={form.rewardType === "PERCENTAGE_DISCOUNT"} onChange={(event) => update("rewardType", event.target.value)} /><span>Percentage Discount<small>Applied manually during billing</small></span></label>
              <label className={!loyaltyEnabled ? "unavailable" : ""}><input type="radio" name="rewardType" value="LOYALTY_REWARD" checked={form.rewardType === "LOYALTY_REWARD"} disabled={!loyaltyEnabled} onChange={(event) => update("rewardType", event.target.value)} /><span>Loyalty Reward<small>{loyaltyEnabled ? "1 point = ₹1" : "Enable Loyalty first"}</small></span></label>
            </div>
            {form.rewardType === "LOYALTY_REWARD" ? (
              <label><span>Loyalty points</span><input type="number" min="1" step="1" value={form.loyaltyPoints} onChange={(event) => update("loyaltyPoints", event.target.value)} /><small className="campaign-field-help">Equivalent value: ₹{Number(form.loyaltyPoints || 0).toLocaleString("en-IN")}</small></label>
            ) : (
              <label><span>Discount percentage</span><input type="number" min="0.01" max="100" step="0.01" value={form.discountPercent} onChange={(event) => update("discountPercent", event.target.value)} /></label>
            )}
            <div className="campaign-form-grid">
              <label><span>Reward valid from</span><input type="date" value={form.rewardValidFromDate} onChange={(event) => update("rewardValidFromDate", event.target.value)} /></label>
              <label><span>Reward valid until</span><input type="date" value={form.rewardValidUntilDate} onChange={(event) => update("rewardValidUntilDate", event.target.value)} /></label>
            </div>
          </fieldset>
          <label className="campaign-disabled-setting"><input type="checkbox" checked={form.whatsappConfirmationEnabled} disabled /><span>WhatsApp confirmation<small>Coming in a future release. No campaign message will be sent.</small></span></label>
          {error ? <p className="campaign-dashboard-error" role="alert">{error}</p> : null}
        </div>
        <footer><button type="button" className="secondary" onClick={onClose} disabled={saving}>Cancel</button><button type="submit" disabled={saving}>{saving ? "Saving…" : editing ? "Save Changes" : "Create Campaign"}</button></footer>
      </form>
    </div>
  );
}

function RegistrationReport({ vendorId, campaign, onBack }) {
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [data, setData] = useState({ registrations: [], metrics: {}, pagination: {} });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [exporting, setExporting] = useState(false);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError("");
    campaignRequest(vendorId, `/${campaign.id}/registrations${campaignQuery({ search, page, limit: 25 })}`, { signal: controller.signal })
      .then((response) => setData(response.data || { registrations: [], metrics: {}, pagination: {} }))
      .catch((requestError) => { if (requestError.name !== "AbortError") setError(requestError.message || "Unable to load registrations"); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [campaign.id, page, retry, search, vendorId]);

  const metrics = data.metrics || {};
  const pagination = data.pagination || {};
  return (
    <section className="campaign-report">
      <header className="campaign-dashboard-heading"><div><button className="campaign-text-action" type="button" onClick={onBack}>← All Campaigns</button><h1>{data.campaign?.name || campaign.name}</h1><p>{campaignRewardLabel(data.campaign || campaign)} · {campaignStatusLabel((data.campaign || campaign).status)}</p></div><button type="button" disabled={exporting} onClick={async () => { setExporting(true); try { await downloadCampaignRegistrations(vendorId, campaign.id, search); } catch (requestError) { setError(requestError.message); } finally { setExporting(false); } }}><LuFileDown /> {exporting ? "Preparing…" : "Export CSV"}</button></header>
      <div className="campaign-metrics-grid">
        <Metric label="Total registrations" value={metrics.totalSuccessfulRegistrations} />
        <Metric label="New customers" value={metrics.newCustomersAcquired} />
        <Metric label="Existing customers" value={metrics.existingCustomersRegistered} />
        {(data.campaign || campaign).rewardType === "LOYALTY_REWARD" ? <Metric label="Points issued" value={metrics.totalLoyaltyPointsIssued} /> : null}
      </div>
      {metrics.available === false ? <p className="campaign-dashboard-error">Registration metrics are temporarily unavailable while records are reconciled.</p> : null}
      <form className="campaign-toolbar" onSubmit={(event) => { event.preventDefault(); setPage(1); setSearch(query.trim()); }} role="search"><label><span>Search registrations</span><div><LuSearch /><input type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Customer name or mobile" /></div></label><button type="submit">Search</button>{search ? <button type="button" className="secondary" onClick={() => { setQuery(""); setSearch(""); setPage(1); }}>Clear</button> : null}</form>
      {error ? <div className="campaign-empty"><p>{error}</p><button type="button" onClick={() => setRetry((value) => value + 1)}>Retry</button></div> : loading ? <div className="campaign-empty">Loading registrations…</div> : data.registrations?.length ? (
        <div className="campaign-registration-list">{data.registrations.map((registration) => <article key={`${registration.mobile}-${registration.registeredAt}`}><div><strong>{registration.customerName}</strong><span>+{registration.mobile}</span></div><span className={`campaign-customer-type ${registration.customerType === "NEW_BUSINESS_CUSTOMER" ? "new" : "existing"}`}>{registrationCustomerType(registration.customerType)}</span><div><strong>{registration.reward.type === "LOYALTY_REWARD" ? `${registration.reward.loyaltyPoints} points` : `${registration.reward.discountPercent}% discount`}</strong><span>{formatCampaignDate(registration.reward.validFromDate)} – {formatCampaignDate(registration.reward.validUntilDate)}</span></div><time>{formatRegistrationTime(registration.registeredAt)}</time></article>)}</div>
      ) : <div className="campaign-empty">{search ? "No registrations match this search." : "No successful registrations yet."}</div>}
      {!loading && !error && Number(pagination.total || 0) > 0 ? <div className="campaign-pagination"><span>Page {pagination.page} of {pagination.totalPages}</span><div><button type="button" disabled={page <= 1} onClick={() => setPage((value) => value - 1)}>Previous</button><button type="button" disabled={page >= Number(pagination.totalPages || 1)} onClick={() => setPage((value) => value + 1)}>Next</button></div></div> : null}
    </section>
  );
}

export default function CampaignDashboard({ vendorId, loyaltyEnabled }) {
  const [campaigns, setCampaigns] = useState([]);
  const [pagination, setPagination] = useState({ page: 1, totalPages: 0, total: 0 });
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("");
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [feedback, setFeedback] = useState("");
  const [editing, setEditing] = useState(null);
  const [reportCampaign, setReportCampaign] = useState(null);
  const [retry, setRetry] = useState(0);
  const actionRef = useRef(false);

  useEffect(() => {
    if (!vendorId) return undefined;
    const controller = new AbortController();
    setLoading(true);
    setError("");
    campaignRequest(vendorId, campaignQuery({ search, status, page, limit: PAGE_LIMIT }), { signal: controller.signal })
      .then((response) => {
        setCampaigns(response.data?.campaigns || []);
        setPagination(response.data?.pagination || { page: 1, totalPages: 0, total: 0 });
      })
      .catch((requestError) => { if (requestError.name !== "AbortError") setError(requestError.message || "Unable to load campaigns"); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [page, retry, search, status, vendorId]);

  const refresh = () => setRetry((value) => value + 1);
  const runAction = async (action, successMessage) => {
    if (actionRef.current) return;
    actionRef.current = true;
    setError("");
    try { await action(); setFeedback(successMessage); refresh(); } catch (requestError) { setError(requestError.message || "Campaign action failed"); } finally { actionRef.current = false; }
  };
  const managePause = (campaign) => runAction(
    () => campaignRequest(vendorId, `/${campaign.id}/${campaign.isPaused ? "resume" : "pause"}`, { method: "POST", body: { configurationVersion: campaign.configurationVersion } }),
    campaign.isPaused ? "Campaign resumed." : "Campaign paused. Existing rewards remain valid."
  );
  const remove = (campaign) => {
    if (!window.confirm(`Delete ${campaign.name}? This cannot be undone.`)) return;
    runAction(() => campaignRequest(vendorId, `/${campaign.id}`, { method: "DELETE", body: { configurationVersion: campaign.configurationVersion } }), "Campaign deleted.");
  };

  if (reportCampaign) return <RegistrationReport vendorId={vendorId} campaign={reportCampaign} onBack={() => { setReportCampaign(null); refresh(); }} />;
  return (
    <section className="campaign-dashboard">
      <header className="campaign-dashboard-heading"><div><span>Customer acquisition</span><h1>Campaigns</h1><p>Create welcome offers, share QR codes and review verified registrations.</p></div><button type="button" onClick={() => setEditing({ vendorId })}><LuPlus /> Create Campaign</button></header>
      <form className="campaign-toolbar" onSubmit={(event) => { event.preventDefault(); setPage(1); setSearch(query.trim()); }} role="search"><label><span>Search campaigns</span><div><LuSearch /><input type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Campaign name" /></div></label><label><span>Status</span><select value={status} onChange={(event) => { setStatus(event.target.value); setPage(1); }}><option value="">All statuses</option><option value="SCHEDULED">Scheduled</option><option value="ACTIVE">Active</option><option value="PAUSED">Paused</option><option value="EXPIRED">Expired</option></select></label><button type="submit">Search</button>{search ? <button type="button" className="secondary" onClick={() => { setQuery(""); setSearch(""); setPage(1); }}>Clear</button> : null}</form>
      {feedback ? <p className="campaign-dashboard-feedback" role="status">{feedback}</p> : null}
      {error ? <div className="campaign-empty"><p>{error}</p><button type="button" onClick={refresh}>Retry</button></div> : loading ? <div className="campaign-empty">Loading campaigns…</div> : campaigns.length ? (
        <div className="campaign-card-list">{campaigns.map((campaign) => {
          const metrics = campaign.metrics || {};
          const publicUrl = safePublicCampaignUrl(campaign.publicUrl);
          return <article className="campaign-card" key={campaign.id}><header><div><span className={`campaign-status ${String(campaign.status).toLowerCase()}`}>{campaignStatusLabel(campaign.status)}</span><h2>{campaign.name}</h2><p>{campaignRewardLabel(campaign)}</p></div><LuGift /></header><div className="campaign-card-dates"><span>Registration<strong>{formatCampaignDate(campaign.registrationStartDate)} – {formatCampaignDate(campaign.registrationEndDate)}</strong></span><span>Reward validity<strong>{formatCampaignDate(campaign.rewardValidFromDate)} – {formatCampaignDate(campaign.rewardValidUntilDate)}</strong></span></div><div className="campaign-metrics-grid compact"><Metric label="Registrations" value={metrics.totalSuccessfulRegistrations} /><Metric label="New" value={metrics.newCustomersAcquired} /><Metric label="Existing" value={metrics.existingCustomersRegistered} />{campaign.rewardType === "LOYALTY_REWARD" ? <Metric label="Points issued" value={metrics.totalLoyaltyPointsIssued} /> : null}</div><div className="campaign-card-actions"><button type="button" onClick={() => setEditing({ ...campaign, vendorId })}><LuPencil /> Edit</button><button type="button" onClick={() => managePause(campaign)}>{campaign.isPaused ? <LuPlay /> : <LuPause />} {campaign.isPaused ? "Resume" : "Pause"}</button><button type="button" onClick={() => setReportCampaign(campaign)}><LuUsers /> Registrations</button><button type="button" disabled={!publicUrl} onClick={async () => { try { await navigator.clipboard.writeText(publicUrl); setFeedback("Campaign link copied."); } catch { setError("Unable to copy the campaign link."); } }}><LuClipboard /> Copy Link</button><button type="button" disabled={!publicUrl} onClick={() => window.open(publicUrl, "_blank", "noopener,noreferrer")}><LuExternalLink /> Preview</button><button type="button" onClick={() => runAction(() => downloadCampaignQr(vendorId, campaign), "QR code downloaded.")}><LuDownload /> QR</button><button type="button" className="danger" disabled={Number(campaign.successfulRegistrationCount || 0) > 0} title={Number(campaign.successfulRegistrationCount || 0) > 0 ? "Campaigns with registrations cannot be deleted" : "Delete campaign"} onClick={() => remove(campaign)}><LuTrash2 /> Delete</button></div></article>;
        })}</div>
      ) : <div className="campaign-empty">{search || status ? "No campaigns match these filters." : "Create your first customer acquisition campaign."}</div>}
      {!loading && !error && Number(pagination.total || 0) > 0 ? <div className="campaign-pagination"><span>{pagination.total.toLocaleString("en-IN")} campaigns · Page {pagination.page} of {pagination.totalPages}</span><div><button type="button" disabled={page <= 1} onClick={() => setPage((value) => value - 1)}>Previous</button><button type="button" disabled={page >= Number(pagination.totalPages || 1)} onClick={() => setPage((value) => value + 1)}>Next</button></div></div> : null}
      {editing ? <CampaignForm key={`${editing.id || "new"}-${editing.configurationVersion || 0}`} campaign={editing} loyaltyEnabled={loyaltyEnabled} onClose={() => setEditing(null)} onSaved={(saved, options = {}) => { if (options.keepEditing) setEditing({ ...saved, vendorId }); else { setEditing(null); setFeedback(editing.id ? "Campaign updated." : "Campaign created."); } refresh(); }} /> : null}
    </section>
  );
}
