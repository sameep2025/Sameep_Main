const mongoose = require("mongoose");

const staffIncentivePlanSchema = new mongoose.Schema(
  {
    vendorId: {
      type: mongoose.Schema.Types.ObjectId,
      required: true,
      index: true,
    },
    resourceId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "VendorResource",
      required: true,
      index: true,
    },
    effectiveMonth: {
      type: String,
      required: true,
      match: /^\d{4}-(0[1-9]|1[0-2])$/,
    },
    monthlySalaryPaise: {
      type: Number,
      required: true,
      min: 0,
      validate: Number.isSafeInteger,
    },
    monthlySalesTargetPaise: {
      type: Number,
      required: true,
      min: 0,
      validate: Number.isSafeInteger,
    },
    incentiveRateBps: {
      type: Number,
      required: true,
      min: 0,
      max: 10000,
      validate: Number.isSafeInteger,
    },
  },
  { timestamps: true }
);

staffIncentivePlanSchema.index(
  { vendorId: 1, resourceId: 1, effectiveMonth: 1 },
  { unique: true }
);
staffIncentivePlanSchema.index({ vendorId: 1, effectiveMonth: -1, resourceId: 1 });

module.exports = mongoose.model("StaffIncentivePlan", staffIncentivePlanSchema);
