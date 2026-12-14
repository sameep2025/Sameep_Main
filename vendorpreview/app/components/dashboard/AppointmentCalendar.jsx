"use client";

import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { API_BASE_URL } from "../../../config";
import { getVendorAuthHeaders } from "../../utils/vendorAuth";
import AppointmentDateTimePicker from "../appointments/AppointmentDateTimePicker";
import StaffDayCalendar from "./StaffDayCalendar";
import {
  appointmentInterval,
  clockToMinutes,
  findStaffOverlaps,
  formatMinutes,
  isAppointmentStaffSelectable,
} from "./staffDayCalendarUtils.mjs";
import {
  addDistinctServiceId,
  buildAppointmentServiceIndex,
  buildCalendarMonth,
  filterAppointmentServices,
  formatAppointmentServiceLabel,
  getNextCategoryChoices,
  monthFromDate,
  normalizeAppointmentPhone,
  removeServiceId,
  serializeAppointmentLocalDateTime,
  shiftCalendarMonth,
  summarizeAppointmentServices,
} from "./appointmentCalendarUtils.mjs";
import "./AppointmentCalendar.css";

function istDateValue(date = new Date()) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit",
  }).format(date);
}

function submissionKey() {
  if (typeof crypto !== "undefined" && crypto.randomUUID) return crypto.randomUUID();
  return `appointment-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function emptyForm(date) {
  return {
    customerName: "",
    phone: "",
    bookingDate: date,
    bookingTime: "",
    durationChoice: "30",
    customDuration: "",
    outsideHours: false,
    selectedServiceIds: [],
    staffResourceId: "",
    notes: "",
  };
}

const DURATION_OPTIONS = [15, 30, 45, 60, 90, 120];

function durationFromForm(form) {
  const value = form?.durationChoice === "custom" ? Number(form?.customDuration) : Number(form?.durationChoice);
  return Number.isInteger(value) && value > 0 && value <= 1440 ? value : null;
}

function istLocalParts(value) {
  const date = value ? new Date(value) : null;
  if (!date || Number.isNaN(date.getTime())) return { date: "", time: "" };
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
  return { date: `${values.year}-${values.month}-${values.day}`, time: `${values.hour}:${values.minute}` };
}

function appointmentEndLabel(dateValue, timeValue, durationMinutes) {
  if (!dateValue || !timeValue || !durationMinutes) return "Choose a start time and duration";
  const [year, month, day] = dateValue.split("-").map(Number);
  const [hour, minute] = timeValue.split(":").map(Number);
  const end = new Date(Date.UTC(year, month - 1, day, hour, minute + durationMinutes));
  return new Intl.DateTimeFormat("en-IN", {
    timeZone: "UTC",
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  }).format(end);
}

function ScheduleFields({ vendorId, form, setForm, idPrefix }) {
  const durationMinutes = durationFromForm(form);
  return (
    <fieldset className="appointment-date-time">
      <legend>Date, time and duration</legend>
      <AppointmentDateTimePicker
        vendorId={vendorId}
        value={{ date: form.bookingDate, time: form.bookingTime }}
        intervalMinutes={15}
        durationMinutes={durationMinutes || 30}
        outsideHours={form.outsideHours}
        idPrefix={idPrefix}
        onChange={({ date, time }) => setForm((current) => ({
          ...current,
          bookingDate: date,
          bookingTime: time,
        }))}
      />
      <div className={`appointment-duration-row${form.durationChoice === "custom" ? " has-custom-duration" : ""}`}>
        <label>
          <span>Duration</span>
          <select
            value={form.durationChoice}
            onChange={(event) => setForm((current) => ({
              ...current,
              durationChoice: event.target.value,
              customDuration: event.target.value === "custom" ? current.customDuration : "",
              bookingTime: "",
            }))}
          >
            {DURATION_OPTIONS.map((minutes) => <option key={minutes} value={String(minutes)}>{minutes} minutes</option>)}
            <option value="custom">Custom duration</option>
          </select>
        </label>
        {form.durationChoice === "custom" && (
          <label>
            <span>Custom minutes</span>
            <input
              type="number"
              min="1"
              max="1440"
              inputMode="numeric"
              value={form.customDuration}
              onChange={(event) => setForm((current) => ({
                ...current,
                customDuration: event.target.value,
                bookingTime: "",
              }))}
            />
          </label>
        )}
        <div className="appointment-end-preview">
          <span>Calculated end time</span>
          <strong>{appointmentEndLabel(form.bookingDate, form.bookingTime, durationMinutes)}</strong>
        </div>
      </div>
      <label className="appointment-outside-hours-toggle">
        <input
          type="checkbox"
          checked={form.outsideHours}
          onChange={(event) => setForm((current) => ({
            ...current,
            outsideHours: event.target.checked,
            bookingTime: "",
          }))}
        />
        <span><strong>Book outside Business Hours</strong><small>This requires confirmation before saving.</small></span>
      </label>
      {form.outsideHours && (
        <p className="appointment-inline-warning">Outside-hours appointments are recorded as an authorized scheduling override.</p>
      )}
      <small className="appointment-timezone-note">All times in IST.</small>
    </fieldset>
  );
}

function formatAppointmentTime(value) {
  const appointmentDate = value ? new Date(value) : null;
  if (!appointmentDate || Number.isNaN(appointmentDate.getTime())) return "Time unavailable";
  return appointmentDate.toLocaleTimeString("en-IN", {
    timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit",
  });
}

async function readJson(response) {
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data?.message || "Appointment request failed");
  return data;
}

function ServicePicker({ services, selectedIds, onAdd, onRemove }) {
  const [query, setQuery] = useState("");
  const [categoryPath, setCategoryPath] = useState([]);
  const deferredQuery = useDeferredValue(query);
  const matchingServices = useMemo(
    () => filterAppointmentServices(services, deferredQuery, categoryPath),
    [services, deferredQuery, categoryPath]
  );
  const categoryChoices = useMemo(
    () => getNextCategoryChoices(services, categoryPath),
    [services, categoryPath]
  );
  const selectedIdSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const selectedServices = selectedIds
    .map((itemId) => services.find((service) => service.itemId === itemId))
    .filter(Boolean);
  const visibleServices = matchingServices.slice(0, 60);

  return (
    <fieldset className="appointment-picker">
      <legend>Services</legend>
      {selectedServices.length > 0 && (
        <div className="appointment-selected-services" aria-label="Selected services">
          {selectedServices.map((service) => (
            <div className="appointment-selected-service" key={service.itemId}>
              <span><strong>{service.name}</strong><small>{service.categoryPath || "Service"}</small></span>
              <button type="button" onClick={() => onRemove(service.itemId)} aria-label={`Remove ${service.name}`}>Remove</button>
            </div>
          ))}
        </div>
      )}
      <label className="appointment-search-field">
        <span>{selectedServices.length ? "Add another service" : "Find a service"}</span>
        <input type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search service or category path" autoComplete="off" />
      </label>
      {!query.trim() && (
        <div className="appointment-category-browser">
          {categoryPath.length > 0 && (
            <div className="appointment-category-path" aria-label="Selected service category">
              <button type="button" onClick={() => setCategoryPath([])}>All services</button>
              {categoryPath.map((segment, index) => (
                <button type="button" key={`${segment}-${index}`} onClick={() => setCategoryPath(categoryPath.slice(0, index + 1))}>{segment}</button>
              ))}
            </div>
          )}
          {categoryChoices.length > 0 && (
            <div className="appointment-category-chips" aria-label="Service categories">
              {categoryChoices.map((category) => (
                <button type="button" key={category} onClick={() => setCategoryPath([...categoryPath, category])}>{category}</button>
              ))}
            </div>
          )}
        </div>
      )}
      <div className="appointment-service-results" role="listbox" aria-label="Available services">
        {visibleServices.map((service) => {
          const selected = selectedIdSet.has(service.itemId);
          return (
            <button type="button" role="option" aria-selected={selected} disabled={selected} key={service.itemId} onClick={() => onAdd(service.itemId)}>
              <span><strong>{service.name}</strong><small>{service.categoryPath || "Service"}</small></span>
              <b>{selected ? "Added" : "Add"}</b>
            </button>
          );
        })}
        {visibleServices.length === 0 && <p>No matching services found.</p>}
        {matchingServices.length > visibleServices.length && <p>Refine your search to see more results.</p>}
      </div>
    </fieldset>
  );
}

function CustomerLookup({ vendorId, form, setForm }) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState([]);
  const [lookupError, setLookupError] = useState("");
  const deferredQuery = useDeferredValue(query.trim());

  useEffect(() => {
    if (!vendorId || deferredQuery.length < 2) return undefined;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      const params = new URLSearchParams({ vendorId, search: deferredQuery, limit: "10" });
      fetch(`${API_BASE_URL}/api/vendor/dashboard/customer?${params}`, {
        cache: "no-store", headers: getVendorAuthHeaders(vendorId), signal: controller.signal,
      })
        .then(readJson)
        .then((data) => {
          setResults(Array.isArray(data?.data?.matches) ? data.data.matches : []);
          setLookupError("");
        })
        .catch((requestError) => {
          if (requestError.name !== "AbortError") {
            setResults([]);
            setLookupError("Customer search is temporarily unavailable. You can still enter details manually.");
          }
        });
    }, 250);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [deferredQuery, vendorId]);

  function updateQuery(value) {
    setQuery(value); setResults([]); setLookupError("");
  }

  function selectCustomer(customer) {
    setForm((current) => ({
      ...current,
      customerName: String(customer?.name || ""),
      phone: normalizeAppointmentPhone(customer?.phone || customer?.fullNumber),
    }));
    setQuery(""); setResults([]);
  }

  return (
    <fieldset className="appointment-customer-lookup">
      <legend>Customer</legend>
      <label>
        <span>Find an existing customer <small>(optional)</small></span>
        <input type="search" value={query} onChange={(event) => updateQuery(event.target.value)} placeholder="Search by name or mobile number" autoComplete="off" />
      </label>
      {results.length > 0 && (
        <div className="appointment-customer-results" role="listbox" aria-label="Customer matches">
          {results.map((customer) => (
            <button type="button" role="option" aria-selected="false" key={customer.customerId} onClick={() => selectCustomer(customer)}>
              <strong>{customer.name || "Customer"}</strong><small>{customer.phone || customer.fullNumber || "Mobile unavailable"}</small>
            </button>
          ))}
        </div>
      )}
      {lookupError && <p className="appointment-inline-warning">{lookupError}</p>}
      <div className="appointment-form-grid">
        <label><span>Customer name</span><input required value={form.customerName} onChange={(event) => setForm((current) => ({ ...current, customerName: event.target.value }))} /></label>
        <label>
          <span>Mobile number</span>
          <input required inputMode="numeric" autoComplete="tel" pattern="[0-9]{10}" value={form.phone} onChange={(event) => setForm((current) => ({ ...current, phone: normalizeAppointmentPhone(event.target.value) }))} placeholder="10-digit mobile number" />
        </label>
      </div>
    </fieldset>
  );
}

function staffId(resource) {
  return String(resource?._id || resource?.id || "");
}

function StaffIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm-7 8c.7-3.4 3.1-5 7-5s6.3 1.6 7 5" />
    </svg>
  );
}

function StaffSelector({ resources, value, onChange, historicalName = "" }) {
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState("");
  const allResources = Array.isArray(resources) ? resources : [];
  const activeStaff = allResources.filter(isAppointmentStaffSelectable);
  const activeIds = new Set(activeStaff.map(staffId));
  const selectedResource = allResources.find((resource) => staffId(resource) === String(value || ""));
  const historicalStaff = value && !activeIds.has(String(value))
    ? {
        _id: String(value),
        name: selectedResource?.name || historicalName || "Previously assigned staff",
        selectionUnavailable: true,
      }
    : null;
  const availableStaff = historicalStaff ? [...activeStaff, historicalStaff] : activeStaff;
  const selectedName = value
    ? availableStaff.find((resource) => staffId(resource) === String(value))?.name || historicalName || "Previously assigned staff"
    : "Unassigned";
  const normalizedQuery = query.trim().toLocaleLowerCase();
  const filteredStaff = availableStaff.filter((resource) =>
    String(resource?.name || "").toLocaleLowerCase().includes(normalizedQuery)
  );

  function selectStaff(nextValue) {
    setQuery("");
    setSearchOpen(false);
    if (String(nextValue || "") === String(value || "")) return;
    onChange?.(nextValue);
  }

  if (activeStaff.length > 8) {
    const showUnassigned = !normalizedQuery || "unassigned".includes(normalizedQuery);
    return (
      <div className="appointment-staff-selector appointment-staff-selector-search">
        <span className="appointment-staff-label">Staff member <small>(optional)</small></span>
        <button
          type="button"
          className="appointment-staff-search-trigger"
          aria-expanded={searchOpen}
          onClick={() => setSearchOpen((current) => !current)}
        >
          <StaffIcon />
          <span>{selectedName}</span>
          <b aria-hidden="true">⌄</b>
        </button>
        {searchOpen && (
          <div className="appointment-staff-search-menu">
            <input
              type="search"
              autoFocus
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search staff"
              aria-label="Search staff members"
            />
            <div role="listbox" aria-label="Staff members">
              {showUnassigned && (
                <button type="button" role="option" aria-selected={!value} onClick={() => selectStaff("")}>
                  <StaffIcon /><span>Unassigned</span>
                </button>
              )}
              {filteredStaff.map((resource) => (
                <button
                  type="button"
                  role="option"
                  aria-selected={staffId(resource) === String(value || "")}
                  key={staffId(resource)}
                  onClick={() => selectStaff(staffId(resource))}
                >
                  <StaffIcon />
                  <span>{resource.name}{resource.selectionUnavailable ? " (unavailable)" : ""}</span>
                </button>
              ))}
              {!showUnassigned && filteredStaff.length === 0 && <p>No staff found.</p>}
            </div>
          </div>
        )}
      </div>
    );
  }

  return (
    <fieldset className="appointment-staff-selector">
      <legend>Staff member <small>(optional)</small></legend>
      <div className="appointment-staff-cards" role="radiogroup" aria-label="Assign a staff member">
        <button type="button" role="radio" aria-checked={!value} className={!value ? "selected" : ""} onClick={() => selectStaff("")}>
          <StaffIcon /><span>Unassigned</span>
        </button>
        {availableStaff.map((resource) => {
          const id = staffId(resource);
          const selected = id === String(value || "");
          return (
            <button type="button" role="radio" aria-checked={selected} className={selected ? "selected" : ""} key={id} onClick={() => selectStaff(id)}>
              <StaffIcon /><span>{resource.name}{resource.selectionUnavailable ? " (unavailable)" : ""}</span>
            </button>
          );
        })}
      </div>
    </fieldset>
  );
}

export function TodayAppointmentsWidget({ vendorId, onOpen }) {
  const [appointments, setAppointments] = useState([]);
  useEffect(() => {
    if (!vendorId) return undefined;
    let cancelled = false;
    fetch(`${API_BASE_URL}/api/enquiries/appointments/today?vendorId=${encodeURIComponent(vendorId)}`, {
      cache: "no-store", headers: getVendorAuthHeaders(vendorId),
    }).then(readJson).then((data) => {
      if (!cancelled) setAppointments(Array.isArray(data?.appointments) ? data.appointments : []);
    }).catch(() => { if (!cancelled) setAppointments([]); });
    return () => { cancelled = true; };
  }, [vendorId]);
  return (
    <button type="button" className="today-appointments-widget" onClick={() => onOpen?.(istDateValue())}>
      <span><strong>Today&apos;s Appointments</strong></span>
      <span className="today-appointments-count">{appointments.length}</span>
    </button>
  );
}

export default function AppointmentCalendar({ vendorId, menuTree, resources }) {
  const [calendarView, setCalendarView] = useState("staff-day");
  const [date, setDate] = useState(() => istDateValue());
  const [visibleMonth, setVisibleMonth] = useState(() => monthFromDate(istDateValue()));
  const [monthSummary, setMonthSummary] = useState([]);
  const [monthLoading, setMonthLoading] = useState(false);
  const [appointments, setAppointments] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [formError, setFormError] = useState("");
  const [formOpen, setFormOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [scheduleEditor, setScheduleEditor] = useState(null);
  const [detailEntry, setDetailEntry] = useState(null);
  const manualSubmissionKeyRef = useRef(submissionKey());
  const [form, setForm] = useState(() => emptyForm(istDateValue()));
  const services = useMemo(() => buildAppointmentServiceIndex(menuTree), [menuTree]);
  const calendarDays = useMemo(() => buildCalendarMonth(visibleMonth), [visibleMonth]);
  const monthCounts = useMemo(() => new Map(monthSummary.map((day) => [day._id, day])), [monthSummary]);
  const monthHeading = useMemo(() => {
    const [year, month] = visibleMonth.split("-").map(Number);
    return new Intl.DateTimeFormat("en-IN", { month: "long", year: "numeric", timeZone: "UTC" })
      .format(new Date(Date.UTC(year, month - 1, 1)));
  }, [visibleMonth]);
  const selectedDayCounts = useMemo(() => {
    const active = appointments.filter((entry) => entry?.appointment?.status !== "CANCELLED");
    return {
      total: active.length,
      requested: active.filter((entry) => entry?.appointment?.status === "REQUESTED").length,
      confirmed: active.filter((entry) => entry?.appointment?.status === "CONFIRMED").length,
    };
  }, [appointments]);

  async function fetchAppointmentsForDate(selectedDate) {
    const data = await readJson(await fetch(`${API_BASE_URL}/api/enquiries/appointments?vendorId=${encodeURIComponent(vendorId)}&date=${encodeURIComponent(selectedDate)}`, {
      cache: "no-store", headers: getVendorAuthHeaders(vendorId),
    }));
    return Array.isArray(data?.appointments) ? data.appointments : [];
  }

  async function loadAppointments(selectedDate = date) {
    if (!vendorId) return [];
    setLoading(true); setError("");
    try {
      const nextAppointments = await fetchAppointmentsForDate(selectedDate);
      setAppointments(nextAppointments);
      return nextAppointments;
    } catch (requestError) {
      setError(requestError.message); setAppointments([]);
      return [];
    } finally { setLoading(false); }
  }

  async function loadMonthSummary(selectedMonth = visibleMonth) {
    if (!vendorId || !selectedMonth) return;
    setMonthLoading(true);
    try {
      const data = await readJson(await fetch(
        `${API_BASE_URL}/api/enquiries/appointments/month-summary?vendorId=${encodeURIComponent(vendorId)}&month=${encodeURIComponent(selectedMonth)}`,
        { cache: "no-store", headers: getVendorAuthHeaders(vendorId) }
      ));
      setMonthSummary(Array.isArray(data?.days) ? data.days : []);
    } catch (requestError) {
      setMonthSummary([]);
      setError(requestError.message);
    } finally {
      setMonthLoading(false);
    }
  }

  useEffect(() => { loadAppointments(); }, [date, vendorId]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { loadMonthSummary(); }, [visibleMonth, vendorId]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!formOpen) return undefined;
    const closeOnEscape = (event) => { if (event.key === "Escape" && !saving) setFormOpen(false); };
    document.addEventListener("keydown", closeOnEscape);
    return () => document.removeEventListener("keydown", closeOnEscape);
  }, [formOpen, saving]);

  function openBookingForm({ bookingDate = date, bookingTime = "", staffResourceId = "", outsideHours = false } = {}) {
    setForm((current) => ({
      ...current,
      bookingDate,
      bookingTime,
      staffResourceId,
      durationChoice: "30",
      customDuration: "",
      outsideHours,
    }));
    setFormError(""); setFormOpen(true);
  }
  function closeBookingForm() { if (!saving) setFormOpen(false); }

  async function confirmStaffOverlap({ bookingDate, bookingTime, durationMinutes, staffResourceId, excludeId = "" }, setMessage = setError) {
    if (!staffResourceId) return true;
    const startMinutes = clockToMinutes(bookingTime);
    if (startMinutes === null) return true;
    try {
      const latest = await fetchAppointmentsForDate(bookingDate);
      const overlaps = findStaffOverlaps(latest, {
        date: bookingDate,
        startMinutes,
        endMinutes: startMinutes + durationMinutes,
        staffResourceId,
      }, { excludeId });
      if (!overlaps.length) return true;
      return window.confirm(`This staff member already has ${overlaps.length} overlapping appointment${overlaps.length === 1 ? "" : "s"}. Continue anyway?`);
    } catch (requestError) {
      setMessage(requestError.message || "Current appointments could not be checked for overlaps.");
      return false;
    }
  }

  async function createManual(event) {
    event.preventDefault(); setFormError("");
    let startAt;
    let durationMinutes;
    try {
      startAt = serializeAppointmentLocalDateTime(form.bookingDate, form.bookingTime);
      durationMinutes = durationFromForm(form);
      if (!durationMinutes) throw new Error("Enter a valid appointment duration between 1 and 1440 minutes.");
      if (!form.selectedServiceIds.length) throw new Error("Choose at least one service for this appointment.");
      if (!/^\d{10}$/.test(form.phone)) throw new Error("Enter a valid 10-digit mobile number.");
    } catch (validationError) { setFormError(validationError.message); return; }
    if (form.outsideHours && !window.confirm("This appointment is outside Business Hours. Save it anyway?")) return;
    if (!await confirmStaffOverlap({
      bookingDate: form.bookingDate,
      bookingTime: form.bookingTime,
      durationMinutes,
      staffResourceId: form.staffResourceId,
    }, setFormError)) return;

    setSaving(true); setError("");
    try {
      await readJson(await fetch(`${API_BASE_URL}/api/enquiries/appointments/manual`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...getVendorAuthHeaders(vendorId) },
        body: JSON.stringify({
          vendorId, submissionKey: manualSubmissionKeyRef.current,
          customerName: form.customerName, phone: form.phone, startAt,
          durationMinutes,
          allowOutsideBusinessHours: form.outsideHours,
          outsideBusinessHoursReason: form.outsideHours ? "Confirmed in Dashboard V2" : "",
          staffResourceId: form.staffResourceId || null, notes: form.notes,
          services: form.selectedServiceIds.map((itemId) => ({ itemId, quantity: 1 })),
        }),
      }));
      const bookedDate = form.bookingDate;
      const bookedMonth = monthFromDate(bookedDate);
      manualSubmissionKeyRef.current = submissionKey();
      setDate(bookedDate);
      setVisibleMonth(bookedMonth);
      setForm(emptyForm(bookedDate)); setFormOpen(false);
      await Promise.all([loadAppointments(bookedDate), loadMonthSummary(bookedMonth)]);
    } catch (requestError) { setFormError(requestError.message); }
    finally { setSaving(false); }
  }

  async function patchAppointment(id, suffix, body) {
    setError("");
    try {
      await readJson(await fetch(`${API_BASE_URL}/api/enquiries/appointments/${encodeURIComponent(id)}/${suffix}`, {
        method: "PATCH", headers: { "Content-Type": "application/json", ...getVendorAuthHeaders(vendorId) }, body: JSON.stringify(body),
      }));
      await Promise.all([loadAppointments(), loadMonthSummary()]);
      return true;
    } catch (requestError) { setError(requestError.message); return false; }
  }

  function changeStatus(entry, status) {
    const reason = status === "CANCELLED" ? window.prompt("Cancellation reason") : "";
    if (status === "CANCELLED" && !String(reason || "").trim()) return;
    return patchAppointment(entry._id, "status", { status, reason, version: entry.appointment.version });
  }
  function reschedule(entry) {
    const local = istLocalParts(entry?.appointment?.startAt);
    const duration = Number(entry?.appointment?.durationMinutes) || 30;
    const quickDuration = DURATION_OPTIONS.includes(duration) ? String(duration) : "custom";
    setScheduleEditor({
      entry,
      bookingDate: local.date,
      bookingTime: local.time,
      durationChoice: quickDuration,
      customDuration: quickDuration === "custom" ? String(duration) : "",
      outsideHours: false,
    });
  }

  async function saveReschedule(event) {
    event.preventDefault();
    if (!scheduleEditor?.entry) return;
    let startAt;
    const durationMinutes = durationFromForm(scheduleEditor);
    try {
      startAt = serializeAppointmentLocalDateTime(scheduleEditor.bookingDate, scheduleEditor.bookingTime);
      if (!durationMinutes) throw new Error("Enter a valid appointment duration between 1 and 1440 minutes.");
    } catch (validationError) {
      setError(validationError.message);
      return;
    }
    if (scheduleEditor.outsideHours && !window.confirm("This appointment is outside Business Hours. Save it anyway?")) return;
    if (!await confirmStaffOverlap({
      bookingDate: scheduleEditor.bookingDate,
      bookingTime: scheduleEditor.bookingTime,
      durationMinutes,
      staffResourceId: scheduleEditor.entry?.appointment?.staffResourceId || "",
      excludeId: scheduleEditor.entry?._id || "",
    })) return;
    const saved = await patchAppointment(scheduleEditor.entry._id, "reschedule", {
      startAt,
      durationMinutes,
      allowOutsideBusinessHours: scheduleEditor.outsideHours,
      outsideBusinessHoursReason: scheduleEditor.outsideHours ? "Confirmed while rescheduling in Dashboard V2" : "",
      version: scheduleEditor.entry.appointment.version,
    });
    if (saved) setScheduleEditor(null);
  }

  async function reassignAppointment(entry, staffResourceId) {
    const interval = appointmentInterval(entry);
    if (!interval) return;
    const allowed = await confirmStaffOverlap({
      bookingDate: interval.date,
      bookingTime: `${String(Math.floor(interval.startMinutes / 60)).padStart(2, "0")}:${String(interval.startMinutes % 60).padStart(2, "0")}`,
      durationMinutes: interval.durationMinutes,
      staffResourceId,
      excludeId: entry._id,
    });
    if (!allowed) return;
    const saved = await patchAppointment(entry._id, "staff", {
      staffResourceId: staffResourceId || null,
      version: entry.appointment.version,
    });
    if (saved) setDetailEntry(null);
  }

  function selectCalendarDate(nextDate) {
    setDate(nextDate);
    const nextMonth = monthFromDate(nextDate);
    if (nextMonth && nextMonth !== visibleMonth) setVisibleMonth(nextMonth);
  }

  function moveMonth(offset) {
    const nextMonth = shiftCalendarMonth(visibleMonth, offset);
    if (!nextMonth) return;
    setVisibleMonth(nextMonth);
    setDate(`${nextMonth}-01`);
  }

  function selectToday() {
    const today = istDateValue();
    setVisibleMonth(monthFromDate(today));
    setDate(today);
  }

  return (
    <section className="appointment-calendar">
      <div className="appointment-day-summary appointment-prominent-summary" aria-label="Selected date appointment summary">
        <span className="summary-total"><b>{selectedDayCounts.total}</b><small>Total Appointments</small></span>
        <span className="summary-requested"><b>{selectedDayCounts.requested}</b><small>Requested</small></span>
        <span className="summary-confirmed"><b>{selectedDayCounts.confirmed}</b><small>Confirmed</small></span>
      </div>
      <div className="appointment-view-header">
        <div className="appointment-view-switcher" role="group" aria-label="Calendar view">
          <button type="button" className={calendarView === "staff-day" ? "selected" : ""} aria-pressed={calendarView === "staff-day"} onClick={() => setCalendarView("staff-day")}>Staff Day View</button>
          <button type="button" className={calendarView === "month" ? "selected" : ""} aria-pressed={calendarView === "month"} onClick={() => setCalendarView("month")}>Month View</button>
        </div>
        <button type="button" onClick={() => openBookingForm()}>Book Appointment</button>
      </div>
      {calendarView === "month" && <div className="appointment-month-card">
        <div className="appointment-month-header">
          <div className="appointment-month-title">
            <p>Appointment Calendar</p>
            <div className="appointment-month-navigation">
              <button type="button" className="appointment-month-arrow" onClick={() => moveMonth(-1)} aria-label="Previous month">‹</button>
              <h2 aria-live="polite">{monthHeading}</h2>
              <button type="button" className="appointment-month-arrow" onClick={() => moveMonth(1)} aria-label="Next month">›</button>
            </div>
          </div>
          <div className="appointment-month-actions">
            <button type="button" className="appointment-secondary-button" onClick={selectToday}>Today</button>
            <button type="button" onClick={() => setCalendarView("staff-day")}>Staff Day View</button>
          </div>
        </div>
        <div className="appointment-weekdays" aria-hidden="true">
          {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((weekday) => <span key={weekday}>{weekday}</span>)}
        </div>
        <div className="appointment-month-grid" aria-label={monthHeading}>
          {calendarDays.map((calendarDay) => {
            const counts = monthCounts.get(calendarDay.date);
            const isSelected = calendarDay.date === date;
            const isToday = calendarDay.date === istDateValue();
            return (
              <button
                type="button"
                key={calendarDay.date}
                className={`${calendarDay.inMonth ? '' : 'outside-month'}${isSelected ? ' selected' : ''}${isToday ? ' today' : ''}`}
                aria-label={`${calendarDay.date}${counts?.total ? `, ${counts.total} appointments` : ', no appointments'}`}
                aria-pressed={isSelected}
                onClick={() => selectCalendarDate(calendarDay.date)}
              >
                <span>{calendarDay.day}</span>
                {counts?.total > 0 && <b>{counts.total}</b>}
              </button>
            );
          })}
        </div>
        {monthLoading && <p className="appointment-month-loading">Updating appointment counts...</p>}
      </div>}
      {calendarView === "month" && error && <p className="appointment-error" role="alert">{error}</p>}
      {calendarView === "month" && <div className="appointment-day-heading">
        <div><p>Selected date</p><h3>{new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${date}T00:00:00Z`))}</h3></div>
      </div>}
      {calendarView === "staff-day" ? (
        <StaffDayCalendar
          vendorId={vendorId}
          date={date}
          appointments={appointments}
          resources={resources}
          loading={loading}
          error={error}
          onDateChange={selectCalendarDate}
          onBookSlot={({ date: bookingDate, time: bookingTime, staffResourceId, outsideHours }) => openBookingForm({ bookingDate, bookingTime, staffResourceId, outsideHours })}
          onOpenAppointment={setDetailEntry}
        />
      ) : loading ? <p>Loading appointments...</p> : appointments.length === 0 ? <p className="appointment-empty">No appointments for this date.</p> : (
        <div className="appointment-list">
          {appointments.map((entry) => {
            const appointment = entry.appointment || {};
            const terminal = ["CANCELLED", "COMPLETED", "NO_SHOW"].includes(appointment.status);
            const services = Array.isArray(appointment.services) ? appointment.services : [];
            return (
              <details className="appointment-card" key={entry._id}>
                <summary>
                  <span className="appointment-summary-heading">
                    <strong>{formatAppointmentTime(appointment.startAt)} · {appointment.customerName || "Customer"}</strong>
                    <span className={`appointment-status status-${String(appointment.status || "").toLowerCase()}`}>{appointment.status}</span>
                  </span>
                  <span className="appointment-summary-service">{summarizeAppointmentServices(services)}</span>
                  <span className="appointment-summary-duration">{Number(appointment.durationMinutes) || 30} minutes</span>
                  <span className="appointment-summary-staff">{appointment.staffNameSnapshot ? `Staff: ${appointment.staffNameSnapshot}` : "Staff not assigned"}</span>
                </summary>
                <div className="appointment-card-details">
                  <p><strong>Phone</strong><span>{entry.phone || "No phone"}</span></p>
                  <div className="appointment-service-details">
                    <strong>Services</strong>
                    <ul>{services.length > 0 ? services.map((service, index) => (
                      <li key={`${service.itemId || service.name || "service"}-${index}`}>
                        <span>{formatAppointmentServiceLabel(service)}</span>
                        {Array.isArray(service.categoryPath) && service.categoryPath.length > 0 && <small>{service.categoryPath.join(" / ")}</small>}
                      </li>
                    )) : <li>Service not specified</li>}</ul>
                  </div>
                  {!terminal && <StaffSelector
                    resources={resources}
                    value={appointment.staffResourceId || ""}
                    historicalName={appointment.staffNameSnapshot || ""}
                    onChange={(staffResourceId) => reassignAppointment(entry, staffResourceId)}
                  />}
                  {!terminal && <div className="appointment-actions">
                    {appointment.status === "REQUESTED" && <button type="button" onClick={() => changeStatus(entry, "CONFIRMED")}>Confirm</button>}
                    <button type="button" onClick={() => reschedule(entry)}>Reschedule</button>
                    <button type="button" onClick={() => changeStatus(entry, "COMPLETED")}>Complete</button>
                    <button type="button" onClick={() => changeStatus(entry, "NO_SHOW")}>No-show</button>
                    <button type="button" className="danger" onClick={() => changeStatus(entry, "CANCELLED")}>Cancel</button>
                  </div>}
                </div>
              </details>
            );
          })}
        </div>
      )}
      {detailEntry && (() => {
        const appointment = detailEntry.appointment || {};
        const interval = appointmentInterval(detailEntry);
        const services = Array.isArray(appointment.services) ? appointment.services : [];
        const terminal = ["CANCELLED", "COMPLETED", "NO_SHOW"].includes(appointment.status);
        return (
          <div className="appointment-booking-overlay" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setDetailEntry(null); }}>
            <section className="appointment-booking-dialog appointment-detail-dialog" role="dialog" aria-modal="true" aria-labelledby="appointment-detail-title">
              <header>
                <div><p>{appointment.status || "Appointment"}</p><h2 id="appointment-detail-title">{appointment.customerName || "Customer"}</h2></div>
                <button type="button" className="appointment-close-button" onClick={() => setDetailEntry(null)} aria-label="Close appointment details">×</button>
              </header>
              <div className="appointment-detail-content">
                <div className="appointment-detail-facts">
                  <p><span>Mobile</span><strong>{detailEntry.phone || "Not provided"}</strong></p>
                  <p><span>Time</span><strong>{interval ? `${formatMinutes(interval.startMinutes)}–${formatMinutes(interval.endMinutes)}` : "Unavailable"}</strong></p>
                  <p><span>Duration</span><strong>{interval?.durationMinutes || 30} minutes</strong></p>
                  <p><span>Status</span><strong>{appointment.status || "REQUESTED"}</strong></p>
                </div>
                <div className="appointment-service-details">
                  <strong>Services</strong>
                  <ul>{services.length ? services.map((service, index) => <li key={`${service.itemId || service.name || "service"}-${index}`}>{formatAppointmentServiceLabel(service)}</li>) : <li>Service not specified</li>}</ul>
                </div>
                {appointment.notes && <p className="appointment-detail-notes"><span>Notes</span><strong>{appointment.notes}</strong></p>}
                {!terminal && <StaffSelector
                  resources={resources}
                  value={appointment.staffResourceId || ""}
                  historicalName={appointment.staffNameSnapshot || ""}
                  onChange={(staffResourceId) => reassignAppointment(detailEntry, staffResourceId)}
                />}
                {!terminal && <div className="appointment-actions">
                  {appointment.status === "REQUESTED" && <button type="button" onClick={async () => { if (await changeStatus(detailEntry, "CONFIRMED")) setDetailEntry(null); }}>Confirm</button>}
                  <button type="button" onClick={() => { setDetailEntry(null); reschedule(detailEntry); }}>Reschedule</button>
                  <button type="button" onClick={async () => { if (await changeStatus(detailEntry, "COMPLETED")) setDetailEntry(null); }}>Complete</button>
                  <button type="button" onClick={async () => { if (await changeStatus(detailEntry, "NO_SHOW")) setDetailEntry(null); }}>No-show</button>
                  <button type="button" className="danger" onClick={async () => { if (await changeStatus(detailEntry, "CANCELLED")) setDetailEntry(null); }}>Cancel</button>
                </div>}
              </div>
            </section>
          </div>
        );
      })()}
      {formOpen && (
        <div className="appointment-booking-overlay" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) closeBookingForm(); }}>
          <section className="appointment-booking-dialog" role="dialog" aria-modal="true" aria-labelledby="appointment-booking-title">
            <header><div><p>Calendar</p><h2 id="appointment-booking-title">Book Appointment</h2></div><button type="button" className="appointment-close-button" onClick={closeBookingForm} aria-label="Close booking form">×</button></header>
            <form className="appointment-form" onSubmit={createManual}>
              <CustomerLookup vendorId={vendorId} form={form} setForm={setForm} />
              <ServicePicker
                services={services}
                selectedIds={form.selectedServiceIds}
                onAdd={(itemId) => setForm((current) => ({
                  ...current,
                  selectedServiceIds: addDistinctServiceId(current.selectedServiceIds, itemId),
                }))}
                onRemove={(itemId) => setForm((current) => ({
                  ...current,
                  selectedServiceIds: removeServiceId(current.selectedServiceIds, itemId),
                }))}
              />
              <StaffSelector
                resources={resources}
                value={form.staffResourceId}
                onChange={(staffResourceId) => setForm((current) => ({ ...current, staffResourceId }))}
              />
              <ScheduleFields vendorId={vendorId} form={form} setForm={setForm} idPrefix="dashboard-add" />
              <label><span>Notes <small>(optional)</small></span><input value={form.notes} onChange={(event) => setForm((current) => ({ ...current, notes: event.target.value }))} /></label>
              {formError && <p className="appointment-error" role="alert">{formError}</p>}
              <footer><button type="button" className="appointment-secondary-button" onClick={closeBookingForm}>Cancel</button><button type="submit" disabled={saving}>{saving ? "Saving..." : "Save Appointment"}</button></footer>
            </form>
          </section>
        </div>
      )}
      {scheduleEditor && (
        <div className="appointment-booking-overlay" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setScheduleEditor(null); }}>
          <section className="appointment-booking-dialog appointment-reschedule-dialog" role="dialog" aria-modal="true" aria-labelledby="appointment-reschedule-title">
            <header>
              <div><p>Appointment</p><h2 id="appointment-reschedule-title">Reschedule appointment</h2></div>
              <button type="button" className="appointment-close-button" onClick={() => setScheduleEditor(null)} aria-label="Close reschedule form">×</button>
            </header>
            <form className="appointment-form" onSubmit={saveReschedule}>
              <p className="appointment-reschedule-customer"><strong>{scheduleEditor.entry?.appointment?.customerName || "Customer"}</strong></p>
              <ScheduleFields vendorId={vendorId} form={scheduleEditor} setForm={setScheduleEditor} idPrefix="dashboard-reschedule" />
              <footer>
                <button type="button" className="appointment-secondary-button" onClick={() => setScheduleEditor(null)}>Cancel</button>
                <button type="submit">Save schedule</button>
              </footer>
            </form>
          </section>
        </div>
      )}
    </section>
  );
}
