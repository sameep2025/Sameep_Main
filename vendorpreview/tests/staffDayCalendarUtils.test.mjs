import assert from "node:assert/strict";
import test from "node:test";
import {
  appointmentInterval,
  buildStaffDayColumns,
  findStaffOverlaps,
  intervalsOverlap,
  isCurrentTimeWithinBounds,
  isAppointmentStaffSelectable,
  layoutOverlappingAppointments,
  resolveTimelineBounds,
  roundToQuarterHour,
} from "../app/components/dashboard/staffDayCalendarUtils.mjs";

function entry(id, startAt, durationMinutes, staffResourceId = "staff-1", status = "CONFIRMED") {
  return { _id: id, appointment: { startAt, durationMinutes, staffResourceId, status } };
}

test("appointment intervals use IST and preserve the 30-minute legacy fallback", () => {
  assert.deepEqual(appointmentInterval(entry("a", "2026-12-10T04:30:00.000Z", undefined)), {
    date: "2026-12-10", startMinutes: 600, endMinutes: 630, durationMinutes: 30,
  });
});

test("appointment staff eligibility accepts active legacy staff and rejects excluded or inactive staff", () => {
  assert.equal(isAppointmentStaffSelectable({ _id: "enabled", status: "Active", showInBillingStylistSelection: true }), true);
  assert.equal(isAppointmentStaffSelectable({ _id: "legacy", status: "Active" }), true);
  assert.equal(isAppointmentStaffSelectable({ _id: "excluded", status: "Active", showInBillingStylistSelection: false }), false);
  assert.equal(isAppointmentStaffSelectable({ _id: "inactive", status: "Inactive", showInBillingStylistSelection: true }), false);
});

test("staff columns retain unavailable historical assignments and always include Unassigned", () => {
  assert.deepEqual(buildStaffDayColumns([], []), [
    { id: "", name: "Unassigned", active: true, unassigned: true },
  ]);
  const columns = buildStaffDayColumns(
    [
      { _id: "active", name: "Asha", status: "Active", showInBillingStylistSelection: true },
      { _id: "legacy", name: "Legacy", status: "Active" },
      { _id: "excluded", name: "Excluded", status: "Active", showInBillingStylistSelection: false },
      { _id: "inactive", name: "Old Name", status: "Inactive" },
    ],
    [
      { appointment: { staffResourceId: "excluded", staffNameSnapshot: "Excluded Snapshot" } },
      { appointment: { staffResourceId: "inactive", staffNameSnapshot: "Historical Name" } },
    ]
  );
  assert.deepEqual(columns.map(({ id, name, active }) => ({ id, name, active })), [
    { id: "active", name: "Asha", active: true },
    { id: "legacy", name: "Legacy", active: true },
    { id: "excluded", name: "Excluded Snapshot", active: false },
    { id: "inactive", name: "Historical Name", active: false },
    { id: "", name: "Unassigned", active: true },
  ]);
});

test("overlap detection excludes adjacent, cancelled, no-show and unassigned appointments", () => {
  assert.equal(intervalsOverlap({ startMinutes: 600, endMinutes: 630 }, { startMinutes: 630, endMinutes: 660 }), false);
  const entries = [
    entry("overlap", "2026-12-10T04:30:00.000Z", 60),
    entry("adjacent", "2026-12-10T05:30:00.000Z", 30),
    entry("cancelled", "2026-12-10T04:45:00.000Z", 30, "staff-1", "CANCELLED"),
    entry("no-show", "2026-12-10T04:45:00.000Z", 30, "staff-1", "NO_SHOW"),
  ];
  const candidate = { date: "2026-12-10", startMinutes: 630, endMinutes: 645, staffResourceId: "staff-1" };
  assert.deepEqual(findStaffOverlaps(entries, candidate).map((item) => item._id), ["overlap"]);
  assert.deepEqual(findStaffOverlaps(entries, { ...candidate, staffResourceId: "" }), []);
});

test("overlapping appointments receive side-by-side lanes", () => {
  const layout = layoutOverlappingAppointments([
    entry("a", "2026-12-10T04:30:00.000Z", 60),
    entry("b", "2026-12-10T04:45:00.000Z", 30),
    entry("c", "2026-12-10T05:30:00.000Z", 30),
  ]);
  assert.deepEqual(layout.map((item) => [item.entry._id, item.lane, item.laneCount]), [
    ["a", 0, 2], ["b", 1, 2], ["c", 0, 1],
  ]);
});

test("timeline uses business hours and expands for outside-hours appointments", () => {
  const bounds = resolveTimelineBounds({
    availability: { opensAt: "09:00", closesAt: "18:00", isClosed: false },
    entries: [entry("early", "2026-12-10T01:30:00.000Z", 30)],
  });
  assert.deepEqual(bounds, { startMinutes: 420, endMinutes: 1080, businessStart: 540, businessEnd: 1080, isClosed: false });
  assert.equal(roundToQuarterHour(617), 615);
});

test("closed days retain a useful fallback timeline for visible historical appointments", () => {
  const bounds = resolveTimelineBounds({ availability: { isClosed: true }, entries: [] });
  assert.equal(bounds.isClosed, true);
  assert.equal(bounds.startMinutes, 540);
  assert.equal(bounds.endMinutes, 1260);
});

test("current-time visibility respects the selected date and displayed Business Hours", () => {
  const bounds = { startMinutes: 540, endMinutes: 1080 };
  assert.equal(isCurrentTimeWithinBounds("2026-12-11", "2026-12-11T00:15:00.000Z", bounds), false);
  assert.equal(isCurrentTimeWithinBounds("2026-12-11", "2026-12-11T06:30:00.000Z", bounds), true);
  assert.equal(isCurrentTimeWithinBounds("2026-12-11", "2026-12-11T14:00:00.000Z", bounds), false);
  assert.equal(isCurrentTimeWithinBounds("2026-12-12", "2026-12-11T06:30:00.000Z", bounds), false);
});
