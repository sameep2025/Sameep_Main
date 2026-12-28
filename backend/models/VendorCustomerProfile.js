const mongoose = require("mongoose");
const {
  isValidCustomerMonthDay,
} = require("../utils/customerOccasionDate");

const VendorCustomerProfileSchema = new mongoose.Schema(
  {
    vendorId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Vendor",
      required: true,
      index: true,
    },
    customerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Customer",
      required: true,
      index: true,
    },
    displayName: {
      type: String,
      trim: true,
      maxlength: 100,
      default: "",
    },
    birthdayMonthDay: {
      type: String,
      trim: true,
      default: "",
      validate: {
        validator: isValidCustomerMonthDay,
        message: "Birthday must be a valid date in MM/DD format",
      },
    },
    anniversaryMonthDay: {
      type: String,
      trim: true,
      default: "",
      validate: {
        validator: isValidCustomerMonthDay,
        message: "Anniversary must be a valid date in MM/DD format",
      },
    },
    associationSource: {
      type: String,
      enum: ["BILLING", "EXCEL_IMPORT", "MEMBERSHIP", "APPOINTMENT", "MANUAL", "CAMPAIGN", "LEGACY"],
      default: undefined,
    },
    sourceImportBatchId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "CustomerImportBatch",
      default: null,
    },
    lastEnrichedImportBatchId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "CustomerImportBatch",
      default: null,
    },
  },
  { timestamps: true }
);

VendorCustomerProfileSchema.index({ vendorId: 1, customerId: 1 }, { unique: true });
VendorCustomerProfileSchema.index({ vendorId: 1, displayName: 1 });

module.exports = mongoose.model("VendorCustomerProfile", VendorCustomerProfileSchema);
