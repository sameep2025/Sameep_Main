const mongoose = require("mongoose");

const ATTENDANCE_STATUSES = Object.freeze([
  "PRESENT",
  "HALF_DAY",
  "LEAVE",
  "PAID_HOLIDAY",
  "ABSENT",
]);

const actorSchema = new mongoose.Schema(
  {
    actorType: { type: String, enum: ["OWNER", "ADMIN", "STAFF"], required: true },
    actorId: { type: String, trim: true, maxlength: 80, required: true },
    actorName: { type: String, trim: true, maxlength: 160, required: true },
    designation: { type: String, trim: true, maxlength: 100, default: "" },
    authMethod: { type: String, trim: true, maxlength: 40, required: true },
  },
  { _id: false }
);

const staffSnapshotSchema = new mongoose.Schema(
  {
    name: { type: String, trim: true, maxlength: 160, required: true },
    designation: { type: String, trim: true, maxlength: 100, default: "" },
  },
  { _id: false }
);

const resetAuditSchema = new mongoose.Schema(
  {
    resetAt: { type: Date, required: true },
    resetBy: { type: actorSchema, required: true },
    previousStatus: { type: String, enum: ATTENDANCE_STATUSES, required: true },
  },
  { _id: false }
);

const staffAttendanceSchema = new mongoose.Schema(
  {
    vendorId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "DummyVendor",
      required: true,
      immutable: true,
    },
    staffResourceId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "VendorResource",
      required: true,
      immutable: true,
    },
    attendanceDate: {
      type: String,
      required: true,
      immutable: true,
      match: /^\d{4}-(0[1-9]|1[0-2])-([0-2]\d|3[01])$/,
    },
    status: { type: String, enum: ATTENDANCE_STATUSES, required: true },
    timeInMinutes: { type: Number, min: 0, max: 1439, default: null },
    timeOutMinutes: { type: Number, min: 0, max: 1439, default: null },
    workingMinutes: { type: Number, min: 0, max: 1439, default: null },
    remarks: { type: String, trim: true, maxlength: 500, default: "" },
    staffSnapshot: { type: staffSnapshotSchema, required: true },
    createdBy: { type: actorSchema, required: true, immutable: true },
    updatedBy: { type: actorSchema, required: true },
    isReset: { type: Boolean, required: true, default: false },
    resetAudit: { type: resetAuditSchema, default: null },
  },
  {
    timestamps: true,
    optimisticConcurrency: true,
    minimize: false,
    toJSON: { virtuals: true },
    toObject: { virtuals: true },
  }
);

staffAttendanceSchema.index(
  { vendorId: 1, staffResourceId: 1, attendanceDate: 1 },
  { unique: true, name: "staff_attendance_vendor_staff_date_unique" }
);
staffAttendanceSchema.index(
  { vendorId: 1, attendanceDate: 1, staffResourceId: 1 },
  { name: "staff_attendance_vendor_daily_list" }
);

staffAttendanceSchema.statics.constants = { ATTENDANCE_STATUSES };

module.exports = mongoose.model("StaffAttendance", staffAttendanceSchema);
