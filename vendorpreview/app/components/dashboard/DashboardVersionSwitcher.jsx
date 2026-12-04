"use client";

export default function DashboardVersionSwitcher({ value, onChange }) {
  return (
    <div className="dashboard-version-switcher" role="group" aria-label="Dashboard version">
      {[
        ["classic", "Classic Dashboard"],
        ["v2", "New Dashboard"],
      ].map(([variant, label]) => (
        <button
          type="button"
          key={variant}
          className={value === variant ? "active" : ""}
          aria-pressed={value === variant}
          onClick={() => onChange(variant)}
        >
          {label}
        </button>
      ))}
    </div>
  );
}
