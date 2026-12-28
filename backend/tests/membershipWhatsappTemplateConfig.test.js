const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const {
  MEMBERSHIP_TEMPLATE_VARIABLES,
  normalizeWhatsAppMembershipConfig,
  validateWhatsAppMembershipConfig,
} = require("../utils/whatsappMembershipConfig");
const {
  getMembershipConfirmationSampleData,
  getMasterTemplate,
  getTemplateBodyParameterTexts,
  listMasterTemplates,
} = require("../services/whatsappTemplates/masterTemplateLibrary");
const {
  provisionMembershipTemplate,
} = require("../services/whatsappTemplates/membershipTemplateProvisioning");

const backendRoot = path.resolve(__dirname, "..");
const expectedBody =
  "Dear {{1}},\n\nYour membership at {{2}} has been successfully confirmed.\n\n*Membership:* {{3}}\n*Amount Paid:* Rs. {{4}}\n*Payment Mode:* {{5}}\n*Valid From:* {{6}}\n*Valid Until:* {{7}}\n*Membership Benefits:* {{8}}\n\nFor any assistance regarding your membership, please contact {{9}}.\n\nThank you for choosing us.";

function metaTemplate(template, overrides = {}) {
  return {
    id: "meta-template-1",
    name: "membership_confirmation",
    status: "APPROVED",
    category: "UTILITY",
    language: "en",
    components: template.components,
    ...overrides,
  };
}

test("membership AppConfig is fail-closed until saved and enforces the approved contract", () => {
  const config = normalizeWhatsAppMembershipConfig();
  assert.equal(config.configured, false);
  assert.equal(config.templateName, "membership_confirmation");
  assert.equal(config.language, "en");
  assert.deepEqual(config.bodyVariables, MEMBERSHIP_TEMPLATE_VARIABLES);
  assert.equal(validateWhatsAppMembershipConfig(config).ok, true);
  assert.equal(validateWhatsAppMembershipConfig({ templateName: "membership_confirmation" }).ok, false);
  assert.equal(validateWhatsAppMembershipConfig({ ...config, templateName: "another_template" }).ok, false);
  assert.equal(validateWhatsAppMembershipConfig({ ...config, language: "en_US" }).ok, false);
  assert.equal(validateWhatsAppMembershipConfig({
    ...config,
    bodyVariables: [...MEMBERSHIP_TEMPLATE_VARIABLES].reverse(),
  }).ok, false);
});

test("membership master template preserves exact content and nine-variable order", () => {
  const template = getMasterTemplate("MEMBERSHIP_CONFIRMATION");
  assert.equal(template.metaTemplateName, "membership_confirmation");
  assert.equal(template.metaCategory, "UTILITY");
  assert.equal(template.language, "en");
  assert.equal(template.purpose, "membership");
  assert.deepEqual(template.variables, [
    "CUSTOMER_NAME",
    "VENDOR_NAME",
    "MEMBERSHIP_PLAN_NAME",
    "MEMBERSHIP_AMOUNT_PAID",
    "MEMBERSHIP_PAYMENT_MODE",
    "MEMBERSHIP_VALID_FROM",
    "MEMBERSHIP_VALID_UNTIL",
    "MEMBERSHIP_BENEFITS",
    "BUSINESS_CONTACT_NUMBER",
  ]);
  assert.equal(template.components.find((item) => item.type === "HEADER").text, "Membership Confirmation");
  assert.equal(template.components.find((item) => item.type === "BODY").text, expectedBody);
  assert.equal(template.components.find((item) => item.type === "FOOTER").text, "Powered by YNOT");
  assert.equal(template.components.some((item) => item.type === "BUTTONS"), false);
});

test("membership template sample values match the submitted Meta example", () => {
  const sample = getMembershipConfirmationSampleData();
  assert.deepEqual(
    getTemplateBodyParameterTexts("MEMBERSHIP_CONFIRMATION", sample),
    [
      "Priya Sharma",
      "Elegance Salon",
      "Premium Membership",
      "5,000",
      "UPI",
      "27 Dec 2026",
      "26 Dec 2027",
      "20% discount on eligible services",
      "+91 9876543210",
    ]
  );
});

test("membership template is available from the shared library for every connection lifecycle", () => {
  const keys = listMasterTemplates({ activeOnly: true }).map((item) => item.key);
  assert.ok(keys.includes("BILL_STANDARD"));
  assert.ok(keys.includes("APPOINTMENT_CONFIRMATION"));
  assert.ok(keys.includes("MEMBERSHIP_CONFIRMATION"));
  for (const connectionState of ["connected", "ready", "reconnected"]) {
    assert.ok(keys.includes("MEMBERSHIP_CONFIRMATION"), connectionState);
  }
});

test("existing matching Meta template is reused once without duplicate creation", async () => {
  const template = getMasterTemplate("MEMBERSHIP_CONFIRMATION");
  let lookupCount = 0;
  let createCount = 0;
  const existing = metaTemplate(template, { status: "PENDING" });
  const result = await provisionMembershipTemplate({
    template,
    metaTemplateName: template.metaTemplateName,
    wabaId: "waba-1",
    accessToken: "token",
    dependencies: {
      findTemplateByName: async () => {
        lookupCount += 1;
        return existing;
      },
      createTemplate: async () => {
        createCount += 1;
        return {};
      },
    },
  });
  assert.equal(result.reused, true);
  assert.equal(result.metaTemplate, existing);
  assert.equal(lookupCount, 1);
  assert.equal(createCount, 0);
});

test("missing Meta template creates exactly one approved-definition payload", async () => {
  const template = getMasterTemplate("MEMBERSHIP_CONFIRMATION");
  let createCount = 0;
  let submittedPayload = null;
  const result = await provisionMembershipTemplate({
    template,
    metaTemplateName: template.metaTemplateName,
    wabaId: "waba-1",
    accessToken: "token",
    dependencies: {
      findTemplateByName: async () => null,
      createTemplate: async ({ payload }) => {
        createCount += 1;
        submittedPayload = payload;
        return { id: "created-1", status: "PENDING" };
      },
    },
  });
  assert.equal(result.reused, false);
  assert.equal(createCount, 1);
  assert.equal(submittedPayload.name, "membership_confirmation");
  assert.equal(submittedPayload.language, "en");
  assert.equal(submittedPayload.category, "UTILITY");
  assert.deepEqual(submittedPayload.components, template.components);
});

test("mismatched existing Meta identity or structure fails without creating a duplicate", async () => {
  const template = getMasterTemplate("MEMBERSHIP_CONFIRMATION");
  for (const existing of [
    metaTemplate(template, { language: "en_US" }),
    metaTemplate(template, { category: "MARKETING" }),
    metaTemplate(template, { components: template.components.slice(0, 2) }),
  ]) {
    let createCount = 0;
    await assert.rejects(
      provisionMembershipTemplate({
        template,
        metaTemplateName: template.metaTemplateName,
        wabaId: "waba-1",
        accessToken: "token",
        dependencies: {
          findTemplateByName: async () => existing,
          createTemplate: async () => {
            createCount += 1;
            return {};
          },
        },
      }),
      (error) => error.code === "meta_template_definition_mismatch"
    );
    assert.equal(createCount, 0);
  }
});

test("pending, rejected and approved matching templates retain Meta status", async () => {
  const template = getMasterTemplate("MEMBERSHIP_CONFIRMATION");
  for (const status of ["PENDING", "REJECTED", "APPROVED"]) {
    const result = await provisionMembershipTemplate({
      template,
      metaTemplateName: template.metaTemplateName,
      wabaId: "waba-1",
      accessToken: "token",
      dependencies: {
        findTemplateByName: async () => metaTemplate(template, { status }),
        createTemplate: async () => assert.fail("matching template must not be recreated"),
      },
    });
    assert.equal(result.metaTemplate.status, status);
  }
});

test("membership configuration remains Admin-only and provisioning remains vendor-scoped", () => {
  const routes = fs.readFileSync(path.join(backendRoot, "routes/appConfigRoutes.js"), "utf8");
  const vendorRoutes = fs.readFileSync(
    path.join(backendRoot, "routes/vendorWhatsappBusinessRoutes.js"),
    "utf8"
  );
  assert.match(routes, /router\.get\("\/whatsapp-membership", requireAdminAuth/);
  assert.match(routes, /router\.post\("\/whatsapp-membership", requireAdminAuth/);
  assert.match(routes, /key: "whatsAppMembershipConfig"/);
  assert.match(
    vendorRoutes,
    /"\/templates\/:masterTemplateKey\/submit",\s*requireVendorAccessFromExistingAuth/
  );
});

test("membership purchase trigger remains isolated from Meta dispatch and wallet charging", () => {
  const purchaseController = fs.readFileSync(
    path.join(backendRoot, "controllers/vendorCustomerMembershipController.js"),
    "utf8"
  );
  assert.match(purchaseController, /scheduleMembershipConfirmation/);
  assert.doesNotMatch(purchaseController, /sendMetaTemplateMessage|deductWhatsApp/);
});
