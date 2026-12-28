const express = require("express");
const controller = require("../controllers/publicCampaignController");

const router = express.Router();

router.get("/:publicId", controller.details);
router.post("/:publicId/otp/request", controller.requestOtp);
router.post("/:publicId/otp/resend", controller.resendOtp);
router.post("/:publicId/otp/verify-register", controller.verifyAndRegister);

module.exports = router;
