const mongoose = require("mongoose");

const staffSalesEligibilityPlanSchema = new mongoose.Schema(
  {
    vendorId: {
      type: mongoose.Schema.Types.ObjectId,
      required: true,
      index: true,
    },
    effectiveMonth: {
      type: String,
      required: true,
      match: /^\d{4}-(0[1-9]|1[0-2])$/,
    },
    includeServiceSales: {
      type: Boolean,
      required: true,
      default: true,
    },
    includeRetailProductSales: {
      type: Boolean,
      required: true,
      default: false,
    },
  },
  { timestamps: true }
);

staffSalesEligibilityPlanSchema.index(
  { vendorId: 1, effectiveMonth: 1 },
  { unique: true }
);

module.exports = mongoose.model("StaffSalesEligibilityPlan", staffSalesEligibilityPlanSchema);
