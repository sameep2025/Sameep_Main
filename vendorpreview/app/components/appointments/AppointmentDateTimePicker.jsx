"use client";

import { useEffect, useMemo, useState } from "react";
import { API_BASE_URL } from "../../../config";
import { fetchAppointmentAvailability } from "./appointmentAvailabilityClient.mjs";
import "./AppointmentDateTimePicker.css";

const GROUPS = [
  { key: "morning", label: "Morning" },
  { key: "afternoon", label: "Afternoon" },
  { key: "evening", label: "Evening" },
];

function istParts(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return {
    date: `${values.year}-${values.month}-${values.day}`,
    minutes: Number(values.hour) * 60 + Number(values.minute),
  };
}

function addDays(value, amount) {
  const match = String(value || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return "";
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]) + amount));
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}-${String(date.getUTCDate()).padStart(2, "0")}`;
}

function displayDate(value, options) {
  if (!value) return "";
  return new Intl.DateTimeFormat("en-IN", { timeZone: "UTC", ...options })
    .format(new Date(`${value}T00:00:00Z`));
}

function slotFromMinutes(totalMinutes) {
  const hour = Math.floor(totalMinutes / 60);
  const minute = totalMinutes % 60;
  const hour12 = hour % 12 || 12;
  return {
    value: `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`,
    label: `${hour12}:${String(minute).padStart(2, "0")} ${hour >= 12 ? "PM" : "AM"}`,
    group: hour < 12 ? "morning" : hour < 17 ? "afternoon" : "evening",
  };
}

function outsideHoursSlots(date, intervalMinutes) {
  const current = istParts();
  if (!date || date < current.date) return [];
  const slots = [];
  for (let minute = 0; minute < 24 * 60; minute += intervalMinutes) {
    if (date === current.date && minute <= current.minutes) continue;
    slots.push(slotFromMinutes(minute));
  }
  return slots;
}

function selectedSummary(date, time) {
  if (!date || !time) return "";
  const [hour, minute] = time.split(":").map(Number);
  return `${displayDate(date, { weekday: "long", day: "numeric", month: "long", year: "numeric" })}, ${slotFromMinutes(hour * 60 + minute).label}`;
}

export default function AppointmentDateTimePicker({
  vendorId,
  value,
  onChange,
  intervalMinutes = 30,
  durationMinutes = 30,
  outsideHours = false,
  idPrefix = "appointment",
}) {
  const today = istParts().date;
  const selectedDate = String(value?.date || "");
  const selectedTime = String(value?.time || "");
  const [windowStart, setWindowStart] = useState(() => selectedDate || today);
  const [availability, setAvailability] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [retryAfter, setRetryAfter] = useState(0);
  const [refreshVersion, setRefreshVersion] = useState(0);
  const [activeGroup, setActiveGroup] = useState("morning");

  useEffect(() => {
    if (!vendorId || !windowStart) return undefined;
    let active = true;
    queueMicrotask(() => {
      if (active) {
        setLoading(true);
        setError("");
      }
    });
    fetchAppointmentAvailability({
      apiBaseUrl: API_BASE_URL,
      vendorId,
      date: windowStart,
      days: "7",
      intervalMinutes,
      durationMinutes,
    })
      .then((nextAvailability) => {
        if (!active) return;
        setAvailability(nextAvailability);
        setRetryAfter(0);
      })
      .catch((requestError) => {
        if (!active) return;
        setAvailability([]);
        setRetryAfter(Number(requestError?.retryAfterSeconds) || 0);
        setError(requestError.message || "Appointment availability could not be loaded.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => { active = false; };
  }, [durationMinutes, intervalMinutes, refreshVersion, vendorId, windowStart]);

  useEffect(() => {
    if (retryAfter <= 0) return undefined;
    const timer = window.setTimeout(() => setRetryAfter((current) => Math.max(0, current - 1)), 1000);
    return () => window.clearTimeout(timer);
  }, [retryAfter]);

  const availabilityByDate = useMemo(
    () => new Map(availability.map((day) => [day?.date, day])),
    [availability]
  );
  const dateCards = useMemo(
    () => Array.from({ length: 7 }, (_, index) => {
      const date = addDays(windowStart, index);
      return availabilityByDate.get(date) || { date, unavailable: true };
    }),
    [availabilityByDate, windowStart]
  );
  const selectedDay = availabilityByDate.get(selectedDate);
  const slots = useMemo(() => {
    if (outsideHours) return outsideHoursSlots(selectedDate, intervalMinutes);
    return Array.isArray(selectedDay?.slots) ? selectedDay.slots : [];
  }, [intervalMinutes, outsideHours, selectedDate, selectedDay]);
  const availableGroups = GROUPS.filter((group) => slots.some((slot) => slot.group === group.key));
  const resolvedActiveGroup = availableGroups.some((group) => group.key === activeGroup)
    ? activeGroup
    : availableGroups[0]?.key || "morning";
  const visibleSlots = slots.filter((slot) => slot.group === resolvedActiveGroup);

  useEffect(() => {
    if (!selectedTime) return;
    if (!outsideHours && !selectedDay) return;
    if (!slots.some((slot) => slot.value === selectedTime)) {
      onChange?.({ date: selectedDate, time: "" });
    }
  }, [onChange, outsideHours, selectedDate, selectedDay, selectedTime, slots]);

  useEffect(() => {
    if (!error || !selectedTime) return;
    onChange?.({ date: selectedDate, time: "" });
  }, [error, onChange, selectedDate, selectedTime]);

  function selectDate(date) {
    if (!date || date < today) return;
    onChange?.({ date, time: "" });
  }

  function selectCalendarDate(date) {
    if (!date) return;
    setWindowStart(date);
    selectDate(date);
  }

  function openNativeDatePicker(event) {
    if (typeof event.currentTarget.showPicker !== "function") return;
    try {
      event.currentTarget.showPicker();
    } catch {
      // Safari still opens the native picker from the input's normal click.
    }
  }

  const canMoveBack = windowStart > today;

  return (
    <div className="appointment-date-time-picker">
      <div className="appointment-date-toolbar">
        <strong>Choose a date</strong>
        <label className="appointment-full-calendar" htmlFor={`${idPrefix}-full-date`}>
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M7 2v3M17 2v3M3.5 9h17M5.5 4h13a2 2 0 0 1 2 2v13a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Z" />
          </svg>
          <span>Full calendar</span>
          <input
            id={`${idPrefix}-full-date`}
            type="date"
            aria-label="Open full calendar"
            min={today}
            value={selectedDate}
            onClick={openNativeDatePicker}
            onChange={(event) => selectCalendarDate(event.target.value)}
          />
        </label>
      </div>

      <div className="appointment-date-window">
        <button
          type="button"
          className="appointment-date-nav"
          aria-label="Show previous dates"
          disabled={!canMoveBack}
          onClick={() => setWindowStart(addDays(windowStart, -7) < today ? today : addDays(windowStart, -7))}
        >
          ‹
        </button>
        <div className="appointment-date-cards" aria-label="Appointment dates">
          {dateCards.map((day) => {
            const disabled = day?.isPast || (!outsideHours && day?.isClosed);
            return (
              <button
                type="button"
                key={day.date}
                className={day.date === selectedDate ? "selected" : ""}
                disabled={disabled}
                aria-pressed={day.date === selectedDate}
                onClick={() => selectDate(day.date)}
              >
                <span>{displayDate(day.date, { weekday: "short" })}</span>
                <strong>{displayDate(day.date, { day: "numeric" })}</strong>
                <small>{day.isClosed ? "Closed" : day.unavailable && loading ? "Loading" : day.unavailable && error ? "Unavailable" : displayDate(day.date, { month: "short" })}</small>
              </button>
            );
          })}
        </div>
        <button
          type="button"
          className="appointment-date-nav"
          aria-label="Show next dates"
          onClick={() => setWindowStart(addDays(windowStart, 7))}
        >
          ›
        </button>
      </div>

      {loading && <p className="appointment-picker-message" role="status">Loading available times...</p>}
      {error && (
        <div className="appointment-picker-error" role="alert">
          <p className="appointment-picker-message error">{error}</p>
          <button
            type="button"
            disabled={retryAfter > 0}
            onClick={() => setRefreshVersion((current) => current + 1)}
          >
            {retryAfter > 0 ? `Retry in ${retryAfter}s` : "Retry availability"}
          </button>
        </div>
      )}

      {!loading && !error && selectedDate ? (
        <div className="appointment-time-picker">
          <strong>Choose a time</strong>
          {availableGroups.length > 0 ? (
            <>
              <div className="appointment-time-groups" role="tablist" aria-label="Time of day">
                {availableGroups.map((group) => (
                  <button
                    type="button"
                    role="tab"
                    aria-selected={resolvedActiveGroup === group.key}
                    className={resolvedActiveGroup === group.key ? "selected" : ""}
                    key={group.key}
                    onClick={() => setActiveGroup(group.key)}
                  >
                    {group.label}
                  </button>
                ))}
              </div>
              <div className="appointment-time-slots" role="listbox" aria-label="Available appointment times">
                {visibleSlots.map((slot) => (
                  <button
                    type="button"
                    role="option"
                    aria-selected={selectedTime === slot.value}
                    className={selectedTime === slot.value ? "selected" : ""}
                    key={slot.value}
                    onClick={() => onChange?.({ date: selectedDate, time: slot.value })}
                  >
                    {slot.label}
                  </button>
                ))}
              </div>
            </>
          ) : (
            <p className="appointment-picker-message">
              {selectedDay?.isClosed && !outsideHours
                ? "The business is closed on this date."
                : "No valid appointment times remain for this date."}
            </p>
          )}
        </div>
      ) : !loading && !error ? (
        <p className="appointment-picker-message">Select a date to view available times.</p>
      ) : null}

      {selectedSummary(selectedDate, selectedTime) && (
        <div className="appointment-selected-date-time" aria-live="polite">
          <span>Selected appointment</span>
          <strong>{selectedSummary(selectedDate, selectedTime)}</strong>
        </div>
      )}
    </div>
  );
}
