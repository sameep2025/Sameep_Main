const express = require("express");
const router = express.Router();
const {
  getVendorCustomer,
  getVendorCustomerDirectory,
  getVendorCustomerOccasions,
  getVendorCustomerProfile,
  resolveVendorCustomer,
  updateVendorCustomerDirectoryProfile,
  updateVendorCustomerName,
} = require("../controllers/vendorCustomerController");
const { requireVendorAccessFromExistingAuth } = require("../utils/vendorWriteAuth");

function resolveVendorQueryId(req) {
  return req.query?.vendorId || "";
}

function resolveVendorBodyOrQueryId(req) {
  return req.body?.vendorId || req.query?.vendorId || "";
}

router.get("/customer", requireVendorAccessFromExistingAuth(resolveVendorQueryId), getVendorCustomer);
router.post(
  "/customer/resolve",
  requireVendorAccessFromExistingAuth(resolveVendorBodyOrQueryId),
  resolveVendorCustomer
);
router.get(
  "/customer/profile",
  requireVendorAccessFromExistingAuth(resolveVendorQueryId),
  getVendorCustomerProfile
);
router.patch(
  "/customer/profile",
  requireVendorAccessFromExistingAuth(resolveVendorBodyOrQueryId),
  updateVendorCustomerName
);
router.get(
  "/customer-directory",
  requireVendorAccessFromExistingAuth(resolveVendorQueryId),
  getVendorCustomerDirectory
);
router.get(
  "/customer-occasions",
  requireVendorAccessFromExistingAuth(resolveVendorQueryId),
  getVendorCustomerOccasions
);
router.patch(
  "/customer-directory",
  requireVendorAccessFromExistingAuth(resolveVendorBodyOrQueryId),
  updateVendorCustomerDirectoryProfile
);

module.exports = router;
