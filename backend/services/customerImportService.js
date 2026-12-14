const crypto = require("crypto");
const mongoose = require("mongoose");
const XLSX = require("xlsx");
const BillingSession = require("../models/BillingSession");
const Customer = require("../models/Customer");
const CustomerMembership = require("../models/CustomerMembership");
const Enquiry = require("../models/Enquiry");
const VendorCustomerProfile = require("../models/VendorCustomerProfile");
const { normalizeIndianMobile } = require("./adminCustomerBusinessLinkService");
const { normalizeCustomerName, validateOptionalCustomerName } = require("../utils/customerName");
const { validateOptionalCustomerMonthDay } = require("../utils/customerOccasionDate");

const EXPECTED_HEADERS = ["Customer Name", "Mobile Number", "Birthday", "Anniversary"];
const MAX_IMPORT_ROWS = 5000;
const PROFILE_SOURCE_PRIORITY = ["BILLING", "MEMBERSHIP", "APPOINTMENT", "LEGACY"];

function safeFilename(value = "customers.xlsx") {
  return String(value || "customers.xlsx").replace(/[\r\n\0]/g, "").slice(0, 240) || "customers.xlsx";
}

function makeTemplateWorkbook() {
  const worksheet = XLSX.utils.aoa_to_sheet([
    EXPECTED_HEADERS,
    ["Example Customer", "9876543210", "02/29", "12/15"],
  ]);
  worksheet["!cols"] = [{ wch: 28 }, { wch: 18 }, { wch: 14 }, { wch: 14 }];
  for (let row = 2; row <= MAX_IMPORT_ROWS + 1; row += 1) {
    for (const column of ["A", "B", "C", "D"]) {
      const address = `${column}${row}`;
      worksheet[address] = { t: "s", v: worksheet[address]?.v || "", z: "@" };
    }
  }
  worksheet["!ref"] = `A1:D${MAX_IMPORT_ROWS + 1}`;
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, "Customers");
  return XLSX.write(workbook, { type: "buffer", bookType: "xlsx" });
}

function parseWorkbook(buffer) {
  let workbook;
  try {
    workbook = XLSX.read(buffer, { type: "buffer", cellDates: false });
  } catch (_) {
    throw Object.assign(new Error("The uploaded file is not a valid .xlsx workbook"), { statusCode: 400 });
  }
  const worksheet = workbook.Sheets[workbook.SheetNames[0]];
  if (!worksheet) throw Object.assign(new Error("The workbook does not contain a worksheet"), { statusCode: 400 });
  const matrix = XLSX.utils.sheet_to_json(worksheet, { header: 1, defval: "", raw: false, blankrows: false });
  const headers = (matrix[0] || []).map((value) => String(value || "").trim());
  if (headers.length !== EXPECTED_HEADERS.length || EXPECTED_HEADERS.some((header, index) => headers[index] !== header)) {
    throw Object.assign(new Error(`Expected headers: ${EXPECTED_HEADERS.join(", ")}`), { statusCode: 400 });
  }
  const rows = matrix.slice(1).filter((row) => row.some((value) => String(value || "").trim()));
  if (!rows.length) throw Object.assign(new Error("The workbook does not contain customer records"), { statusCode: 400 });
  if (rows.length > MAX_IMPORT_ROWS) {
    throw Object.assign(new Error(`A maximum of ${MAX_IMPORT_ROWS} customer records is allowed per file`), { statusCode: 400 });
  }
  return rows.map((row, index) => ({
    rowNumber: index + 2,
    name: row[0],
    mobile: row[1],
    birthdayMonthDay: row[2],
    anniversaryMonthDay: row[3],
  }));
}

function validateRawRow(row) {
  const errors = [];
  const nameResult = validateOptionalCustomerName(row.name, { allowEmpty: false });
  const mobile = normalizeIndianMobile(row.mobile);
  const birthday = validateOptionalCustomerMonthDay(row.birthdayMonthDay, "Birthday");
  const anniversary = validateOptionalCustomerMonthDay(row.anniversaryMonthDay, "Anniversary");
  if (!nameResult.ok) errors.push(nameResult.message);
  if (!mobile) errors.push("Mobile Number must be a valid 10-digit Indian mobile number");
  if (!birthday.ok) errors.push(birthday.message);
  if (!anniversary.ok) errors.push(anniversary.message);
  return {
    valid: errors.length === 0,
    errors,
    row: {
      rowNumber: row.rowNumber,
      name: nameResult.value || normalizeCustomerName(row.name),
      mobile,
      fullNumber: mobile ? `91${mobile}` : "",
      birthdayMonthDay: birthday.value || "",
      anniversaryMonthDay: anniversary.value || "",
    },
  };
}

function mergeDuplicateRows(rawRows) {
  const initialErrors = [];
  const validRows = [];
  rawRows.forEach((raw) => {
    const result = validateRawRow(raw);
    if (result.valid) validRows.push(result.row);
    else initialErrors.push({
      rowNumber: raw.rowNumber,
      name: String(raw.name || ""),
      mobile: String(raw.mobile || ""),
      message: result.errors.join("; "),
    });
  });

  const groups = new Map();
  validRows.forEach((row) => {
    if (!groups.has(row.mobile)) groups.set(row.mobile, []);
    groups.get(row.mobile).push(row);
  });
  const rows = [];
  const errors = [...initialErrors];
  let duplicateRows = 0;

  groups.forEach((group) => {
    if (group.length === 1) {
      rows.push(group[0]);
      return;
    }
    duplicateRows += group.length - 1;
    const merged = { ...group[0] };
    let conflict = false;
    for (const row of group.slice(1)) {
      for (const field of ["name", "birthdayMonthDay", "anniversaryMonthDay"]) {
        const left = String(merged[field] || "").trim();
        const right = String(row[field] || "").trim();
        if (left && right && left.toLocaleLowerCase("en-IN") !== right.toLocaleLowerCase("en-IN")) conflict = true;
        else if (!left && right) merged[field] = right;
      }
    }
    if (conflict) {
      group.forEach((row) => errors.push({
        rowNumber: row.rowNumber,
        name: row.name,
        mobile: row.mobile,
        message: "Conflicting duplicate rows for this mobile number",
      }));
    } else {
      rows.push(merged);
    }
  });
  return { rows, errors, duplicateRows };
}

async function loadAssociationState(vendorId, rows) {
  const vendorObjectId = new mongoose.Types.ObjectId(vendorId);
  const fullNumbers = rows.map((row) => row.fullNumber);
  const mobiles = rows.map((row) => row.mobile);
  const customers = await Customer.find({ fullNumber: { $in: fullNumbers } }).select("phone fullNumber").lean();
  const customerByFullNumber = new Map(customers.map((row) => [String(row.fullNumber), row]));
  const customerIds = customers.map((row) => row._id);
  const customerIdStrings = customerIds.map(String);
  const [profiles, bills, memberships, appointments] = await Promise.all([
    customerIds.length ? VendorCustomerProfile.find({ vendorId: vendorObjectId, customerId: { $in: customerIds } }).lean() : [],
    customerIds.length ? BillingSession.aggregate([
      { $match: { vendorId: vendorObjectId, customerId: { $in: customerIds }, status: "COMPLETED" } },
      { $sort: { createdAt: -1, _id: -1 } },
      { $group: { _id: "$customerId", name: { $first: "$customerNameSnapshot" } } },
    ]) : [],
    customerIds.length ? CustomerMembership.distinct("customerId", { vendorId: vendorObjectId, customerId: { $in: customerIds } }) : [],
    Enquiry.find({
      vendorId: String(vendorId),
      "appointment.status": "CONFIRMED",
      $or: [{ customerId: { $in: customerIdStrings } }, { phone: { $in: mobiles } }],
    }).select("customerId phone appointment.customerName").lean(),
  ]);

  const profileMap = new Map(profiles.map((row) => [String(row.customerId), row]));
  const billMap = new Map(bills.map((row) => [String(row._id), row]));
  const membershipSet = new Set(memberships.map(String));
  const appointmentByCustomer = new Map();
  const appointmentByPhone = new Map();
  appointments.forEach((row) => {
    if (row.customerId) appointmentByCustomer.set(String(row.customerId), row);
    if (row.phone) appointmentByPhone.set(normalizeIndianMobile(row.phone), row);
  });

  return rows.map((row) => {
    const customer = customerByFullNumber.get(row.fullNumber) || null;
    const customerId = String(customer?._id || "");
    const profile = profileMap.get(customerId) || null;
    const bill = billMap.get(customerId) || null;
    const appointment = appointmentByCustomer.get(customerId) || appointmentByPhone.get(row.mobile) || null;
    let source = "";
    if (profile?.associationSource) source = profile.associationSource;
    else if (bill) source = "BILLING";
    else if (membershipSet.has(customerId)) source = "MEMBERSHIP";
    else if (appointment) source = "APPOINTMENT";
    else if (profile) source = "LEGACY";
    const associated = Boolean(source);
    const legacyName = normalizeCustomerName(profile?.displayName || bill?.name || appointment?.appointment?.customerName || "");
    const proposed = {
      displayName: legacyName || row.name,
      birthdayMonthDay: row.birthdayMonthDay,
      anniversaryMonthDay: row.anniversaryMonthDay,
    };
    const hasEnrichment = associated && (
      (!String(profile?.displayName || "").trim() && Boolean(proposed.displayName)) ||
      (!String(profile?.birthdayMonthDay || "").trim() && Boolean(proposed.birthdayMonthDay)) ||
      (!String(profile?.anniversaryMonthDay || "").trim() && Boolean(proposed.anniversaryMonthDay)) ||
      !profile
    );
    return {
      ...row,
      customerId,
      associated,
      source: source || "EXCEL_IMPORT",
      profile,
      proposed,
      classification: !associated ? "NEW_VENDOR_CUSTOMER" : hasEnrichment ? "ENRICH_PROFILE" : "UNCHANGED",
    };
  });
}

async function buildPreview(buffer) {
  const rawRows = parseWorkbook(buffer);
  const normalized = mergeDuplicateRows(rawRows);
  return { totalRows: rawRows.length, ...normalized };
}

async function classifyPreview(vendorId, parsed) {
  const classified = await loadAssociationState(vendorId, parsed.rows);
  const rows = classified.map((row) => ({
    rowNumber: row.rowNumber,
    name: row.name,
    mobile: row.mobile,
    fullNumber: row.fullNumber,
    birthdayMonthDay: row.birthdayMonthDay,
    anniversaryMonthDay: row.anniversaryMonthDay,
    classification: row.classification,
  }));
  return {
    ...parsed,
    rows,
    summary: {
      totalRows: parsed.totalRows,
      newVendorCustomers: rows.filter((row) => row.classification === "NEW_VENDOR_CUSTOMER").length,
      existingCustomersToEnrich: rows.filter((row) => row.classification === "ENRICH_PROFILE").length,
      unchangedCustomers: rows.filter((row) => row.classification === "UNCHANGED").length,
      duplicateRows: parsed.duplicateRows,
      invalidRows: parsed.errors.length,
    },
  };
}

async function runBulkWriteWithFallback(Model, operations) {
  if (!operations.length) return new Set();
  try {
    await Model.bulkWrite(operations, { ordered: false });
    return new Set();
  } catch (_) {
    const failed = new Set();
    for (let index = 0; index < operations.length; index += 1) {
      try {
        const operation = operations[index].updateOne;
        await Model.updateOne(operation.filter, operation.update, { upsert: operation.upsert });
      } catch (error) {
        failed.add(index);
      }
    }
    return failed;
  }
}

async function importValidatedRows({ vendorId, previewRows, batchId }) {
  const now = new Date();
  const customerOps = previewRows.map((row) => ({ updateOne: {
    filter: { fullNumber: row.fullNumber },
    update: { $setOnInsert: { countryCode: "91", phone: row.mobile, fullNumber: row.fullNumber, createdAt: now } },
    upsert: true,
  } }));
  for (let start = 0; start < customerOps.length; start += 500) {
    await runBulkWriteWithFallback(Customer, customerOps.slice(start, start + 500));
  }

  const current = await loadAssociationState(vendorId, previewRows);
  const vendorObjectId = new mongoose.Types.ObjectId(vendorId);
  const importBatchObjectId = new mongoose.Types.ObjectId(batchId);
  const operationEntries = current.map((row, originalIndex) => {
    if (!row.customerId) return null;
    const source = row.associated ? row.source : "EXCEL_IMPORT";
    const importedBatch = !row.associated && source === "EXCEL_IMPORT" ? importBatchObjectId : null;
    const setIfEmpty = (field, value) => ({
      $cond: [{ $eq: [{ $ifNull: [`$${field}`, ""] }, ""] }, value || "", `$${field}`],
    });
    return { originalIndex, operation: { updateOne: {
      filter: { vendorId: vendorObjectId, customerId: new mongoose.Types.ObjectId(row.customerId) },
      update: [{ $set: {
        vendorId: vendorObjectId,
        customerId: new mongoose.Types.ObjectId(row.customerId),
        displayName: setIfEmpty("displayName", row.proposed.displayName),
        birthdayMonthDay: setIfEmpty("birthdayMonthDay", row.proposed.birthdayMonthDay),
        anniversaryMonthDay: setIfEmpty("anniversaryMonthDay", row.proposed.anniversaryMonthDay),
        associationSource: setIfEmpty("associationSource", source),
        sourceImportBatchId: { $cond: [
          { $eq: [{ $ifNull: ["$sourceImportBatchId", null] }, null] },
          importedBatch,
          "$sourceImportBatchId",
        ] },
        lastEnrichedImportBatchId: row.associated && row.classification === "ENRICH_PROFILE"
          ? importBatchObjectId
          : { $ifNull: ["$lastEnrichedImportBatchId", null] },
        createdAt: { $ifNull: ["$createdAt", now] },
        updatedAt: now,
      } }],
      upsert: true,
    } } };
  }).filter(Boolean);

  const failedIndexes = new Set();
  for (let start = 0; start < operationEntries.length; start += 500) {
    const chunk = operationEntries.slice(start, start + 500);
    const failed = await runBulkWriteWithFallback(VendorCustomerProfile, chunk.map((entry) => entry.operation));
    failed.forEach((index) => failedIndexes.add(chunk[index].originalIndex));
  }

  const successfulCustomerIds = current
    .map((row, index) => (!failedIndexes.has(index) && row.customerId ? row.customerId : ""))
    .filter(Boolean);
  const persistedProfiles = successfulCustomerIds.length
    ? await VendorCustomerProfile.find({ vendorId: vendorObjectId, customerId: { $in: successfulCustomerIds } })
        .select("customerId sourceImportBatchId lastEnrichedImportBatchId")
        .lean()
    : [];
  const newIds = new Set(persistedProfiles
    .filter((profile) => String(profile.sourceImportBatchId || "") === String(importBatchObjectId))
    .map((profile) => String(profile.customerId)));
  const enrichedIds = new Set(persistedProfiles
    .filter((profile) => !newIds.has(String(profile.customerId)) && String(profile.lastEnrichedImportBatchId || "") === String(importBatchObjectId))
    .map((profile) => String(profile.customerId)));
  const failedRows = current.filter((row, index) => failedIndexes.has(index) || !row.customerId).length;
  const counts = {
    newVendorCustomers: newIds.size,
    enrichedProfiles: enrichedIds.size,
    failedRows,
    unchangedRecords: Math.max(current.length - failedRows - newIds.size - enrichedIds.size, 0),
    failedRecords: current
      .filter((row, index) => failedIndexes.has(index) || !row.customerId)
      .map((row) => ({ rowNumber: row.rowNumber, name: row.name, mobile: row.mobile, message: "Customer could not be persisted" })),
  };
  return counts;
}

function makeConfirmationToken() {
  return crypto.randomBytes(32).toString("base64url");
}

function hashConfirmationToken(token) {
  return crypto.createHash("sha256").update(String(token || "")).digest("hex");
}

function confirmationTokenMatches(token, expectedHash) {
  const actual = Buffer.from(hashConfirmationToken(token), "hex");
  const expected = Buffer.from(String(expectedHash || ""), "hex");
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

module.exports = {
  EXPECTED_HEADERS,
  MAX_IMPORT_ROWS,
  buildPreview,
  classifyPreview,
  confirmationTokenMatches,
  hashConfirmationToken,
  importValidatedRows,
  makeConfirmationToken,
  makeTemplateWorkbook,
  safeFilename,
  _private: { mergeDuplicateRows, parseWorkbook, validateRawRow, loadAssociationState, PROFILE_SOURCE_PRIORITY },
};
