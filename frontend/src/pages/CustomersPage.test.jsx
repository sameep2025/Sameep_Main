import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import axios from "axios";
import CustomersPage from "./CustomersPage";

const mockNavigate = jest.fn();

jest.mock("axios", () => ({
  __esModule: true,
  default: { get: jest.fn() },
}));
jest.mock("react-router-dom", () => ({ useNavigate: () => mockNavigate }), { virtual: true });
jest.mock("../components/AddCustomerModal", () => () => null);
jest.mock("../components/ActivateBusinessModal", () => () => null);
jest.mock("../components/ActivateDummyBusinessModal", () => () => null);

describe("Admin Customers linked businesses", () => {
  beforeEach(() => {
    mockNavigate.mockReset();
    axios.get.mockResolvedValue({
      data: [
        {
          _id: "customer-linked",
          countryCode: "91",
          phone: "9876543210",
          createdAt: "2026-12-01T00:00:00.000Z",
          linkedBusiness: {
            state: "LINKED",
            source: "dummy",
            vendorId: "vendor-1",
            categoryId: "salon-category",
            businessName: "ReLook Beauty Saloon",
            categoryName: "Salon & Spa",
            businessStatus: "Published",
          },
        },
        {
          _id: "customer-none",
          countryCode: "91",
          phone: "8765432109",
          createdAt: "2026-11-01T00:00:00.000Z",
          linkedBusiness: { state: "NONE" },
        },
        {
          _id: "customer-conflict",
          countryCode: "91",
          phone: "7654321098",
          createdAt: "2026-10-01T00:00:00.000Z",
          linkedBusiness: { state: "CONFLICT", matchCount: 2 },
        },
      ],
    });
  });

  afterEach(() => jest.clearAllMocks());

  test("renders linked business details, conflict states and existing actions", async () => {
    render(<CustomersPage />);
    await screen.findByText("ReLook Beauty Saloon");
    expect(screen.getByText("Salon & Spa")).toBeInTheDocument();
    expect(screen.getByText("Published")).toBeInTheDocument();
    expect(screen.getByText("No linked business")).toBeInTheDocument();
    expect(screen.getByText("Data conflict: 2 linked businesses")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Activate" })).toHaveLength(3);
    expect(screen.getAllByRole("button", { name: "Login History" })).toHaveLength(3);

    fireEvent.click(screen.getByRole("button", { name: "View Vendor" }));
    expect(mockNavigate).toHaveBeenCalledWith(
      "/dummy-vendors/status/salon-category/Published?vendorId=vendor-1"
    );
    await waitFor(() => expect(axios.get).toHaveBeenCalledWith(expect.stringContaining("/api/customers")));
  });
});
