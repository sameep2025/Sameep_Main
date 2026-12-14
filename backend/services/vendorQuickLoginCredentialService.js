const crypto = require("crypto");
const bcrypt = require("bcrypt");
const mongoose = require("mongoose");

const DummyVendor = require("../models/DummyVendor");
const VendorResource = require("../models/VendorResource");
const VendorQuickLoginCredential = require("../models/VendorQuickLoginCredential");
const Session = require("../models/Session");
const { getJwtSecret } = require("../utils/jwtSecrets");
const { revokePrincipalSessions } = require("./vendorPrincipalSessionService");

const PASSCODE_PATTERN = /^\d{4}$/;
const FINGERPRINT_CONTEXT = "ynot:vendor-quick-login:v1";

class VendorQuickLoginCredentialError extends Error {
  constructor(message, code, statusCode = 400) {
    super(message);
    this.name = "VendorQuickLoginCredentialError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

function normalizePasscode(value) {
  return typeof value === "string" ? value.trim() : String(value || "").trim();
}

function validatePasscode(value) {
  const passcode = normalizePasscode(value);
  if (!PASSCODE_PATTERN.test(passcode)) {
    throw new VendorQuickLoginCredentialError(
      "Passcode must be exactly 4 numeric digits",
      "invalid_quick_login_passcode"
    );
  }
  return passcode;
}

function passcodeFingerprint(vendorId, passcode, secret = getJwtSecret()) {
  return crypto
    .createHmac("sha256", secret)
    .update(`${FINGERPRINT_CONTEXT}:${String(vendorId)}:${passcode}`)
    .digest("base64url");
}

function duplicatePasscodeError() {
  return new VendorQuickLoginCredentialError(
    "This passcode is already in use for this business",
    "quick_login_passcode_duplicate",
    409
  );
}

function actorFields(actor = {}) {
  const actorType = String(actor.actorType || "").trim();
  const actorId = String(actor.actorId || "").trim();
  if (!['OWNER', 'ADMIN'].includes(actorType) || !actorId) {
    throw new VendorQuickLoginCredentialError(
      "Credential manager identity is unavailable",
      "credential_manager_unavailable",
      403
    );
  }
  return { updatedByType: actorType, updatedById: actorId };
}

async function runInTransaction(work, connection = mongoose.connection) {
  const session = await connection.startSession();
  try {
    let result;
    await session.withTransaction(async () => {
      result = await work(session);
    });
    return result;
  } finally {
    await session.endSession();
  }
}

function mapCredentialError(error) {
  if (error instanceof VendorQuickLoginCredentialError) return error;
  if (error?.code === 11000) return duplicatePasscodeError();
  return error;
}

async function configureStaffPasscode({
  vendorId,
  resourceId,
  passcode: rawPasscode,
  actor,
  connection = mongoose.connection,
  CredentialModel = VendorQuickLoginCredential,
  VendorModel = DummyVendor,
  ResourceModel = VendorResource,
  SessionModel = Session,
}) {
  const passcode = validatePasscode(rawPasscode);
  const fingerprint = passcodeFingerprint(vendorId, passcode);
  const passcodeHash = await bcrypt.hash(passcode, 12);
  const updater = actorFields(actor);

  try {
    return await runInTransaction(async (session) => {
      const [resource, vendor] = await Promise.all([
        ResourceModel.findOne({ _id: resourceId, vendorId }).select("_id").session(session).lean(),
        VendorModel.findById(vendorId)
          .select("+vendorLogin.passcodeHash")
          .session(session)
          .lean(),
      ]);
      if (!resource || !vendor) {
        throw new VendorQuickLoginCredentialError(
          "Staff member was not found for this business",
          "staff_credential_vendor_mismatch",
          404
        );
      }

      const ownerHash = vendor?.vendorLogin?.passcodeHash || "";
      if (ownerHash && await bcrypt.compare(passcode, ownerHash)) {
        throw duplicatePasscodeError();
      }

      const credential = await CredentialModel.findOneAndUpdate(
        { vendorId, subjectType: "STAFF", subjectId: resourceId },
        {
          $set: {
            configured: true,
            passcodeHash,
            passcodeFingerprint: fingerprint,
            ...updater,
          },
          $inc: { credentialVersion: 1 },
          $setOnInsert: { vendorId, subjectType: "STAFF", subjectId: resourceId },
        },
        { new: true, upsert: true, runValidators: true, setDefaultsOnInsert: true, session }
      ).lean();

      await revokePrincipalSessions({
        vendorId,
        principalType: "STAFF",
        principalId: resourceId,
        SessionModel,
        session,
      });

      return { configured: true, credentialVersion: credential.credentialVersion };
    }, connection);
  } catch (error) {
    throw mapCredentialError(error);
  }
}

async function removeStaffPasscode({
  vendorId,
  resourceId,
  actor,
  connection = mongoose.connection,
  CredentialModel = VendorQuickLoginCredential,
  ResourceModel = VendorResource,
  SessionModel = Session,
}) {
  const updater = actorFields(actor);
  return runInTransaction(async (session) => {
    const resource = await ResourceModel.findOne({ _id: resourceId, vendorId })
      .select("_id")
      .session(session)
      .lean();
    if (!resource) {
      throw new VendorQuickLoginCredentialError(
        "Staff member was not found for this business",
        "staff_credential_vendor_mismatch",
        404
      );
    }

    const credential = await CredentialModel.findOneAndUpdate(
      { vendorId, subjectType: "STAFF", subjectId: resourceId },
      {
        $set: {
          configured: false,
          passcodeHash: "",
          passcodeFingerprint: null,
          ...updater,
        },
        $inc: { credentialVersion: 1 },
      },
      { new: true, runValidators: true, session }
    ).lean();

    await revokePrincipalSessions({
      vendorId,
      principalType: "STAFF",
      principalId: resourceId,
      SessionModel,
      session,
    });

    return {
      configured: false,
      credentialVersion: credential?.credentialVersion || 0,
    };
  }, connection);
}

async function configureOwnerPasscode({
  vendorId,
  ownerCustomerId,
  passcode: rawPasscode,
  actor,
  connection = mongoose.connection,
  CredentialModel = VendorQuickLoginCredential,
  VendorModel = DummyVendor,
}) {
  const passcode = validatePasscode(rawPasscode);
  const fingerprint = passcodeFingerprint(vendorId, passcode);
  const passcodeHash = await bcrypt.hash(passcode, 10);
  const updater = actorFields(actor);

  try {
    return await runInTransaction(async (session) => {
      const vendor = await VendorModel.findOne({ _id: vendorId, customerId: ownerCustomerId })
        .select("_id")
        .session(session)
        .lean();
      if (!vendor) {
        throw new VendorQuickLoginCredentialError(
          "Vendor owner session required",
          "vendor_owner_required",
          403
        );
      }

      const credential = await CredentialModel.findOneAndUpdate(
        { vendorId, subjectType: "OWNER", subjectId: ownerCustomerId },
        {
          $set: {
            configured: true,
            passcodeHash,
            passcodeFingerprint: fingerprint,
            ...updater,
          },
          $inc: { credentialVersion: 1 },
          $setOnInsert: { vendorId, subjectType: "OWNER", subjectId: ownerCustomerId },
        },
        { new: true, upsert: true, runValidators: true, setDefaultsOnInsert: true, session }
      ).lean();

      const updateResult = await VendorModel.updateOne(
        { _id: vendorId, customerId: ownerCustomerId },
        {
          $set: {
            "vendorLogin.passcodeHash": passcodeHash,
            "vendorLogin.passcodeUpdatedAt": new Date(),
          },
        },
        { session }
      );
      if (updateResult.matchedCount === 0) {
        throw new VendorQuickLoginCredentialError(
          "Vendor owner session required",
          "vendor_owner_required",
          403
        );
      }

      return { configured: true, credentialVersion: credential.credentialVersion };
    }, connection);
  } catch (error) {
    throw mapCredentialError(error);
  }
}

async function configuredStaffResourceIds(vendorId, CredentialModel = VendorQuickLoginCredential) {
  const rows = await CredentialModel.find({
    vendorId,
    subjectType: "STAFF",
    configured: true,
  }).select("subjectId").lean();
  return new Set(rows.map((row) => String(row.subjectId)));
}

async function findConfiguredCredential({
  vendorId,
  passcode,
  CredentialModel = VendorQuickLoginCredential,
}) {
  const fingerprint = passcodeFingerprint(vendorId, validatePasscode(passcode));
  return CredentialModel.findOne({
    vendorId,
    configured: true,
    passcodeFingerprint: fingerprint,
  })
    .select("+passcodeHash +passcodeFingerprint")
    .lean();
}

module.exports = {
  VendorQuickLoginCredentialError,
  configureOwnerPasscode,
  configureStaffPasscode,
  configuredStaffResourceIds,
  findConfiguredCredential,
  normalizePasscode,
  passcodeFingerprint,
  removeStaffPasscode,
  validatePasscode,
};
