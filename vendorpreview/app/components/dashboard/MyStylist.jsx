"use client";
import { useCallback, useEffect, useState } from "react";
import { useVendor } from "../../context/VendorContext";
import { getVendorAuthMethod, getVendorToken } from "../../utils/vendorAuth";
import {
  formatIncentiveEffectiveMonth,
  getStaffIncentiveCardDisplay,
} from "./staffIncentiveDisplay.mjs";
import { getIstDateKey } from "./staffAttendanceUi.mjs";
import "./MyStylists.css";

const API_BASE_URL =
  process.env.NEXT_PUBLIC_API_BASE_URL ||
  "https://newsameep-backend.go-kar.net";

const EMPTY_FORM = {
  name: "",
  phone: "",
  role: "",
  joiningDate: "",
  showInBillingStylistSelection: true,
  quickLoginPasscode: "",
  monthlySalary: "",
  monthlySalesTarget: "",
  incentivePercentage: "",
};

const DEFAULT_ELIGIBILITY = {
  includeServiceSales: true,
  includeRetailProductSales: false,
};

function planToForm(stylist) {
  const plan = stylist?.incentivePlan || stylist?.upcomingIncentivePlan;
  return {
    monthlySalary: plan ? String(plan.monthlySalary ?? "") : "",
    monthlySalesTarget: plan ? String(plan.monthlySalesTarget ?? "") : "",
    incentivePercentage: plan ? String(plan.incentivePercentage ?? "") : "",
  };
}

function formatAmount(value) {
  return Number(value || 0).toLocaleString("en-IN", { maximumFractionDigits: 2 });
}

function formatStaffDate(value) {
  if (!value) return "Not available";
  const dateKey = String(value).slice(0, 10);
  const [year, month, day] = dateKey.split("-").map(Number);
  if (!year || !month || !day) return "Not available";
  return new Intl.DateTimeFormat("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(year, month - 1, day)));
}

export default function MyStylists({
  vendorId,
  resourceLabelPlural = "Stylists",
  resourceLabelSingular = "Stylist",
}) {
  const [stylists, setStylists] = useState([]);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [updatingStatusId, setUpdatingStatusId] = useState(null);
  const [showModal, setShowModal] = useState(false);
  const [formData, setFormData] = useState(EMPTY_FORM);
  const [editingStylist, setEditingStylist] = useState(null);
  const [effectiveMonth, setEffectiveMonth] = useState("");
  const [eligibility, setEligibility] = useState(DEFAULT_ELIGIBILITY);
  const [scheduledEligibility, setScheduledEligibility] = useState(null);
  const [savingEligibility, setSavingEligibility] = useState(false);
  const [removingPasscode, setRemovingPasscode] = useState(false);
  const [accessStaff, setAccessStaff] = useState(null);
  const [accessRegistry, setAccessRegistry] = useState([]);
  const [accessPermissions, setAccessPermissions] = useState([]);
  const [accessLoading, setAccessLoading] = useState(false);
  const [accessSaving, setAccessSaving] = useState(false);
  const [accessError, setAccessError] = useState("");
  const { setVendorInfo } = useVendor();
  const canManageQuickLoginPasscode = ["OTP", "ADMIN_IMPERSONATION"].includes(
    getVendorAuthMethod(vendorId)
  );
  const canManageAccess = ["OTP", "PASSCODE", "ADMIN_IMPERSONATION"].includes(
    getVendorAuthMethod(vendorId)
  );

  const loadStylists = useCallback(async () => {
    if (!vendorId) {
      setStylists([]);
      setLoading(false);
      return;
    }

    try {
      setLoading(true);
      const token =
        getVendorToken(vendorId) ||
        localStorage.getItem("authToken") ||
        localStorage.getItem("token") ||
        "";

      const response = await fetch(
        `${API_BASE_URL}/api/vendor-resources?vendorId=${vendorId}`,
        {
          headers: token
            ? {
                Authorization: `Bearer ${token}`,
              }
            : {},
        }
      );

      if (!response.ok) {
        throw new Error(`Failed to load ${resourceLabelPlural.toLowerCase()}`);
      }

      const data = await response.json();
      const nextStylists = Array.isArray(data) ? data : [];
      setEffectiveMonth(nextStylists[0]?.effectiveMonth || "");
      setStylists(nextStylists);
      setVendorInfo((prev) => (prev ? { ...prev, resources: nextStylists } : prev));
    } catch (error) {
      console.error(`Failed to fetch ${resourceLabelPlural.toLowerCase()}`, error);
      setStylists([]);
    } finally {
      setLoading(false);
    }
  }, [vendorId, resourceLabelPlural, setVendorInfo]);

  const loadEligibility = useCallback(async () => {
    if (!vendorId) return;
    try {
      const token = getVendorToken(vendorId) || localStorage.getItem("authToken") || localStorage.getItem("token") || "";
      const response = await fetch(
        `${API_BASE_URL}/api/vendor-resources/incentive-settings?vendorId=${encodeURIComponent(vendorId)}`,
        { headers: token ? { Authorization: `Bearer ${token}` } : {} }
      );
      if (!response.ok) throw new Error("Failed to load eligible sales settings");
      const data = await response.json();
      const selected = data?.current?.configured
        ? data.current
        : data?.upcoming || data?.current || DEFAULT_ELIGIBILITY;
      setEligibility({
        includeServiceSales: selected.includeServiceSales !== false,
        includeRetailProductSales: selected.includeRetailProductSales === true,
      });
      setScheduledEligibility(data?.upcoming || null);
      setEffectiveMonth(data?.effectiveMonth || "");
    } catch (error) {
      console.error("Failed to load eligible sales settings", error);
      setEligibility(DEFAULT_ELIGIBILITY);
    }
  }, [vendorId]);

  useEffect(() => {
    loadStylists();
    loadEligibility();
  }, [loadEligibility, loadStylists]);

  const handleChange = (field, value) => {
    setFormData((prev) => ({
      ...prev,
      [field]: value,
    }));
  };

  const openAddModal = () => {
    setEditingStylist(null);
    setFormData(EMPTY_FORM);
    setShowModal(true);
  };

  const openEditModal = (stylist) => {
    setEditingStylist(stylist);
    setFormData({
      name: stylist?.name || "",
      phone: stylist?.phone || "",
      role: stylist?.role || "",
      joiningDate: stylist?.joiningDate || "",
      showInBillingStylistSelection: stylist?.showInBillingStylistSelection !== false,
      quickLoginPasscode: "",
      ...planToForm(stylist),
    });
    setShowModal(true);
  };

  const closeModal = () => {
    if (submitting) return;
    setShowModal(false);
    setEditingStylist(null);
    setFormData(EMPTY_FORM);
  };

  const handleSubmit = async (event) => {
    event.preventDefault();

    if (!vendorId || !formData.name.trim() || !formData.phone.trim() || !formData.role.trim()) {
      return;
    }
    if (formData.quickLoginPasscode && !/^\d{4}$/.test(formData.quickLoginPasscode)) {
      alert("Quick Login Passcode must be exactly 4 numeric digits.");
      return;
    }

    try {
      setSubmitting(true);
      const isEditing = Boolean(editingStylist?._id);
      const token =
        getVendorToken(vendorId) ||
        localStorage.getItem("authToken") ||
        localStorage.getItem("token") ||
        "";

      const response = await fetch(
        isEditing
          ? `${API_BASE_URL}/api/vendor-resources/${editingStylist._id}`
          : `${API_BASE_URL}/api/vendor-resources`,
        {
          method: isEditing ? "PUT" : "POST",
          headers: {
            "Content-Type": "application/json",
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
          body: JSON.stringify({
            name: formData.name.trim(),
            phone: formData.phone.trim(),
            role: formData.role.trim(),
            ...(formData.joiningDate ? { joiningDate: formData.joiningDate } : {}),
            showInBillingStylistSelection: formData.showInBillingStylistSelection,
            ...(isEditing ? {} : { vendorId }),
          }),
        }
      );

      if (!response.ok) {
        const errorBody = await response.json().catch(() => ({}));
        throw new Error(errorBody.message || `Failed to ${isEditing ? "update" : "create"} ${resourceLabelSingular.toLowerCase()}`);
      }

      const savedResource = await response.json();
      const resourceId = editingStylist?._id || savedResource?._id;
      if (!isEditing && resourceId) {
        // Keep retries on the newly created record if a later optional save fails.
        setEditingStylist(savedResource);
      }
      const planValues = [
        formData.monthlySalary,
        formData.monthlySalesTarget,
        formData.incentivePercentage,
      ];
      const hasPlanValues = planValues.some((value) => String(value).trim() !== "");
      const hasExistingPlan = Boolean(editingStylist?.incentivePlan || editingStylist?.upcomingIncentivePlan);
      if ((hasPlanValues || hasExistingPlan) && resourceId && effectiveMonth) {
        const planResponse = await fetch(
          `${API_BASE_URL}/api/vendor-resources/${resourceId}/incentive-plans/${effectiveMonth}`,
          {
            method: "PUT",
            headers: {
              "Content-Type": "application/json",
              ...(token ? { Authorization: `Bearer ${token}` } : {}),
            },
            body: JSON.stringify({
              monthlySalary: formData.monthlySalary || 0,
              monthlySalesTarget: formData.monthlySalesTarget || 0,
              incentivePercentage: formData.incentivePercentage || 0,
            }),
          }
        );
        if (!planResponse.ok) {
          const errorBody = await planResponse.json().catch(() => ({}));
          throw new Error(errorBody.message || "Staff details were saved, but incentive settings could not be saved");
        }
      }

      if (formData.quickLoginPasscode && resourceId) {
        const passcodeResponse = await fetch(
          `${API_BASE_URL}/api/vendor-resources/${resourceId}/quick-login-passcode`,
          {
            method: "PUT",
            headers: {
              "Content-Type": "application/json",
              ...(token ? { Authorization: `Bearer ${token}` } : {}),
            },
            body: JSON.stringify({ passcode: formData.quickLoginPasscode }),
          }
        );
        if (!passcodeResponse.ok) {
          const errorBody = await passcodeResponse.json().catch(() => ({}));
          throw new Error(
            errorBody.message ||
              "Staff details were saved, but the Quick Login Passcode could not be saved"
          );
        }
      }

      setFormData(EMPTY_FORM);
      setEditingStylist(null);
      setShowModal(false);
      await loadStylists();
    } catch (error) {
      console.error(`Failed to save ${resourceLabelSingular.toLowerCase()}`, error);
      alert(error.message || `Failed to save ${resourceLabelSingular.toLowerCase()}`);
    } finally {
      setSubmitting(false);
    }
  };

  const removeQuickLoginPasscode = async () => {
    if (!editingStylist?._id || !editingStylist.quickLoginPasscodeConfigured) return;
    if (!window.confirm("Remove this staff member's Quick Login Passcode?")) return;

    try {
      setRemovingPasscode(true);
      const token = getVendorToken(vendorId) || "";
      const response = await fetch(
        `${API_BASE_URL}/api/vendor-resources/${editingStylist._id}/quick-login-passcode`,
        {
          method: "DELETE",
          headers: token ? { Authorization: `Bearer ${token}` } : {},
        }
      );
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.message || "Failed to remove Quick Login Passcode");
      setEditingStylist((current) => ({
        ...current,
        quickLoginPasscodeConfigured: false,
      }));
      setFormData((current) => ({ ...current, quickLoginPasscode: "" }));
      await loadStylists();
    } catch (error) {
      alert(error.message || "Failed to remove Quick Login Passcode");
    } finally {
      setRemovingPasscode(false);
    }
  };

  const closeAccessModal = () => {
    if (accessSaving) return;
    setAccessStaff(null);
    setAccessRegistry([]);
    setAccessPermissions([]);
    setAccessError("");
  };

  const openAccessModal = async (stylist) => {
    if (!stylist?._id || !canManageAccess) return;
    setAccessStaff(stylist);
    setAccessLoading(true);
    setAccessError("");
    try {
      const token = getVendorToken(vendorId) || "";
      const headers = token ? { Authorization: `Bearer ${token}` } : {};
      const [registryResponse, accessResponse] = await Promise.all([
        fetch(`${API_BASE_URL}/api/vendor-resources/access-permissions/registry`, { headers }),
        fetch(`${API_BASE_URL}/api/vendor-resources/${stylist._id}/access-permissions`, { headers }),
      ]);
      const [registryPayload, accessPayload] = await Promise.all([
        registryResponse.json().catch(() => ({})),
        accessResponse.json().catch(() => ({})),
      ]);
      if (!registryResponse.ok || !accessResponse.ok) {
        throw new Error(accessPayload.message || registryPayload.message || "Failed to load staff access");
      }
      setAccessRegistry(Array.isArray(registryPayload.groups) ? registryPayload.groups : []);
      setAccessPermissions(Array.isArray(accessPayload.permissions) ? accessPayload.permissions : []);
    } catch (error) {
      setAccessError(error.message || "Failed to load staff access");
    } finally {
      setAccessLoading(false);
    }
  };

  const saveAccessPermissions = async () => {
    if (!accessStaff?._id) return;
    setAccessSaving(true);
    setAccessError("");
    try {
      const token = getVendorToken(vendorId) || "";
      const response = await fetch(
        `${API_BASE_URL}/api/vendor-resources/${accessStaff._id}/access-permissions`,
        {
          method: "PUT",
          headers: {
            "Content-Type": "application/json",
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
          body: JSON.stringify({ permissions: accessPermissions }),
        }
      );
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.message || "Failed to save staff access");
      setStylists((current) => current.map((stylist) =>
        stylist._id === accessStaff._id
          ? { ...stylist, dashboardPermissions: payload.permissions || [] }
          : stylist
      ));
      setAccessStaff(null);
      setAccessRegistry([]);
      setAccessPermissions([]);
    } catch (error) {
      setAccessError(error.message || "Failed to save staff access");
    } finally {
      setAccessSaving(false);
    }
  };

  const allAccessPermissionIds = accessRegistry.flatMap((group) =>
    (group.permissions || []).map((permission) => permission.id)
  );

  const saveEligibility = async () => {
    if (!vendorId || !effectiveMonth) return;
    try {
      setSavingEligibility(true);
      const token = getVendorToken(vendorId) || localStorage.getItem("authToken") || localStorage.getItem("token") || "";
      const response = await fetch(`${API_BASE_URL}/api/vendor-resources/incentive-settings`, {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({ vendorId, effectiveMonth, ...eligibility }),
      });
      if (!response.ok) {
        const errorBody = await response.json().catch(() => ({}));
        throw new Error(errorBody.message || "Failed to save eligible sales settings");
      }
      await loadEligibility();
      alert(`Eligible sales settings saved for ${effectiveMonth}`);
    } catch (error) {
      console.error("Failed to save eligible sales settings", error);
      alert(error.message || "Failed to save eligible sales settings");
    } finally {
      setSavingEligibility(false);
    }
  };

const handleToggleStatus = async (stylistId, currentStatus) => {
  const nextStatus = currentStatus === "Active" ? "Inactive" : "Active";

  try {
    setUpdatingStatusId(stylistId);

    const token =
      getVendorToken(vendorId) ||
      localStorage.getItem("authToken") ||
      localStorage.getItem("token") ||
      "";

    const response = await fetch(
      `${API_BASE_URL}/api/vendor-resources/${stylistId}`,
      {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({
          status: nextStatus,
        }),
      }
    );

    if (!response.ok) {
      throw new Error(`Failed to update ${resourceLabelSingular.toLowerCase()} status`);
    }

    const nextStylists = stylists.map((stylist) =>
      stylist._id === stylistId
        ? { ...stylist, status: nextStatus }
        : stylist
    );

    setStylists(nextStylists);

    setVendorInfo((current) =>
      current ? { ...current, resources: nextStylists } : current
    );

  } catch (error) {
    console.error(`Failed to update ${resourceLabelSingular.toLowerCase()} status`, error);
    alert(error.message || `Failed to update ${resourceLabelSingular.toLowerCase()} status`);
  } finally {
    setUpdatingStatusId(null);
  }
};

  return (
      <div className="stylists-page">
      <div className="stylists-header">
        <h2>{`My ${resourceLabelPlural}`}</h2>

        <button
          className="add-stylist-btn"
          type="button"
          onClick={openAddModal}
        >
          {`+ Add ${resourceLabelSingular}`}
        </button>
      </div>

      <section className="stylist-incentive-settings">
        <div>
          <h3>Incentive Eligible Sales</h3>
          <p>Effective from this month ({effectiveMonth || "current month"}). Previous months remain unchanged.</p>
          {scheduledEligibility ? (
            <p className="stylist-scheduled-setting">
              A future configuration remains scheduled for {formatIncentiveEffectiveMonth(scheduledEligibility.effectiveMonth)}.
            </p>
          ) : null}
        </div>
        <label>
          <input
            type="checkbox"
            checked={eligibility.includeServiceSales}
            onChange={(event) => setEligibility((current) => ({ ...current, includeServiceSales: event.target.checked }))}
          />
          Include Service Sales
        </label>
        <label>
          <input
            type="checkbox"
            checked={eligibility.includeRetailProductSales}
            onChange={(event) => setEligibility((current) => ({ ...current, includeRetailProductSales: event.target.checked }))}
          />
          Include Retail Product Sales
        </label>
        <button type="button" onClick={saveEligibility} disabled={savingEligibility || !effectiveMonth}>
          {savingEligibility ? "Saving..." : "Save for This Month"}
        </button>
      </section>

      {loading ? (
        <div className="stylists-state">{`Loading ${resourceLabelPlural.toLowerCase()}...`}</div>
      ) : stylists.length === 0 ? (
        <div className="stylists-state">{`No ${resourceLabelPlural.toLowerCase()} found.`}</div>
      ) : (
        <div className="stylists-grid">
          {stylists.map((stylist) => {
            const incentiveDisplay = getStaffIncentiveCardDisplay(stylist);
            const cardPlan = incentiveDisplay.primaryPlan;
            return (
              <div
              key={stylist._id || `${stylist.name}-${stylist.phone}`}
              className="stylist-card"
            >
              <div className="stylist-card-top">
                <div className="stylist-card-label">{resourceLabelSingular}</div>
                <span
                  className={`stylist-status-badge ${
                    stylist.status === "Active"
                      ? "stylist-status-active"
                      : "stylist-status-inactive"
                  }`}
                >
                  {stylist.status || "Inactive"}
                </span>
              </div>
              <h3>{stylist.name}</h3>
              <p className="stylist-meta">
                <span>Phone</span>
                <strong>{stylist.phone || "-"}</strong>
              </p>
              <p className="stylist-meta">
                <span>Designation</span>
                <strong>{stylist.role || "-"}</strong>
              </p>
              <p className="stylist-meta">
                <span>Date of Joining</span>
                <span className="stylist-meta-value">
                  <strong>{formatStaffDate(stylist.joiningDate || stylist.createdAt)}</strong>
                  {!stylist.joiningDate ? <small>Using staff creation date</small> : null}
                </span>
              </p>
              <p className="stylist-meta">
                <span>Monthly Salary</span>
                <strong>{cardPlan ? `₹${formatAmount(cardPlan.monthlySalary)}` : "Not configured"}</strong>
              </p>
              <p className="stylist-meta">
                <span>Monthly Target</span>
                <strong>{cardPlan ? `₹${formatAmount(cardPlan.monthlySalesTarget)}` : "Not configured"}</strong>
              </p>
              <p className="stylist-meta">
                <span>Incentive</span>
                <strong>{cardPlan ? `${formatAmount(cardPlan.incentivePercentage)}%` : "-"}</strong>
              </p>
              {incentiveDisplay.primaryEffectiveLabel ? (
                <p className="stylist-upcoming-plan">{incentiveDisplay.primaryEffectiveLabel}</p>
              ) : null}
              {incentiveDisplay.upcomingChange ? (
                <div className="stylist-upcoming-change">
                  <strong>{incentiveDisplay.upcomingChange.effectiveLabel}</strong>
                  <span>Salary ₹{formatAmount(incentiveDisplay.upcomingChange.plan.monthlySalary)}</span>
                  <span>Target ₹{formatAmount(incentiveDisplay.upcomingChange.plan.monthlySalesTarget)}</span>
                  <span>Incentive {formatAmount(incentiveDisplay.upcomingChange.plan.incentivePercentage)}%</span>
                </div>
              ) : null}
              <div className="stylist-status-row">
                <span className="stylist-status-label">Status</span>
                <label className="stylist-switch">
                  <input
                    type="checkbox"
                    checked={stylist.status === "Active"}
                    disabled={updatingStatusId === stylist._id}
                    onChange={() =>
                      handleToggleStatus(stylist._id, stylist.status)
                    }
                  />
                  <span className="stylist-switch-track">
                    <span className="stylist-switch-thumb" />
                  </span>
                </label>
              </div>
              <div className="stylist-card-actions">
                {canManageAccess ? (
                  <button
                    className="stylist-access-btn"
                    type="button"
                    onClick={() => openAccessModal(stylist)}
                  >
                    Manage Access
                  </button>
                ) : null}
                <button
                  className="stylist-edit-btn"
                  type="button"
                  onClick={() => openEditModal(stylist)}
                >
                  Edit
                </button>
              </div>
              </div>
            );
          })}
        </div>
      )}

      {showModal && (
        <div
          className="stylist-modal-overlay"
          onClick={closeModal}
        >
          <div
            className="stylist-modal"
            onClick={(event) => event.stopPropagation()}
          >
            <h3>{`${editingStylist ? "Edit" : "Add"} ${resourceLabelSingular}`}</h3>

            <form className="stylist-form" onSubmit={handleSubmit}>
              <label className="stylist-field">
                <span>Name</span>
                <input
                  value={formData.name}
                  onChange={(event) => handleChange("name", event.target.value)}
                  placeholder={`Enter ${resourceLabelSingular.toLowerCase()} name`}
                />
              </label>

              <label className="stylist-field">
                <span>Phone</span>
                <input
                  value={formData.phone}
                  onChange={(event) => handleChange("phone", event.target.value)}
                  placeholder="Enter phone number"
                />
              </label>

              <label className="stylist-field">
                <span>Designation</span>
                <input
                  value={formData.role}
                  onChange={(event) => handleChange("role", event.target.value)}
                  placeholder="Enter designation"
                />
              </label>

              <label className="stylist-field">
                <span>Date of Joining <small>(optional)</small></span>
                <input
                  type="date"
                  max={getIstDateKey()}
                  value={formData.joiningDate}
                  onChange={(event) => handleChange("joiningDate", event.target.value)}
                />
                <small className="stylist-field-help">
                  {editingStylist && !editingStylist.joiningDate
                    ? `Currently using staff creation date: ${formatStaffDate(editingStylist.createdAt)}`
                    : "Leave blank to use the staff creation date."}
                </small>
              </label>

              <label className="stylist-billing-selection-field">
                <input
                  type="checkbox"
                  checked={formData.showInBillingStylistSelection}
                  onChange={(event) =>
                    handleChange("showInBillingStylistSelection", event.target.checked)
                  }
                />
                <span>Show in Billing &amp; Appointments</span>
              </label>

              {canManageQuickLoginPasscode ? (
                <section className="stylist-quick-login-field">
                  <div>
                    <strong>Quick Login Passcode <small>(optional)</small></strong>
                    <span>
                      {editingStylist?.quickLoginPasscodeConfigured
                        ? "Configured. Enter a new passcode to reset it."
                        : "Not configured. Leave blank to keep Quick Login unavailable."}
                    </span>
                  </div>
                  <input
                    type="password"
                    inputMode="numeric"
                    autoComplete="new-password"
                    pattern="[0-9]{4}"
                    maxLength={4}
                    value={formData.quickLoginPasscode}
                    onChange={(event) =>
                      handleChange(
                        "quickLoginPasscode",
                        event.target.value.replace(/\D/g, "").slice(0, 4)
                      )
                    }
                    placeholder={editingStylist?.quickLoginPasscodeConfigured ? "Reset with 4 digits" : "Enter 4 digits"}
                    aria-label="Quick Login Passcode"
                  />
                  {editingStylist?.quickLoginPasscodeConfigured ? (
                    <button
                      type="button"
                      className="stylist-remove-passcode-btn"
                      onClick={removeQuickLoginPasscode}
                      disabled={submitting || removingPasscode}
                    >
                      {removingPasscode ? "Removing..." : "Remove Passcode"}
                    </button>
                  ) : null}
                </section>
              ) : null}

              <div className="stylist-incentive-fields">
                <p>Optional incentive settings · effective from this month ({effectiveMonth || "current month"})</p>
                <label className="stylist-field">
                  <span>Monthly Salary (₹)</span>
                  <input
                    type="number"
                    min="0"
                    max="1000000000"
                    step="0.01"
                    value={formData.monthlySalary}
                    onChange={(event) => handleChange("monthlySalary", event.target.value)}
                    placeholder="Optional"
                  />
                </label>
                <label className="stylist-field">
                  <span>Monthly Sales Target (₹)</span>
                  <input
                    type="number"
                    min="0"
                    max="1000000000"
                    step="0.01"
                    value={formData.monthlySalesTarget}
                    onChange={(event) => handleChange("monthlySalesTarget", event.target.value)}
                    placeholder="Optional"
                  />
                </label>
                <label className="stylist-field">
                  <span>Incentive Percentage (%)</span>
                  <input
                    type="number"
                    min="0"
                    max="100"
                    step="0.01"
                    value={formData.incentivePercentage}
                    onChange={(event) => handleChange("incentivePercentage", event.target.value)}
                    placeholder="Optional"
                  />
                </label>
              </div>

              <div className="stylist-form-actions">
                <button
                  className="stylist-cancel-btn"
                  type="button"
                  onClick={closeModal}
                  disabled={submitting}
                >
                  Cancel
                </button>
                <button
                  className="stylist-save-btn"
                  type="submit"
                  disabled={
                    submitting ||
                    !formData.name.trim() ||
                    !formData.phone.trim() ||
                    !formData.role.trim()
                  }
                >
                  {submitting
                    ? "Saving..."
                    : `${editingStylist ? "Update" : "Save"} ${resourceLabelSingular}`}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {accessStaff ? (
        <div className="stylist-modal-overlay" onClick={closeAccessModal}>
          <section
            className="stylist-modal stylist-access-modal"
            onClick={(event) => event.stopPropagation()}
            role="dialog"
            aria-modal="true"
            aria-labelledby="staff-access-title"
          >
            <header className="stylist-access-header">
              <div>
                <span>Dashboard Access</span>
                <h3 id="staff-access-title">{accessStaff.name}</h3>
                <p>{accessStaff.role || "No designation"}</p>
              </div>
              <button type="button" onClick={closeAccessModal} aria-label="Close Manage Access">×</button>
            </header>

            {accessLoading ? <div className="stylists-state">Loading screen permissions...</div> : null}
            {accessError ? <div className="stylist-access-error" role="alert">{accessError}</div> : null}
            {!accessLoading && accessRegistry.length ? (
              <>
                <div className="stylist-access-bulk-actions">
                  <button type="button" onClick={() => setAccessPermissions(allAccessPermissionIds)}>Select All</button>
                  <button type="button" onClick={() => setAccessPermissions([])}>Deselect All</button>
                </div>
                <div className="stylist-access-groups">
                  {accessRegistry.map((group) => (
                    <fieldset key={group.id}>
                      <legend>{group.label}</legend>
                      <div className="stylist-access-options">
                        {(group.permissions || []).map((permission) => (
                          <label key={permission.id}>
                            <input
                              type="checkbox"
                              checked={accessPermissions.includes(permission.id)}
                              onChange={(event) => setAccessPermissions((current) =>
                                event.target.checked
                                  ? [...new Set([...current, permission.id])]
                                  : current.filter((id) => id !== permission.id)
                              )}
                            />
                            <span>{permission.label}</span>
                          </label>
                        ))}
                      </div>
                    </fieldset>
                  ))}
                </div>
              </>
            ) : null}
            <footer className="stylist-form-actions stylist-access-footer">
              <button className="stylist-cancel-btn" type="button" onClick={closeAccessModal} disabled={accessSaving}>Cancel</button>
              <button className="stylist-save-btn" type="button" onClick={saveAccessPermissions} disabled={accessLoading || accessSaving || !accessRegistry.length}>
                {accessSaving ? "Saving..." : "Save Access"}
              </button>
            </footer>
          </section>
        </div>
      ) : null}
    </div>
  );
}
