const mongoose = require("mongoose");

const SessionSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      required: true,
      ref: "Customer", // adjust if you use a different user model
    },
    vendorId: {
      type: String,
      default: "",
    },
    categoryId: {
      type: String,
      default: "",
    },
    sessionType: {
      type: String,
      enum: ["STANDARD", "CUSTOMER_PORTAL"],
      default: "STANDARD",
      index: true,
    },
    authMethod: {
      type: String,
      enum: ["OTP", "PASSCODE", "STAFF_PASSCODE", "ADMIN_IMPERSONATION", "BYPASS", "UNKNOWN"],
      default: "UNKNOWN",
      index: true,
    },
    principalType: {
      type: String,
      enum: ["OWNER", "STAFF", "ADMIN"],
      default: undefined,
      index: true,
    },
    principalId: { type: String, trim: true, default: "" },
    credentialVersion: { type: Number, min: 0, default: 0 },
    sessionPrincipalKey: { type: String, trim: true, default: undefined, select: false },
    actorType: {
      type: String,
      enum: ["OWNER", "ADMIN", "STAFF"],
      default: undefined,
    },
    actorId: { type: String, trim: true, default: "" },
    actorName: { type: String, trim: true, maxlength: 160, default: "" },
    actorDesignation: { type: String, trim: true, maxlength: 100, default: "" },
    token: {
      type: String,
      default: "",
    },
    loginTime: {
      type: Date,
      required: true,
      default: Date.now,
    },
    expiryTime: {
      type: Date,
      required: true,
    },
    isActive: {
      type: Boolean,
      default: true,
    },
    deviceInfo: {
      type: String,
      default: "",
    },
  },
  {
    timestamps: true,
    toJSON: {
      transform(_doc, ret) {
        delete ret.sessionPrincipalKey;
        return ret;
      },
    },
  }
);

SessionSchema.index(
  { sessionPrincipalKey: 1 },
  {
    unique: true,
    name: "active_vendor_principal_session_unique",
    partialFilterExpression: {
      isActive: true,
      sessionPrincipalKey: { $type: "string" },
    },
  }
);

module.exports = mongoose.model("Session", SessionSchema);
