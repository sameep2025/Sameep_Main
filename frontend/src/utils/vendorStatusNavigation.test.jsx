import { render, screen } from "@testing-library/react";
import { useState } from "react";
import {
  buildVendorStatusSelectionPath,
  targetVendorIdFromSearch,
  useVendorStatusTarget,
} from "./vendorStatusNavigation";

function TargetHarness({ search, vendors, loading = false }) {
  const [selectedVendorId, setSelectedVendorId] = useState("");
  const [selectedVendor, setSelectedVendor] = useState(null);
  const { targetMessage, registerVendorRow } = useVendorStatusTarget({
    search,
    vendors,
    loading,
    setSelectedVendorId,
    setSelectedVendor,
  });
  return (
    <div>
      <span data-testid="selected-id">{selectedVendorId}</span>
      <span data-testid="selected-name">{selectedVendor?.businessName || ""}</span>
      {targetMessage ? <span>{targetMessage}</span> : null}
      {vendors.map((vendor) => (
        <div key={vendor._id} ref={(node) => registerVendorRow(vendor._id, node)}>
          {vendor.businessName}
        </div>
      ))}
    </div>
  );
}

describe("vendor status navigation", () => {
  let scrollIntoView;

  beforeEach(() => {
    scrollIntoView = jest.fn();
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
      configurable: true,
      value: scrollIntoView,
    });
  });

  test("builds Preview/Status destinations for dummy and legacy vendors", () => {
    expect(buildVendorStatusSelectionPath({
      source: "dummy",
      vendorId: "dummy-vendor",
      categoryId: "salon category",
      businessStatus: "Waiting for Approval",
    })).toBe("/dummy-vendors/status/salon%20category/Waiting%20for%20Approval?vendorId=dummy-vendor");
    expect(buildVendorStatusSelectionPath({
      source: "legacy",
      vendorId: "legacy-vendor",
      categoryId: "legacy-category",
      businessStatus: "Active",
    })).toBe("/vendors/status/legacy-category/Active?vendorId=legacy-vendor");
    expect(buildVendorStatusSelectionPath({ vendorId: "missing-context" })).toBe("");
    expect(targetVendorIdFromSearch("?vendorId=vendor-2")).toBe("vendor-2");
  });

  test("selects and scrolls a vendor that is not initially visible", async () => {
    const vendors = Array.from({ length: 12 }, (_, index) => ({
      _id: `vendor-${index}`,
      businessName: `Vendor ${index}`,
    }));
    render(<TargetHarness search="?vendorId=vendor-11" vendors={vendors} />);
    expect(await screen.findByTestId("selected-id")).toHaveTextContent("vendor-11");
    expect(screen.getByTestId("selected-name")).toHaveTextContent("Vendor 11");
    expect(scrollIntoView).toHaveBeenCalledWith({ behavior: "smooth", block: "center" });
  });

  test("reports a missing vendor without selecting a different row", async () => {
    render(
      <TargetHarness
        search="?vendorId=missing-vendor"
        vendors={[{ _id: "vendor-1", businessName: "Available Vendor" }]}
      />
    );
    expect(await screen.findByText(/linked vendor is unavailable/i)).toBeInTheDocument();
    expect(screen.getByTestId("selected-id")).toHaveTextContent("");
    expect(scrollIntoView).not.toHaveBeenCalled();
  });
});
