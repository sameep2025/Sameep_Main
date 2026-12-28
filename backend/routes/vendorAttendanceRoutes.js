const express = require("express");
const attendance = require("../controllers/vendorAttendanceController");
const { requireVendorAccessFromExistingAuth } = require("../utils/vendorWriteAuth");

const router = express.Router();

router.use("/:vendorId", requireVendorAccessFromExistingAuth((req) => req.params.vendorId));
router.get("/:vendorId/daily", attendance.daily);
router.get("/:vendorId/monthly.csv", attendance.monthlyCsv);
router.get("/:vendorId/monthly", attendance.monthly);
router.get("/:vendorId/staff/:staffId/monthly", attendance.staffMonthly);
router.post("/:vendorId/bulk", attendance.bulk);
router.put("/:vendorId/staff/:staffId/date/:date", attendance.putIndividual);
router.delete("/:vendorId/staff/:staffId/date/:date", attendance.reset);

module.exports = router;
