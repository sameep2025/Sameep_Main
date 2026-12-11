const assert = require("node:assert/strict");
const test = require("node:test");

const {
  buildAvailability,
  parseBusinessHoursRange,
  resolveBusinessWindow,
  validateSchedule,
} = require("../services/appointmentSchedulingPolicy");

const quietLogger = { warn() {} };

test("availability defaults to 9 AM-9 PM with 30-minute customer slots", () => {
  const [day] = buildAvailability({
    businessHours: [],
    startDate: "2027-01-04",
    days: 1,
    intervalMinutes: 30,
    durationMinutes: 30,
    now: new Date("2027-01-03T18:30:00.000Z"),
    logger: quietLogger,
  });
  assert.equal(day.source, "fallback");
  assert.equal(day.slots[0].value, "09:00");
  assert.equal(day.slots.at(-1).value, "20:30");
  assert.equal(day.slots.length, 24);
});

test("configured hours, closed days, missing days and malformed hours follow policy", () => {
  const hours = [
    { day: "Monday", hours: "10:00 AM - 6:00 PM" },
    { day: "Tuesday", hours: "Closed" },
    { day: "Wednesday", hours: "not a time" },
  ];
  assert.deepEqual(resolveBusinessWindow(hours, "2027-01-04", { logger: quietLogger }), {
    kind: "hours", source: "configured", startMinutes: 600, endMinutes: 1080,
  });
  assert.equal(resolveBusinessWindow(hours, "2027-01-05", { logger: quietLogger }).kind, "closed");
  assert.equal(resolveBusinessWindow(hours, "2027-01-06", { logger: quietLogger }).source, "malformed_fallback");
  assert.equal(resolveBusinessWindow(hours, "2027-01-07", { logger: quietLogger }).source, "fallback");
});

test("current-day availability hides elapsed slots using IST rather than process timezone", () => {
  const [day] = buildAvailability({
    businessHours: [],
    startDate: "2027-01-04",
    intervalMinutes: 30,
    durationMinutes: 30,
    now: new Date("2027-01-04T06:16:00.000Z"), // 11:46 AM IST
    logger: quietLogger,
  });
  assert.equal(day.slots[0].value, "12:00");
  assert.equal(day.slots.some((slot) => slot.value === "11:30"), false);
});

test("past-day availability retains configured boundaries without returning bookable slots", () => {
  const [day] = buildAvailability({
    businessHours: [{ day: "Wednesday", hours: "10:00 AM - 7:00 PM" }],
    startDate: "2026-12-09",
    intervalMinutes: 15,
    durationMinutes: 30,
    now: new Date("2026-12-10T06:00:00.000Z"),
    logger: quietLogger,
  });
  assert.equal(day.isPast, true);
  assert.equal(day.opensAt, "10:00");
  assert.equal(day.closesAt, "19:00");
  assert.deepEqual(day.slots, []);
});

test("duration must fit completely inside business hours", () => {
  const [day] = buildAvailability({
    businessHours: [{ day: "Monday", hours: "9:00 AM - 10:00 AM" }],
    startDate: "2027-01-04",
    intervalMinutes: 15,
    durationMinutes: 30,
    now: new Date("2027-01-03T18:30:00.000Z"),
    logger: quietLogger,
  });
  assert.deepEqual(day.slots.map((slot) => slot.value), ["09:00", "09:15", "09:30"]);
  const invalid = validateSchedule({
    businessHours: [{ day: "Monday", hours: "9:00 AM - 10:00 AM" }],
    startAt: new Date("2027-01-04T04:15:00.000Z"), // 9:45 AM IST
    durationMinutes: 30,
    now: new Date("2027-01-03T18:30:00.000Z"),
    logger: quietLogger,
  });
  assert.equal(invalid.code, "appointment_outside_business_hours");
});

test("authorized scheduling layer can accept and identify an outside-hours override", () => {
  const schedule = validateSchedule({
    businessHours: [{ day: "Monday", hours: "Closed" }],
    startAt: new Date("2027-01-04T04:00:00.000Z"),
    durationMinutes: 45,
    allowOutsideBusinessHours: true,
    now: new Date("2027-01-03T18:30:00.000Z"),
    logger: quietLogger,
  });
  assert.equal(schedule.ok, true);
  assert.equal(schedule.outsideBusinessHours, true);
  assert.equal(schedule.endAt.toISOString(), "2027-01-04T04:45:00.000Z");
});

test("past appointments, invalid durations and public-style no-override schedules are rejected", () => {
  assert.equal(validateSchedule({
    businessHours: [], startAt: new Date("2027-01-04T03:30:00.000Z"), durationMinutes: 30,
    now: new Date("2027-01-04T04:00:00.000Z"), logger: quietLogger,
  }).code, "appointment_time_in_past");
  assert.equal(validateSchedule({
    businessHours: [], startAt: new Date("2027-01-04T04:00:00.000Z"), durationMinutes: 0,
    now: new Date("2027-01-03T18:30:00.000Z"), logger: quietLogger,
  }).code, "invalid_appointment_duration");
  assert.equal(validateSchedule({
    businessHours: [{ day: "Monday", hours: "Closed" }],
    startAt: new Date("2027-01-04T04:00:00.000Z"), durationMinutes: 30,
    now: new Date("2027-01-03T18:30:00.000Z"), logger: quietLogger,
  }).code, "appointment_day_closed");
});

test("business hour parser supports existing text formats and rejects split hours", () => {
  assert.equal(parseBusinessHoursRange("9:00 AM - 9:00 PM").endMinutes, 1260);
  assert.equal(parseBusinessHoursRange("Open 24 hours").endMinutes, 1440);
  assert.equal(parseBusinessHoursRange("Closed").kind, "closed");
  assert.equal(parseBusinessHoursRange("9 AM - 1 PM, 4 PM - 9 PM").kind, "malformed");
});
