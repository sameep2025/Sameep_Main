const express = require("express");
const controller = require("../controllers/customerAcquisitionCampaignController");
const { requireCampaignSubscriptionEligibility } = require("../services/campaignSubscriptionEligibilityService");
const { requireVendorAccessFromExistingAuth } = require("../utils/vendorWriteAuth");

const router = express.Router();

router.use(requireVendorAccessFromExistingAuth((req) => req.headers["x-vendor-id"] || ""));
router.use(requireCampaignSubscriptionEligibility());

router.post("/", controller.create);
router.get("/", controller.list);
router.get("/:campaignId/qr.png", controller.qr);
router.get("/:campaignId/registrations.csv", controller.registrationsCsv);
router.get("/:campaignId/registrations", controller.registrations);
router.get("/:campaignId", controller.get);
router.patch("/:campaignId", controller.update);
router.delete("/:campaignId", controller.remove);
router.post("/:campaignId/pause", controller.pause);
router.post("/:campaignId/resume", controller.resume);

module.exports = router;
