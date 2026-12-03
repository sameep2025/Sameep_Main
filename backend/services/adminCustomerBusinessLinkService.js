const Customer = require("../models/Customer");
const DummyVendor = require("../models/DummyVendor");
const Vendor = require("../models/Vendor");

function normalizeIndianMobile(value) {
  let digits = String(value || "").replace(/\D/g, "");
  if (digits.length === 12 && digits.startsWith("91")) digits = digits.slice(2);
  if (digits.length !== 10 || !/^[6-9]\d{9}$/.test(digits)) return "";
  return digits;
}

function customerMobile(customer = {}) {
  return normalizeIndianMobile(
    customer.fullNumber || `${customer.countryCode || ""}${customer.phone || ""}`
  );
}

function businessSummary(vendor, source) {
  const category = vendor?.categoryId;
  return {
    state: "LINKED",
    vendorId: String(vendor?._id || ""),
    source,
    businessName: String(vendor?.businessName || "").trim() || "Unnamed business",
    categoryName: String(category?.name || "").trim() || "Category unavailable",
    categoryId: String(category?._id || category || ""),
    businessStatus: String(vendor?.status || "").trim(),
  };
}

function linkCustomersToBusinesses(customers = [], businesses = []) {
  const byCustomerId = new Map();
  const byPhone = new Map();
  businesses.forEach(({ vendor, source }) => {
    const customerId = String(vendor?.customerId?._id || vendor?.customerId || "");
    if (customerId) {
      if (!byCustomerId.has(customerId)) byCustomerId.set(customerId, []);
      byCustomerId.get(customerId).push({ vendor, source });
    }
    const phone = normalizeIndianMobile(vendor?.phone);
    if (phone) {
      if (!byPhone.has(phone)) byPhone.set(phone, []);
      byPhone.get(phone).push({ vendor, source });
    }
  });

  return customers.map((customer) => {
    const customerId = String(customer?._id || "");
    const explicitMatches = byCustomerId.get(customerId) || [];
    const matches = explicitMatches.length
      ? explicitMatches
      : byPhone.get(customerMobile(customer)) || [];
    const uniqueMatches = Array.from(new Map(
      matches.map((entry) => [`${entry.source}:${entry.vendor?._id}`, entry])
    ).values());

    let linkedBusiness = { state: "NONE" };
    if (uniqueMatches.length === 1) {
      linkedBusiness = businessSummary(uniqueMatches[0].vendor, uniqueMatches[0].source);
    } else if (uniqueMatches.length > 1) {
      linkedBusiness = {
        state: "CONFLICT",
        matchCount: uniqueMatches.length,
      };
    }
    return { ...customer, linkedBusiness };
  });
}

function phoneMatchRegex(phone) {
  const separatedDigits = phone.split("").join("\\D*");
  return new RegExp(`^(?:\\+?91\\D*)?${separatedDigits}$`);
}

async function loadAdminCustomersWithBusinesses(dependencies = {}) {
  const CustomerModel = dependencies.CustomerModel || Customer;
  const DummyVendorModel = dependencies.DummyVendorModel || DummyVendor;
  const VendorModel = dependencies.VendorModel || Vendor;
  const customers = await CustomerModel.find()
    .select("countryCode phone fullNumber displayName createdAt")
    .sort({ createdAt: -1, _id: -1 })
    .lean();
  if (!customers.length) return [];

  const customerIds = customers.map((customer) => customer._id).filter(Boolean);
  const phones = Array.from(new Set(customers.map(customerMobile).filter(Boolean)));
  const match = {
    $or: [
      { customerId: { $in: customerIds } },
      ...(phones.length ? [{ phone: { $in: phones } }, ...phones.map((phone) => ({ phone: phoneMatchRegex(phone) }))] : []),
    ],
  };
  const select = "_id customerId phone businessName categoryId status";
  const [dummyVendors, legacyVendors] = await Promise.all([
    DummyVendorModel.find(match).select(select).populate("categoryId", "name").lean(),
    VendorModel.find(match).select(select).populate("categoryId", "name").lean(),
  ]);
  return linkCustomersToBusinesses(customers, [
    ...dummyVendors.map((vendor) => ({ vendor, source: "dummy" })),
    ...legacyVendors.map((vendor) => ({ vendor, source: "legacy" })),
  ]);
}

module.exports = {
  customerMobile,
  linkCustomersToBusinesses,
  loadAdminCustomersWithBusinesses,
  normalizeIndianMobile,
};
