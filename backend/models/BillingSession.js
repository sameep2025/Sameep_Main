const mongoose = require("mongoose");
const GstInvoiceSnapshotSchema = require("./gstInvoiceSnapshotSchema");
const PrepaidSettlementSnapshotSchema = require("./prepaidSettlementSnapshotSchema");

function isBillingOperatorImmutable() {
  if (!(this instanceof mongoose.Query)) return true;

  const filter = this.getFilter();
  const update = this.getUpdate();
  return !(
    filter?.status === "ACTIVE" &&
    update?.$set?.status === "COMPLETED"
  );
}

function isInitialSettlementFieldImmutable() {
  if (!(this instanceof mongoose.Query)) return true;

  const filter = this.getFilter();
  const update = this.getUpdate();
  return !(
    filter?.status === "ACTIVE" &&
    update?.$set?.status === "COMPLETED"
  );
}

const BillingOperatorSnapshotSchema = new mongoose.Schema(
  {
    actorType: {
      type: String,
      enum: ["OWNER", "ADMIN", "STAFF"],
      required: true,
    },
    actorId: { type: String, trim: true, required: true },
    actorName: { type: String, trim: true, maxlength: 160, required: true },
    designation: { type: String, trim: true, maxlength: 100, default: "" },
    authMethod: {
      type: String,
      enum: ["OTP", "PASSCODE", "ADMIN_IMPERSONATION", "STAFF_PASSCODE"],
      required: true,
    },
  },
  { _id: false }
);

const StylistAllocationSchema = new mongoose.Schema(
  {
    resourceId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "VendorResource",
      required: true,
    },
    resourceName: { type: String, trim: true, required: true },
    allocationBps: { type: Number, min: 0, max: 10000, required: true },
  },
  { _id: false }
);

const InventoryConsumptionOverrideSchema = new mongoose.Schema(
  {
    mappingId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "InventoryServiceMapping",
      required: true,
    },
    totalConsumptionBaseUnits: {
      type: Number,
      min: 0,
      required: true,
      validate: { validator: Number.isSafeInteger, message: "inventory override must be a whole number" },
    },
  },
  { _id: false }
);

const InventoryLineConsumptionSchema = new mongoose.Schema(
  {
    mappingId: { type: mongoose.Schema.Types.ObjectId, required: true },
    productId: { type: mongoose.Schema.Types.ObjectId, required: true },
    productName: { type: String, trim: true, required: true },
    baseUnit: { type: String, enum: ["ml", "g", "pcs"], required: true },
    defaultConsumptionPerService: {
      type: Number, min: 0, required: true,
      validate: { validator: Number.isSafeInteger, message: "default consumption must be a whole number" },
    },
    defaultTotalConsumptionBaseUnits: {
      type: Number, min: 0, required: true,
      validate: { validator: Number.isSafeInteger, message: "default total consumption must be a whole number" },
    },
    overrideTotalConsumptionBaseUnits: {
      type: Number, min: 0, default: null,
      validate: {
        validator: (value) => value === null || Number.isSafeInteger(value),
        message: "override consumption must be a whole number",
      },
    },
    finalConsumptionBaseUnits: {
      type: Number, min: 0, required: true,
      validate: { validator: Number.isSafeInteger, message: "final consumption must be a whole number" },
    },
  },
  { _id: false }
);

const InventoryBillLineSnapshotSchema = new mongoose.Schema(
  {
    lineIndex: { type: Number, min: 0, required: true },
    lineKey: { type: String, trim: true, default: "" },
    serviceSource: {
      type: String,
      enum: ["vendor_price_node", "vendor_menu_node", "custom_package", null],
      default: null,
    },
    serviceId: { type: mongoose.Schema.Types.ObjectId, default: null },
    serviceName: { type: String, trim: true, default: "" },
    serviceQuantity: { type: Number, min: 0, required: true },
    consumptions: { type: [InventoryLineConsumptionSchema], default: [] },
  },
  { _id: false }
);

const InventoryAggregatedDeductionSchema = new mongoose.Schema(
  {
    productId: { type: mongoose.Schema.Types.ObjectId, required: true },
    productName: { type: String, trim: true, required: true },
    baseUnit: { type: String, enum: ["ml", "g", "pcs"], required: true },
    finalConsumptionBaseUnits: {
      type: Number, min: 0, required: true,
      validate: { validator: Number.isSafeInteger, message: "aggregated consumption must be a whole number" },
    },
    serviceDeductionQuantityBaseUnits: {
      type: Number, min: 0, default: 0,
      validate: { validator: Number.isSafeInteger, message: "service deduction quantity must be a whole number" },
    },
    retailDeductionQuantityBaseUnits: {
      type: Number, min: 0, default: 0,
      validate: { validator: Number.isSafeInteger, message: "retail deduction quantity must be a whole number" },
    },
    deductionQuantityBaseUnits: {
      type: Number, min: 0, required: true,
      validate: { validator: Number.isSafeInteger, message: "deduction quantity must be a whole number" },
    },
    mappingIds: [{ type: mongoose.Schema.Types.ObjectId }],
  },
  { _id: false }
);

const InventoryRetailLineSnapshotSchema = new mongoose.Schema(
  {
    lineIndex: { type: Number, min: 0, required: true },
    lineKey: { type: String, trim: true, default: "" },
    productId: { type: mongoose.Schema.Types.ObjectId, required: true },
    productName: { type: String, trim: true, required: true },
    quantityPackages: {
      type: Number, min: 1, required: true,
      validate: { validator: Number.isSafeInteger, message: "retail quantity must be a whole number" },
    },
    packageSizeBaseUnits: {
      type: Number, min: 1, required: true,
      validate: { validator: Number.isSafeInteger, message: "package size must be a whole number" },
    },
    packageLabel: { type: String, trim: true, default: "package" },
    baseUnit: { type: String, enum: ["ml", "g", "pcs"], required: true },
    unitPricePaise: { type: Number, min: 0, required: true },
    totalPricePaise: { type: Number, min: 0, required: true },
    deductionQuantityBaseUnits: {
      type: Number, min: 1, required: true,
      validate: { validator: Number.isSafeInteger, message: "retail deduction must be a whole number" },
    },
    staffAllocations: { type: [StylistAllocationSchema], default: undefined },
    retailStaffId: { type: mongoose.Schema.Types.ObjectId, ref: "VendorResource", default: null },
    retailStaffNameSnapshot: { type: String, trim: true, maxlength: 160, default: "" },
  },
  { _id: false }
);

const InventoryConsumptionSnapshotSchema = new mongoose.Schema(
  {
    version: { type: String, required: true },
    settingsStatus: {
      type: String,
      enum: ["DISABLED", "ACTIVE", "PAUSED"],
      required: true,
    },
    deductionApplied: { type: Boolean, required: true },
    roundingPolicy: { type: String, required: true },
    lines: { type: [InventoryBillLineSnapshotSchema], default: [] },
    retailLines: { type: [InventoryRetailLineSnapshotSchema], default: [] },
    aggregatedProducts: { type: [InventoryAggregatedDeductionSchema], default: [] },
    deductionStatus: {
      type: String,
      enum: ["SKIPPED", "PENDING", "APPLIED", "FAILED"],
      default: "SKIPPED",
    },
    deductionAttempts: { type: Number, min: 0, default: 0 },
    deductionLastAttemptAt: { type: Date, default: null },
    deductionAppliedAt: { type: Date, default: null },
    deductionFailureCode: { type: String, trim: true, maxlength: 100, default: "" },
    deductionFailureMessage: { type: String, trim: true, maxlength: 240, default: "" },
  },
  { _id: false }
);

const BillingItemSchema = new mongoose.Schema(
  {
    itemId: mongoose.Schema.Types.ObjectId,
    lineKey: { type: String, trim: true, maxlength: 180, default: "" },
    itemSource: {
      type: String,
      enum: ["vendor_price_node", "vendor_menu_node", "custom_package", "inventory_product"],
      default: undefined,
    },
    itemType: {
      type: String,
      enum: ["SERVICE", "PACKAGE", "PRODUCT"],
      default: undefined,
    },
    name: String,
    price: Number,
    qty: Number,
    total: Number,

    // ⭐ NEW — hierarchy fields for analytics
    categoryId: mongoose.Schema.Types.ObjectId,
    parentCategoryId: mongoose.Schema.Types.ObjectId,
    rootCategoryId: mongoose.Schema.Types.ObjectId,
    nodePath: [String],
    categoryPathIds: [mongoose.Schema.Types.ObjectId],

    // ⭐ Resource assignment
    resourceId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "VendorResource",
      default: null,
    },
    resourceName: {
      type: String,
      default: "",
    },
    stylistAllocations: {
      type: [StylistAllocationSchema],
      default: undefined,
    },

    inventoryConsumptionOverrides: {
      type: [InventoryConsumptionOverrideSchema],
      default: undefined,
    },

    retailUnitLabel: { type: String, trim: true, maxlength: 80, default: undefined },
    retailPackageSizeBaseUnits: { type: Number, min: 1, default: undefined },
    retailBaseUnit: { type: String, enum: ["ml", "g", "pcs"], default: undefined },
    retailGstRateBps: { type: Number, min: 0, max: 10000, default: undefined },
    retailHsn: { type: String, trim: true, maxlength: 8, default: undefined },
    retailStaffId: { type: mongoose.Schema.Types.ObjectId, ref: "VendorResource", default: null },
    retailStaffNameSnapshot: { type: String, trim: true, maxlength: 160, default: "" },

    membershipEligible: {
      type: Boolean,
      default: undefined,
    },
    membershipDiscountApplied: {
      type: Boolean,
      default: undefined,
    },
    membershipDiscountAmount: {
      type: Number,
      min: 0,
      default: undefined,
    },
    manualDiscountEligible: {
      type: Boolean,
      default: undefined,
    },
    manualDiscountAmount: {
      type: Number,
      min: 0,
      default: undefined,
    },
    finalLineAmount: {
      type: Number,
      min: 0,
      default: undefined,
    },
    rewardsEligible: {
      type: Boolean,
      default: undefined,
    },
  },
  { _id: false }
);


const BillingSessionSchema = new mongoose.Schema(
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
      required: false,
      default: null,
    },

    customerPhoneSnapshot: {
      type: String,
      trim: true,
      default: "",
    },

    customerNameSnapshot: {
      type: String,
      trim: true,
      maxlength: 100,
      default: "",
    },

    billingMode: {
      type: String,
      enum: ["LOYALTY", "WALK_IN"],
      default: "WALK_IN",
    },

    gstInvoiceMode: {
      type: String,
      enum: ["NONE", "TEST", "LIVE"],
      default: "NONE",
      immutable: true,
    },

    cartItems: [BillingItemSchema],

    totalAmount: {
      type: Number,
      default: 0,
    },

    grossAmount: {
      type: Number,
      min: 0,
      default: undefined,
    },

    discountAmount: {
      type: Number,
      min: 0,
      default: undefined,
    },

    manualDiscountMode: {
      type: String,
      enum: ["amount", "percent", null],
      default: undefined,
    },

    manualDiscountPercent: {
      type: Number,
      min: 0,
      max: 100,
      default: undefined,
    },

    membershipDiscountAmount: {
      type: Number,
      min: 0,
      default: undefined,
    },

    additionalManualDiscountAmount: {
      type: Number,
      min: 0,
      default: undefined,
    },

    membershipBillingSnapshot: {
      customerMembershipId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "CustomerMembership",
        default: null,
      },
      membershipPlanId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "MembershipPlan",
        default: null,
      },
      planName: {
        type: String,
        trim: true,
        default: "",
      },
      discountPercentage: {
        type: Number,
        min: 0,
        default: undefined,
      },
      minimumBillAmount: {
        type: Number,
        min: 0,
        default: undefined,
      },
      allowAdditionalDiscountOnMembershipItems: {
        type: Boolean,
        default: undefined,
      },
      allowRewardsOnMembershipItems: {
        type: Boolean,
        default: undefined,
      },
      benefitSemanticsVersion: {
        type: String,
        trim: true,
        default: "",
      },
      benefitRulesSource: {
        type: String,
        trim: true,
        default: "",
      },
      eligibilitySource: {
        type: String,
        trim: true,
        default: "",
      },
    },

    pointsEarned: {
      type: Number,
      default: 0,
    },

    pointsRedeemed: {
      type: Number,
      default: 0,
    },

    paymentMode: {
      type: String,
      enum: ["ONLINE", "CASH", "CARD", "SPLIT", "PREPAID_VALUE", "PREPAID_SESSIONS"],
      default: undefined,
    },

    paymentBreakdown: {
      cashAmountPaise: { type: Number, min: 0, default: undefined },
      onlineAmountPaise: { type: Number, min: 0, default: undefined },
      cardAmountPaise: { type: Number, min: 0, default: undefined },
    },

    paymentTrackingVersion: {
      type: Number,
      enum: [1],
      default: undefined,
      immutable: isInitialSettlementFieldImmutable,
    },
    payablePaise: {
      type: Number,
      min: 0,
      default: undefined,
      immutable: isInitialSettlementFieldImmutable,
      validate: { validator: Number.isSafeInteger, message: "Payable amount must be integer paise" },
    },
    receivedPaise: {
      type: Number,
      min: 0,
      default: undefined,
      validate: { validator: Number.isSafeInteger, message: "Received amount must be integer paise" },
    },
    outstandingPaise: {
      type: Number,
      min: 0,
      default: undefined,
      validate: { validator: Number.isSafeInteger, message: "Outstanding amount must be integer paise" },
    },
    paymentStatus: {
      type: String,
      enum: ["UNPAID", "PARTIALLY_PAID", "PAID", "CANCELLED"],
      default: undefined,
    },
    latestPaymentAt: {
      type: Date,
      default: null,
    },

    otpVerified: {
      type: Boolean,
      default: false,
    },

    status: {
      type: String,
      enum: ["ACTIVE", "COMPLETED", "CANCELLED", "SUPERSEDED"],
      default: "ACTIVE",
    },

    completedAt: {
      type: Date,
      default: null,
    },

    billedBy: {
      type: BillingOperatorSnapshotSchema,
      default: undefined,
      immutable: isBillingOperatorImmutable,
    },

    cancelledAt: {
      type: Date,
      default: null,
    },

    cancelledBy: {
      type: mongoose.Schema.Types.ObjectId,
      default: null,
    },

    cancellationReason: {
      type: String,
      trim: true,
      default: "",
    },

    cancellationNote: {
      type: String,
      trim: true,
      default: "",
    },

    cancellationOtpPhoneSnapshot: {
      type: String,
      trim: true,
      default: "",
    },

    cancellationOtpVerifiedAt: {
      type: Date,
      default: null,
    },

    cancellationAuthorizationMethod: {
      type: String,
      enum: ["OTP", "VENDOR_CONFIRM"],
      default: undefined,
    },

    cancellationIdempotencyKey: {
      type: String,
      trim: true,
      default: "",
    },

    supersededAt: {
      type: Date,
      default: null,
    },

    supersededBy: {
      type: mongoose.Schema.Types.ObjectId,
      default: null,
    },

    supersededByBillingSessionId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "BillingSession",
      default: null,
    },

    originalBillingSessionId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "BillingSession",
      default: null,
    },

    replacementBillingSessionId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "BillingSession",
      default: null,
    },

    publicAccessCode: {
      type: String,
      trim: true,
    },

    publicAccessExpiresAt: {
      type: Date,
      default: null,
    },

    gstInvoiceSnapshot: {
      type: GstInvoiceSnapshotSchema,
      default: undefined,
      immutable: true,
    },
    prepaidSettlementSnapshot: {
      type: PrepaidSettlementSnapshotSchema,
      default: undefined,
      immutable: true,
    },
    inventoryConsumptionSnapshot: {
      type: InventoryConsumptionSnapshotSchema,
      default: undefined,
      immutable: true,
    },
  },
  { timestamps: true }
);

BillingSessionSchema.index({ vendorId: 1, createdAt: -1 });
BillingSessionSchema.index({ customerId: 1 });
BillingSessionSchema.index({ publicAccessCode: 1 }, { unique: true, sparse: true });
BillingSessionSchema.index(
  { vendorId: 1, status: 1, paymentStatus: 1, completedAt: -1 },
  {
    partialFilterExpression: {
      status: "COMPLETED",
      paymentStatus: { $in: ["UNPAID", "PARTIALLY_PAID"] },
    },
    name: "billing_outstanding_vendor_status_date",
  }
);
BillingSessionSchema.index(
  { vendorId: 1, "gstInvoiceSnapshot.invoiceNumber": 1 },
  {
    unique: true,
    partialFilterExpression: { "gstInvoiceSnapshot.invoiceNumber": { $type: "string" } },
    name: "gst_invoice_number_per_vendor_unique",
  }
);
BillingSessionSchema.index(
  {
    vendorId: 1,
    "gstInvoiceSnapshot.documentMode": 1,
    "gstInvoiceSnapshot.invoiceIssueDate": -1,
    status: 1,
  },
  {
    partialFilterExpression: { "gstInvoiceSnapshot.invoiceNumber": { $type: "string" } },
    name: "gst_report_vendor_mode_date_status",
  }
);

function rejectBillingSessionReplacement(next) {
  const error = new Error("Billing sessions cannot be replaced");
  error.code = "billing_session_replacement_forbidden";
  next(error);
}

["replaceOne", "findOneAndReplace"].forEach((operation) => {
  BillingSessionSchema.pre(operation, rejectBillingSessionReplacement);
});

module.exports = mongoose.model("BillingSession", BillingSessionSchema);
