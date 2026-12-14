const crypto = require("crypto");
const AuthenticationThrottle = require("../models/AuthenticationThrottle");

const WINDOW_MS = 15 * 60 * 1000;
const LIMITS = Object.freeze({
  VENDOR: 30,
  IP: 10,
});

class AuthenticationRateLimitError extends Error {
  constructor(retryAfterSeconds) {
    super("Too many requests. Please try again later.");
    this.name = "AuthenticationRateLimitError";
    this.code = "rate_limited";
    this.statusCode = 429;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

function hashKey(scope, value) {
  return crypto
    .createHash("sha256")
    .update(`${scope}:${String(value || "unknown").trim().toLowerCase()}`)
    .digest("base64url");
}

function windowStart(nowMs, windowMs = WINDOW_MS) {
  return Math.floor(nowMs / windowMs) * windowMs;
}

async function consumeCounter({
  scope,
  value,
  limit,
  now = new Date(),
  ThrottleModel = AuthenticationThrottle,
}) {
  const nowMs = now.getTime();
  const startedAtMs = windowStart(nowMs);
  const startedAt = new Date(startedAtMs);
  const expiresAt = new Date(startedAtMs + WINDOW_MS * 2);
  const keyHash = hashKey(scope, value);
  let row;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      row = await ThrottleModel.findOneAndUpdate(
        { scope, keyHash, windowStartedAt: startedAt },
        {
          $inc: { count: 1 },
          $setOnInsert: { scope, keyHash, windowStartedAt: startedAt, expiresAt },
        },
        { new: true, upsert: true, setDefaultsOnInsert: true }
      ).lean();
      break;
    } catch (error) {
      if (error?.code !== 11000 || attempt === 1) throw error;
    }
  }

  if (row.count > limit) {
    throw new AuthenticationRateLimitError(
      Math.max(Math.ceil((startedAtMs + WINDOW_MS - nowMs) / 1000), 1)
    );
  }
  return row.count;
}

async function consumeVendorPasscodeAttempt({ vendorId, ipAddress, now, ThrottleModel }) {
  await consumeCounter({
    scope: "vendor_passcode_vendor",
    value: vendorId,
    limit: LIMITS.VENDOR,
    now,
    ThrottleModel,
  });
  await consumeCounter({
    scope: "vendor_passcode_ip",
    value: ipAddress,
    limit: LIMITS.IP,
    now,
    ThrottleModel,
  });
}

module.exports = {
  AuthenticationRateLimitError,
  LIMITS,
  WINDOW_MS,
  consumeCounter,
  consumeVendorPasscodeAttempt,
  hashKey,
};
