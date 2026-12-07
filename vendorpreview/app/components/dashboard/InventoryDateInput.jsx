"use client";

export default function InventoryDateInput({ className = "", value = "", ...props }) {
  const hasValue = Boolean(value);

  return (
    <span className={`inventory-date-control ${hasValue ? "has-value" : "is-empty"}`}>
      <input
        {...props}
        className={`inventory-date-input ${className}`.trim()}
        type="date"
        value={value}
      />
      {!hasValue ? <span className="inventory-date-placeholder" aria-hidden="true">Select date</span> : null}
      <span className="inventory-date-icon" aria-hidden="true" />
    </span>
  );
}
