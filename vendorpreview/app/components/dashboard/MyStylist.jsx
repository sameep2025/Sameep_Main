"use client";
import { useCallback, useEffect, useState } from "react";
import { useVendor } from "../../context/VendorContext";
import { getVendorToken } from "../../utils/vendorAuth";
import {
  formatIncentiveEffectiveMonth,
  getStaffIncentiveCardDisplay,
} from "./staffIncentiveDisplay.mjs";
import "./MyStylists.css";

const API_BASE_URL =
  process.env.NEXT_PUBLIC_API_BASE_URL ||
  "https://newsameep-backend.go-kar.net";

const EMPTY_FORM = {
  name: "",
  phone: "",
  role: "",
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
  const { setVendorInfo } = useVendor();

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
                <span>Role</span>
                <strong>{stylist.role || "-"}</strong>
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
                <span>Role</span>
                <input
                  value={formData.role}
                  onChange={(event) => handleChange("role", event.target.value)}
                  placeholder="Enter role"
                />
              </label>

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
    </div>
  );
}
