const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const jwt = require('jsonwebtoken');

const Category = require('../models/Category');
const DummyCategory = require('../models/dummyCategory');
const DummyVendor = require('../models/DummyVendor');
const Enquiry = require('../models/Enquiry');
const VendorMenuNode = require('../models/VendorMenuNode');
const VendorPriceNode = require('../models/VendorPriceNode');
const VendorResource = require('../models/VendorResource');
const Vendor = require('../models/Vendor');
const Session = require('../models/Session');
const controller = require('../controllers/appointmentController');
const { requireVendorAccessFromExistingAuth } = require('../utils/vendorWriteAuth');
const {
  buildPublicEnquiryPayload,
  getIstDayBounds,
  getIstMonthBounds,
  parseIstLocalDateTime,
  resolveCanonicalServices,
  resolveOptionalStaff,
} = require('../services/appointmentService');

const VENDOR_ID = '692403a24d4d3a1b6a7f0ae5';
const CATEGORY_ID = '692403a24d4d3a1b6a7f0ae6';
const RESOURCE_ID = '692403a24d4d3a1b6a7f0ae7';

function queryResult(value) {
  return { select: () => ({ lean: async () => value }) };
}

function response() {
  return {
    statusCode: 200,
    payload: null,
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.payload = payload; return this; },
  };
}

async function runMiddleware(middleware, req) {
  const res = response();
  let nextCalled = false;
  await middleware(req, res, () => { nextCalled = true; });
  return { res, nextCalled };
}

async function withPublicAppointmentConfig(fields, callback) {
  const originals = [DummyVendor.findById, Vendor.findById, DummyCategory.findById, Category.findById];
  DummyVendor.findById = () => queryResult({ _id: VENDOR_ID, categoryId: CATEGORY_ID });
  Vendor.findById = () => queryResult(null);
  DummyCategory.findById = () => queryResult({
    _id: CATEGORY_ID,
    enquiryConfig: { enquiryType: 'appointment', fields },
  });
  Category.findById = () => queryResult(null);

  try {
    return await callback();
  } finally {
    [DummyVendor.findById, Vendor.findById, DummyCategory.findById, Category.findById] = originals;
  }
}

function publicAppointmentBody(overrides = {}) {
  return {
    vendorId: VENDOR_ID,
    categoryId: CATEGORY_ID,
    phone: '+91 99999 99999',
    submissionKey: 'browser-submit-1',
    attributes: { 'Appointment Time': '2099-11-01T09:30' },
    meta: {
      enquiryType: 'appointment',
      cartItems: [{ itemId: 'service-1', name: 'Hair Cut', qty: 1 }],
    },
    ...overrides,
  };
}

test('appointment timestamps and day boundaries are canonical Asia/Kolkata instants', () => {
  assert.equal(parseIstLocalDateTime('2026-11-01T09:30').toISOString(), '2026-11-01T04:00:00.000Z');
  const bounds = getIstDayBounds('2026-11-01');
  assert.equal(bounds.start.toISOString(), '2026-10-31T18:30:00.000Z');
  assert.equal(bounds.end.toISOString(), '2026-11-01T18:30:00.000Z');
  assert.throws(() => parseIstLocalDateTime('2026-02-30T10:00'), /invalid/);
});

test('appointment month boundaries remain canonical across year rollover', () => {
  const november = getIstMonthBounds('2026-11');
  assert.equal(november.start.toISOString(), '2026-10-31T18:30:00.000Z');
  assert.equal(november.end.toISOString(), '2026-11-30T18:30:00.000Z');
  const december = getIstMonthBounds('2026-12');
  assert.equal(december.end.toISOString(), '2026-12-31T18:30:00.000Z');
  assert.throws(() => getIstMonthBounds('2026-13'), /invalid/i);
});

test('appointment staff eligibility accepts active enabled and legacy resources only', async () => {
  const originalFindOne = VendorResource.findOne;
  let capturedQuery;
  let resource = { _id: RESOURCE_ID, name: 'Asha', status: 'Active', showInBillingStylistSelection: true };
  VendorResource.findOne = (query) => {
    capturedQuery = query;
    const eligible = resource
      && resource.status === query.status
      && resource.showInBillingStylistSelection !== false;
    return queryResult(eligible ? resource : null);
  };

  try {
    const enabled = await resolveOptionalStaff(VENDOR_ID, RESOURCE_ID);
    assert.equal(String(enabled.staffResourceId), RESOURCE_ID);
    assert.equal(enabled.staffNameSnapshot, 'Asha');
    assert.deepEqual(capturedQuery.showInBillingStylistSelection, { $ne: false });

    resource = { _id: RESOURCE_ID, name: 'Legacy', status: 'Active' };
    assert.equal((await resolveOptionalStaff(VENDOR_ID, RESOURCE_ID)).staffNameSnapshot, 'Legacy');

    resource = { _id: RESOURCE_ID, name: 'Excluded', status: 'Active', showInBillingStylistSelection: false };
    await assert.rejects(resolveOptionalStaff(VENDOR_ID, RESOURCE_ID), (error) => error.code === 'invalid_appointment_staff');

    resource = { _id: RESOURCE_ID, name: 'Inactive', status: 'Inactive', showInBillingStylistSelection: true };
    await assert.rejects(resolveOptionalStaff(VENDOR_ID, RESOURCE_ID), (error) => error.code === 'invalid_appointment_staff');
  } finally {
    VendorResource.findOne = originalFindOne;
  }
});

test('manual appointment creation rejects a newly assigned ineligible staff member', async () => {
  const serviceId = '692403a24d4d3a1b6a7f0aeb';
  const originals = [
    DummyVendor.findById,
    Vendor.findById,
    Enquiry.findOne,
    Enquiry.create,
    VendorMenuNode.findOne,
    VendorPriceNode.findOne,
    VendorResource.findOne,
  ];
  let createCalled = false;
  DummyVendor.findById = () => queryResult({ _id: VENDOR_ID, categoryId: CATEGORY_ID, businessHours: [] });
  Vendor.findById = () => queryResult(null);
  Enquiry.findOne = () => ({ lean: async () => null });
  Enquiry.create = async () => { createCalled = true; };
  VendorMenuNode.findOne = () => queryResult({ _id: serviceId, name: 'Hair Cut', pathNames: ['Hair'] });
  VendorPriceNode.findOne = () => queryResult(null);
  VendorResource.findOne = () => queryResult(null);

  try {
    const res = response();
    await controller.createManualAppointment({
      vendorWriteAuth: { vendorId: VENDOR_ID },
      body: {
        submissionKey: 'manual-ineligible-staff',
        customerName: 'Anu Rao',
        phone: '9999999999',
        startAt: '2099-11-01T09:30',
        durationMinutes: 30,
        services: [{ itemId: serviceId, quantity: 1 }],
        staffResourceId: RESOURCE_ID,
      },
    }, res);
    assert.equal(res.statusCode, 400);
    assert.equal(res.payload.code, 'invalid_appointment_staff');
    assert.equal(createCalled, false);
  } finally {
    [
      DummyVendor.findById,
      Vendor.findById,
      Enquiry.findOne,
      Enquiry.create,
      VendorMenuNode.findOne,
      VendorPriceNode.findOne,
      VendorResource.findOne,
    ] = originals;
  }
});

test('appointment reassignment rejects ineligible staff before mutating the appointment', async () => {
  const originals = [VendorResource.findOne, Enquiry.findOneAndUpdate];
  let updateCalled = false;
  VendorResource.findOne = () => queryResult(null);
  Enquiry.findOneAndUpdate = () => { updateCalled = true; return { lean: async () => null }; };

  try {
    const res = response();
    await controller.assignAppointmentStaff({
      params: { id: '692403a24d4d3a1b6a7f0ae8' },
      vendorWriteAuth: { vendorId: VENDOR_ID },
      body: { staffResourceId: RESOURCE_ID, version: 2 },
    }, res);
    assert.equal(res.statusCode, 400);
    assert.equal(res.payload.code, 'invalid_appointment_staff');
    assert.equal(updateCalled, false);
  } finally {
    [VendorResource.findOne, Enquiry.findOneAndUpdate] = originals;
  }
});

test('month summary returns active status counts without loading appointment details', async () => {
  const originalAggregate = Enquiry.aggregate;
  let pipeline;
  Enquiry.aggregate = async (value) => {
    pipeline = value;
    return [{ _id: '2026-11-05', total: 3, requested: 1, confirmed: 2 }];
  };
  try {
    const res = response();
    await controller.getMonthSummary({
      vendorWriteAuth: { vendorId: VENDOR_ID },
      query: { vendorId: VENDOR_ID, month: '2026-11' },
    }, res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.payload.timezone, 'Asia/Kolkata');
    assert.deepEqual(res.payload.days, [{ _id: '2026-11-05', total: 3, requested: 1, confirmed: 2 }]);
    assert.equal(pipeline[0].$match.vendorId, VENDOR_ID);
    assert.equal(pipeline[0].$match['appointment.status'].$ne, 'CANCELLED');
    assert.equal(pipeline[1].$group._id.$dateToString.timezone, 'Asia/Kolkata');
    assert.equal(JSON.stringify(pipeline).includes('customerName'), false);
  } finally {
    Enquiry.aggregate = originalAggregate;
  }
});

test('public appointment submission ignores protected fields and creates normalized requested appointment', async () => {
  const originals = [DummyVendor.findById, Vendor.findById, DummyCategory.findById, Category.findById];
  DummyVendor.findById = () => queryResult({ _id: VENDOR_ID, categoryId: CATEGORY_ID });
  Vendor.findById = () => queryResult(null);
  DummyCategory.findById = () => queryResult({
    _id: CATEGORY_ID,
    enquiryConfig: {
      enquiryType: 'appointment',
      fields: [
        { name: 'Name', labelOverride: 'Your Name', fieldType: 'text', required: true, enabled: true },
        { name: 'Appointment Time', fieldType: 'datetime-local', enabled: true },
      ],
    },
  });
  Category.findById = () => queryResult(null);

  try {
    const payload = await buildPublicEnquiryPayload({
      vendorId: VENDOR_ID,
      categoryId: CATEGORY_ID,
      phone: '+91 99999 99999',
      submissionKey: 'browser-submit-1',
      status: 'Completed',
      appointment: { status: 'COMPLETED', audit: 'client-controlled' },
      attributes: { 'Your Name': '  Test Customer ', 'Appointment Time': '2099-11-01T09:30' },
      meta: { enquiryType: 'appointment', protected: true, cartItems: [
        { itemId: 'service-1', name: 'Hair Cut', qty: 1 },
        { itemId: 'service-2', name: 'Hair Spa', qty: 1 },
      ] },
    });
    assert.equal(payload.status, 'Requested');
    assert.equal(payload.appointment.status, 'REQUESTED');
    assert.equal(payload.appointment.customerName, 'Test Customer');
    assert.equal(payload.appointment.startAt.toISOString(), '2099-11-01T04:00:00.000Z');
    assert.equal(payload.appointment.durationMinutes, 30);
    assert.equal(payload.appointment.endAt.toISOString(), '2099-11-01T04:30:00.000Z');
    assert.deepEqual(payload.appointment.services.map((service) => service.name), ['Hair Cut', 'Hair Spa']);
    assert.equal(payload.meta.protected, undefined);
    assert.equal(payload.appointment.history[0].actorType, 'PUBLIC');
  } finally {
    [DummyVendor.findById, Vendor.findById, DummyCategory.findById, Category.findById] = originals;
  }
});

test('public appointments cannot request an outside-hours override', async () => {
  await withPublicAppointmentConfig([
    { name: 'Appointment Time', fieldType: 'datetime-local', enabled: true },
  ], async () => {
    await assert.rejects(
      buildPublicEnquiryPayload(publicAppointmentBody({ allowOutsideBusinessHours: true })),
      (error) => error.code === 'appointment_override_not_allowed' && error.status === 403
    );
  });
});

test('public appointment resolves custom labels from configured canonical fields', async () => {
  await withPublicAppointmentConfig([
    { name: 'Name', labelOverride: 'Preferred Guest', fieldType: 'text', required: true, enabled: true },
    { name: 'Appointment Time', labelOverride: 'Preferred Time', fieldType: 'datetime-local', enabled: true },
  ], async () => {
    const payload = await buildPublicEnquiryPayload(publicAppointmentBody({
      attributes: { 'Preferred Guest': '  Anu Rao ', 'Preferred Time': '2099-11-01T09:30' },
    }));
    assert.equal(payload.appointment.customerName, 'Anu Rao');
    assert.equal(payload.appointment.startAt.toISOString(), '2099-11-01T04:00:00.000Z');
  });
});

test('public appointment allows optional or unconfigured customer names', async () => {
  const dateField = { name: 'Appointment Time', fieldType: 'datetime-local', enabled: true };
  for (const fields of [
    [{ name: 'Name', labelOverride: 'Your Name', fieldType: 'text', required: false, enabled: true }, dateField],
    [dateField],
  ]) {
    await withPublicAppointmentConfig(fields, async () => {
      const payload = await buildPublicEnquiryPayload(publicAppointmentBody());
      assert.equal(payload.appointment.customerName, '');
      assert.equal(payload.appointment.source, 'ONLINE');
      assert.equal(payload.appointment.status, 'REQUESTED');
    });
  }
});

test('public appointment preserves required-name and valid-phone validation', async () => {
  const fields = [
    { name: 'Name', labelOverride: 'Your Name', fieldType: 'text', required: true, enabled: true },
    { name: 'Appointment Time', fieldType: 'datetime-local', enabled: true },
  ];
  await withPublicAppointmentConfig(fields, async () => {
    await assert.rejects(
      buildPublicEnquiryPayload(publicAppointmentBody()),
      (error) => error.code === 'invalid_appointment_customer' && /name is required/i.test(error.message)
    );
    await assert.rejects(
      buildPublicEnquiryPayload(publicAppointmentBody({
        phone: '12345',
        attributes: { 'Your Name': 'Anu Rao', 'Appointment Time': '2099-11-01T09:30' },
      })),
      (error) => error.code === 'invalid_appointment_customer' && /10-digit phone/i.test(error.message)
    );
  });
});

test('new public ONLINE appointment remains visible through the vendor Calendar', async () => {
  const originalFind = Enquiry.find;
  await withPublicAppointmentConfig([
    { name: 'Appointment Time', fieldType: 'datetime-local', enabled: true },
  ], async () => {
    const payload = await buildPublicEnquiryPayload(publicAppointmentBody());
    const stored = new Enquiry(payload).toObject();
    let calendarQuery;
    Enquiry.find = (query) => {
      calendarQuery = query;
      return { sort() { return this; }, lean: async () => [stored] };
    };
    try {
      const res = response();
      await controller.listAppointments({
        vendorWriteAuth: { vendorId: VENDOR_ID },
        query: { vendorId: VENDOR_ID, date: '2099-11-01' },
      }, res);
      assert.equal(res.statusCode, 200);
      assert.equal(calendarQuery.vendorId, VENDOR_ID);
      assert.equal(res.payload.appointments[0].appointment.source, 'ONLINE');
      assert.equal(res.payload.appointments[0].appointment.status, 'REQUESTED');
    } finally {
      Enquiry.find = originalFind;
    }
  });
});

test('authenticated vendor Calendar booking still requires a customer name', async () => {
  const originals = [DummyVendor.findById, Enquiry.findOne];
  DummyVendor.findById = () => queryResult({ _id: VENDOR_ID, categoryId: CATEGORY_ID });
  Enquiry.findOne = () => ({ lean: async () => null });
  try {
    const res = response();
    await controller.createManualAppointment({
      vendorWriteAuth: { vendorId: VENDOR_ID },
      body: {
        submissionKey: 'manual-missing-name',
        customerName: '',
        phone: '9999999999',
        startAt: '2026-11-01T09:30',
        services: [{ itemId: '692403a24d4d3a1b6a7f0aeb', quantity: 1 }],
      },
    }, res);
    assert.equal(res.statusCode, 400);
    assert.equal(res.payload.code, 'invalid_appointment_customer');
  } finally {
    [DummyVendor.findById, Enquiry.findOne] = originals;
  }
});

test('authorized manual outside-hours booking records server-calculated duration, end time and override', async () => {
  const serviceId = '692403a24d4d3a1b6a7f0aeb';
  const originals = [DummyVendor.findById, Vendor.findById, Enquiry.findOne, Enquiry.create, VendorMenuNode.findOne, VendorPriceNode.findOne];
  let createdPayload;
  DummyVendor.findById = () => queryResult({
    _id: VENDOR_ID,
    categoryId: CATEGORY_ID,
    businessHours: [{ day: 'Sunday', hours: 'Closed' }],
  });
  Vendor.findById = () => queryResult(null);
  Enquiry.findOne = () => ({ lean: async () => null });
  Enquiry.create = async (payload) => { createdPayload = payload; return payload; };
  VendorMenuNode.findOne = () => queryResult({ _id: serviceId, name: 'Hair Cut', pathNames: ['Hair'] });
  VendorPriceNode.findOne = () => queryResult(null);
  try {
    const res = response();
    await controller.createManualAppointment({
      vendorWriteAuth: { authType: 'admin', vendorId: VENDOR_ID, admin: { id: 'admin-1' } },
      body: {
        submissionKey: 'manual-override-1', customerName: 'Anu Rao', phone: '9999999999',
        startAt: '2099-11-01T09:30', durationMinutes: 45,
        allowOutsideBusinessHours: true, outsideBusinessHoursReason: 'Owner confirmed',
        services: [{ itemId: serviceId, quantity: 1 }],
      },
    }, res);
    assert.equal(res.statusCode, 201);
    assert.equal(createdPayload.appointment.durationMinutes, 45);
    assert.equal(createdPayload.appointment.endAt.toISOString(), '2099-11-01T04:45:00.000Z');
    assert.equal(createdPayload.appointment.schedulingOverride.outsideBusinessHours, true);
    assert.equal(createdPayload.appointment.schedulingOverride.actorType, 'ADMIN');
  } finally {
    [DummyVendor.findById, Vendor.findById, Enquiry.findOne, Enquiry.create, VendorMenuNode.findOne, VendorPriceNode.findOne] = originals;
  }
});

test('rescheduling recalculates end time and preserves optimistic version matching', async () => {
  const originals = [DummyVendor.findById, Vendor.findById, Enquiry.findOne, Enquiry.findOneAndUpdate];
  let updateFilter;
  let updateDocument;
  DummyVendor.findById = () => queryResult({ _id: VENDOR_ID, categoryId: CATEGORY_ID, businessHours: [] });
  Vendor.findById = () => queryResult(null);
  Enquiry.findOne = () => queryResult({
    appointment: {
      startAt: new Date('2099-11-01T04:00:00.000Z'),
      endAt: null,
      durationMinutes: null,
      status: 'CONFIRMED',
      staffResourceId: RESOURCE_ID,
      staffNameSnapshot: 'Historical Staff',
    },
  });
  Enquiry.findOneAndUpdate = (filter, update) => {
    updateFilter = filter;
    updateDocument = update;
    return { lean: async () => ({ _id: 'appointment-1' }) };
  };
  try {
    const res = response();
    await controller.rescheduleAppointment({
      params: { id: '692403a24d4d3a1b6a7f0ae7' },
      vendorWriteAuth: { authType: 'vendor', vendorId: VENDOR_ID, customerId: 'owner-1' },
      body: { startAt: '2099-11-01T10:00', durationMinutes: 60, version: 4 },
    }, res);
    assert.equal(res.statusCode, 200);
    assert.equal(updateFilter['appointment.version'], 4);
    assert.equal(updateDocument.$set['appointment.durationMinutes'], 60);
    assert.equal(updateDocument.$set['appointment.endAt'].toISOString(), '2099-11-01T05:30:00.000Z');
    assert.equal(updateDocument.$set['appointment.staffResourceId'], undefined);
    assert.equal(updateDocument.$set['appointment.staffNameSnapshot'], undefined);
    assert.equal(updateDocument.$push['appointment.history'].previousDurationMinutes, 30);
  } finally {
    [DummyVendor.findById, Vendor.findById, Enquiry.findOne, Enquiry.findOneAndUpdate] = originals;
  }
});

test('manual appointments resolve and persist multiple distinct canonical services', async () => {
  const serviceOneId = '692403a24d4d3a1b6a7f0aeb';
  const serviceTwoId = '692403a24d4d3a1b6a7f0aec';
  const originalMenuFindOne = VendorMenuNode.findOne;
  const originalPriceFindOne = VendorPriceNode.findOne;
  const records = {
    [serviceOneId]: { _id: serviceOneId, name: 'Hair Cut', pathNames: ['Hair', 'Cuts'] },
    [serviceTwoId]: { _id: serviceTwoId, name: 'Hair Spa', pathNames: ['Hair', 'Treatments'] },
  };
  VendorMenuNode.findOne = ({ _id }) => queryResult(records[String(_id)] || null);
  VendorPriceNode.findOne = () => queryResult(null);

  try {
    const services = await resolveCanonicalServices(VENDOR_ID, [
      { itemId: serviceOneId, quantity: 1 },
      { itemId: serviceTwoId, quantity: 1 },
    ]);
    assert.deepEqual(services.map((service) => service.name), ['Hair Cut', 'Hair Spa']);

    const appointment = new Enquiry({
      vendorId: VENDOR_ID,
      categoryId: CATEGORY_ID,
      appointment: {
        source: 'MANUAL', startAt: new Date(), status: 'CONFIRMED', services,
      },
    });
    assert.equal(appointment.validateSync(), undefined);
    assert.deepEqual(appointment.appointment.services.map((service) => service.name), ['Hair Cut', 'Hair Spa']);

    const single = await resolveCanonicalServices(VENDOR_ID, [{ itemId: serviceOneId, quantity: 1 }]);
    assert.equal(single.length, 1);
    await assert.rejects(
      resolveCanonicalServices(VENDOR_ID, [{ itemId: serviceOneId }, { itemId: serviceOneId }]),
      (error) => error.code === 'duplicate_appointment_service'
    );
  } finally {
    VendorMenuNode.findOne = originalMenuFindOne;
    VendorPriceNode.findOne = originalPriceFindOne;
  }
});

test('only newly created appointment records receive appointment data and duplicate protection', () => {
  const historical = new Enquiry({ vendorId: VENDOR_ID, categoryId: CATEGORY_ID, status: 'New' });
  assert.equal(historical.appointment, undefined);
  const indexes = Enquiry.schema.indexes();
  assert.ok(indexes.some(([keys, options]) => keys['appointment.startAt'] === 1 && options.partialFilterExpression));
  assert.ok(indexes.some(([keys, options]) => keys['appointment.submissionKey'] === 1 && options.unique));
});

test('concurrent appointment updates fail with a version conflict instead of overwriting', async () => {
  const originalFindOne = Enquiry.findOne;
  const originalFindOneAndUpdate = Enquiry.findOneAndUpdate;
  Enquiry.findOne = () => queryResult({ appointment: { status: 'REQUESTED', version: 2 } });
  Enquiry.findOneAndUpdate = () => ({ lean: async () => null });
  try {
    const res = response();
    await controller.updateAppointmentStatus({
      params: { id: '692403a24d4d3a1b6a7f0ae7' },
      vendorWriteAuth: { vendorId: VENDOR_ID },
      body: { status: 'CONFIRMED', version: 2 },
    }, res);
    assert.equal(res.statusCode, 409);
    assert.equal(res.payload.code, 'appointment_version_conflict');
  } finally {
    Enquiry.findOne = originalFindOne;
    Enquiry.findOneAndUpdate = originalFindOneAndUpdate;
  }
});

test('enquiry and calendar routes require existing vendor ownership or admin authentication', () => {
  const source = fs.readFileSync(path.join(__dirname, '../routes/enquiryRoutes.js'), 'utf8');
  assert.match(source, /router\.get\('\/', requireEnquiryListAccess/);
  assert.match(source, /appointments', requireAppointmentListAccess/);
  assert.match(source, /appointments\/month-summary', requireAppointmentListAccess/);
  assert.match(source, /appointments\/:id\/status'[\s\S]*requireOwnedDocumentVendorAccess\(Enquiry\)/);
  assert.match(source, /router\.put\('\/:id\/status', requireOwnedDocumentVendorAccess\(Enquiry\)/);
  assert.match(source, /router\.post\('\/', publicEnquiryLimiter, async/);
  assert.match(source, /router\.get\('\/appointments\/availability', publicAvailabilityLimiter/);
  assert.doesNotMatch(source, /router\.get\('\/appointments\/availability', publicEnquiryLimiter/);
});

test('vendor authorization rejects missing and cross-vendor sessions and accepts owned vendor', async () => {
  const otherVendorId = '692403a24d4d3a1b6a7f0ae8';
  const customerId = '692403a24d4d3a1b6a7f0ae9';
  const originalFindOne = Session.findOne;
  const originalDummyExists = DummyVendor.exists;
  const originalVendorExists = Vendor.exists;
  const originalJwtSecret = process.env.JWT_SECRET;
  const secret = process.env.JWT_SECRET || 'dev_jwt_secret_change_me';
  process.env.JWT_SECRET = secret;
  const token = jwt.sign({ customerId, vendorId: VENDOR_ID }, secret);
  Session.findOne = () => ({ sort: () => ({ lean: async () => ({
    _id: '692403a24d4d3a1b6a7f0aea',
    expiryTime: new Date(Date.now() + 60_000),
    isActive: true,
  }) }) });
  DummyVendor.exists = async () => ({ _id: VENDOR_ID });
  Vendor.exists = async () => null;

  try {
    const middleware = requireVendorAccessFromExistingAuth((req) => req.query.vendorId);
    const missing = await runMiddleware(middleware, { headers: {}, body: {}, query: { vendorId: VENDOR_ID } });
    assert.equal(missing.res.statusCode, 401);
    assert.equal(missing.nextCalled, false);

    const crossVendor = await runMiddleware(middleware, {
      headers: { authorization: `Bearer ${token}` }, body: {}, query: { vendorId: otherVendorId },
    });
    assert.equal(crossVendor.res.statusCode, 403);
    assert.equal(crossVendor.res.payload.code, 'vendor_mismatch');

    const owned = await runMiddleware(middleware, {
      headers: { authorization: `Bearer ${token}` }, body: {}, query: { vendorId: VENDOR_ID },
    });
    assert.equal(owned.nextCalled, true);
    assert.equal(owned.res.statusCode, 200);
  } finally {
    Session.findOne = originalFindOne;
    DummyVendor.exists = originalDummyExists;
    Vendor.exists = originalVendorExists;
    if (originalJwtSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = originalJwtSecret;
  }
});

test('every existing protected Enquiries consumer now supplies its established authentication token', () => {
  const repoRoot = path.resolve(__dirname, '../..');
  const vendorDashboard = fs.readFileSync(path.join(repoRoot, 'vendorpreview/app/components/dashboard/EnquiriesDashboard.jsx'), 'utf8');
  const vendorProfile = fs.readFileSync(path.join(repoRoot, 'vendorpreview/app/Profile/Profile.jsx'), 'utf8');
  const legacyPreview = fs.readFileSync(path.join(repoRoot, 'preview-site/pages/preview/[vendorId]/[categoryId].jsx'), 'utf8');
  const adminList = fs.readFileSync(path.join(repoRoot, 'frontend/src/pages/EnquiriesPage.jsx'), 'utf8');
  const adminVendor = fs.readFileSync(path.join(repoRoot, 'frontend/src/pages/DummyVendorCategoriesDetailPage.jsx'), 'utf8');

  assert.match(vendorDashboard, /getVendorAuthHeaders\(vendorId\)/);
  assert.match(vendorProfile, /getVendorAuthHeaders\(vendorId\)/);
  assert.match(legacyPreview, /headers: getPreviewAuthHeaders\(\)/);
  assert.match(legacyPreview, /"Content-Type": "application\/json", \.\.\.getPreviewAuthHeaders\(\)/);
  assert.match(adminList, /API\.get\("\/api\/enquiries"\)/);
  assert.match(adminVendor, /Authorization: `Bearer \$\{token\}`/);
});
