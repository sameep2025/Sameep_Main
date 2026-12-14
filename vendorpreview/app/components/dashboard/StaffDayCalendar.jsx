"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { API_BASE_URL } from "../../../config";
import {
  buildStaffDayColumns,
  formatMinutes,
  isCurrentTimeWithinBounds,
  istDateTimeParts,
  layoutOverlappingAppointments,
  resolveTimelineBounds,
  roundToQuarterHour,
} from "./staffDayCalendarUtils.mjs";
import "./StaffDayCalendar.css";

const PIXELS_PER_MINUTE = 1.8;
const ACTIVE_STATUSES = new Set(["REQUESTED", "CONFIRMED", "COMPLETED", "NO_SHOW", "CANCELLED"]);

function addDays(value, amount) {
  const match = String(value || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return value;
  const shifted = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]) + amount));
  return `${shifted.getUTCFullYear()}-${String(shifted.getUTCMonth() + 1).padStart(2, "0")}-${String(shifted.getUTCDate()).padStart(2, "0")}`;
}

function displayDate(value) {
  return new Intl.DateTimeFormat("en-IN", {
    timeZone: "UTC", weekday: "short", day: "numeric", month: "long", year: "numeric",
  }).format(new Date(`${value}T00:00:00Z`));
}

function appointmentEndLabel(interval) {
  return interval ? `${formatMinutes(interval.startMinutes)}–${formatMinutes(interval.endMinutes)}` : "Time unavailable";
}

export default function StaffDayCalendar({
  vendorId,
  date,
  appointments,
  resources,
  loading,
  error,
  onDateChange,
  onBookSlot,
  onOpenAppointment,
}) {
  const [availabilityState, setAvailabilityState] = useState({ date: "", data: null, error: "" });
  const [staffFilter, setStaffFilter] = useState("all");
  const [showCancelled, setShowCancelled] = useState(false);
  const [now, setNow] = useState(() => new Date());
  const scrollRef = useRef(null);
  const initialScrollDateRef = useRef("");

  useEffect(() => {
    if (!vendorId || !date) return undefined;
    const controller = new AbortController();
    const params = new URLSearchParams({
      vendorId: String(vendorId), date, days: "1", intervalMinutes: "15", durationMinutes: "30",
    });
    fetch(`${API_BASE_URL}/api/enquiries/appointments/availability?${params}`, {
      cache: "no-store", signal: controller.signal,
    })
      .then(async (response) => {
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data?.message || "Business hours could not be loaded.");
        return data;
      })
      .then((data) => setAvailabilityState({
        date,
        data: Array.isArray(data?.availability) ? data.availability[0] || null : null,
        error: "",
      }))
      .catch((requestError) => {
        if (requestError.name !== "AbortError") setAvailabilityState({
          date,
          data: null,
          error: requestError.message || "Business hours could not be loaded.",
        });
      });
    return () => controller.abort();
  }, [date, vendorId]);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 60 * 1000);
    return () => window.clearInterval(timer);
  }, []);

  const allAppointments = useMemo(
    () => (Array.isArray(appointments) ? appointments : []).filter((entry) => ACTIVE_STATUSES.has(String(entry?.appointment?.status || "").toUpperCase())),
    [appointments]
  );
  const columns = useMemo(() => buildStaffDayColumns(resources, allAppointments), [allAppointments, resources]);
  const resolvedStaffFilter = staffFilter === "all" || columns.some((column) => column.id === staffFilter)
    ? staffFilter
    : "all";
  const availability = availabilityState.date === date ? availabilityState.data : null;
  const availabilityError = availabilityState.date === date ? availabilityState.error : "";

  const visibleAppointments = useMemo(() => allAppointments.filter((entry) => {
    const appointment = entry?.appointment || {};
    if (!showCancelled && appointment.status === "CANCELLED") return false;
    if (resolvedStaffFilter === "all") return true;
    return String(appointment.staffResourceId || "") === resolvedStaffFilter;
  }), [allAppointments, showCancelled, resolvedStaffFilter]);
  const visibleColumns = resolvedStaffFilter === "all"
    ? columns
    : columns.filter((column) => column.id === resolvedStaffFilter);
  const nowParts = istDateTimeParts(now);
  const isToday = nowParts?.date === date;
  const baseBounds = useMemo(
    () => resolveTimelineBounds({ availability, entries: visibleAppointments }),
    [availability, visibleAppointments]
  );
  const bounds = baseBounds;
  const timelineHeight = Math.max(60, (bounds.endMinutes - bounds.startMinutes) * PIXELS_PER_MINUTE);
  const currentTimeVisible = isCurrentTimeWithinBounds(date, now, bounds);
  const currentTop = currentTimeVisible ? (nowParts.minutes - bounds.startMinutes) * PIXELS_PER_MINUTE : -1;
  const timeLabels = [];
  for (let minute = bounds.startMinutes; minute <= bounds.endMinutes; minute += 60) timeLabels.push(minute);

  useEffect(() => {
    if (!currentTimeVisible || !scrollRef.current || initialScrollDateRef.current === date) return;
    initialScrollDateRef.current = date;
    const target = Math.max(0, currentTop - 140);
    requestAnimationFrame(() => scrollRef.current?.scrollTo({ top: target, behavior: "auto" }));
  }, [currentTimeVisible, currentTop, date]);

  function openCalendar(event) {
    if (typeof event.currentTarget.showPicker !== "function") return;
    try { event.currentTarget.showPicker(); } catch { /* Native click remains available on Safari. */ }
  }

  function selectEmptySlot(event, staffResourceId, assignable) {
    if (event.target.closest(".staff-day-appointment")) return;
    if (!assignable) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const minute = roundToQuarterHour(bounds.startMinutes + (event.clientY - rect.top) / PIXELS_PER_MINUTE);
    if (isToday && minute <= nowParts.minutes) return;
    if (date < (nowParts?.date || date)) return;
    const outsideHours = bounds.isClosed || minute < bounds.businessStart || minute + 30 > bounds.businessEnd;
    onBookSlot?.({ date, time: `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`, staffResourceId, outsideHours });
  }

  function selectKeyboardSlot(staffResourceId, assignable) {
    if (!assignable) return;
    const earliest = isToday ? roundToQuarterHour(nowParts.minutes + 15) : bounds.startMinutes;
    const minute = Math.max(bounds.startMinutes, earliest);
    if (date < (nowParts?.date || date) || minute >= bounds.endMinutes) return;
    const outsideHours = bounds.isClosed || minute < bounds.businessStart || minute + 30 > bounds.businessEnd;
    onBookSlot?.({ date, time: `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`, staffResourceId, outsideHours });
  }

  return (
    <section className="staff-day-calendar" aria-label="Staff day appointment calendar">
      <div className="staff-day-toolbar">
        <div className="staff-day-date-navigation">
          <button type="button" onClick={() => onDateChange?.(addDays(date, -1))} aria-label="Previous day">‹</button>
          <strong>{displayDate(date)}</strong>
          <button type="button" onClick={() => onDateChange?.(addDays(date, 1))} aria-label="Next day">›</button>
        </div>
        <div className="staff-day-actions">
          <button type="button" onClick={() => onDateChange?.(istDateTimeParts(new Date())?.date)}>Today</button>
          <label className="staff-day-calendar-control">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 3v3M17 3v3M4 9h16M5 5h14a1 1 0 0 1 1 1v14H4V6a1 1 0 0 1 1-1Z" /></svg>
            <span>Full Calendar</span>
            <input type="date" value={date} aria-label="Choose calendar date" onClick={openCalendar} onChange={(event) => onDateChange?.(event.target.value)} />
          </label>
        </div>
        <label className="staff-day-filter">
          <span>Staff:</span>
          <select value={resolvedStaffFilter} onChange={(event) => setStaffFilter(event.target.value)}>
            <option value="all">All Staff</option>
            {columns.map((column) => <option key={column.id || "unassigned"} value={column.id}>{column.name}{column.active ? "" : " (unavailable)"}</option>)}
          </select>
        </label>
        <label className="staff-day-cancelled-toggle">
          <input type="checkbox" checked={showCancelled} onChange={(event) => setShowCancelled(event.target.checked)} />
          <span>Show cancelled</span>
        </label>
      </div>

      <div className="staff-day-meta">
        <p className={`staff-day-business-hours${bounds.isClosed ? " is-closed" : ""}`}>
          <span>Business Hours</span>
          <strong>{bounds.isClosed ? "Closed" : `${formatMinutes(bounds.businessStart)}–${formatMinutes(bounds.businessEnd)}`}</strong>
        </p>
        <div className="staff-day-status-legend" aria-label="Appointment status legend">
          {[
            ["requested", "Requested"], ["confirmed", "Confirmed"], ["completed", "Completed"],
            ["no-show", "No-show"], ["cancelled", "Cancelled"],
          ].map(([status, label]) => <span className={`status-${status}`} key={status}><i />{label}</span>)}
        </div>
      </div>

      {availability?.isClosed && <p className="staff-day-closed">Business is closed on this day. Existing appointments remain visible.</p>}
      {availabilityError && <p className="staff-day-notice">{availabilityError} Showing the standard 9:00 AM–9:00 PM timeline.</p>}
      {error && <p className="appointment-error" role="alert">{error}</p>}
      {loading ? <p className="staff-day-loading">Loading appointments...</p> : (
        <div className="staff-day-scroll" ref={scrollRef}>
          <div className="staff-day-grid" style={{
            "--staff-columns": visibleColumns.length,
            "--quarter-hour-height": `${15 * PIXELS_PER_MINUTE}px`,
            "--hour-height": `${60 * PIXELS_PER_MINUTE}px`,
          }}>
            <div className="staff-day-corner">IST</div>
            {visibleColumns.map((column) => (
              <div className="staff-day-column-header" key={`header-${column.id || "unassigned"}`}>
                <strong>{column.name}</strong>{!column.active && <small>Unavailable</small>}
              </div>
            ))}
            <div className="staff-day-time-axis" style={{ height: `${timelineHeight}px` }}>
              {timeLabels.map((minute) => (
                <span
                  className={`${minute === bounds.startMinutes ? "is-first" : ""}${minute === bounds.endMinutes ? " is-last" : ""}`.trim()}
                  key={minute}
                  style={{ top: `${(minute - bounds.startMinutes) * PIXELS_PER_MINUTE}px` }}
                >
                  {formatMinutes(minute)}
                </span>
              ))}
              {currentTop >= 0 && currentTop <= timelineHeight && <i className="staff-day-current-time" style={{ top: `${currentTop}px` }} />}
            </div>
            {visibleColumns.map((column) => {
              const columnAppointments = visibleAppointments.filter((entry) => String(entry?.appointment?.staffResourceId || "") === column.id);
              const positioned = layoutOverlappingAppointments(columnAppointments);
              return (
                <div
                  className="staff-day-column"
                  key={column.id || "unassigned"}
                  style={{ height: `${timelineHeight}px` }}
                  onClick={(event) => selectEmptySlot(event, column.id, column.active)}
                >
                  {column.active && (
                    <button
                      type="button"
                      className="staff-day-keyboard-slot"
                      onClick={(event) => { event.stopPropagation(); selectKeyboardSlot(column.id, column.active); }}
                    >
                      Book next available time for {column.name}
                    </button>
                  )}
                  {bounds.isClosed ? <div className="staff-day-closed-shade" /> : (
                    <>
                      {bounds.businessStart > bounds.startMinutes && <div className="staff-day-off-hours" style={{ top: 0, height: `${(bounds.businessStart - bounds.startMinutes) * PIXELS_PER_MINUTE}px` }} />}
                      {bounds.businessEnd < bounds.endMinutes && <div className="staff-day-off-hours" style={{ top: `${(bounds.businessEnd - bounds.startMinutes) * PIXELS_PER_MINUTE}px`, bottom: 0 }} />}
                    </>
                  )}
                  {positioned.map(({ entry, interval, lane, laneCount, overlaps }) => {
                    const appointment = entry.appointment || {};
                    const status = String(appointment.status || "requested").toLowerCase().replace("_", "-");
                    const services = Array.isArray(appointment.services) ? appointment.services : [];
                    const customerName = appointment.customerName || "Customer";
                    const serviceNames = services.map((service) => service.name || "Service").join(", ") || "Service not specified";
                    const isCompact = interval.durationMinutes < 30;
                    return (
                      <button
                        type="button"
                        className={`staff-day-appointment status-${status}${isCompact ? " is-compact" : ""}${overlaps ? " has-overlap" : ""}`}
                        key={entry._id}
                        style={{
                          top: `${(interval.startMinutes - bounds.startMinutes) * PIXELS_PER_MINUTE}px`,
                          height: `${Math.max(28, interval.durationMinutes * PIXELS_PER_MINUTE)}px`,
                          left: `calc(${lane * (100 / laneCount)}% + 2px)`,
                          width: `calc(${100 / laneCount}% - 4px)`,
                        }}
                        onClick={(event) => { event.stopPropagation(); onOpenAppointment?.(entry); }}
                        aria-label={`${customerName}, ${appointmentEndLabel(interval)}, ${serviceNames}${overlaps ? ", overlaps another appointment" : ""}`}
                      >
                        {isCompact ? (
                          <span className="staff-day-appointment-line">{formatMinutes(interval.startMinutes)} · {customerName}</span>
                        ) : (
                          <>
                            <strong>{customerName}</strong>
                            <span>{appointmentEndLabel(interval)}</span>
                            <small>{serviceNames}</small>
                            {interval.durationMinutes >= 60 && <em>{interval.durationMinutes} min · {String(appointment.status || "Requested").replace("_", " ")}</em>}
                          </>
                        )}
                        {overlaps && <b title="Overlapping appointment" aria-label="Overlapping appointment">!</b>}
                      </button>
                    );
                  })}
                  {currentTop >= 0 && currentTop <= timelineHeight && <i className="staff-day-current-time" style={{ top: `${currentTop}px` }} />}
                </div>
              );
            })}
          </div>
        </div>
      )}
      {!loading && visibleAppointments.length === 0 && <p className="staff-day-empty">No appointments match this day and staff filter. Select an empty slot to book.</p>}
    </section>
  );
}
