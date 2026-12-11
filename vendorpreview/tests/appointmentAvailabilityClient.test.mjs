import assert from "node:assert/strict";
import test from "node:test";
import {
  fetchAppointmentAvailability,
  resetAppointmentAvailabilityCacheForTests,
} from "../app/components/appointments/appointmentAvailabilityClient.mjs";

const request = {
  apiBaseUrl: "https://api.example.test",
  vendorId: "vendor-1",
  date: "2026-12-11",
  days: 7,
  intervalMinutes: 30,
  durationMinutes: 30,
};

test.beforeEach(() => resetAppointmentAvailabilityCacheForTests());

test("availability requests deduplicate in-flight work and cache successful batches", async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    await Promise.resolve();
    return {
      ok: true,
      status: 200,
      json: async () => ({ availability: [{ date: "2026-12-11", slots: [] }] }),
    };
  };
  const options = { ...request, fetchImpl };
  const [first, second] = await Promise.all([
    fetchAppointmentAvailability(options),
    fetchAppointmentAvailability(options),
  ]);
  const cached = await fetchAppointmentAvailability(options);
  assert.equal(calls, 1);
  assert.deepEqual(first, second);
  assert.deepEqual(cached, first);

  await fetchAppointmentAvailability({ ...options, date: "2026-12-18" });
  assert.equal(calls, 2);
});

test("HTTP 429 exposes Retry-After and is not automatically retried", async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    return {
      ok: false,
      status: 429,
      headers: { get: (name) => name === "Retry-After" ? "9" : null },
      json: async () => ({ message: "Too many requests. Please try again later.", retryAfterSeconds: 9 }),
    };
  };
  await assert.rejects(
    fetchAppointmentAvailability({ ...request, fetchImpl }),
    (error) => error.status === 429 && error.retryAfterSeconds === 9
  );
  assert.equal(calls, 1);
});
