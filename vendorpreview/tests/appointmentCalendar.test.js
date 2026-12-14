/* eslint-disable @typescript-eslint/no-require-imports */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const calendar = fs.readFileSync(path.join(root, 'app/components/dashboard/AppointmentCalendar.jsx'), 'utf8');
const css = fs.readFileSync(path.join(root, 'app/components/dashboard/AppointmentCalendar.css'), 'utf8');
const explore = fs.readFileSync(path.join(root, 'app/_Explore/Explore.jsx'), 'utf8');
const enquiries = fs.readFileSync(path.join(root, 'app/components/dashboard/EnquiriesDashboard.jsx'), 'utf8');
const profile = fs.readFileSync(path.join(root, 'app/Profile/Profile.jsx'), 'utf8');
const dateTimePicker = fs.readFileSync(path.join(root, 'app/components/appointments/AppointmentDateTimePicker.jsx'), 'utf8');
const dateTimePickerCss = fs.readFileSync(path.join(root, 'app/components/appointments/AppointmentDateTimePicker.css'), 'utf8');
const staffDay = fs.readFileSync(path.join(root, 'app/components/dashboard/StaffDayCalendar.jsx'), 'utf8');
const staffDayCss = fs.readFileSync(path.join(root, 'app/components/dashboard/StaffDayCalendar.css'), 'utf8');
const contact = fs.readFileSync(path.join(root, 'app/Contact/Contact.jsx'), 'utf8');
const modern = fs.readFileSync(path.join(root, 'app/_Explore/templates/ModernPreviewTemplate.jsx'), 'utf8');
const catalog = fs.readFileSync(path.join(root, 'app/_Explore/templates/CatalogPreviewTemplate.jsx'), 'utf8');
const utilsUrl = pathToFileURL(path.join(root, 'app/components/dashboard/appointmentCalendarUtils.mjs')).href;

test('Calendar is isolated in the vendor dashboard and widget is vendor-session only', () => {
  assert.match(explore, /title: "Calendar"/);
  assert.match(explore, /viewMode === "appointment-calendar"/);
  assert.match(explore, /new-dashboard-overlay appointment-calendar-dashboard-overlay/);
  assert.match(explore, /hasActiveVendorSession && viewMode === "preview"/);
  assert.match(explore, /<TodayAppointmentsWidget/);
});

test('Calendar reads and writes only through authenticated appointment APIs', () => {
  assert.match(calendar, /getVendorAuthHeaders\(vendorId\)/);
  assert.match(calendar, /appointments\/today/);
  assert.match(calendar, /appointments\/manual/);
  assert.match(calendar, /appointments\/month-summary/);
  assert.match(calendar, /"status"/);
  assert.match(calendar, /"reschedule"/);
  assert.match(calendar, /"staff"/);
});

test('monthly calendar supports six-week grids and year-boundary navigation', async () => {
  const { buildCalendarMonth, monthFromDate, shiftCalendarMonth } = await import(utilsUrl);
  const november = buildCalendarMonth('2026-11');
  assert.equal(november.length, 42);
  assert.equal(november.filter((day) => day.inMonth).length, 30);
  assert.equal(monthFromDate('2026-11-30'), '2026-11');
  assert.equal(shiftCalendarMonth('2026-12', 1), '2027-01');
  assert.equal(shiftCalendarMonth('2027-01', -1), '2026-12');
  assert.match(calendar, /Previous month/);
  assert.match(calendar, /Next month/);
  assert.match(calendar, />Today</);
  assert.match(calendar, /selectedDayCounts\.total/);
  assert.match(calendar, /selectedDayCounts\.requested/);
  assert.match(calendar, /selectedDayCounts\.confirmed/);
});

test('Staff Day View is default while Month View preserves the existing calendar', () => {
  assert.match(calendar, /useState\("staff-day"\)/);
  assert.match(calendar, /const \[date, setDate\] = useState\(\(\) => istDateValue\(\)\)/);
  assert.match(calendar, />Staff Day View</);
  assert.match(calendar, />Month View</);
  assert.match(calendar, /calendarView === "month" && <div className="appointment-month-card">/);
  assert.match(calendar, /<StaffDayCalendar[\s\S]*date=\{date\}[\s\S]*appointments=\{appointments\}/);
});

test('Staff Day timeline supports resources, history, filters, navigation and empty slots', () => {
  assert.match(staffDay, /buildStaffDayColumns/);
  assert.match(staffDay, /All Staff/);
  assert.match(staffDay, /Show cancelled/);
  assert.match(staffDay, /Previous day/);
  assert.match(staffDay, /Next day/);
  assert.match(staffDay, /onBookSlot/);
  assert.match(staffDay, /roundToQuarterHour/);
  assert.match(staffDay, /Book next available time for \{column\.name\}/);
  assert.match(staffDay, /outsideHours/);
  assert.match(staffDay, /staff-day-current-time/);
  assert.match(staffDay, /Business Hours/);
  assert.match(staffDay, /Full Calendar/);
  assert.match(staffDayCss, /position: sticky/);
  assert.match(staffDayCss, /overflow: auto/);
  assert.match(staffDayCss, /repeat\(var\(--staff-columns\), 172px\)/);
});

test('Staff Day appointment blocks retain status themes, overlap warnings and detail actions', () => {
  for (const status of ['requested', 'confirmed', 'completed', 'no-show', 'cancelled']) {
    assert.match(staffDayCss, new RegExp(`status-${status}`));
  }
  assert.match(staffDay, /layoutOverlappingAppointments/);
  assert.match(staffDay, /overlaps another appointment/);
  assert.match(calendar, /appointment-detail-dialog/);
  assert.match(calendar, /Confirm[\s\S]*Reschedule[\s\S]*Complete[\s\S]*No-show[\s\S]*Cancel/);
  assert.match(calendar, /reassignAppointment/);
});

test('Staff Day timeline uses a readable scale and duration-aware appointment content', () => {
  assert.match(staffDay, /PIXELS_PER_MINUTE = 1\.8/);
  assert.match(staffDay, /interval\.durationMinutes < 30/);
  assert.match(staffDay, /staff-day-appointment-line/);
  assert.match(staffDay, /interval\.durationMinutes >= 60/);
  assert.match(staffDayCss, /--hour-height/);
  assert.match(staffDayCss, /span\.is-first/);
  assert.match(staffDayCss, /staff-day-appointment\.is-compact/);
});

test('Staff Day presents the selected-date summary above calendar controls', () => {
  assert.match(calendar, /calendarView === "month" && <div className="appointment-day-heading">/);
  assert.match(calendar, /appointment-day-summary appointment-prominent-summary/);
  assert.match(calendar, /Total Appointments/);
  assert.match(css, /appointment-prominent-summary b[^}]*font-size: clamp\(24px, 3vw, 28px\)/);
});

test('Staff Day current time never expands the Business Hours timeline', () => {
  assert.match(staffDay, /const bounds = baseBounds/);
  assert.match(staffDay, /isCurrentTimeWithinBounds\(date, now, bounds\)/);
  assert.doesNotMatch(staffDay, /Math\.min\(baseBounds\.startMinutes, Math\.floor\(nowParts\.minutes/);
});

test('month counts refresh after appointment mutations and exclude cancelled status', () => {
  assert.match(calendar, /Promise\.all\(\[loadAppointments\(\), loadMonthSummary\(\)\]\)/);
  assert.match(calendar, /status !== "CANCELLED"/);
  assert.match(calendar, /monthCounts\.get\(calendarDay\.date\)/);
});

test('monthly calendar uses compact controls and date cells without changing navigation', () => {
  assert.match(calendar, /appointment-month-header/);
  assert.match(calendar, /appointment-month-navigation[\s\S]*Previous month[\s\S]*monthHeading[\s\S]*Next month/);
  assert.match(calendar, /appointment-month-actions[\s\S]*Today[\s\S]*Book Appointment/);
  assert.match(css, /appointment-month-grid button[^}]*min-height: 38px/);
  assert.match(css, /@media \(max-width: 620px\)[\s\S]*appointment-month-grid button[^}]*min-height: 44px/);
});

test('appointment rows are accessible collapsed summaries with full controls on expansion', () => {
  assert.match(calendar, /<details className="appointment-card"/);
  assert.match(calendar, /<summary>[\s\S]*appointment-summary-heading[\s\S]*appointment-summary-service[\s\S]*appointment-summary-staff[\s\S]*<\/summary>/);
  assert.match(calendar, /appointment-card-details[\s\S]*Phone[\s\S]*Services[\s\S]*<StaffSelector[\s\S]*appointment-actions/);
  assert.match(css, /appointment-card summary:focus-visible/);
});

test('appointment service labels omit single quantities and retain larger quantities', async () => {
  const { formatAppointmentServiceLabel, summarizeAppointmentServices } = await import(utilsUrl);
  assert.equal(formatAppointmentServiceLabel({ name: 'Hair Cut', quantity: 1 }), 'Hair Cut');
  assert.equal(formatAppointmentServiceLabel({ name: 'Hair Cut', quantity: 3 }), 'Hair Cut × 3');
  assert.equal(summarizeAppointmentServices([
    { name: 'Hair Cut', quantity: 1 },
    { name: 'Shave', quantity: 1 },
    { name: 'Facial', quantity: 2 },
  ]), 'Hair Cut, Shave +1 more');
});

test('homepage widget explicitly opens Calendar on the current IST date', () => {
  assert.match(calendar, /onOpen\?\.\(istDateValue\(\)\)/);
  assert.match(explore, /setAppointmentCalendarInitialDate\(today\)/);
  assert.match(explore, /initialDate=\{appointmentCalendarInitialDate\}/);
  assert.match(calendar, /Today&apos;s Appointments/);
  assert.doesNotMatch(calendar, /Private vendor view/);
  assert.match(css, /today-appointments-widget[^}]*min-height: 46px/);
});

test('booking uses the shared slot picker with the selected Calendar date', () => {
  assert.doesNotMatch(calendar, /type="datetime-local"/);
  assert.match(calendar, /<AppointmentDateTimePicker/);
  assert.match(calendar, /intervalMinutes=\{15\}/);
  assert.match(calendar, /durationMinutes=\{durationMinutes \|\| 30\}/);
  assert.match(calendar, /bookingDate: date/);
  assert.match(calendar, /serializeAppointmentLocalDateTime\(form\.bookingDate, form\.bookingTime\)/);
  assert.match(calendar, /Asia\/Kolkata/);
  assert.doesNotMatch(calendar, /window\.prompt\("New date and time/);
});

test('shared customer picker loads seven days and groups 30-minute slots', () => {
  assert.match(dateTimePicker, /fetchAppointmentAvailability/);
  assert.match(dateTimePicker, /days: "7"/);
  assert.match(dateTimePicker, /Morning/);
  assert.match(dateTimePicker, /Afternoon/);
  assert.match(dateTimePicker, /Evening/);
  assert.match(dateTimePicker, /active = false/);
  assert.match(dateTimePicker, /Retry availability/);
  assert.match(dateTimePicker, /dateCards\.map/);
  assert.match(contact, /isAppointmentFlow[\s\S]*<AppointmentDateTimePicker/);
  assert.match(contact, /intervalMinutes=\{30\}/);
  assert.match(modern, /isAppointmentFlow[\s\S]*<AppointmentDateTimePicker/);
  assert.match(catalog, /appointmentBookingEnabled[\s\S]*<ContactSection/);
});

test('shared picker exposes a themed full-calendar control without collapsing the native input', () => {
  assert.match(dateTimePicker, /aria-label="Open full calendar"/);
  assert.match(dateTimePicker, /event\.currentTarget\.showPicker/);
  assert.match(dateTimePicker, /<svg viewBox="0 0 24 24" aria-hidden="true">/);
  assert.match(dateTimePickerCss, /appointment-full-calendar input[^}]*position: absolute[^}]*inset: 0[^}]*width: 100%/);
  assert.match(dateTimePickerCss, /--appointment-picker-accent/);
  assert.doesNotMatch(dateTimePickerCss, /appointment-full-calendar input::?-webkit-datetime-edit[^}]*display: none/);
});

test('appointment form follows the owner workflow and keeps its compact sticky footer', () => {
  assert.match(calendar, /<CustomerLookup[\s\S]*<ServicePicker[\s\S]*<StaffSelector[\s\S]*<ScheduleFields[\s\S]*Notes[\s\S]*<footer>/);
  assert.match(calendar, /All times in IST\./);
  assert.match(css, /appointment-form \{[^}]*gap: 12px/);
  assert.match(css, /appointment-form footer[^}]*position: sticky[^}]*bottom: 0/);
});

test('customer appointment flow avoids redundant service selection and uses telephone inputs', () => {
  assert.match(contact, /!isInlineMode && !isAppointmentFlow/);
  assert.match(contact, /type=\{isLikelyPhoneField\(field\) \? "tel" : inputType\}/);
  assert.match(contact, /Please select an appointment date and time/);
  assert.match(modern, /Please select an appointment date and time/);
});

test('dashboard duration and outside-hours override are explicit and server-bound', () => {
  assert.match(calendar, /DURATION_OPTIONS = \[15, 30, 45, 60, 90, 120\]/);
  assert.match(calendar, /Calculated end time/);
  assert.match(calendar, /allowOutsideBusinessHours: form\.outsideHours/);
  assert.match(calendar, /window\.confirm\("This appointment is outside Business Hours/);
  assert.match(calendar, /durationMinutes: schedule\.durationMinutes|durationMinutes,/);
  assert.match(calendar, /Reschedule appointment/);
});

test('appointment local date and time serialization rejects partial browser values', async () => {
  const { serializeAppointmentLocalDateTime } = await import(utilsUrl);
  assert.equal(serializeAppointmentLocalDateTime('2026-10-31', '11:00'), '2026-10-31T11:00');
  assert.throws(() => serializeAppointmentLocalDateTime('2026-10-31', ''), /valid appointment time/);
  assert.throws(() => serializeAppointmentLocalDateTime('2026-02-31', '11:00'), /valid appointment date/);
  assert.throws(() => serializeAppointmentLocalDateTime('31/10/2026', '11:00'), /valid appointment date/);
});

test('service picker indexes deeply nested services with canonical IDs and searchable paths', async () => {
  const { buildAppointmentServiceIndex, filterAppointmentServices, getNextCategoryChoices } = await import(utilsUrl);
  const menuTree = [{
    name: 'Hair',
    children: [{
      name: 'Cuts',
      children: [{ name: 'Children', children: [{ name: 'Boy Hair Cut', vendorPriceNodeId: 'canonical-1', price: 100 }] }],
    }],
  }];
  const services = buildAppointmentServiceIndex(menuTree);
  assert.deepEqual(services.map(({ itemId, name, categoryPath }) => ({ itemId, name, categoryPath })), [{
    itemId: 'canonical-1',
    name: 'Boy Hair Cut',
    categoryPath: 'Hair / Cuts / Children',
  }]);
  assert.equal(filterAppointmentServices(services, 'cuts / children').length, 1);
  assert.deepEqual(getNextCategoryChoices(services, []), ['Hair']);
  assert.deepEqual(getNextCategoryChoices(services, ['Hair', 'Cuts']), ['Children']);
});

test('multiple service selection remains distinct and supports individual removal', async () => {
  const { addDistinctServiceId, removeServiceId } = await import(utilsUrl);
  const first = addDistinctServiceId([], 'service-1');
  const second = addDistinctServiceId(first, 'service-2');
  assert.deepEqual(second, ['service-1', 'service-2']);
  assert.strictEqual(addDistinctServiceId(second, 'service-1'), second);
  assert.deepEqual(removeServiceId(second, 'service-1'), ['service-2']);
  assert.match(calendar, /selectedServiceIds: \[\]/);
  assert.match(calendar, /selectedIds=\{form\.selectedServiceIds\}/);
  assert.match(calendar, /services: form\.selectedServiceIds\.map\(\(itemId\) => \(\{ itemId, quantity: 1 \}\)\)/);
  assert.match(calendar, /Remove \$\{service\.name\}/);
  assert.match(calendar, /Choose at least one service/);
});

test('customer lookup reuses the authenticated vendor Billing search endpoint', () => {
  assert.match(calendar, /\/api\/vendor\/dashboard\/customer/);
  assert.match(calendar, /new URLSearchParams\(\{ vendorId, search: deferredQuery, limit: "10" \}\)/);
  assert.match(calendar, /headers: getVendorAuthHeaders\(vendorId\)/);
  assert.match(calendar, /data\?\.data\?\.matches/);
  assert.match(calendar, /normalizeAppointmentPhone/);
});

test('staff assignment uses compact single-select cards with a searchable large-team fallback', () => {
  assert.match(calendar, /function StaffSelector/);
  assert.match(calendar, /allResources\.filter\(isAppointmentStaffSelectable\)/);
  assert.match(calendar, /activeStaff\.length > 8/);
  assert.match(calendar, /role="radiogroup"/);
  assert.match(calendar, /role="radio"/);
  assert.match(calendar, /Search staff members/);
  assert.match(calendar, /<span>Unassigned<\/span>/);
  assert.match(calendar, /historicalName=\{appointment\.staffNameSnapshot \|\| ""\}/);
  assert.match(calendar, /selectionUnavailable \? " \(unavailable\)"/);
  assert.match(calendar, /String\(nextValue \|\| ""\) === String\(value \|\| ""\)/);
  assert.match(calendar, /staffResourceId: staffResourceId \|\| null/);
  assert.match(css, /appointment-staff-cards[^}]*flex-wrap: wrap/);
  assert.match(css, /appointment-staff-cards button[^}]*min-height: 44px/);
});

test('Staff Day preserves historical columns without allowing new bookings against unavailable staff', () => {
  assert.match(staffDay, /selectEmptySlot\(event, column\.id, column\.active\)/);
  assert.match(staffDay, /if \(!assignable\) return/);
  assert.match(staffDay, /\{column\.active && \(/);
  assert.match(staffDay, />Unavailable<\/small>/);
});

test('new appointment staff selection defaults to unassigned and supports future preselection', () => {
  assert.match(calendar, /staffResourceId: ""/);
  assert.match(calendar, /function openBookingForm\(\{ bookingDate = date, bookingTime = "", staffResourceId = "", outsideHours = false \} = \{\}\)/);
  assert.match(calendar, /bookingDate,[\s\S]*bookingTime,[\s\S]*staffResourceId,[\s\S]*durationChoice: "30"/);
});

test('shared date cards adapt without clipping and retain future-date navigation', () => {
  assert.match(dateTimePickerCss, /appointment-full-calendar[^}]*width: max-content[^}]*white-space: nowrap/);
  assert.match(dateTimePickerCss, /grid-auto-columns: calc\(\(100% - 21px\) \/ 4\)/);
  assert.match(dateTimePickerCss, /grid-auto-columns: calc\(\(100% - 14px\) \/ 3\)/);
  assert.match(dateTimePicker, /Show next dates/);
  assert.match(dateTimePicker, /setWindowStart\(addDays\(windowStart, 7\)\)/);
});

test('Calendar supports all agreed statuses, optional staff and warning-only overlap confirmation', () => {
  for (const label of ['Confirm', 'Reschedule', 'Complete', 'No-show', 'Cancel', 'Unassigned']) {
    assert.match(calendar, new RegExp(label));
  }
  assert.match(calendar, /confirmStaffOverlap/);
  assert.match(calendar, /overlapping appointment/);
  assert.doesNotMatch(calendar, /appointment conflict[^\n]*throw|overlap[^\n]*disabled/i);
});

test('manual appointment retries retain one key until the server confirms creation', () => {
  assert.match(calendar, /manualSubmissionKeyRef = useRef\(submissionKey\(\)\)/);
  assert.match(calendar, /submissionKey: manualSubmissionKeyRef\.current/);
  assert.match(calendar, /await readJson[\s\S]*manualSubmissionKeyRef\.current = submissionKey\(\)/);
});

test('existing Enquiries consumers send vendor authentication', () => {
  assert.match(enquiries, /getVendorAuthHeaders\(vendorId\)/);
  assert.match(profile, /getVendorAuthHeaders\(vendorId\)/);
});

test('legacy public enquiry sends its duplicate key to enquiries, not OTP', () => {
  const createEnquiryBlock = explore.match(/const createEnquiry = async[\s\S]*?const requestOtp = async/)?.[0] || '';
  const requestOtpBlock = explore.match(/const requestOtp = async[\s\S]*?const verifyOtp/)?.[0] || '';
  assert.match(createEnquiryBlock, /submissionKey: createEnquirySubmissionKey\(\)/);
  assert.doesNotMatch(requestOtpBlock, /submissionKey/);
});

test('Calendar remains usable on narrow mobile screens', () => {
  assert.match(css, /@media \(max-width: 620px\)/);
  assert.match(css, /grid-template-columns: 1fr/);
  assert.match(css, /min-height: 44px/);
  assert.match(css, /@media \(max-width: 430px\)/);
  assert.match(css, /min-height: 100dvh/);
  assert.match(css, /appointment-booking-overlay[^}]*position: fixed/);
  assert.match(css, /appointment-booking-overlay[^}]*background: #080808/);
  assert.match(css, /appointment-service-results[^}]*max-height: 220px/);
  assert.match(css, /appointment-month-grid[^}]*repeat\(7, minmax\(0,1fr\)\)/);
  assert.match(css, /appointment-month-grid button[^}]*min-width: 0/);
  assert.match(css, /appointment-calendar-dashboard-overlay[^}]*background: #080808 !important/);
  assert.match(css, /appointment-calendar-dashboard-overlay \.new-dashboard-shell[^}]*background: #080808/);
});
