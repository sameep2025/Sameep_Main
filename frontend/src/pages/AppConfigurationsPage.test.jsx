import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import API from "../api";
import AppConfigurationsPage from "./AppConfigurationsPage";

jest.mock("../api", () => ({
  __esModule: true,
  default: {
    get: jest.fn(),
    post: jest.fn(),
    put: jest.fn(),
    delete: jest.fn(),
  },
}));

const appointmentVariables = [
  "customerName",
  "businessName",
  "appointmentServices",
  "appointmentDate",
  "appointmentTime",
  "businessContactNumber",
];
const membershipVariables = [
  "customerName",
  "businessName",
  "membershipPlanName",
  "membershipAmountPaid",
  "membershipPaymentMode",
  "membershipValidFrom",
  "membershipValidUntil",
  "membershipBenefits",
  "businessContactNumber",
];

const appointmentConfig = {
  configured: false,
  templateProfile: "appointment_confirmation_v1",
  templateName: "appointment_confirmation",
  language: "en",
  bodyVariables: appointmentVariables,
};
const membershipConfig = {
  configured: true,
  templateProfile: "membership_confirmation_v1",
  templateName: "membership_confirmation",
  language: "en",
  bodyVariables: membershipVariables,
};

function mockStandardGets({
  appointment = appointmentConfig,
  membership = membershipConfig,
  appointmentError,
  membershipError,
} = {}) {
  API.get.mockImplementation((url) => {
    if (url === "/api/app-config/whatsapp-appointment") {
      return appointmentError ? Promise.reject(appointmentError) : Promise.resolve({ data: appointment });
    }
    if (url === "/api/app-config/whatsapp-membership") {
      return membershipError ? Promise.reject(membershipError) : Promise.resolve({ data: membership });
    }
    if (url === "/api/app-config/session-validity") {
      return Promise.resolve({ data: { availableHours: [], selectedHour: null } });
    }
    if (url === "/api/app-config/admin-passcode") {
      return Promise.resolve({ data: { configured: false } });
    }
    if (url === "/api/app-config/whatsapp-billing") return Promise.resolve({ data: {} });
    if (url === "/api/app-config/whatsapp-enquiry") return Promise.resolve({ data: {} });
    return Promise.resolve({ data: {} });
  });
}

function getSection(name) {
  return screen.getByRole("region", { name });
}

describe("WhatsApp notification AppConfig", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockStandardGets();
    API.post.mockImplementation((url, body) => Promise.resolve({
      data: { ...body, configured: true },
    }));
    API.put.mockResolvedValue({ data: { posters: [] } });
  });

  test("loads appointment and membership status with fixed ordered variable mappings", async () => {
    render(<AppConfigurationsPage />);
    const appointment = await screen.findByRole("region", {
      name: "WhatsApp Appointment Confirmation",
    });
    const membership = getSection("WhatsApp Membership Confirmation");

    expect(within(appointment).getByText("Not Configured")).toBeInTheDocument();
    expect(within(appointment).getByText(/Canonical defaults/)).toBeInTheDocument();
    expect(within(membership).getByText("Configured")).toBeInTheDocument();
    expect(within(appointment).queryAllByRole("combobox")).toHaveLength(0);
    expect(within(membership).queryAllByRole("combobox")).toHaveLength(0);
    expect(within(appointment).getByText("Body variables (6)")).toBeInTheDocument();
    expect(within(membership).getByText("Body variables (9)")).toBeInTheDocument();
    appointmentVariables.forEach((variable) => {
      expect(within(appointment).getByText(variable)).toBeInTheDocument();
    });
    membershipVariables.forEach((variable) => {
      expect(within(membership).getByText(variable)).toBeInTheDocument();
    });
    expect(API.post).not.toHaveBeenCalled();
  });

  test("saves canonical appointment defaults and refreshes status without sending messages", async () => {
    render(<AppConfigurationsPage />);
    const section = await screen.findByRole("region", {
      name: "WhatsApp Appointment Confirmation",
    });
    fireEvent.click(within(section).getByRole("button", { name: "Save Configuration" }));

    await waitFor(() => expect(API.post).toHaveBeenCalledWith(
      "/api/app-config/whatsapp-appointment",
      {
        templateProfile: "appointment_confirmation_v1",
        templateName: "appointment_confirmation",
        language: "en",
        bodyVariables: appointmentVariables,
      }
    ));
    expect(await within(section).findByText("Configured")).toBeInTheDocument();
    expect(within(section).getByText("Appointment confirmation configuration saved."))
      .toBeInTheDocument();
    expect(API.post).toHaveBeenCalledTimes(1);
  });

  test("updates persisted membership configuration with the exact nine-variable contract", async () => {
    render(<AppConfigurationsPage />);
    const section = await screen.findByRole("region", {
      name: "WhatsApp Membership Confirmation",
    });
    fireEvent.click(within(section).getByRole("button", { name: "Update Configuration" }));

    await waitFor(() => expect(API.post).toHaveBeenCalledWith(
      "/api/app-config/whatsapp-membership",
      {
        templateProfile: "membership_confirmation_v1",
        templateName: "membership_confirmation",
        language: "en",
        bodyVariables: membershipVariables,
      }
    ));
    expect(within(section).getByText("Membership confirmation configuration saved."))
      .toBeInTheDocument();
  });

  test("uses unsaved canonical membership defaults when no configuration exists", async () => {
    mockStandardGets({ membership: { configured: false } });
    render(<AppConfigurationsPage />);
    const section = await screen.findByRole("region", {
      name: "WhatsApp Membership Confirmation",
    });
    expect(within(section).getByDisplayValue("membership_confirmation_v1").readOnly).toBe(true);
    expect(within(section).getByDisplayValue("membership_confirmation")).toBeInTheDocument();
    expect(within(section).getByDisplayValue("en")).toBeInTheDocument();
    expect(within(section).getByText("Not Configured")).toBeInTheDocument();
    expect(API.post).not.toHaveBeenCalled();
  });

  test("shows backend validation errors and keeps membership unconfigured", async () => {
    mockStandardGets({ membership: { configured: false } });
    API.post.mockRejectedValueOnce({
      response: { status: 400, data: { message: "Membership template name must be membership_confirmation" } },
    });
    render(<AppConfigurationsPage />);
    const section = await screen.findByRole("region", {
      name: "WhatsApp Membership Confirmation",
    });
    fireEvent.change(within(section).getByLabelText("Meta template name"), {
      target: { value: "invalid-template" },
    });
    fireEvent.click(within(section).getByRole("button", { name: "Save Configuration" }));
    expect(await within(section).findByRole("alert")).toHaveTextContent(
      "Membership template name must be membership_confirmation"
    );
    expect(within(section).getByText("Not Configured")).toBeInTheDocument();
  });

  test("reports unauthorized and network loading failures without automatic writes", async () => {
    mockStandardGets({
      appointmentError: { response: { status: 403 } },
      membershipError: new Error("network unavailable"),
    });
    const originalError = console.error;
    console.error = jest.fn();
    try {
      render(<AppConfigurationsPage />);
      expect(await screen.findByText("You are not authorized to manage this configuration."))
        .toBeInTheDocument();
      expect(await screen.findByText("Failed to load membership confirmation configuration."))
        .toBeInTheDocument();
      expect(API.post).not.toHaveBeenCalled();
    } finally {
      console.error = originalError;
    }
  });

  test("prevents duplicate membership save submissions while a request is pending", async () => {
    let resolveSave;
    API.post.mockImplementationOnce(() => new Promise((resolve) => {
      resolveSave = resolve;
    }));
    render(<AppConfigurationsPage />);
    const section = await screen.findByRole("region", {
      name: "WhatsApp Membership Confirmation",
    });
    const button = within(section).getByRole("button", { name: "Update Configuration" });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(API.post).toHaveBeenCalledTimes(1);
    expect(await within(section).findByRole("button", { name: "Saving..." })).toBeDisabled();

    resolveSave({ data: membershipConfig });
    expect(await within(section).findByText("Membership confirmation configuration saved."))
      .toBeInTheDocument();
  });
});
