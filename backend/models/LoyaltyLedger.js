const mongoose = require("mongoose");

const LoyaltyLedgerSchema = new mongoose.Schema(
  {
    type: {
      type: String,
      enum: ["EARN", "REDEEM", "EARN_REVERSAL", "REDEEM_REVERSAL"],
      required: true,
    },

    sourceType: {
      type: String,
      enum: ["BILLING", "CAMPAIGN"],
      default: "BILLING",
      immutable: true,
    },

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

    transactionId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Transaction",
      required() {
        return (this.sourceType || "BILLING") === "BILLING";
      },
      index: true,
    },

    campaignRegistrationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "CustomerAcquisitionCampaignRegistration",
      default: null,
      immutable: true,
    },

    billingSessionId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "BillingSession",
      default: null,
      index: true,
    },

    sourceLedgerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "LoyaltyLedger",
      default: null,
      index: true,
    },

    redemptionAllocations: [
      {
        earnLedgerId: {
          type: mongoose.Schema.Types.ObjectId,
          ref: "LoyaltyLedger",
          required: true,
        },
        points: {
          type: Number,
          required: true,
          min: 0,
        },
      },
    ],

    points: {
      type: Number,
      required: true,
    },

    remainingPoints: {
      type: Number,
      default: null,
      index: true,
    },

    expiryDate: {
      type: Date,
      default: null,
      index: true,
    },

    validFrom: {
      type: Date,
      default: null,
      immutable: true,
      index: true,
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

    cancellationIdempotencyKey: {
      type: String,
      trim: true,
      default: "",
    },

    metadata: {
      type: mongoose.Schema.Types.Mixed,
      default: undefined,
    },
  },
  { timestamps: true }
);

LoyaltyLedgerSchema.pre("validate", function validateSourceCombination(next) {
  const sourceType = this.sourceType || "BILLING";

  if (sourceType === "BILLING") {
    if (this.campaignRegistrationId) {
      this.invalidate("campaignRegistrationId", "Billing loyalty cannot reference a campaign registration");
    }
    if (this.validFrom) {
      this.invalidate("validFrom", "Billing loyalty cannot define a campaign validity date");
    }
    return next();
  }

  if (this.type !== "EARN") {
    this.invalidate("type", "Campaign loyalty must be an EARN record");
  }
  if (!this.campaignRegistrationId) {
    this.invalidate("campaignRegistrationId", "Campaign registration is required");
  }
  if (this.transactionId) {
    this.invalidate("transactionId", "Campaign loyalty cannot reference a billing transaction");
  }
  if (this.billingSessionId) {
    this.invalidate("billingSessionId", "Campaign loyalty cannot reference a billing session");
  }
  if (this.sourceLedgerId) {
    this.invalidate("sourceLedgerId", "Campaign loyalty cannot reference a reversal source");
  }
  if (this.redemptionAllocations?.length) {
    this.invalidate("redemptionAllocations", "Campaign loyalty cannot contain redemption allocations");
  }
  if (!Number.isSafeInteger(this.points) || this.points <= 0) {
    this.invalidate("points", "Campaign loyalty points must be a positive integer");
  }
  if (this.isNew && this.remainingPoints == null) {
    this.remainingPoints = this.points;
  }
  if (
    !Number.isSafeInteger(this.remainingPoints) ||
    this.remainingPoints < 0 ||
    this.remainingPoints > this.points
  ) {
    this.invalidate("remainingPoints", "Campaign remaining points must be between zero and awarded points");
  }
  if (this.validFrom && this.expiryDate && this.expiryDate < this.validFrom) {
    this.invalidate("expiryDate", "Campaign loyalty cannot expire before it becomes valid");
  }

  next();
});

LoyaltyLedgerSchema.index({ vendorId: 1, customerId: 1 });
LoyaltyLedgerSchema.index({ transactionId: 1 });
LoyaltyLedgerSchema.index({ customerId: 1, expiryDate: 1 });
LoyaltyLedgerSchema.index(
  { campaignRegistrationId: 1 },
  {
    name: "unique_campaign_loyalty_earn",
    unique: true,
    partialFilterExpression: {
      sourceType: "CAMPAIGN",
      type: "EARN",
      campaignRegistrationId: { $type: "objectId" },
    },
  }
);
LoyaltyLedgerSchema.index(
  { type: 1, sourceLedgerId: 1, billingSessionId: 1 },
  {
    unique: true,
    partialFilterExpression: {
      sourceLedgerId: { $exists: true, $type: "objectId" },
      billingSessionId: { $exists: true, $type: "objectId" },
    },
  }
);

module.exports = mongoose.model("LoyaltyLedger", LoyaltyLedgerSchema);
