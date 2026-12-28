"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  FiAlertTriangle,
  FiCheck,
  FiChevronLeft,
  FiChevronRight,
  FiClock,
  FiEdit3,
  FiRefreshCw,
  FiRotateCcw,
  FiUsers,
  FiX,
} from "react-icons/fi";
import { staffAttendanceRequest } from "./staffAttendanceApi";
import {
  ATTENDANCE_STATUS_OPTIONS,
  ATTENDANCE_SUMMARY_STATUSES,
  attendanceFormFromRow,
  formatAttendanceDate,
  formatAttendanceTime,
  formatWorkingDuration,
  getIstDateKey,
  getIstTimeInput,
  isFutureDate,
  shiftDateKey,
  statusLabel,
  timeInputToMinutes,
  validateAttendanceForm,
} from "./staffAttendanceUi.mjs";
import "./StaffAttendanceDaily.css";

export function AttendanceDialog({ row, dateKey, onClose, onSaved, onConflict }) {
  const [form, setForm] = useState(() => attendanceFormFromRow(row));
  const [saving, setSaving] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [error, setError] = useState("");
  const future = isFutureDate(dateKey);
  const timedStatus = ["PRESENT", "HALF_DAY"].includes(form.status);
  const inMinutes = timeInputToMinutes(form.timeIn);
  const outMinutes = timeInputToMinutes(form.timeOut);
  const duration = inMinutes !== null && outMinutes !== null && outMinutes >= inMinutes
    ? outMinutes - inMinutes
    : null;

  function update(field, value) {
    setForm((current) => {
      const next = { ...current, [field]: value };
      if (field === "status" && !["PRESENT", "HALF_DAY"].includes(value)) {
        next.timeIn = "";
        next.timeOut = "";
        next.currentTimeField = "";
      }
      if (["timeIn", "timeOut"].includes(field)) next.currentTimeField = "";
      return next;
    });
  }

  function applyCurrentTime(field) {
    setForm((current) => ({
      ...current,
      [field === "timeInMinutes" ? "timeIn" : "timeOut"]: getIstTimeInput(),
      currentTimeField: field,
    }));
  }

  async function save(event) {
    event.preventDefault();
    const validation = validateAttendanceForm(form, { future });
    if (validation) return setError(validation);
    setSaving(true);
    setError("");
    try {
      await onSaved({
        status: form.status,
        timeInMinutes: timedStatus ? timeInputToMinutes(form.timeIn) : null,
        timeOutMinutes: timedStatus ? timeInputToMinutes(form.timeOut) : null,
        remarks: form.remarks.trim(),
        ...(form.currentTimeField ? { currentTimeField: form.currentTimeField } : {}),
        ...(row.attendance ? { expectedVersion: row.attendance.version } : {}),
      });
    } catch (requestError) {
      if (requestError.code === "attendance_version_conflict") return onConflict(requestError);
      setError(requestError.message || "Unable to save attendance.");
    } finally {
      setSaving(false);
    }
  }

  async function reset() {
    if (!row.attendance || row.attendance.isReset) return;
    if (!window.confirm(`Reset ${row.name}'s attendance to Not Marked?`)) return;
    setResetting(true);
    setError("");
    try {
      await onSaved(
        { expectedVersion: row.attendance.version },
        { reset: true }
      );
    } catch (requestError) {
      if (requestError.code === "attendance_version_conflict") return onConflict(requestError);
      setError(requestError.message || "Unable to reset attendance.");
    } finally {
      setResetting(false);
    }
  }

  return (
    <div className="attendance-dialog-backdrop" role="presentation" onMouseDown={onClose}>
      <section
        className="attendance-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="attendance-dialog-title"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header>
          <div>
            <span>DAILY ATTENDANCE</span>
            <h3 id="attendance-dialog-title">{row.name}</h3>
            <p>{formatAttendanceDate(dateKey, { short: true })}</p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close attendance form"><FiX /></button>
        </header>
        <form onSubmit={save}>
          {error ? <div className="attendance-message error" role="alert">{error}</div> : null}
          <fieldset className="attendance-status-options">
            <legend>Attendance status</legend>
            {ATTENDANCE_STATUS_OPTIONS.map((option) => {
              const disabled = future && !["LEAVE", "PAID_HOLIDAY"].includes(option.value);
              return (
                <label key={option.value} className={form.status === option.value ? "selected" : ""}>
                  <input
                    type="radio"
                    name="attendance-status"
                    value={option.value}
                    checked={form.status === option.value}
                    disabled={disabled}
                    onChange={() => update("status", option.value)}
                  />
                  <span>{option.label}</span>
                </label>
              );
            })}
          </fieldset>

          {timedStatus ? (
            <div className="attendance-time-grid">
              <label>
                <span>Time In <small>Optional</small></span>
                <div><input type="time" value={form.timeIn} onChange={(event) => update("timeIn", event.target.value)} />
                  {!future && dateKey === getIstDateKey() ? <button type="button" onClick={() => applyCurrentTime("timeInMinutes")}>Now</button> : null}
                </div>
              </label>
              <label>
                <span>Time Out <small>Optional</small></span>
                <div><input type="time" value={form.timeOut} onChange={(event) => update("timeOut", event.target.value)} />
                  {!future && dateKey === getIstDateKey() ? <button type="button" onClick={() => applyCurrentTime("timeOutMinutes")}>Now</button> : null}
                </div>
              </label>
              <div className="attendance-duration-preview">
                <FiClock aria-hidden="true" />
                <span>Working duration</span>
                <strong>{formatWorkingDuration(duration)}</strong>
              </div>
            </div>
          ) : null}

          <label className="attendance-remarks">
            <span>Remarks <small>Optional</small></span>
            <textarea
              rows={3}
              maxLength={500}
              value={form.remarks}
              onChange={(event) => update("remarks", event.target.value)}
              placeholder="Add a short note"
            />
          </label>

          <footer>
            {row.attendance && !row.attendance.isReset ? (
              <button type="button" className="danger" onClick={reset} disabled={saving || resetting}>
                <FiRotateCcw /> {resetting ? "Resetting..." : "Reset to Not Marked"}
              </button>
            ) : <span />}
            <div>
              <button type="button" className="secondary" onClick={onClose} disabled={saving || resetting}>Cancel</button>
              <button type="submit" className="primary" disabled={saving || resetting}>
                {saving ? "Saving..." : "Save Attendance"}
              </button>
            </div>
          </footer>
        </form>
      </section>
    </div>
  );
}

function BulkConflictDialog({ conflict, selectedRows, submitting, onCancel, onConfirm }) {
  const conflicts = conflict?.details?.conflicts || [];
  const reviewedVersions = conflict?.details?.reviewedVersions || conflicts.map((record) => ({
    staffResourceId: record.staffResourceId,
    version: record.version,
  }));
  return (
    <div className="attendance-dialog-backdrop" role="presentation" onMouseDown={onCancel}>
      <section className="attendance-dialog compact" role="dialog" aria-modal="true" aria-labelledby="bulk-conflict-title" onMouseDown={(event) => event.stopPropagation()}>
        <header>
          <div><span>CONFIRM REPLACEMENT</span><h3 id="bulk-conflict-title">Existing attendance found</h3></div>
          <button type="button" onClick={onCancel} aria-label="Close confirmation"><FiX /></button>
        </header>
        <div className="attendance-conflict-body">
          <p>Review the records that will be replaced. Nothing changes until you confirm.</p>
          <ul>
            {conflicts.map((record) => {
              const row = selectedRows.find((item) => item.staffResourceId === record.staffResourceId);
              return <li key={record.staffResourceId}><strong>{row?.name || record.staffSnapshot?.name}</strong><span>{statusLabel(record.status)}</span></li>;
            })}
          </ul>
        </div>
        <footer className="attendance-conflict-actions">
          <button type="button" className="secondary" onClick={onCancel} disabled={submitting}>Cancel</button>
          <button type="button" className="primary" onClick={() => onConfirm(reviewedVersions)} disabled={submitting}>
            {submitting ? "Replacing..." : "Confirm & Replace"}
          </button>
        </footer>
      </section>
    </div>
  );
}

export default function StaffAttendanceDaily({ vendorId }) {
  const [dateKey, setDateKey] = useState(() => getIstDateKey());
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [selectedIds, setSelectedIds] = useState([]);
  const [editingRow, setEditingRow] = useState(null);
  const [bulkStatus, setBulkStatus] = useState("");
  const [bulkConflict, setBulkConflict] = useState(null);
  const [bulkSubmitting, setBulkSubmitting] = useState(false);
  const requestSequence = useRef(0);
  const future = isFutureDate(dateKey);

  const loadDaily = useCallback(async ({ quiet = false } = {}) => {
    if (!vendorId || !dateKey) return;
    const sequence = ++requestSequence.current;
    const controller = new AbortController();
    if (!quiet) setLoading(true);
    setError("");
    try {
      const payload = await staffAttendanceRequest(
        vendorId,
        `/daily?date=${encodeURIComponent(dateKey)}`,
        { signal: controller.signal }
      );
      if (sequence !== requestSequence.current) return;
      setData(payload);
    } catch (requestError) {
      if (requestError.name === "AbortError" || sequence !== requestSequence.current) return;
      setError(requestError.message || "Unable to load attendance.");
    } finally {
      if (sequence === requestSequence.current) setLoading(false);
    }
    return () => controller.abort();
  }, [dateKey, vendorId]);

  useEffect(() => {
    let disposed = false;
    const controller = new AbortController();
    const sequence = ++requestSequence.current;
    setLoading(true);
    setError("");
    setSelectedIds([]);
    setEditingRow(null);
    setBulkConflict(null);
    if (!vendorId) {
      setData(null);
      setLoading(false);
      return () => controller.abort();
    }
    staffAttendanceRequest(vendorId, `/daily?date=${encodeURIComponent(dateKey)}`, { signal: controller.signal })
      .then((payload) => {
        if (!disposed && sequence === requestSequence.current) setData(payload);
      })
      .catch((requestError) => {
        if (!disposed && requestError.name !== "AbortError" && sequence === requestSequence.current) {
          setError(requestError.message || "Unable to load attendance.");
        }
      })
      .finally(() => {
        if (!disposed && sequence === requestSequence.current) setLoading(false);
      });
    return () => {
      disposed = true;
      controller.abort();
    };
  }, [dateKey, vendorId]);

  const rows = data?.staff || [];
  const selectableRows = rows.filter((row) => row.eligibility?.eligible === true);
  const selectedRows = rows.filter((row) => selectedIds.includes(row.staffResourceId));
  const allSelected = selectableRows.length > 0 && selectableRows.every((row) => selectedIds.includes(row.staffResourceId));

  function toggleSelection(staffResourceId) {
    setSelectedIds((current) => current.includes(staffResourceId)
      ? current.filter((id) => id !== staffResourceId)
      : [...current, staffResourceId]);
  }

  async function saveIndividual(body, { reset = false } = {}) {
    const path = `/staff/${encodeURIComponent(editingRow.staffResourceId)}/date/${encodeURIComponent(dateKey)}`;
    await staffAttendanceRequest(vendorId, path, { method: reset ? "DELETE" : "PUT", body });
    setEditingRow(null);
    setMessage(reset ? "Attendance reset to Not Marked." : "Attendance saved.");
    await loadDaily({ quiet: true });
  }

  async function handleConflict() {
    setEditingRow(null);
    setMessage("This attendance was changed by another user. The latest record has been loaded.");
    await loadDaily({ quiet: true });
  }

  async function submitBulk(status, { overwrite = false, reviewedVersions = [] } = {}) {
    if (!selectedIds.length || bulkSubmitting) return;
    setBulkSubmitting(true);
    setError("");
    try {
      await staffAttendanceRequest(vendorId, "/bulk", {
        method: "POST",
        body: {
          attendanceDate: dateKey,
          staffIds: selectedIds,
          status,
          ...(overwrite ? { overwrite: true, reviewedVersions } : {}),
        },
      });
      setBulkConflict(null);
      setSelectedIds([]);
      setMessage(`${statusLabel(status)} marked for ${selectedIds.length} staff member${selectedIds.length === 1 ? "" : "s"}.`);
      await loadDaily({ quiet: true });
    } catch (requestError) {
      if (requestError.code === "attendance_overwrite_confirmation_required") {
        setBulkStatus(status);
        setBulkConflict(requestError);
      } else if (requestError.code === "attendance_overwrite_confirmation_stale" || requestError.code === "attendance_version_conflict") {
        setBulkConflict(null);
        setMessage("Attendance changed after review. The latest records have been loaded; review them again.");
        await loadDaily({ quiet: true });
      } else {
        setError(requestError.message || "Bulk attendance could not be saved.");
      }
    } finally {
      setBulkSubmitting(false);
    }
  }

  return (
    <main className="attendance-dashboard">
      <section className="attendance-hero">
        <div>
          <span>DAILY OPERATIONS</span>
          <h2>Staff Attendance</h2>
          <p>Manage your daily staff attendance.</p>
        </div>
      </section>

      <section className="attendance-summary" aria-label="Attendance summary">
        {ATTENDANCE_SUMMARY_STATUSES.map((status) => (
          <article key={status.value} className={`status-${status.value.toLowerCase().replaceAll("_", "-")}`}>
            <span>{status.label}</span><strong>{data?.summary?.[status.value] ?? 0}</strong>
          </article>
        ))}
      </section>

      <section className="attendance-date-toolbar">
        <button type="button" className="icon" onClick={() => setDateKey((current) => shiftDateKey(current, -1))} aria-label="Previous date"><FiChevronLeft /></button>
        <label><span>Attendance date</span><input type="date" value={dateKey} onChange={(event) => event.target.value && setDateKey(event.target.value)} /></label>
        <button type="button" className="today" onClick={() => setDateKey(getIstDateKey())} disabled={dateKey === getIstDateKey()}>Today</button>
        <button type="button" className="icon" onClick={() => setDateKey((current) => shiftDateKey(current, 1))} aria-label="Next date"><FiChevronRight /></button>
        <button type="button" className="refresh" onClick={() => loadDaily()} disabled={loading}><FiRefreshCw /> Refresh</button>
      </section>

      {message ? <div className="attendance-message success" role="status"><FiCheck />{message}<button type="button" onClick={() => setMessage("")}><FiX /></button></div> : null}
      {error ? <div className="attendance-message error" role="alert"><FiAlertTriangle />{error}<button type="button" onClick={() => loadDaily()}>Retry</button></div> : null}
      {data?.summary?.uncertainNotMarked > 0 ? (
        <div className="attendance-uncertain-note"><FiAlertTriangle /><span><strong>{data.summary.uncertainNotMarked} historically uncertain</strong> Not Marked {data.summary.uncertainNotMarked === 1 ? "entry is" : "entries are"} shown separately because older staff activation history is unavailable.</span></div>
      ) : null}

      <section className="attendance-list-section">
        <header>
          <div><span>STAFF ROSTER</span><h3>Attendance records</h3></div>
          <label className="attendance-select-all">
            <input
              type="checkbox"
              checked={allSelected}
              disabled={!selectableRows.length}
              onChange={() => setSelectedIds(allSelected ? [] : selectableRows.map((row) => row.staffResourceId))}
            />
            <span>Select all eligible</span>
          </label>
        </header>

        {loading ? <div className="attendance-state"><FiRefreshCw className="spin" /> Loading attendance...</div>
          : !rows.length ? <div className="attendance-state"><FiUsers /> No eligible staff found for this date.</div>
            : <div className="attendance-staff-list">
              {rows.map((row) => {
                const attendance = row.attendance;
                const canSelect = row.eligibility?.eligible === true;
                return (
                  <article key={row.staffResourceId} className={`${selectedIds.includes(row.staffResourceId) ? "selected" : ""} ${!row.eligibility?.known ? "uncertain" : ""}`}>
                    <label className="attendance-row-select" aria-label={`Select ${row.name}`}>
                      <input type="checkbox" checked={selectedIds.includes(row.staffResourceId)} disabled={!canSelect} onChange={() => toggleSelection(row.staffResourceId)} />
                    </label>
                    <div className="attendance-staff-identity"><strong>{row.name}</strong><span>{row.designation || "Staff"}{row.currentStatus === "Inactive" ? " · Inactive" : ""}</span>{!row.eligibility?.known ? <small>Historical eligibility uncertain</small> : null}</div>
                    <span className={`attendance-status-badge status-${row.logicalStatus.toLowerCase().replaceAll("_", "-")}`}>{statusLabel(row.logicalStatus)}</span>
                    <dl>
                      <div><dt>Time In</dt><dd>{formatAttendanceTime(attendance?.timeInMinutes)}</dd></div>
                      <div><dt>Time Out</dt><dd>{formatAttendanceTime(attendance?.timeOutMinutes)}</dd></div>
                      <div><dt>Duration</dt><dd>{formatWorkingDuration(attendance?.workingMinutes)}</dd></div>
                    </dl>
                    <button type="button" className="attendance-edit" onClick={() => setEditingRow(row)} aria-label={`Record attendance for ${row.name}`}><FiEdit3 /> {attendance && !attendance.isReset ? "Edit" : "Record"}</button>
                  </article>
                );
              })}
            </div>}
      </section>

      {selectedIds.length ? (
        <aside className="attendance-bulk-bar" aria-label="Bulk attendance actions">
          <div><strong>{selectedIds.length}</strong><span>selected</span><button type="button" onClick={() => setSelectedIds([])}>Clear</button></div>
          <div>
            {["PRESENT", "LEAVE", "PAID_HOLIDAY", "ABSENT"].map((status) => (
              <button
                type="button"
                key={status}
                disabled={bulkSubmitting || (future && !["LEAVE", "PAID_HOLIDAY"].includes(status))}
                onClick={() => submitBulk(status)}
              >{statusLabel(status)}</button>
            ))}
          </div>
        </aside>
      ) : null}

      {editingRow ? (
        <AttendanceDialog
          row={editingRow}
          dateKey={dateKey}
          onClose={() => setEditingRow(null)}
          onSaved={saveIndividual}
          onConflict={handleConflict}
        />
      ) : null}
      {bulkConflict ? (
        <BulkConflictDialog
          conflict={bulkConflict}
          selectedRows={selectedRows}
          submitting={bulkSubmitting}
          onCancel={() => setBulkConflict(null)}
          onConfirm={(reviewedVersions) => submitBulk(bulkStatus, { overwrite: true, reviewedVersions })}
        />
      ) : null}
    </main>
  );
}
