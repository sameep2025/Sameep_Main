const CACHE_TTL_MS = 60 * 1000;
const successfulResponses = new Map();
const inFlightRequests = new Map();

function retryAfterSeconds(response, data) {
  const value = Number(data?.retryAfterSeconds || response?.headers?.get?.("Retry-After"));
  return Number.isFinite(value) && value > 0 ? Math.ceil(value) : 0;
}

export function buildAvailabilityUrl({
  apiBaseUrl,
  vendorId,
  date,
  days = 7,
  intervalMinutes,
  durationMinutes,
}) {
  const params = new URLSearchParams({
    vendorId: String(vendorId),
    date,
    days: String(days),
    intervalMinutes: String(intervalMinutes),
    durationMinutes: String(durationMinutes),
  });
  return `${apiBaseUrl}/api/enquiries/appointments/availability?${params}`;
}

export function fetchAppointmentAvailability({
  apiBaseUrl,
  vendorId,
  date,
  days = 7,
  intervalMinutes,
  durationMinutes,
  fetchImpl = fetch,
  now = Date.now,
}) {
  const url = buildAvailabilityUrl({
    apiBaseUrl,
    vendorId,
    date,
    days,
    intervalMinutes,
    durationMinutes,
  });
  const cached = successfulResponses.get(url);
  if (cached && cached.expiresAt > now()) return Promise.resolve(cached.availability);
  if (cached) successfulResponses.delete(url);

  const existingRequest = inFlightRequests.get(url);
  if (existingRequest) return existingRequest;

  const request = fetchImpl(url, { cache: "no-store" })
    .then(async (response) => {
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        const error = new Error(data?.message || "Appointment availability could not be loaded.");
        error.status = response.status;
        error.retryAfterSeconds = response.status === 429 ? retryAfterSeconds(response, data) : 0;
        throw error;
      }
      const availability = Array.isArray(data?.availability) ? data.availability : [];
      successfulResponses.set(url, { availability, expiresAt: now() + CACHE_TTL_MS });
      return availability;
    })
    .finally(() => inFlightRequests.delete(url));

  inFlightRequests.set(url, request);
  return request;
}

export function resetAppointmentAvailabilityCacheForTests() {
  successfulResponses.clear();
  inFlightRequests.clear();
}
