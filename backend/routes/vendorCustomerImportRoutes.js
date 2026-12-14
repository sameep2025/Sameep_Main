const express = require("express");
const multer = require("multer");
const {
  confirmCustomerImport,
  downloadCustomerImportErrors,
  downloadCustomerImportTemplate,
  getCustomerImportHistory,
  previewCustomerImport,
} = require("../controllers/vendorCustomerImportController");
const { requireVendorParamWriteAccess, requireVendorSessionAuthMethod } = require("../utils/vendorWriteAuth");

const router = express.Router();
const requireAdminImpersonation = requireVendorSessionAuthMethod("ADMIN_IMPERSONATION");
const authorize = [requireVendorParamWriteAccess(), requireAdminImpersonation];
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 1 },
});

function receiveWorkbook(req, res, next) {
  upload.single("file")(req, res, (error) => {
    if (!error) return next();
    const message = error.code === "LIMIT_FILE_SIZE" ? "Customer file must be 5 MB or smaller" : "Unable to read customer file";
    return res.status(400).json({ success: false, message });
  });
}

router.get("/:vendorId/template.xlsx", ...authorize, downloadCustomerImportTemplate);
router.get("/:vendorId/history", ...authorize, getCustomerImportHistory);
router.get("/:vendorId/previews/:previewId/errors.csv", ...authorize, downloadCustomerImportErrors);
router.post("/:vendorId/preview", ...authorize, receiveWorkbook, previewCustomerImport);
router.post("/:vendorId/previews/:previewId/confirm", ...authorize, confirmCustomerImport);

module.exports = router;
