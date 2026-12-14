const jwt = require("jsonwebtoken");
const Session = require("../models/Session");
const VendorResource = require("../models/VendorResource");
const VendorQuickLoginCredential = require("../models/VendorQuickLoginCredential");
const { getJwtSecret } = require("./jwtSecrets");

// Extract token from Authorization: Bearer <token> or x-auth-token header or body.token
function getTokenFromRequest(req) {
  const auth = req.headers["authorization"] || "";
  if (auth.toLowerCase().startsWith("bearer ")) {
    return auth.slice(7).trim();
  }
  if (req.headers["x-auth-token"]) return String(req.headers["x-auth-token"]).trim();
  if (req.body && req.body.token) return String(req.body.token).trim();
  return null;
}

async function validateCustomerSession(token) {
  if (!token) return { ok: false, code: "no_token" };

  let decoded;
  try {
    decoded = jwt.verify(token, getJwtSecret());
  } catch (e) {
    return { ok: false, code: e?.code === "jwt_secret_missing" ? "jwt_secret_missing" : "invalid_token" };
  }

  const customerId = decoded.customerId;
  const vendorId = decoded.vendorId || "";
  const categoryId = decoded.categoryId || "";
  const sessionId = decoded.sessionId || null;

  const decodedPrincipalType = String(decoded.principalType || "").trim();
  const decodedPrincipalId = String(decoded.principalId || "").trim();
  if (!customerId && !(decodedPrincipalType === "STAFF" && decodedPrincipalId && sessionId)) {
    return { ok: false, code: "invalid_payload" };
  }

  const now = new Date();
  const filter = { isActive: true };
  if (sessionId) filter._id = sessionId;
  else filter.userId = customerId;
  if (customerId) filter.userId = customerId;
  if (vendorId) filter.vendorId = String(vendorId);
  if (categoryId) filter.categoryId = String(categoryId);

  const session = await Session.findOne(filter).sort({ loginTime: -1 }).lean();
  if (!session) return { ok: false, code: "no_session" };

  if (!session.expiryTime || new Date(session.expiryTime) <= now) {
    try {
      await Session.updateOne({ _id: session._id }, { $set: { isActive: false } });
    } catch (_) {}
    return { ok: false, code: "expired" };
  }

  const principalType = String(session.principalType || session.actorType || "OWNER").trim();
  const principalId = String(session.principalId || session.actorId || session.userId || "").trim();
  if (
    decodedPrincipalType &&
    (decodedPrincipalType !== principalType || decodedPrincipalId !== principalId)
  ) {
    return { ok: false, code: "invalid_payload" };
  }

  let dashboardPermissions = [];
  if (principalType === "STAFF") {
    const [resource, credential] = await Promise.all([
      VendorResource.findOne({ _id: principalId, vendorId, status: "Active" })
        .select("_id dashboardPermissions")
        .lean(),
      VendorQuickLoginCredential.findOne({
        vendorId,
        subjectType: "STAFF",
        subjectId: principalId,
        configured: true,
      }).select("credentialVersion").lean(),
    ]);
    const expectedVersion = Number(credential?.credentialVersion || 0);
    const sessionVersion = Number(session.credentialVersion || 0);
    const tokenVersion = Number(decoded.credentialVersion || 0);
    if (!resource || !credential || expectedVersion !== sessionVersion || expectedVersion !== tokenVersion) {
      await Session.updateOne({ _id: session._id }, { $set: { isActive: false, expiryTime: now } });
      return { ok: false, code: "revoked" };
    }
    dashboardPermissions = Array.isArray(resource.dashboardPermissions)
      ? resource.dashboardPermissions.map(String)
      : [];
  }

  return {
    ok: true,
    customerId: principalType === "STAFF" ? "" : String(customerId || session.userId || ""),
    vendorId,
    categoryId,
    sessionId,
    authMethod: session.authMethod || "UNKNOWN",
    sessionType: session.sessionType || "STANDARD",
    principalType,
    principalId,
    credentialVersion: Number(session.credentialVersion || 0),
    dashboardPermissions,
    session,
  };
}

async function requireCustomerSession(req, res, next) {
  try {
    const token = getTokenFromRequest(req);
    const result = await validateCustomerSession(token);
    if (!result.ok) {
      const map = {
        no_token: 401,
        invalid_token: 401,
        invalid_payload: 401,
        no_session: 401,
        expired: 401,
        jwt_secret_missing: 500,
      };
      const status = map[result.code] || 401;
      return res.status(status).json({ message: "Session invalid or expired", code: result.code || "invalid" });
    }

    req.auth = {
      customerId: result.customerId,
      vendorId: result.vendorId,
      categoryId: result.categoryId,
      sessionId: result.sessionId,
      authMethod: result.authMethod,
      sessionType: result.sessionType,
      actorType: result.session?.actorType || "",
      actorId: result.session?.actorId || "",
      principalType: result.principalType,
      principalId: result.principalId,
      credentialVersion: result.credentialVersion,
      dashboardPermissions: result.dashboardPermissions,
      session: result.session,
    };

    return next();
  } catch (err) {
    console.error("requireCustomerSession error:", err.message || err);
    return res.status(500).json({ message: "Failed to validate session" });
  }
}

module.exports = {
  getTokenFromRequest,
  validateCustomerSession,
  requireCustomerSession,
};
