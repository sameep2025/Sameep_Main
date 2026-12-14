export const DAY_START_MINUTES = 9 * 60;
export const DAY_END_MINUTES = 21 * 60;
export const LEGACY_DURATION_MINUTES = 30;

function resourceId(resource) {
  return String(resource?._id || resource?.id || "");
}

export function isAppointmentStaffSelectable(resource) {
  return resource?.status === "Active"
    && resource?.showInBillingStylistSelection !== false
    && Boolean(resourceId(resource));
}

export function buildStaffDayColumns(resources, appointments) {
  const active = (Array.isArray(resources) ? resources : [])
    .filter(isAppointmentStaffSelectable)
    .map((resource) => ({ id: resourceId(resource), name: resource.name || "Staff member", active: true }));
  const knownIds = new Set(active.map((resource) => resource.id));
  const historical = [];
  (Array.isArray(appointments) ? appointments : []).forEach((entry) => {
    const appointment = entry?.appointment || {};
    const id = String(appointment.staffResourceId || "");
    if (!id || knownIds.has(id)) return;
    knownIds.add(id);
    historical.push({ id, name: appointment.staffNameSnapshot || "Historical staff", active: false });
  });
  return [...active, ...historical, { id: "", name: "Unassigned", active: true, unassigned: true }];
}

export function clockToMinutes(value, fallback = null) {
  const match = String(value || "").match(/^(\d{2}):(\d{2})$/);
  if (!match) return fallback;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59) return fallback;
  return hour * 60 + minute;
}

export function istDateTimeParts(value) {
  const date = value ? new Date(value) : null;
  if (!date || Number.isNaN(date.getTime())) return null;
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

export function appointmentInterval(entry) {
  const appointment = entry?.appointment || entry || {};
  const start = istDateTimeParts(appointment.startAt);
  if (!start) return null;
  const configuredDuration = Number(appointment.durationMinutes);
  const durationMinutes = Number.isFinite(configuredDuration) && configuredDuration > 0
    ? configuredDuration
    : LEGACY_DURATION_MINUTES;
  return {
    date: start.date,
    startMinutes: start.minutes,
    endMinutes: start.minutes + durationMinutes,
    durationMinutes,
  };
}

export function intervalsOverlap(first, second) {
  if (!first || !second) return false;
  return first.startMinutes < second.endMinutes && second.startMinutes < first.endMinutes;
}

export function isOverlapParticipant(entry) {
  const status = String(entry?.appointment?.status || entry?.status || "").toUpperCase();
  return status === "REQUESTED" || status === "CONFIRMED";
}

export function findStaffOverlaps(entries, candidate, { excludeId = "" } = {}) {
  if (!candidate?.staffResourceId) return [];
  return (Array.isArray(entries) ? entries : []).filter((entry) => {
    if (String(entry?._id || "") === String(excludeId || "")) return false;
    if (!isOverlapParticipant(entry)) return false;
    if (String(entry?.appointment?.staffResourceId || "") !== String(candidate.staffResourceId)) return false;
    const interval = appointmentInterval(entry);
    return interval?.date === candidate.date && intervalsOverlap(interval, candidate);
  });
}

export function layoutOverlappingAppointments(entries) {
  const sorted = (Array.isArray(entries) ? entries : [])
    .map((entry) => ({ entry, interval: appointmentInterval(entry) }))
    .filter((item) => item.interval)
    .sort((first, second) => first.interval.startMinutes - second.interval.startMinutes
      || first.interval.endMinutes - second.interval.endMinutes);
  const result = [];
  let cluster = [];
  let clusterEnd = -1;

  function flushCluster() {
    if (!cluster.length) return;
    const laneEnds = [];
    const positioned = cluster.map((item) => {
      let lane = laneEnds.findIndex((end) => end <= item.interval.startMinutes);
      if (lane === -1) lane = laneEnds.length;
      laneEnds[lane] = item.interval.endMinutes;
      return { ...item, lane };
    });
    const laneCount = Math.max(1, laneEnds.length);
    positioned.forEach((item) => result.push({ ...item, laneCount, overlaps: laneCount > 1 }));
    cluster = [];
    clusterEnd = -1;
  }

  sorted.forEach((item) => {
    if (cluster.length && item.interval.startMinutes >= clusterEnd) flushCluster();
    cluster.push(item);
    clusterEnd = Math.max(clusterEnd, item.interval.endMinutes);
  });
  flushCluster();
  return result;
}

export function resolveTimelineBounds({ availability, entries }) {
  const isClosed = Boolean(availability?.isClosed);
  const businessStart = isClosed ? DAY_START_MINUTES : clockToMinutes(availability?.opensAt, DAY_START_MINUTES);
  const businessEnd = isClosed ? DAY_END_MINUTES : clockToMinutes(availability?.closesAt, DAY_END_MINUTES);
  const intervals = (Array.isArray(entries) ? entries : []).map(appointmentInterval).filter(Boolean);
  const earliest = Math.min(businessStart, ...intervals.map((item) => item.startMinutes));
  const latest = Math.max(businessEnd, ...intervals.map((item) => item.endMinutes));
  return {
    startMinutes: Math.max(0, Math.floor(earliest / 60) * 60),
    endMinutes: Math.min(24 * 60, Math.ceil(latest / 60) * 60),
    businessStart,
    businessEnd,
    isClosed,
  };
}

export function isCurrentTimeWithinBounds(selectedDate, now, bounds) {
  const current = istDateTimeParts(now);
  return Boolean(
    current
    && current.date === selectedDate
    && current.minutes >= bounds?.startMinutes
    && current.minutes <= bounds?.endMinutes
  );
}

export function roundToQuarterHour(minutes) {
  return Math.max(0, Math.min(23 * 60 + 45, Math.floor(Number(minutes || 0) / 15) * 15));
}

export function formatMinutes(minutes) {
  const normalized = ((Number(minutes) % 1440) + 1440) % 1440;
  const hour = Math.floor(normalized / 60);
  const minute = normalized % 60;
  return `${hour % 12 || 12}:${String(minute).padStart(2, "0")} ${hour >= 12 ? "PM" : "AM"}`;
}
