const TEMPLATE_PURPOSES = {
  BILLING: "billing",
  APPOINTMENT: "appointment",
  MARKETING: "marketing",
};

const META_TEMPLATE_CATEGORIES = {
  UTILITY: "UTILITY",
  MARKETING: "MARKETING",
};

const YNOT_TEMPLATE_VARIABLES = {
  VENDOR_NAME: {
    key: "VENDOR_NAME",
    displayName: "Vendor Name",
    description: "Business name shown to the customer.",
    sourceField: "vendorName",
  },
  CUSTOMER_NAME: {
    key: "CUSTOMER_NAME",
    displayName: "Customer Name",
    description: "Customer name from the billing record.",
    sourceField: "customerName",
  },
  BILL_AMOUNT: {
    key: "BILL_AMOUNT",
    displayName: "Bill Amount",
    description: "Original bill amount before point redemption.",
    sourceField: "billAmount",
  },
  POINTS_EARNED: {
    key: "POINTS_EARNED",
    displayName: "Points Earned",
    description: "Loyalty points earned from the bill.",
    sourceField: "earned",
  },
  POINTS_REDEEMED: {
    key: "POINTS_REDEEMED",
    displayName: "Points Redeemed",
    description: "Loyalty points redeemed on the bill.",
    sourceField: "redeemed",
  },
  FINAL_PAID: {
    key: "FINAL_PAID",
    displayName: "Final Paid",
    description: "Final paid amount after redemption.",
    sourceField: "finalPaid",
  },
  LOYALTY_BALANCE: {
    key: "LOYALTY_BALANCE",
    displayName: "Loyalty Balance",
    description: "Customer loyalty balance after the bill.",
    sourceField: "balance",
  },
  BILL_URL: {
    key: "BILL_URL",
    displayName: "Bill URL",
    description: "Public bill details link.",
    sourceField: "billUrl",
  },
  GOOGLE_URL: {
    key: "GOOGLE_URL",
    displayName: "Google URL",
    description: "Vendor Google profile or review link.",
    sourceField: "googleUrl",
  },
  INSTAGRAM_URL: {
    key: "INSTAGRAM_URL",
    displayName: "Instagram URL",
    description: "Vendor Instagram profile link.",
    sourceField: "instagramUrl",
  },
  OFFER_TEXT: {
    key: "OFFER_TEXT",
    displayName: "Offer Text",
    description: "YNOT-controlled offer message.",
    sourceField: "offerText",
  },
  VALID_UNTIL: {
    key: "VALID_UNTIL",
    displayName: "Valid Until",
    description: "Offer or reminder expiry date.",
    sourceField: "validUntil",
  },
  SERVICE_NAME: {
    key: "SERVICE_NAME",
    displayName: "Service Name",
    description: "Service or package name.",
    sourceField: "serviceName",
  },
  APPOINTMENT_SERVICES: {
    key: "APPOINTMENT_SERVICES",
    displayName: "Appointment Services",
    description: "Confirmed services included in the appointment.",
    sourceField: "appointmentServices",
  },
  APPOINTMENT_DATE: {
    key: "APPOINTMENT_DATE",
    displayName: "Appointment Date",
    description: "Appointment date formatted in IST.",
    sourceField: "appointmentDate",
  },
  APPOINTMENT_TIME: {
    key: "APPOINTMENT_TIME",
    displayName: "Appointment Time",
    description: "Appointment time formatted in IST.",
    sourceField: "appointmentTime",
  },
  BUSINESS_CONTACT_NUMBER: {
    key: "BUSINESS_CONTACT_NUMBER",
    displayName: "Business Contact Number",
    description: "Business phone number for appointment changes.",
    sourceField: "businessContactNumber",
  },
};

const MASTER_TEMPLATES = {
  BILL_STANDARD: {
    key: "BILL_STANDARD",
    displayName: "Standard Bill",
    description: "Utility billing message with bill amount, loyalty points, final paid amount, balance, and bill link.",
    purpose: TEMPLATE_PURPOSES.BILLING,
    metaCategory: META_TEMPLATE_CATEGORIES.UTILITY,
    language: "en",
    version: 1,
    active: true,
    variables: [
      "VENDOR_NAME",
      "BILL_AMOUNT",
      "POINTS_EARNED",
      "POINTS_REDEEMED",
      "FINAL_PAID",
      "LOYALTY_BALANCE",
      "BILL_URL",
    ],
    components: [
      {
        type: "BODY",
        text:
          "Hello,\n\nThank you for visiting {{1}}.\n\nBill Amount: ₹{{2}}\nPoints Earned: {{3}}\nPoints Redeemed: {{4}}\nFinal Paid: ₹{{5}}\n\nYour current loyalty balance is {{6}} points.\n\nTo view your bill, use the following link:\n{{7}}\n\nWe look forward to serving you again.",
        example: {
          body_text: [
            [
              "Reelook Beauty Saloon",
              "1050",
              "52",
              "0",
              "1050",
              "102",
              "https://sameep.app/bill/example",
            ],
          ],
        },
      },
    ],
  },
  APPOINTMENT_CONFIRMATION: {
    key: "APPOINTMENT_CONFIRMATION",
    metaTemplateName: "appointment_confirmation",
    displayName: "Appointment Confirmation",
    description: "Utility confirmation sent once when a new appointment is confirmed.",
    purpose: TEMPLATE_PURPOSES.APPOINTMENT,
    metaCategory: META_TEMPLATE_CATEGORIES.UTILITY,
    language: "en",
    version: 1,
    active: true,
    variables: [
      "CUSTOMER_NAME",
      "VENDOR_NAME",
      "APPOINTMENT_SERVICES",
      "APPOINTMENT_DATE",
      "APPOINTMENT_TIME",
      "BUSINESS_CONTACT_NUMBER",
    ],
    components: [
      { type: "HEADER", format: "TEXT", text: "Appointment Confirmed" },
      {
        type: "BODY",
        text:
          "Hi {{1}},\n\nYour appointment with {{2}} has been confirmed.\n\nAppointment Details:\n\nService: {{3}}\nDate: {{4}}\nTime: {{5}}\n\nFor any changes to your appointment, please contact the business at {{6}}.\n\nThank you.",
        example: {
          body_text: [[
            "Anita",
            "Reelook Beauty Saloon",
            "Hair Cut, Hair Spa",
            "19 Dec 2026",
            "3:30 PM",
            "9876543210",
          ]],
        },
      },
    ],
  },
};

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function getMasterTemplate(key) {
  const template = MASTER_TEMPLATES[String(key || "").trim()];
  return template ? clone(template) : null;
}

function listMasterTemplates({ purpose, activeOnly = true } = {}) {
  return Object.values(MASTER_TEMPLATES)
    .filter((template) => !purpose || template.purpose === purpose)
    .filter((template) => !activeOnly || template.active)
    .map(clone);
}

function getTemplateVariablesInOrder(key) {
  const template = getMasterTemplate(key);
  if (!template) return [];

  return template.variables.map((variableKey, index) => ({
    position: index + 1,
    ...YNOT_TEMPLATE_VARIABLES[variableKey],
  }));
}

function getVariableSourceFieldsInOrder(key) {
  return getTemplateVariablesInOrder(key)
    .map((variable) => variable.sourceField)
    .filter(Boolean);
}

function getTemplateExampleValuesInOrder(key) {
  const template = getMasterTemplate(key);
  const body = template?.components?.find((component) => component.type === "BODY") || {};
  return Array.isArray(body.example?.body_text?.[0]) ? body.example.body_text[0].slice() : [];
}

function getBillStandardSampleData({ vendorName } = {}) {
  return {
    vendorName: String(vendorName || "").trim() || "Reelook Beauty Saloon",
    billAmount: "1050",
    earned: "52",
    redeemed: "0",
    finalPaid: "1050",
    balance: "102",
    billUrl: "https://sameep.app/bill/example",
  };
}

function getAppointmentConfirmationSampleData({ vendorName, businessContactNumber } = {}) {
  return {
    customerName: "Anita",
    vendorName: String(vendorName || "").trim() || "Reelook Beauty Saloon",
    appointmentServices: "Hair Cut, Hair Spa",
    appointmentDate: "19 Dec 2026",
    appointmentTime: "3:30 PM",
    businessContactNumber: String(businessContactNumber || "").trim() || "9876543210",
  };
}

function getTemplateBodyParameterTexts(key, data = {}) {
  return getVariableSourceFieldsInOrder(key).map((sourceField) =>
    String(data[sourceField] ?? "")
  );
}

module.exports = {
  MASTER_TEMPLATES,
  META_TEMPLATE_CATEGORIES,
  TEMPLATE_PURPOSES,
  YNOT_TEMPLATE_VARIABLES,
  getBillStandardSampleData,
  getAppointmentConfirmationSampleData,
  getMasterTemplate,
  getTemplateBodyParameterTexts,
  getTemplateExampleValuesInOrder,
  getTemplateVariablesInOrder,
  getVariableSourceFieldsInOrder,
  listMasterTemplates,
};
