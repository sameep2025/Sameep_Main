const mongoose = require("mongoose");

const lifecycleActorSchema = new mongoose.Schema(
  {
    actorType: { type: String, enum: ["OWNER", "ADMIN", "STAFF", "SYSTEM"], required: true },
    actorId: { type: String, trim: true, maxlength: 80, default: "" },
    actorName: { type: String, trim: true, maxlength: 160, default: "" },
  },
  { _id: false }
);

const lifecycleEventSchema = new mongoose.Schema(
  {
    status: { type: String, enum: ["Active", "Inactive"], required: true },
    effectiveDate: {
      type: String,
      required: true,
      match: /^\d{4}-(0[1-9]|1[0-2])-([0-2]\d|3[01])$/,
    },
    changedAt: { type: Date, required: true },
    changedBy: { type: lifecycleActorSchema, required: true },
  },
  { _id: false }
);

const vendorResourceSchema = new mongoose.Schema(
  {
    vendorId: {
      type: mongoose.Schema.Types.ObjectId,
      required: true,
      index: true,
    },

    name: {
      type: String,
      required: true,
    },

    role: {
      type: String,
      default: "",
    },

    phone: {
      type: String,
      default: "",
    },

    joiningDate: {
      type: String,
      default: undefined,
      match: /^\d{4}-(0[1-9]|1[0-2])-([0-2]\d|3[01])$/,
    },

    status: {
      type: String,
      enum: ["Active", "Inactive"],
      default: "Active",
    },

    showInBillingStylistSelection: {
      type: Boolean,
      default: true,
    },

    dashboardPermissions: {
      type: [String],
      default: [],
    },

    lifecycleHistory: {
      type: [lifecycleEventSchema],
      default: undefined,
    },

    attendanceRevision: {
      type: Number,
      default: 0,
      select: false,
    },
  },
  { timestamps: true }
);

module.exports = mongoose.model("VendorResource", vendorResourceSchema);
