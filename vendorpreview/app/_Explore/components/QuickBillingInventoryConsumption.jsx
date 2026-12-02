"use client";

import { useEffect, useRef, useState } from "react";
import {
  buildInventoryConsumptionOverrideCommit,
  createInventoryConsumptionDrafts,
  validateInventoryConsumptionOverride,
} from "../inventoryConsumptionUi.mjs";
import "./QuickBillingInventoryConsumption.css";

function formatQuantity(value) {
  return Number(value || 0).toLocaleString("en-IN", { maximumFractionDigits: 6 });
}

export default function QuickBillingInventoryConsumption({
  item,
  previewLine,
  settingsStatus,
  loading,
  requestError,
  onCommit,
}) {
  const [open, setOpen] = useState(false);
  const [drafts, setDrafts] = useState({});
  const [errors, setErrors] = useState({});
  const closeButtonRef = useRef(null);
  const consumptions = previewLine?.consumptions || [];
  const hasValidationErrors = Object.values(errors).some(Boolean);

  useEffect(() => {
    if (!open) return undefined;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    closeButtonRef.current?.focus();
    const onKeyDown = (event) => {
      if (event.key === "Escape") {
        setOpen(false);
        setDrafts({});
        setErrors({});
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const changeDraft = (consumption, value) => {
    const mappingId = String(consumption.mappingId);
    setDrafts((current) => ({ ...current, [mappingId]: value }));
    const validation = validateInventoryConsumptionOverride(value, consumption.baseUnit);
    if (!validation.valid) {
      setErrors((current) => ({ ...current, [mappingId]: validation.message }));
      return;
    }
    setErrors((current) => ({ ...current, [mappingId]: "" }));
  };

  const openEditor = () => {
    setDrafts(createInventoryConsumptionDrafts(item));
    setErrors({});
    setOpen(true);
  };

  function cancelEditing() {
    setOpen(false);
    setDrafts({});
    setErrors({});
  }

  const saveEditing = () => {
    const result = buildInventoryConsumptionOverrideCommit(consumptions, drafts);
    if (!result.valid) {
      setErrors(result.errors);
      return;
    }
    onCommit(result.overrides);
    setOpen(false);
    setErrors({});
  };

  return (
    <>
      <button
        type="button"
        className="quick-billing-item-details-button"
        onClick={openEditor}
      >
        Item Details
        {consumptions.length ? ` · ${consumptions.length} inventory item${consumptions.length === 1 ? "" : "s"}` : ""}
      </button>

      {open ? (
        <div className="quick-billing-inventory-backdrop" role="presentation" onMouseDown={cancelEditing}>
          <section
            className="quick-billing-inventory-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="quick-billing-inventory-title"
            onMouseDown={(event) => event.stopPropagation()}
          >
            <header>
              <div>
                <p>Service consumption</p>
                <h3 id="quick-billing-inventory-title">{item?.name || "Item Details"}</h3>
              </div>
              <button ref={closeButtonRef} type="button" aria-label="Close item details without saving" onClick={cancelEditing}>
                ×
              </button>
            </header>

            {loading ? <div className="quick-billing-inventory-state">Checking inventory mappings...</div> : null}
            {!loading && requestError ? (
              <div className="quick-billing-inventory-state error">{requestError}</div>
            ) : null}
            {!loading && !requestError && consumptions.length === 0 ? (
              <div className="quick-billing-inventory-state">No inventory products are mapped to this service.</div>
            ) : null}

            {!loading && !requestError && consumptions.length > 0 ? (
              <div className="quick-billing-inventory-list">
                {consumptions.map((consumption) => {
                  const mappingId = String(consumption.mappingId);
                  const savedOverride = (item?.inventoryConsumptionOverrides || [])
                    .find((row) => String(row.mappingId) === mappingId)?.totalConsumptionBaseUnits ?? null;
                  const inputValue = Object.prototype.hasOwnProperty.call(drafts, mappingId)
                    ? drafts[mappingId]
                    : savedOverride ?? "";
                  const displayedFinal = inputValue === "" || errors[mappingId]
                    ? consumption.finalConsumptionBaseUnits
                    : Number(inputValue);
                  const insufficient = consumption.insufficientStock === true ||
                    Number(displayedFinal) > Number(consumption.availableStockBaseUnits || 0);
                  return (
                    <div className="quick-billing-inventory-row" key={mappingId}>
                      <div className="quick-billing-inventory-product">
                        <strong>{consumption.productName}</strong>
                        <span>
                          Default: {formatQuantity(consumption.defaultConsumptionPerService)} {consumption.baseUnit}
                          {" × "}{formatQuantity(previewLine.serviceQuantity)} service quantity
                        </span>
                        <span>
                          Default total: {formatQuantity(consumption.defaultTotalConsumptionBaseUnits)} {consumption.baseUnit}
                        </span>
                      </div>
                      <label>
                        Total used ({consumption.baseUnit})
                        <input
                          type="number"
                          min="0"
                          step="1"
                          inputMode="numeric"
                          value={inputValue}
                          placeholder={String(consumption.defaultTotalConsumptionBaseUnits)}
                          onChange={(event) => changeDraft(consumption, event.target.value)}
                          aria-invalid={Boolean(errors[mappingId])}
                        />
                      </label>
                      {errors[mappingId] ? <div className="quick-billing-inventory-validation">{errors[mappingId]}</div> : null}
                      <div className={`quick-billing-inventory-stock${insufficient ? " warning" : ""}`}>
                        Available: {formatQuantity(consumption.availableStockBaseUnits)} {consumption.baseUnit}
                        {insufficient ? " · Combined bill consumption may make stock negative; billing is still allowed." : ""}
                      </div>
                      {inputValue !== "" ? (
                        <button type="button" className="quick-billing-inventory-reset" onClick={() => changeDraft(consumption, "")}>
                          Use mapped default
                        </button>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            ) : null}

            {settingsStatus && settingsStatus !== "ACTIVE" ? (
              <div className="quick-billing-inventory-paused">
                Inventory is {settingsStatus.toLowerCase()}; these quantities will not be deducted.
              </div>
            ) : null}
            <footer>
              <span>Overrides apply only to this bill line.</span>
              <div className="quick-billing-inventory-footer-actions">
                <button type="button" className="secondary" onClick={cancelEditing}>Cancel</button>
                <button type="button" disabled={hasValidationErrors} onClick={saveEditing}>Done</button>
              </div>
            </footer>
          </section>
        </div>
      ) : null}
    </>
  );
}
