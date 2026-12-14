const mongoose = require("mongoose");

const VendorQuickLoginCredentialSchema = new mongoose.Schema(
  {
    vendorId: {
      type: mongoose.Schema.Types.ObjectId,
      required: true,
      index: true,
    },
    subjectType: {
      type: String,
      enum: ["OWNER", "STAFF"],
      required: true,
    },
    subjectId: {
      type: mongoose.Schema.Types.ObjectId,
      required: true,
    },
    configured: {
      type: Boolean,
      default: false,
    },
    passcodeHash: {
      type: String,
      default: "",
      select: false,
    },
    passcodeFingerprint: {
      type: String,
      default: undefined,
      select: false,
    },
    credentialVersion: {
      type: Number,
      min: 0,
      default: 0,
    },
    updatedByType: {
      type: String,
      enum: ["OWNER", "ADMIN"],
      required: true,
    },
    updatedById: {
      type: String,
      trim: true,
      maxlength: 160,
      required: true,
    },
  },
  {
    timestamps: true,
    toJSON: {
      transform(_doc, ret) {
        delete ret.passcodeHash;
        delete ret.passcodeFingerprint;
        return ret;
      },
    },
    toObject: {
      transform(_doc, ret) {
        delete ret.passcodeHash;
        delete ret.passcodeFingerprint;
        return ret;
      },
    },
  }
);

VendorQuickLoginCredentialSchema.index(
  { vendorId: 1, subjectType: 1, subjectId: 1 },
  { unique: true, name: "vendor_quick_login_subject_unique" }
);
VendorQuickLoginCredentialSchema.index(
  { vendorId: 1, passcodeFingerprint: 1 },
  {
    unique: true,
    name: "vendor_quick_login_passcode_unique",
    partialFilterExpression: {
      configured: true,
      passcodeFingerprint: { $type: "string" },
    },
  }
);

module.exports = mongoose.model(
  "VendorQuickLoginCredential",
  VendorQuickLoginCredentialSchema
);
