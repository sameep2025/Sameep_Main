const mongoose = require("mongoose");
const CustomerImportBatch = require("../models/CustomerImportBatch");
const CustomerImportPreview = require("../models/CustomerImportPreview");
const {
  buildPreview,
  classifyPreview,
  confirmationTokenMatches,
  hashConfirmationToken,
  importValidatedRows,
  makeConfirmationToken,
  makeTemplateWorkbook,
  safeFilename,
} = require("../services/customerImportService");

const PREVIEW_TTL_MS = 24 * 60 * 60 * 1000;
const SUCCESS_STATUSES = ["COMPLETED", "PARTIALLY_COMPLETED"];

function actorFromRequest(req) {
  const sessionAuth = req.vendorSessionAuth || {};
  const session = sessionAuth.session || {};
  return {
    actorId: String(session.actorId || "").trim(),
    actorName: String(session.actorName || "YNOT Admin").trim() || "YNOT Admin",
    sessionId: String(sessionAuth.sessionId || session._id || "").trim(),
  };
}

function csvCell(value) {
  let text = String(value ?? "");
  if (/^[=+\-@]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

async function successfulImportSummary(vendorId) {
  const rows = await CustomerImportBatch.find({ vendorId, status: { $in: SUCCESS_STATUSES } })
    .select("completedAt counts.newVendorCustomers")
    .sort({ completedAt: 1, _id: 1 })
    .lean();
  return {
    firstSuccessfulImportAt: rows[0]?.completedAt || null,
    lastSuccessfulImportAt: rows[rows.length - 1]?.completedAt || null,
    totalSuccessfulImports: rows.length,
    totalNewVendorCustomers: rows.reduce((total, row) => total + Number(row?.counts?.newVendorCustomers || 0), 0),
  };
}

exports.downloadCustomerImportTemplate = async (_req, res) => {
  const buffer = makeTemplateWorkbook();
  res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  res.setHeader("Content-Disposition", 'attachment; filename="ynot-customer-import-template.xlsx"');
  return res.send(buffer);
};

exports.previewCustomerImport = async (req, res) => {
  try {
    const vendorId = String(req.vendorWriteAuth?.vendorId || req.params?.vendorId || "");
    const actor = actorFromRequest(req);
    if (!req.file?.buffer) return res.status(400).json({ success: false, message: "Please upload an Excel file" });
    if (!actor.actorId || !actor.sessionId) return res.status(403).json({ success: false, message: "Admin identity is unavailable" });

    const filename = safeFilename(req.file.originalname);
    if (!/\.xlsx$/i.test(filename)) return res.status(400).json({ success: false, message: "Only .xlsx customer files are supported" });
    const allowedMimeTypes = new Set([
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "application/octet-stream",
      "application/zip",
    ]);
    if (req.file.mimetype && !allowedMimeTypes.has(req.file.mimetype)) {
      return res.status(400).json({ success: false, message: "The uploaded file type is not supported" });
    }
    const parsed = await buildPreview(req.file.buffer);
    const classified = await classifyPreview(vendorId, parsed);
    const confirmationToken = makeConfirmationToken();
    const preview = await CustomerImportPreview.create({
      vendorId,
      adminActorId: actor.actorId,
      adminActorName: actor.actorName,
      adminSessionId: actor.sessionId,
      confirmationTokenHash: hashConfirmationToken(confirmationToken),
      originalFilename: filename,
      totalRows: classified.totalRows,
      duplicateRows: classified.duplicateRows,
      rows: classified.rows,
      rowErrors: classified.errors,
      expiresAt: new Date(Date.now() + PREVIEW_TTL_MS),
    });
    const importSummary = await successfulImportSummary(vendorId);
    return res.status(201).json({
      success: true,
      data: {
        previewId: String(preview._id),
        confirmationToken,
        expiresAt: preview.expiresAt,
        summary: classified.summary,
        errors: classified.errors.slice(0, 200),
        hasMoreErrors: classified.errors.length > 200,
        importSummary,
      },
    });
  } catch (error) {
    console.error("previewCustomerImport error:", error);
    return res.status(error.statusCode || 500).json({ success: false, message: error.message || "Unable to validate customer file" });
  }
};

exports.confirmCustomerImport = async (req, res) => {
  const vendorId = String(req.vendorWriteAuth?.vendorId || req.params?.vendorId || "");
  const previewId = String(req.params?.previewId || "");
  const actor = actorFromRequest(req);
  let batch = null;
  try {
    if (!mongoose.Types.ObjectId.isValid(previewId)) return res.status(400).json({ success: false, message: "Invalid import preview" });
    const preview = await CustomerImportPreview.findOne({
      _id: previewId,
      vendorId,
      adminActorId: actor.actorId,
      adminSessionId: actor.sessionId,
      expiresAt: { $gt: new Date() },
    }).select("+confirmationTokenHash").lean();
    if (!preview || !confirmationTokenMatches(req.body?.confirmationToken, preview.confirmationTokenHash)) {
      return res.status(404).json({ success: false, message: "Import preview is invalid, expired, or belongs to another session" });
    }
    if (!preview.rows.length) {
      return res.status(400).json({ success: false, message: "No valid customer rows are available to import" });
    }
    if (req.body?.confirmGenuineCustomers !== true) {
      return res.status(400).json({ success: false, message: "Confirm that these are genuine existing customers of the business" });
    }

    const previous = await successfulImportSummary(vendorId);
    const reason = String(req.body?.reason || "").trim();
    if (previous.totalSuccessfulImports > 0 && !reason) {
      return res.status(400).json({ success: false, message: "A reason is required for subsequent customer imports" });
    }
    if (reason.length > 500) return res.status(400).json({ success: false, message: "Import reason must be 500 characters or fewer" });

    batch = await CustomerImportBatch.findOne({ previewId });
    if (batch && SUCCESS_STATUSES.includes(batch.status)) {
      return res.json({ success: true, data: batch, idempotentReplay: true });
    }
    if (batch?.status === "PROCESSING" && Date.now() - new Date(batch.updatedAt).getTime() < 10 * 60 * 1000) {
      return res.status(409).json({ success: false, message: "This import is already processing" });
    }
    if (!batch) {
      batch = await CustomerImportBatch.create({
        vendorId,
        previewId,
        originalFilename: preview.originalFilename,
        adminActorId: actor.actorId,
        adminActorName: actor.actorName,
        adminSessionId: actor.sessionId,
        reason,
        status: "PROCESSING",
        counts: {
          totalRows: preview.totalRows,
          duplicateRows: preview.duplicateRows,
          invalidRows: preview.rowErrors.length,
        },
      });
    } else {
      batch.status = "PROCESSING";
      batch.reason = reason;
      batch.lastError = "";
      await batch.save();
    }

    const results = await importValidatedRows({ vendorId, previewRows: preview.rows, batchId: batch._id });
    const { failedRecords = [], ...resultCounts } = results;
    if (failedRecords.length) {
      await CustomerImportPreview.updateOne(
        { _id: preview._id },
        { $push: { rowErrors: { $each: failedRecords } } }
      );
    }
    const counts = {
      totalRows: preview.totalRows,
      duplicateRows: preview.duplicateRows,
      invalidRows: preview.rowErrors.length,
      ...resultCounts,
    };
    const partial = counts.invalidRows > 0 || counts.failedRows > 0;
    batch.status = partial ? "PARTIALLY_COMPLETED" : "COMPLETED";
    batch.counts = counts;
    batch.completedAt = new Date();
    await batch.save();
    return res.json({ success: true, data: batch });
  } catch (error) {
    console.error("confirmCustomerImport error:", error);
    if (batch) {
      batch.status = "FAILED";
      batch.lastError = String(error.message || "Import failed").slice(0, 1000);
      batch.completedAt = new Date();
      await batch.save().catch(() => {});
    }
    if (error?.code === 11000) {
      const existing = await CustomerImportBatch.findOne({ previewId }).lean().catch(() => null);
      if (existing && SUCCESS_STATUSES.includes(existing.status)) return res.json({ success: true, data: existing, idempotentReplay: true });
    }
    return res.status(500).json({ success: false, message: "Customer import failed safely. Retry the same preview." });
  }
};

exports.getCustomerImportHistory = async (req, res) => {
  try {
    const vendorId = String(req.vendorWriteAuth?.vendorId || req.params?.vendorId || "");
    const limit = Math.min(Math.max(Number.parseInt(req.query?.limit, 10) || 20, 1), 100);
    const offset = Math.max(Number.parseInt(req.query?.offset, 10) || 0, 0);
    const [items, total, summary] = await Promise.all([
      CustomerImportBatch.find({ vendorId }).sort({ createdAt: -1, _id: -1 }).skip(offset).limit(limit).lean(),
      CustomerImportBatch.countDocuments({ vendorId }),
      successfulImportSummary(vendorId),
    ]);
    return res.json({ success: true, data: { items, summary, pagination: { limit, offset, total, hasMore: offset + items.length < total } } });
  } catch (error) {
    return res.status(500).json({ success: false, message: "Unable to load customer import history" });
  }
};

exports.downloadCustomerImportErrors = async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params?.previewId)) {
      return res.status(400).json({ success: false, message: "Invalid import preview" });
    }
    const actor = actorFromRequest(req);
    const preview = await CustomerImportPreview.findOne({
      _id: req.params?.previewId,
      vendorId: req.vendorWriteAuth?.vendorId,
      adminActorId: actor.actorId,
      adminSessionId: actor.sessionId,
      expiresAt: { $gt: new Date() },
    }).select("rowErrors").lean();
    if (!preview) return res.status(404).json({ success: false, message: "Error report is unavailable or expired" });
    const lines = [
      ["Row", "Customer Name", "Mobile Number", "Error"].map(csvCell).join(","),
      ...preview.rowErrors.map((row) => [row.rowNumber, row.name, row.mobile, row.message].map(csvCell).join(",")),
    ];
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", 'attachment; filename="customer-import-errors.csv"');
    return res.send(`\uFEFF${lines.join("\r\n")}`);
  } catch (error) {
    return res.status(500).json({ success: false, message: "Unable to generate error report" });
  }
};

exports._private = { actorFromRequest, csvCell, successfulImportSummary };
