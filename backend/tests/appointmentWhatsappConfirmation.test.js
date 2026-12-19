const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const {
  APPOINTMENT_TEMPLATE_VARIABLES,
  normalizeWhatsAppAppointmentConfig,
  validateWhatsAppAppointmentConfig,
} = require("../utils/whatsappAppointmentConfig");
const {
  buildAppointmentConfirmationOperationId,
  buildTemplateData,
  formatAppointmentDateTime,
  resolveAppointmentSender,
  sendAppointmentConfirmation,
} = require("../services/appointmentWhatsappConfirmationService");
const {
  processAppointmentConfirmationDeliveryStatuses,
} = require("../services/metaWhatsappWebhookService");
const { getMasterTemplate } = require("../services/whatsappTemplates/masterTemplateLibrary");
const {
  deductWhatsAppForAppointmentConfirmation,
} = require("../services/vendorWalletService");

const backendRoot = path.resolve(__dirname, "..");
const vendor = {
  _id: "vendor_1",
  businessName: "Test Salon",
  phone: "9876500000",
  whatsappBusiness: {},
};

function setDotted(target, values) {
  for (const [key, value] of Object.entries(values || {})) {
    const parts = key.split(".");
    let cursor = target;
    for (const part of parts.slice(0, -1)) {
      cursor[part] = cursor[part] || {};
      cursor = cursor[part];
    }
    cursor[parts.at(-1)] = value;
  }
}

function createHarness() {
  const record = {
    _id: "appointment_1",
    vendorId: "vendor_1",
    phone: "9876543210",
    serviceName: "Hair Cut",
    appointment: {
      status: "CONFIRMED",
      customerName: "Anita",
      startAt: new Date("2026-12-19T10:00:00.000Z"),
      services: [
        { name: "Hair Cut", quantity: 1 },
        { name: "Hair Spa", quantity: 2 },
      ],
    },
    meta: {},
  };
  return {
    record,
    Model: {
      findOneAndUpdate() {
        if (record.meta.appointmentConfirmationWhatsappOperationId) {
          return { lean: async () => null };
        }
        const update = arguments[1];
        setDotted(record, update.$set);
        return { lean: async () => record };
      },
      findById() {
        return { lean: async () => record };
      },
      async updateOne(filter, update) {
        const required = filter["meta.appointmentConfirmationWhatsappDeliveryStatus"];
        if (typeof required === "string" && required !== record.meta.appointmentConfirmationWhatsappDeliveryStatus) {
          return { matchedCount: 0 };
        }
        setDotted(record, update.$set);
        return { matchedCount: 1 };
      },
    },
  };
}

function dependencies(harness, overrides = {}) {
  return {
    EnquiryModel: harness.Model,
    DummyVendorModel: { findById: () => ({ lean: async () => vendor }) },
    VendorModel: { findById: () => ({ lean: async () => null }) },
    getAppointmentConfig: async () => ({
      configured: true,
      templateName: "appointment_confirmation",
      language: "en",
      bodyVariables: APPOINTMENT_TEMPLATE_VARIABLES,
    }),
    getCentralConfig: async () => ({ enabled: true }),
    hasAvailableWhatsAppBalance: async () => true,
    resolveSender: () => ({ provider: "ynot_meta" }),
    metaConfig: { ynotPhoneNumberId: "ynot_phone", systemUserAccessToken: "token" },
    deductWallet: async () => {},
    ...overrides,
  };
}

test("appointment template configuration defaults safely but is not active until saved", () => {
  const config = normalizeWhatsAppAppointmentConfig();
  assert.equal(config.configured, false);
  assert.equal(config.templateName, "appointment_confirmation");
  assert.deepEqual(config.bodyVariables, APPOINTMENT_TEMPLATE_VARIABLES);
  assert.equal(validateWhatsAppAppointmentConfig(config).ok, true);
  assert.equal(validateWhatsAppAppointmentConfig({ templateName: "appointment_confirmation" }).ok, false);
  assert.equal(validateWhatsAppAppointmentConfig({ ...config, bodyVariables: ["customerName"] }).ok, false);
  assert.equal(validateWhatsAppAppointmentConfig({ ...config, bodyVariables: [...APPOINTMENT_TEMPLATE_VARIABLES.slice(0, 5), "customerName"] }).ok, false);
  assert.equal(validateWhatsAppAppointmentConfig({ ...config, templateName: "Invalid Name" }).ok, false);
});

test("master appointment template has the approved expected six-variable contract", () => {
  const template = getMasterTemplate("APPOINTMENT_CONFIRMATION");
  assert.equal(template.metaTemplateName, "appointment_confirmation");
  assert.equal(template.metaCategory, "UTILITY");
  assert.equal(template.language, "en");
  assert.equal(template.components.find((item) => item.type === "HEADER").text, "Appointment Confirmed");
  assert.equal(template.variables.length, 6);
  assert.equal(template.components.find((item) => item.type === "BODY").example.body_text[0].length, 6);
});

test("appointment data uses one message, multiple services and IST formatting", () => {
  const harness = createHarness();
  const data = buildTemplateData({ appointment: harness.record, vendor });
  assert.equal(data.customerName, "Anita");
  assert.equal(data.businessName, "Test Salon");
  assert.equal(data.appointmentServices, "Hair Cut, Hair Spa x2");
  assert.equal(data.businessContactNumber, "9876500000");
  assert.deepEqual(formatAppointmentDateTime("2026-12-19T10:00:00.000Z"), {
    date: "19 Dec 2026",
    time: "3:30 pm",
  });
});

test("confirmed appointment sends once with configured variable order and deducts once", async () => {
  const harness = createHarness();
  let sends = 0;
  let deductions = 0;
  let request;
  const deps = dependencies(harness, {
    sendMetaTemplateMessage: async (payload) => {
      sends += 1;
      request = payload;
      return { messages: [{ id: "wamid.appointment.1" }] };
    },
    deductWallet: async () => { deductions += 1; },
  });
  const first = await sendAppointmentConfirmation(harness.record._id, deps);
  const duplicate = await sendAppointmentConfirmation(harness.record._id, deps);
  assert.equal(first.status, "accepted");
  assert.equal(duplicate.duplicate, true);
  assert.equal(sends, 1);
  assert.equal(deductions, 1);
  assert.equal(request.templateName, "appointment_confirmation");
  assert.equal(request.languageCode, "en");
  assert.deepEqual(request.bodyParameters, [
    "Anita", "Test Salon", "Hair Cut, Hair Spa x2", "19 Dec 2026", "3:30 pm", "9876500000",
  ]);
  assert.equal(harness.record.meta.appointmentConfirmationWhatsappDeliveryStatus, "ACCEPTED");
  assert.equal(buildAppointmentConfirmationOperationId("abc"), "appointment:abc:confirmation:v1");
});

test("concurrent confirmation attempts are atomically claimed once", async () => {
  const harness = createHarness();
  let sends = 0;
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const deps = dependencies(harness, {
    sendMetaTemplateMessage: async () => {
      sends += 1;
      await gate;
      return { messages: [{ id: "wamid.concurrent" }] };
    },
  });
  const first = sendAppointmentConfirmation(harness.record._id, deps);
  const second = sendAppointmentConfirmation(harness.record._id, deps);
  release();
  const results = await Promise.all([first, second]);
  assert.equal(sends, 1);
  assert.equal(results.filter((item) => item.duplicate).length, 1);
});

test("disabled, unconfigured and insufficient-balance sends are skipped without charging", async () => {
  for (const scenario of ["disabled", "unconfigured", "balance"]) {
    const harness = createHarness();
    let sends = 0;
    let deductions = 0;
    const deps = dependencies(harness, {
      getCentralConfig: async () => ({ enabled: scenario !== "disabled" }),
      getAppointmentConfig: async () => ({
        configured: scenario !== "unconfigured",
        templateName: "appointment_confirmation",
        language: "en",
        bodyVariables: APPOINTMENT_TEMPLATE_VARIABLES,
      }),
      hasAvailableWhatsAppBalance: async () => scenario !== "balance",
      sendMetaTemplateMessage: async () => { sends += 1; return { messages: [{ id: "unexpected" }] }; },
      deductWallet: async () => { deductions += 1; },
    });
    const result = await sendAppointmentConfirmation(harness.record._id, deps);
    assert.equal(result.status, "skipped");
    assert.equal(sends, 0);
    assert.equal(deductions, 0);
  }
});

test("Meta failures are isolated and uncertain outcomes block duplicate sends", async () => {
  const harness = createHarness();
  const error = new Error("network timeout");
  error.code = "ETIMEDOUT";
  error.metaRequestAttempted = true;
  error.metaOutcomeUnknown = true;
  const result = await sendAppointmentConfirmation(harness.record._id, dependencies(harness, {
    sendMetaTemplateMessage: async () => { throw error; },
  }));
  assert.equal(result.status, "uncertain");
  assert.equal(harness.record.meta.appointmentConfirmationWhatsappDeliveryStatus, "UNKNOWN");
  const duplicate = await sendAppointmentConfirmation(harness.record._id, dependencies(harness));
  assert.equal(duplicate.duplicate, true);
});

test("sender resolution never silently falls back from selected vendor Meta", () => {
  const env = {
    WHATSAPP_VENDOR_META_BILL_ROUTING_ENABLED: "true",
    YNOT_META_DEFAULT_BILLING_ENABLED: "true",
  };
  assert.equal(resolveAppointmentSender({
    vendor: { whatsappBusiness: { provider: "meta", enabled: true } },
    env,
  }).reason, "vendor_meta_appointment_template_not_ready");
  assert.equal(resolveAppointmentSender({ vendor: { whatsappBusiness: {} }, env }).provider, "ynot_meta");
});

test("appointment webhook updates delivery state idempotently", async () => {
  let captured;
  const results = await processAppointmentConfirmationDeliveryStatuses({
    phoneNumberId: "ynot_phone",
    value: { statuses: [{ id: "wamid.appointment.1", status: "delivered" }] },
  }, {
    EnquiryModel: {
      async updateOne(filter, update) {
        captured = { filter, update };
        return { matchedCount: 1 };
      },
    },
  });
  assert.equal(results[0].updated, true);
  assert.equal(captured.filter["meta.appointmentConfirmationWhatsappSenderPhoneNumberId"], "ynot_phone");
  assert.equal(captured.update.$set["meta.appointmentConfirmationWhatsappDeliveryStatus"], "DELIVERED");
});

test("appointment wallet deduction is transactional and exactly once for either Meta sender", async () => {
  let walletUpdates = 0;
  let ledgerCreates = 0;
  const appointment = {
    meta: {
      appointmentConfirmationWhatsappProvider: "vendor_meta",
      appointmentConfirmationWhatsappDeliveryStatus: "ACCEPTED",
      appointmentConfirmationWhatsappWalletDeductedAt: null,
    },
    markModified() {},
    async save() {},
  };
  const session = {
    async withTransaction(callback) { await callback(); },
    async endSession() {},
  };
  const args = {
    vendorId: "vendor_1",
    enquiryId: "appointment_1",
    operationId: "appointment:appointment_1:confirmation:v1",
    dependencies: {
      startSession: async () => session,
      EnquiryModel: { findOne: () => ({ session: async () => appointment }) },
      WalletModel: {
        async findOneAndUpdate() { walletUpdates += 1; return { whatsappBalance: 4 }; },
      },
      LedgerModel: { async create(rows) {
        ledgerCreates += 1;
        assert.equal(rows[0].type, "ENQUIRY_MESSAGE");
      } },
    },
  };
  await deductWhatsAppForAppointmentConfirmation(args);
  await deductWhatsAppForAppointmentConfirmation(args);
  assert.equal(walletUpdates, 1);
  assert.equal(ledgerCreates, 1);
  assert.equal(
    appointment.meta.appointmentConfirmationWhatsappWalletReference,
    "appointment:appointment_1:confirmation:v1"
  );
});

test("appointment triggers are limited to manual creation and first requested confirmation", () => {
  const source = fs.readFileSync(path.join(backendRoot, "controllers/appointmentController.js"), "utf8");
  assert.match(source, /Enquiry\.create\(payload\);\s*if \(appointment\?\._id\) scheduleAppointmentConfirmation\(appointment\._id\)/);
  assert.match(source, /fromStatus === 'REQUESTED' && nextStatus === 'CONFIRMED'/);
  const triggerCount = (source.match(/scheduleAppointmentConfirmation\(/g) || []).length;
  assert.equal(triggerCount, 2);
});

test("appointment AppConfig routes require Admin authorization and remain independent", () => {
  const source = fs.readFileSync(path.join(backendRoot, "routes/appConfigRoutes.js"), "utf8");
  assert.match(source, /router\.get\("\/whatsapp-appointment", requireAdminAuth/);
  assert.match(source, /router\.post\("\/whatsapp-appointment", requireAdminAuth/);
  assert.match(source, /key: "whatsAppAppointmentConfig"/);
  assert.match(source, /key: "whatsAppBillingConfig"/);
});

test("appointment template provisioning preserves active vendor billing configuration", () => {
  const source = fs.readFileSync(
    path.join(backendRoot, "controllers/vendorWhatsappBusinessController.js"),
    "utf8"
  );
  const preservationChecks = source.match(
    /enabled: template\.key === "BILL_STANDARD" \? false : config\.enabled === true/g
  ) || [];
  assert.equal(preservationChecks.length, 2);
  assert.match(source, /if \(template\.metaTemplateName\) return template\.metaTemplateName/);
});
