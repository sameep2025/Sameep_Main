const mongoose = require("mongoose");

const AuthenticationThrottleSchema = new mongoose.Schema(
  {
    scope: { type: String, required: true, trim: true },
    keyHash: { type: String, required: true, trim: true },
    windowStartedAt: { type: Date, required: true },
    count: { type: Number, min: 0, default: 0 },
    expiresAt: { type: Date, required: true },
  },
  { timestamps: true }
);

AuthenticationThrottleSchema.index(
  { scope: 1, keyHash: 1, windowStartedAt: 1 },
  { unique: true, name: "authentication_throttle_window_unique" }
);
AuthenticationThrottleSchema.index(
  { expiresAt: 1 },
  { expireAfterSeconds: 0, name: "authentication_throttle_expiry" }
);

module.exports = mongoose.model("AuthenticationThrottle", AuthenticationThrottleSchema);
