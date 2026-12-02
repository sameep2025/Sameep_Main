const express = require("express");
const inventory = require("../controllers/vendorInventoryController");
const { requireVendorAccessFromExistingAuth } = require("../utils/vendorWriteAuth");

const router = express.Router();

router.use("/:vendorId", requireVendorAccessFromExistingAuth((req) => req.params.vendorId));

router.get("/:vendorId/settings", inventory.getSettings);
router.post("/:vendorId/settings/activate", inventory.activateSettings);
router.post("/:vendorId/settings/pause", inventory.pauseSettings);
router.post("/:vendorId/settings/resume", inventory.resumeSettings);
router.get("/:vendorId/summary", inventory.getSummary);
router.get("/:vendorId/reports/:reportType/csv", inventory.exportInventoryReportCsv);
router.get("/:vendorId/reports/:reportType", inventory.getInventoryReport);
router.get("/:vendorId/retail-catalog", inventory.listRetailBillingCatalog);
router.post("/:vendorId/consumption-preview", inventory.previewServiceConsumption);
router.post("/:vendorId/billing/:billingId/retry-deduction", inventory.retryBillingDeduction);

router.get("/:vendorId/services", inventory.getEligibleServices);
router.get("/:vendorId/mappings", inventory.getMappings);
router.post("/:vendorId/mappings", inventory.createMapping);
router.patch("/:vendorId/mappings/:mappingId", inventory.updateMapping);
router.delete("/:vendorId/mappings/:mappingId", inventory.removeMapping);

router.get("/:vendorId/products", inventory.listProducts);
router.post("/:vendorId/products", inventory.createProduct);
router.get("/:vendorId/products/:productId", inventory.getProduct);
router.patch("/:vendorId/products/:productId", inventory.updateProduct);
router.post("/:vendorId/products/:productId/archive", inventory.archiveProduct);
router.post("/:vendorId/products/:productId/restore", inventory.restoreProduct);

router.post("/:vendorId/products/:productId/opening-stock", inventory.openingStock);
router.post("/:vendorId/products/:productId/stock-receipts", inventory.addStock);
router.post("/:vendorId/products/:productId/adjustments", inventory.adjustStock);
router.post("/:vendorId/products/:productId/stock-checks/preview", inventory.previewStockCheck);
router.post("/:vendorId/products/:productId/stock-checks/confirm", inventory.confirmStockCheck);
router.post("/:vendorId/products/:productId/usage", inventory.recordUsage);

router.get("/:vendorId/products/:productId/history", inventory.getProductHistory);
router.get("/:vendorId/history", inventory.getVendorHistory);

module.exports = router;
