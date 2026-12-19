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

const appointmentConfig = {
  configured: false,
  templateProfile: "appointment_confirmation_v1",
  templateName: "appointment_confirmation",
  language: "en",
  bodyVariables: [
    "customerName",
    "businessName",
    "appointmentServices",
    "appointmentDate",
    "appointmentTime",
    "businessContactNumber",
  ],
};

describe("Appointment Confirmation AppConfig", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    API.get.mockImplementation((url) => {
      if (url === "/api/app-config/whatsapp-appointment") {
        return Promise.resolve({ data: appointmentConfig });
      }
      if (url === "/api/app-config/session-validity") {
        return Promise.resolve({ data: { availableHours: [], selectedHour: null } });
      }
      if (url === "/api/app-config/admin-passcode") {
        return Promise.resolve({ data: { configured: false } });
      }
      if (url === "/api/app-config/whatsapp-billing") {
        return Promise.resolve({ data: {} });
      }
      if (url === "/api/app-config/whatsapp-enquiry") {
        return Promise.resolve({ data: {} });
      }
      return Promise.resolve({ data: {} });
    });
    API.post.mockResolvedValue({ data: { ...appointmentConfig, configured: true } });
    API.put.mockResolvedValue({ data: { posters: [] } });
  });

  test("loads the independent default profile and saves six ordered variables", async () => {
    render(<AppConfigurationsPage />);
    const section = await screen.findByRole("region", {
      name: "WhatsApp Appointment Confirmation",
    });
    expect(within(section).getByDisplayValue("appointment_confirmation_v1").readOnly).toBe(true);
    expect(within(section).getByDisplayValue("appointment_confirmation")).toBeInTheDocument();
    expect(within(section).getByText(/Not configured/)).toBeInTheDocument();
    expect(within(section).getAllByRole("combobox")).toHaveLength(6);

    fireEvent.click(within(section).getByRole("button", {
      name: "Save Appointment Confirmation",
    }));

    await waitFor(() => expect(API.post).toHaveBeenCalledWith(
      "/api/app-config/whatsapp-appointment",
      expect.objectContaining({
        templateProfile: "appointment_confirmation_v1",
        templateName: "appointment_confirmation",
        language: "en",
        bodyVariables: appointmentConfig.bodyVariables,
      })
    ));
    expect(await within(section).findByText("Appointment confirmation configuration saved."))
      .toBeInTheDocument();
  });
});
