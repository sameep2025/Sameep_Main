const jwt = require("jsonwebtoken");
const Session = require("../models/Session");
const { getSessionValidityHours } = require("../utils/sessionConfig");
const { getJwtSecret } = require("../utils/jwtSecrets");

function principalSessionKey(vendorId, principalType, principalId) {
  return `${String(vendorId || "")}:${String(principalType)}:${String(principalId)}`;
}

async function revokePrincipalSessions({
  vendorId,
  principalType,
  principalId,
  now = new Date(),
  SessionModel = Session,
  session = null,
}) {
  return SessionModel.updateMany(
    {
      vendorId: String(vendorId),
      principalType,
      principalId: String(principalId),
      isActive: true,
    },
    { $set: { isActive: false, expiryTime: now } },
    session ? { session } : undefined
  );
}

async function createPrincipalSession({
  ownerCustomerId,
  vendorId,
  categoryId = "",
  authMethod,
  principalType,
  principalId,
  actorName,
  actorDesignation = "",
  credentialVersion = 0,
  deviceInfo = "",
  SessionModel = Session,
}) {
  const hours = await getSessionValidityHours(4);
  const now = new Date();
  const expiryTime = new Date(now.getTime() + hours * 60 * 60 * 1000);
  const key = principalSessionKey(vendorId, principalType, principalId);
  const baseFilter = {
    vendorId: String(vendorId || ""),
    isActive: true,
    ...(categoryId ? { categoryId: String(categoryId) } : {}),
  };

  for (let attempt = 0; attempt < 3; attempt += 1) {
    await SessionModel.updateMany(
      principalType === "OWNER"
        ? {
            ...baseFilter,
            $or: [
              { sessionPrincipalKey: key },
              {
                userId: ownerCustomerId,
                principalType: { $exists: false },
                authMethod: { $in: ["OTP", "PASSCODE", "UNKNOWN"] },
              },
            ],
          }
        : { ...baseFilter, sessionPrincipalKey: key },
      { $set: { isActive: false, expiryTime: now } }
    );

    try {
      const session = await SessionModel.create({
        userId: ownerCustomerId,
        vendorId: String(vendorId || ""),
        categoryId: String(categoryId || ""),
        authMethod,
        principalType,
        principalId: String(principalId),
        credentialVersion,
        sessionPrincipalKey: key,
        actorType: principalType,
        actorId: String(principalId),
        actorName,
        actorDesignation,
        loginTime: now,
        expiryTime,
        isActive: true,
        deviceInfo,
      });

      const payload = {
        vendorId: String(vendorId || ""),
        categoryId: String(categoryId || ""),
        sessionId: String(session._id),
        authMethod,
        principalType,
        principalId: String(principalId),
        credentialVersion,
        ...(principalType === "OWNER" ? { customerId: String(ownerCustomerId) } : {}),
      };
      const token = jwt.sign(payload, getJwtSecret(), { expiresIn: `${hours}h` });
      await SessionModel.updateOne({ _id: session._id }, { $set: { token } });
      session.token = token;
      return { session, token };
    } catch (error) {
      if (error?.code !== 11000 || attempt === 2) throw error;
    }
  }
  throw new Error("Unable to create principal session");
}

module.exports = {
  createPrincipalSession,
  principalSessionKey,
  revokePrincipalSessions,
};
