"use client";

import { useState } from "react";
import StaffAttendanceDaily from "./StaffAttendanceDaily";
import StaffAttendanceMonthly from "./StaffAttendanceMonthly";
import "./StaffAttendanceMonthly.css";

export default function StaffAttendanceDashboard({ vendorId }) {
  const [view, setView] = useState("daily");
  return (
    <div className="attendance-module">
      <nav className="attendance-view-tabs" aria-label="Staff attendance views">
        <button type="button" className={view === "daily" ? "active" : ""} onClick={() => setView("daily")}>Daily View</button>
        <button type="button" className={view === "monthly" ? "active" : ""} onClick={() => setView("monthly")}>Monthly View</button>
      </nav>
      {view === "daily"
        ? <StaffAttendanceDaily vendorId={vendorId} />
        : <StaffAttendanceMonthly vendorId={vendorId} />}
    </div>
  );
}
