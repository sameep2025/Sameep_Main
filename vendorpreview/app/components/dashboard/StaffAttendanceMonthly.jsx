"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  FiAlertTriangle,
  FiChevronLeft,
  FiChevronRight,
  FiDownload,
  FiEdit3,
  FiRefreshCw,
  FiUsers,
} from "react-icons/fi";
import { AttendanceDialog } from "./StaffAttendanceDaily";
import {
  downloadStaffAttendanceCsv,
  staffAttendanceRequest,
} from "./staffAttendanceApi";
import {
  ATTENDANCE_SUMMARY_STATUSES,
  formatAttendanceMonth,
  formatAttendanceTime,
  formatWorkingDuration,
  getIstMonthKey,
  shiftMonthKey,
  statusLabel,
} from "./staffAttendanceUi.mjs";

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const CALENDAR_LEGEND = [
  ...ATTENDANCE_SUMMARY_STATUSES.map((item) => ({ status: item.value, label: item.label })),
  { status: "FUTURE_UNMARKED", label: "Future" },
  { status: "BEFORE_JOINING", label: "Before joining" },
  { status: "INACTIVE", label: "Inactive" },
  { status: "HISTORICAL_UNCERTAIN", label: "Eligibility uncertain" },
];

function statusClass(status) {
  return `status-${String(status || "not-marked").toLowerCase().replaceAll("_", "-")}`;
}

function StaffSummaryCard({ staff, onSelect }) {
  return (
    <article className="attendance-monthly-staff-card">
      <header>
        <div><strong>{staff.name}</strong><span>{staff.designation || "Staff"} · {staff.currentStatus}</span></div>
        <button type="button" onClick={() => onSelect(staff.staffResourceId)}>View Calendar</button>
      </header>
      <div className="attendance-monthly-counts">
        {ATTENDANCE_SUMMARY_STATUSES.map((item) => (
          <span key={item.value}><small>{item.label}</small><strong>{staff[item.value]}</strong></span>
        ))}
      </div>
      <footer>
        <span><small>Equivalent days</small><strong>{staff.equivalentAttendanceDays}</strong></span>
        <span><small>Recorded hours</small><strong>{formatWorkingDuration(staff.totalWorkingMinutes)}</strong></span>
        <span><small>Complete timings</small><strong>{staff.completeTimingRecordCount}</strong></span>
      </footer>
      {staff.hasHistoricalEligibilityUncertainty ? (
        <p className="attendance-monthly-uncertain"><FiAlertTriangle /> {staff.uncertainNotMarkedCount} unmarked historical {staff.uncertainNotMarkedCount === 1 ? "day has" : "days have"} uncertain eligibility and are not included in Not Marked.</p>
      ) : null}
    </article>
  );
}

export default function StaffAttendanceMonthly({ vendorId }) {
  const [month, setMonth] = useState(() => getIstMonthKey());
  const [report, setReport] = useState(null);
  const [selectedStaffId, setSelectedStaffId] = useState("");
  const [calendarReport, setCalendarReport] = useState(null);
  const [loading, setLoading] = useState(true);
  const [calendarLoading, setCalendarLoading] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState("");
  const [calendarError, setCalendarError] = useState("");
  const [editingDay, setEditingDay] = useState(null);
  const summarySequence = useRef(0);
  const calendarSequence = useRef(0);
  const currentMonth = getIstMonthKey();

  const loadSummary = useCallback(async ({ quiet = false } = {}) => {
    if (!vendorId) return;
    const sequence = ++summarySequence.current;
    if (!quiet) setLoading(true);
    setError("");
    try {
      const payload = await staffAttendanceRequest(vendorId, `/monthly?month=${encodeURIComponent(month)}`);
      if (sequence !== summarySequence.current) return;
      setReport(payload);
      setSelectedStaffId((current) => current && payload.staff.some((staff) => staff.staffResourceId === current) ? current : "");
    } catch (requestError) {
      if (sequence === summarySequence.current) setError(requestError.message || "Unable to load monthly attendance.");
    } finally {
      if (sequence === summarySequence.current) setLoading(false);
    }
  }, [month, vendorId]);

  const loadCalendar = useCallback(async ({ quiet = false } = {}) => {
    if (!vendorId || !selectedStaffId) return;
    const sequence = ++calendarSequence.current;
    if (!quiet) setCalendarLoading(true);
    setCalendarError("");
    try {
      const payload = await staffAttendanceRequest(
        vendorId,
        `/staff/${encodeURIComponent(selectedStaffId)}/monthly?month=${encodeURIComponent(month)}`
      );
      if (sequence === calendarSequence.current) setCalendarReport(payload);
    } catch (requestError) {
      if (sequence === calendarSequence.current) setCalendarError(requestError.message || "Unable to load staff calendar.");
    } finally {
      if (sequence === calendarSequence.current) setCalendarLoading(false);
    }
  }, [month, selectedStaffId, vendorId]);

  useEffect(() => {
    setCalendarReport(null);
    setEditingDay(null);
    loadSummary();
    return () => { summarySequence.current += 1; };
  }, [loadSummary]);

  useEffect(() => {
    setCalendarReport(null);
    setEditingDay(null);
    if (selectedStaffId) loadCalendar();
    return () => { calendarSequence.current += 1; };
  }, [loadCalendar, selectedStaffId]);

  async function exportCsv() {
    if (exporting) return;
    setExporting(true);
    setError("");
    try {
      const { blob, fileName } = await downloadStaffAttendanceCsv(vendorId, month);
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = fileName;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
    } catch (requestError) {
      setError(requestError.message || "Unable to export attendance CSV.");
    } finally {
      setExporting(false);
    }
  }

  async function saveCalendarAttendance(body, { reset = false } = {}) {
    const path = `/staff/${encodeURIComponent(selectedStaffId)}/date/${encodeURIComponent(editingDay.date)}`;
    await staffAttendanceRequest(vendorId, path, { method: reset ? "DELETE" : "PUT", body });
    setEditingDay(null);
    await Promise.all([loadSummary({ quiet: true }), loadCalendar({ quiet: true })]);
  }

  async function handleCalendarConflict() {
    setEditingDay(null);
    setCalendarError("This attendance was changed by another user. The latest monthly data has been loaded.");
    await Promise.all([loadSummary({ quiet: true }), loadCalendar({ quiet: true })]);
  }

  const selectedStaff = calendarReport?.staff;
  const calendar = selectedStaff?.calendar || [];
  return (
    <main className="attendance-monthly-dashboard">
      <section className="attendance-monthly-header">
        <div><span>MONTHLY REPORT</span><h2>{formatAttendanceMonth(month)}</h2><p>Review attendance totals and individual staff calendars.</p></div>
        <button type="button" onClick={exportCsv} disabled={exporting || loading}><FiDownload /> {exporting ? "Exporting..." : "Export CSV"}</button>
      </section>

      <section className="attendance-month-toolbar">
        <button type="button" className="icon" onClick={() => setMonth((current) => shiftMonthKey(current, -1))} aria-label="Previous month"><FiChevronLeft /></button>
        <label><span>Attendance month</span><input type="month" max={currentMonth} value={month} onChange={(event) => event.target.value && event.target.value <= currentMonth && setMonth(event.target.value)} /></label>
        <button type="button" onClick={() => setMonth(currentMonth)} disabled={month === currentMonth}>Current Month</button>
        <button type="button" className="icon" onClick={() => setMonth((current) => shiftMonthKey(current, 1))} disabled={month >= currentMonth} aria-label="Next month"><FiChevronRight /></button>
      </section>

      <aside className="attendance-monthly-explainer">
        Equivalent attendance days = Present + (Half Day × 0.5). Recorded hours include only attendance with both Time In and Time Out.
      </aside>
      {error ? <div className="attendance-message error" role="alert"><FiAlertTriangle />{error}<button type="button" onClick={() => loadSummary()}>Retry</button></div> : null}

      <section className="attendance-monthly-summary">
        <header><div><span>ALL STAFF</span><h3>Monthly summary</h3></div><strong>{report?.staff?.length || 0} staff</strong></header>
        {loading ? <div className="attendance-state"><FiRefreshCw className="spin" /> Loading monthly attendance...</div>
          : !report?.staff?.length ? <div className="attendance-state"><FiUsers /> No reportable staff attendance for this month.</div>
            : <div className="attendance-monthly-staff-list">{report.staff.map((staff) => <StaffSummaryCard key={staff.staffResourceId} staff={staff} onSelect={setSelectedStaffId} />)}</div>}
      </section>

      {selectedStaffId ? (
        <section className="attendance-calendar-section">
          <header>
            <div><span>INDIVIDUAL CALENDAR</span><h3>{selectedStaff?.name || "Staff attendance"}</h3><p>{selectedStaff ? `${selectedStaff.designation || "Staff"} · ${selectedStaff.currentStatus}` : ""}</p></div>
            <button type="button" onClick={() => setSelectedStaffId("")}>Close Calendar</button>
          </header>
          {calendarError ? <div className="attendance-message error" role="alert"><FiAlertTriangle />{calendarError}<button type="button" onClick={() => loadCalendar()}>Retry</button></div> : null}
          {calendarLoading ? <div className="attendance-state"><FiRefreshCw className="spin" /> Loading staff calendar...</div> : selectedStaff ? (
            <>
              <div className="attendance-calendar-summary">
                <span><small>Equivalent days</small><strong>{selectedStaff.equivalentAttendanceDays}</strong></span>
                <span><small>Recorded hours</small><strong>{formatWorkingDuration(selectedStaff.totalWorkingMinutes)}</strong></span>
                <span><small>Complete timings</small><strong>{selectedStaff.completeTimingRecordCount}</strong></span>
              </div>
              <div className="attendance-calendar-weekdays">{WEEKDAYS.map((day) => <span key={day}>{day}</span>)}</div>
              <div className="attendance-calendar-grid">
                {Array.from({ length: calendar[0]?.weekday || 0 }, (_, index) => <span className="blank" key={`blank-${index}`} />)}
                {calendar.map((day) => (
                  <button type="button" key={day.date} className={statusClass(day.status)} disabled={!day.canEdit} onClick={() => day.canEdit && setEditingDay(day)}>
                    <span className="day-number">{day.day}</span>
                    <strong>{statusLabel(day.status) === "Not Marked" && day.status !== "NOT_MARKED" ? CALENDAR_LEGEND.find((item) => item.status === day.status)?.label : statusLabel(day.status)}</strong>
                    {day.attendance && !day.attendance.isReset && ["PRESENT", "HALF_DAY"].includes(day.status) ? (
                      <small>{formatAttendanceTime(day.attendance.timeInMinutes)} · {formatWorkingDuration(day.attendance.workingMinutes)}</small>
                    ) : null}
                    {day.canEdit ? <FiEdit3 aria-hidden="true" /> : null}
                  </button>
                ))}
              </div>
              <div className="attendance-calendar-legend">{CALENDAR_LEGEND.map((item) => <span key={item.status}><i className={statusClass(item.status)} />{item.label}</span>)}</div>
            </>
          ) : null}
        </section>
      ) : null}

      {editingDay && selectedStaff ? (
        <AttendanceDialog
          row={{
            staffResourceId: selectedStaff.staffResourceId,
            name: selectedStaff.name,
            designation: selectedStaff.designation,
            attendance: editingDay.attendance,
          }}
          dateKey={editingDay.date}
          onClose={() => setEditingDay(null)}
          onSaved={saveCalendarAttendance}
          onConflict={handleCalendarConflict}
        />
      ) : null}
    </main>
  );
}
