const mongoose = require("mongoose");
const BillingSession = require("../models/BillingSession");
const Customer = require("../models/Customer");
const CustomerMembership = require("../models/CustomerMembership");
const Enquiry = require("../models/Enquiry");
const VendorCustomerProfile = require("../models/VendorCustomerProfile");
const WhatsappMarketingConsent = require("../models/WhatsappMarketingConsent");
const { normalizeCustomerName } = require("../utils/customerName");
const {
  filterDirectoryRowsForOccasions,
  pageCustomerOccasions,
} = require("./customerOccasionService");

const DIRECTORY_LIMIT_MAX = 100;
const MARKETING_SELECTION_LIMIT = 500;

class VendorCustomerDirectoryError extends Error {
  constructor(message, code, statusCode = 400) {
    super(message);
    this.name = "VendorCustomerDirectoryError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

function normalizePhoneDigits(value = "") {
  return String(value || "").replace(/\D/g, "");
}

function normalizeLocalPhone(value = "") {
  const digits = normalizePhoneDigits(value);
  return digits.length === 12 && digits.startsWith("91") ? digits.slice(2) : digits;
}

function normalizeFullPhone(value = "") {
  const local = normalizeLocalPhone(value);
  return /^\d{10}$/.test(local) ? `91${local}` : normalizePhoneDigits(value);
}

function validObjectId(value) {
  return mongoose.Types.ObjectId.isValid(String(value || ""));
}

function cleanDirectoryPagination({ limit, offset } = {}) {
  const parsedLimit = Number.parseInt(limit, 10);
  const parsedOffset = Number.parseInt(offset, 10);
  return {
    limit: Number.isInteger(parsedLimit) ? Math.min(Math.max(parsedLimit, 1), DIRECTORY_LIMIT_MAX) : 20,
    offset: Number.isInteger(parsedOffset) ? Math.max(parsedOffset, 0) : 0,
  };
}

function customerPhone(customer = {}) {
  return normalizeLocalPhone(customer.phone || customer.fullNumber || "");
}

function addFallback(target, source = {}, priority) {
  const name = normalizeCustomerName(source.name || "");
  const phone = normalizeLocalPhone(source.phone || "");
  if (name && priority < target.namePriority) {
    target.name = name;
    target.namePriority = priority;
  }
  if (phone && priority < target.phonePriority) {
    target.phone = phone;
    target.phonePriority = priority;
  }
}

function assembleVendorCustomerDirectory({ profiles = [], bills = [], memberships = [], appointments = [], customers = [], consents = [] } = {}) {
  const customerById = new Map();
  const customerByPhone = new Map();
  customers.forEach((customer) => {
    const id = String(customer?._id || "");
    if (id) customerById.set(id, customer);
    const localPhone = customerPhone(customer);
    if (localPhone) customerByPhone.set(localPhone, customer);
  });

  const entries = new Map();
  const resolveIdentity = ({ customerId, phone, allowPhoneOnly = false } = {}) => {
    const id = String(customerId || "");
    const localPhone = normalizeLocalPhone(phone);
    const matchedCustomer = customerById.get(id) || customerByPhone.get(localPhone);
    const resolvedId = String(matchedCustomer?._id || (validObjectId(id) ? id : ""));
    const resolvedPhone = customerPhone(matchedCustomer) || localPhone;
    if (!resolvedId && !(allowPhoneOnly && /^\d{10}$/.test(resolvedPhone))) return null;
    return {
      customerId: resolvedId,
      phone: resolvedPhone,
      key: resolvedId ? `customer:${resolvedId}` : `phone:${resolvedPhone}`,
    };
  };

  const ensureEntry = (identity) => {
    if (!entries.has(identity.key)) {
      entries.set(identity.key, {
        associationKey: identity.key,
        customerId: identity.customerId,
        phone: identity.phone,
        phonePriority: Number.POSITIVE_INFINITY,
        name: "",
        namePriority: Number.POSITIVE_INFINITY,
        birthdayMonthDay: "",
        anniversaryMonthDay: "",
        hasProfile: false,
        marketingConsentStatus: "UNKNOWN",
        marketingConsentSource: "UNKNOWN",
      });
    }
    return entries.get(identity.key);
  };

  profiles.forEach((profile) => {
    const identity = resolveIdentity({ customerId: profile.customerId });
    if (!identity) return;
    const entry = ensureEntry(identity);
    entry.hasProfile = true;
    entry.birthdayMonthDay = String(profile.birthdayMonthDay || "");
    entry.anniversaryMonthDay = String(profile.anniversaryMonthDay || "");
    addFallback(entry, { name: profile.displayName, phone: identity.phone }, 0);
  });

  bills.forEach((bill) => {
    const identity = resolveIdentity({ customerId: bill._id, phone: bill.phone });
    if (!identity) return;
    addFallback(ensureEntry(identity), { name: bill.name, phone: bill.phone || identity.phone }, 10);
  });

  memberships.forEach((membership) => {
    const identity = resolveIdentity({ customerId: membership._id, phone: membership.phone });
    if (!identity) return;
    addFallback(ensureEntry(identity), { phone: membership.phone || identity.phone }, 20);
  });

  appointments.forEach((appointment) => {
    const identity = resolveIdentity({
      customerId: appointment.customerId,
      phone: appointment.phone,
      allowPhoneOnly: true,
    });
    if (!identity) return;
    addFallback(
      ensureEntry(identity),
      { name: appointment?.appointment?.customerName, phone: appointment.phone || identity.phone },
      30
    );
  });

  consents.forEach((consent) => {
    const identity = resolveIdentity({ customerId: consent.customerId });
    if (!identity) return;
    const entry = entries.get(identity.key);
    if (!entry) return;
    entry.marketingConsentStatus = String(consent.status || "UNKNOWN");
    entry.marketingConsentSource = String(consent.source || "UNKNOWN");
  });

  return Array.from(entries.values()).map((entry) => {
    const { namePriority, phonePriority, ...publicEntry } = entry;
    return publicEntry;
  });
}

function filterDirectoryItems(items, search = "") {
  const normalizedSearch = normalizeCustomerName(search).toLocaleLowerCase("en-IN");
  const searchDigits = normalizePhoneDigits(search);
  const filtered = items.filter((item) => {
    if (!normalizedSearch && !searchDigits) return true;
    const nameMatch = normalizedSearch
      ? normalizeCustomerName(item.name).toLocaleLowerCase("en-IN").includes(normalizedSearch)
      : false;
    const phoneMatch = searchDigits
      ? normalizePhoneDigits(item.phone).includes(searchDigits)
      : false;
    return nameMatch || phoneMatch;
  });

  filtered.sort((left, right) => {
    const leftName = normalizeCustomerName(left.name);
    const rightName = normalizeCustomerName(right.name);
    if (!leftName && rightName) return 1;
    if (leftName && !rightName) return -1;
    const nameOrder = leftName.localeCompare(rightName, "en-IN", { sensitivity: "base" });
    if (nameOrder) return nameOrder;
    const phoneOrder = String(left.phone || "").localeCompare(String(right.phone || ""));
    if (phoneOrder) return phoneOrder;
    return String(left.associationKey).localeCompare(String(right.associationKey));
  });

  return filtered;
}

function filterAndPageDirectory(items, { search = "", limit, offset } = {}) {
  const pagination = cleanDirectoryPagination({ limit, offset });
  const filtered = filterDirectoryItems(items, search);

  const pageItems = filtered.slice(pagination.offset, pagination.offset + pagination.limit);
  return {
    items: pageItems,
    pagination: {
      ...pagination,
      total: filtered.length,
      hasMore: pagination.offset + pageItems.length < filtered.length,
      nextOffset: pagination.offset + pageItems.length < filtered.length
        ? pagination.offset + pageItems.length
        : null,
    },
  };
}

async function loadVendorCustomerDirectoryRows(vendorId) {
  const vendorObjectId = new mongoose.Types.ObjectId(vendorId);
  const vendorIdString = String(vendorId);
  const [profiles, bills, memberships, appointments] = await Promise.all([
    VendorCustomerProfile.find({ vendorId: vendorObjectId })
      .select("customerId displayName birthdayMonthDay anniversaryMonthDay")
      .lean(),
    BillingSession.aggregate([
      { $match: { vendorId: vendorObjectId, status: "COMPLETED", customerId: { $ne: null } } },
      { $sort: { createdAt: -1, _id: -1 } },
      {
        $group: {
          _id: "$customerId",
          name: { $first: "$customerNameSnapshot" },
          phone: { $first: "$customerPhoneSnapshot" },
        },
      },
    ]),
    CustomerMembership.aggregate([
      { $match: { vendorId: vendorObjectId } },
      { $sort: { createdAt: -1, _id: -1 } },
      { $group: { _id: "$customerId", phone: { $first: "$customerMobileSnapshot" } } },
    ]),
    Enquiry.find({ vendorId: vendorIdString, "appointment.status": "CONFIRMED" })
      .select("customerId phone appointment.customerName")
      .lean(),
  ]);

  const candidateIds = new Set();
  const localPhones = new Set();
  const collectIdentity = (customerId, phone) => {
    if (validObjectId(customerId)) candidateIds.add(String(customerId));
    const localPhone = normalizeLocalPhone(phone);
    if (/^\d{10}$/.test(localPhone)) localPhones.add(localPhone);
  };
  profiles.forEach((row) => collectIdentity(row.customerId));
  bills.forEach((row) => collectIdentity(row._id, row.phone));
  memberships.forEach((row) => collectIdentity(row._id, row.phone));
  appointments.forEach((row) => collectIdentity(row.customerId, row.phone));

  const fullNumbers = Array.from(localPhones, (phone) => normalizeFullPhone(phone));
  const identityQueries = [];
  if (candidateIds.size) identityQueries.push({ _id: { $in: Array.from(candidateIds) } });
  if (fullNumbers.length) identityQueries.push({ fullNumber: { $in: fullNumbers } });
  const customers = identityQueries.length
    ? await Customer.find({ $or: identityQueries }).select("phone fullNumber").lean()
    : [];
  customers.forEach((customer) => candidateIds.add(String(customer._id)));

  const consents = candidateIds.size
    ? await WhatsappMarketingConsent.find({
        vendorId: vendorObjectId,
        customerId: { $in: Array.from(candidateIds) },
      }).select("customerId status source").lean()
    : [];
  return assembleVendorCustomerDirectory({ profiles, bills, memberships, appointments, customers, consents });
}

async function loadVendorCustomerDirectory({ vendorId, search, limit, offset }) {
  const directory = await loadVendorCustomerDirectoryRows(vendorId);
  return filterAndPageDirectory(directory, { search, limit, offset });
}

async function loadVendorCustomerOccasions({ vendorId, occasionType, upcomingDays, limit, offset, now }) {
  const directory = await loadVendorCustomerDirectoryRows(vendorId);
  return pageCustomerOccasions(
    directory,
    { occasionType, upcomingDays },
    { limit, offset },
    now
  );
}

function normalizeAssociationKey(value) {
  const key = String(value || "").trim();
  if (/^customer:[a-f\d]{24}$/i.test(key)) return key.toLowerCase();
  const phoneMatch = key.match(/^phone:(\d{10})$/);
  if (phoneMatch && /^[6-9]\d{9}$/.test(phoneMatch[1])) return `phone:${phoneMatch[1]}`;
  throw new VendorCustomerDirectoryError("Invalid customer directory selection", "invalid_directory_selection");
}

function normalizeAssociationKeyList(values, label) {
  if (!Array.isArray(values)) return [];
  if (values.length > MARKETING_SELECTION_LIMIT) {
    throw new VendorCustomerDirectoryError(
      `${label} exceeds the ${MARKETING_SELECTION_LIMIT}-recipient limit`,
      "campaign_recipient_limit_exceeded",
      409
    );
  }
  return [...new Set(values.map(normalizeAssociationKey))];
}

async function resolveVendorCustomerDirectorySelection({
  vendorId,
  mode = "EXPLICIT",
  search = "",
  selectedKeys = [],
  excludedKeys = [],
  filters = {},
  limit = MARKETING_SELECTION_LIMIT,
  now,
}) {
  const normalizedMode = String(mode || "EXPLICIT").toUpperCase();
  if (!["EXPLICIT", "ALL_MATCHING"].includes(normalizedMode)) {
    throw new VendorCustomerDirectoryError("Invalid directory selection mode", "invalid_selection_mode");
  }
  const selected = normalizeAssociationKeyList(selectedKeys, "Selected customer list");
  const excluded = new Set(normalizeAssociationKeyList(excludedKeys, "Excluded customer list"));
  const directoryView = String(filters.directoryView || "").trim().toLowerCase();
  if (directoryView && directoryView !== "occasions") {
    throw new VendorCustomerDirectoryError("Invalid customer directory view", "invalid_directory_view");
  }
  let allRows = filterDirectoryItems(await loadVendorCustomerDirectoryRows(vendorId), search);
  if (directoryView === "occasions") {
    allRows = filterDirectoryRowsForOccasions(allRows, filters, now);
  }
  return selectDirectoryRows({ allRows, mode: normalizedMode, selected, excluded, limit });
}

function selectDirectoryRows({ allRows, mode, selected, excluded, limit }) {
  const rowByKey = new Map();
  const rowKeys = (row) => {
    const keys = [String(row.associationKey).toLowerCase()];
    const phone = normalizeLocalPhone(row.phone);
    if (/^[6-9]\d{9}$/.test(phone)) keys.push(`phone:${phone}`);
    return [...new Set(keys)];
  };
  allRows.forEach((row) => rowKeys(row).forEach((key) => rowByKey.set(key, row)));
  const isExcluded = (row) => rowKeys(row).some((key) => excluded.has(key));
  let rows;
  if (mode === "ALL_MATCHING") {
    rows = allRows.filter((row) => !isExcluded(row));
  } else {
    const missing = selected.filter((key) => !rowByKey.has(key));
    if (missing.length) {
      throw new VendorCustomerDirectoryError(
        "One or more customers are no longer associated with this business",
        "directory_customer_not_found",
        404
      );
    }
    rows = selected.map((key) => rowByKey.get(key)).filter((row) => !isExcluded(row));
  }
  if (rows.length > limit) {
    throw new VendorCustomerDirectoryError(
      `This selection exceeds the ${limit}-recipient campaign limit`,
      "campaign_recipient_limit_exceeded",
      409
    );
  }
  return {
    rows,
    totalMatching: allRows.length,
    selectedKeys: selected,
    excludedKeys: [...excluded],
  };
}

async function materializeDirectoryCustomer({ vendorId, row }) {
  if (validObjectId(row?.customerId)) return row;
  const phone = normalizeLocalPhone(row?.phone);
  if (!/^[6-9]\d{9}$/.test(phone)) {
    throw new VendorCustomerDirectoryError("Customer has an invalid mobile number", "invalid_directory_customer_phone");
  }
  const associationSource = await getVendorCustomerAssociationSource({ vendorId, phone });
  if (associationSource !== "APPOINTMENT") {
    throw new VendorCustomerDirectoryError(
      "Customer is no longer associated with this business",
      "directory_customer_not_found",
      404
    );
  }
  const fullNumber = `91${phone}`;
  let customer;
  try {
    customer = await Customer.findOneAndUpdate(
      { fullNumber },
      { $setOnInsert: { countryCode: "91", phone, fullNumber } },
      { new: true, upsert: true, setDefaultsOnInsert: true }
    );
  } catch (error) {
    if (error?.code !== 11000) throw error;
    customer = await Customer.findOne({ fullNumber });
  }
  if (!customer?._id) throw new VendorCustomerDirectoryError("Unable to resolve customer identity", "directory_identity_failed", 500);
  await VendorCustomerProfile.findOneAndUpdate(
    { vendorId, customerId: customer._id },
    {
      $setOnInsert: {
        vendorId,
        customerId: customer._id,
        displayName: normalizeCustomerName(row.name),
        associationSource: "APPOINTMENT",
      },
    },
    { upsert: true, new: true, setDefaultsOnInsert: true }
  );
  return {
    ...row,
    associationKey: `customer:${String(customer._id)}`,
    customerId: String(customer._id),
  };
}

async function getVendorCustomerAssociationSource({ vendorId, customerId, phone }) {
  const vendorObjectId = new mongoose.Types.ObjectId(vendorId);
  const id = String(customerId || "");
  const localPhone = normalizeLocalPhone(phone);
  const objectId = validObjectId(id) ? new mongoose.Types.ObjectId(id) : null;
  const appointmentMatch = [];
  if (/^\d{10}$/.test(localPhone)) appointmentMatch.push({ phone: localPhone });
  if (id) appointmentMatch.push({ customerId: id });

  const checks = [
    objectId ? BillingSession.exists({ vendorId: vendorObjectId, customerId: objectId, status: "COMPLETED" }) : null,
    objectId ? CustomerMembership.exists({ vendorId: vendorObjectId, customerId: objectId }) : null,
    appointmentMatch.length
      ? Enquiry.exists({
          vendorId: String(vendorId),
          "appointment.status": "CONFIRMED",
          $or: appointmentMatch,
        })
      : null,
    objectId ? VendorCustomerProfile.exists({ vendorId: vendorObjectId, customerId: objectId }) : null,
  ];
  const results = await Promise.all(checks);
  const sources = ["BILLING", "MEMBERSHIP", "APPOINTMENT", "LEGACY"];
  const matchedIndex = results.findIndex(Boolean);
  return matchedIndex >= 0 ? sources[matchedIndex] : "";
}

async function hasVendorCustomerAssociation(identity) {
  return Boolean(await getVendorCustomerAssociationSource(identity));
}

module.exports = {
  MARKETING_SELECTION_LIMIT,
  VendorCustomerDirectoryError,
  loadVendorCustomerDirectory,
  loadVendorCustomerOccasions,
  loadVendorCustomerDirectoryRows,
  materializeDirectoryCustomer,
  resolveVendorCustomerDirectorySelection,
  hasVendorCustomerAssociation,
  getVendorCustomerAssociationSource,
  _private: {
    assembleVendorCustomerDirectory,
    cleanDirectoryPagination,
    filterDirectoryItems,
    filterAndPageDirectory,
    normalizeLocalPhone,
    selectDirectoryRows,
  },
};
