const mongoose = require("mongoose");
const CustomerAcquisitionCampaignRegistration = require("../models/CustomerAcquisitionCampaignRegistration");
const { CustomerAcquisitionCampaignError } = require("./customerAcquisitionCampaignService");

const MAX_PAGE_LIMIT = 100;
const MAX_EXPORT_ROWS = 50_000;

function escapeRegex(value) {
  return String(value || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function normalizedSearch(value) {
  const search = String(value || "").normalize("NFKC").trim().replace(/\s+/g, " ");
  if (search.length > 100) {
    throw new CustomerAcquisitionCampaignError("Registration search cannot exceed 100 characters", "campaign_search_too_long");
  }
  return search;
}

function positiveInteger(value, fallback, maximum) {
  const parsed = value === undefined ? fallback : Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0 || parsed > maximum) {
    throw new CustomerAcquisitionCampaignError("Pagination is invalid", "invalid_campaign_pagination");
  }
  return parsed;
}

function registrationSearchFilter(search) {
  const normalized = normalizedSearch(search);
  if (!normalized) return {};
  const conditions = [{ customerNameSnapshot: { $regex: escapeRegex(normalized), $options: "i" } }];
  const digits = normalized.replace(/\D/g, "");
  if (digits) conditions.push({ normalizedMobile: { $regex: escapeRegex(digits) } });
  return { $or: conditions };
}

function metricsFromAggregate(campaign, aggregate) {
  const counter = Number(campaign.successfulRegistrationCount || 0);
  const total = Number(aggregate?.total || 0);
  const available = counter === total;
  return {
    available,
    totalSuccessfulRegistrations: available ? total : null,
    newCustomersAcquired: available ? Number(aggregate?.newCustomers || 0) : null,
    existingCustomersRegistered: available ? Number(aggregate?.existingCustomers || 0) : null,
    totalLoyaltyPointsIssued: available && Number(aggregate?.loyaltyRegistrationCount || 0) > 0
      ? Number(aggregate?.loyaltyPointsIssued || 0)
      : null,
  };
}

async function campaignMetricsMap({ vendorId, campaigns }) {
  const rows = Array.isArray(campaigns) ? campaigns : [];
  if (!rows.length) return new Map();
  const campaignIds = rows.map((campaign) => new mongoose.Types.ObjectId(campaign._id || campaign.id));
  const aggregates = await CustomerAcquisitionCampaignRegistration.aggregate([
    { $match: { vendorId: new mongoose.Types.ObjectId(vendorId), campaignId: { $in: campaignIds } } },
    {
      $group: {
        _id: "$campaignId",
        total: { $sum: 1 },
        newCustomers: { $sum: { $cond: [{ $eq: ["$customerClassification", "NEW_BUSINESS_CUSTOMER"] }, 1, 0] } },
        existingCustomers: { $sum: { $cond: [{ $eq: ["$customerClassification", "EXISTING_BUSINESS_CUSTOMER"] }, 1, 0] } },
        loyaltyPointsIssued: {
          $sum: {
            $cond: [
              { $eq: ["$campaignSnapshot.rewardType", "LOYALTY_REWARD"] },
              { $ifNull: ["$campaignSnapshot.loyaltyPoints", 0] },
              0,
            ],
          },
        },
        loyaltyRegistrationCount: {
          $sum: {
            $cond: [
              { $eq: ["$campaignSnapshot.rewardType", "LOYALTY_REWARD"] },
              1,
              0,
            ],
          },
        },
      },
    },
  ]);
  const aggregateByCampaign = new Map(aggregates.map((row) => [String(row._id), row]));
  return new Map(rows.map((campaign) => [
    String(campaign._id || campaign.id),
    metricsFromAggregate(campaign, aggregateByCampaign.get(String(campaign._id || campaign.id))),
  ]));
}

function serializeRegistration(row) {
  return {
    customerName: row.customerNameSnapshot || "Customer",
    mobile: row.normalizedMobile,
    customerType: row.customerClassification,
    reward: {
      type: row.campaignSnapshot.rewardType,
      loyaltyPoints: row.campaignSnapshot.rewardType === "LOYALTY_REWARD"
        ? Number(row.campaignSnapshot.loyaltyPoints || 0)
        : null,
      discountPercent: row.campaignSnapshot.rewardType === "PERCENTAGE_DISCOUNT"
        ? Number(row.campaignSnapshot.discountPercent || 0)
        : null,
      validFromDate: row.campaignSnapshot.rewardValidFromDate,
      validUntilDate: row.campaignSnapshot.rewardValidUntilDate,
    },
    registeredAt: row.registeredAt,
  };
}

async function listCampaignRegistrations({ vendorId, campaign, search = "", page = 1, limit = 25 }) {
  const safePage = positiveInteger(page, 1, 1_000_000);
  const safeLimit = positiveInteger(limit, 25, MAX_PAGE_LIMIT);
  const filter = {
    vendorId: new mongoose.Types.ObjectId(vendorId),
    campaignId: new mongoose.Types.ObjectId(campaign._id || campaign.id),
    ...registrationSearchFilter(search),
  };
  const [rows, total, metrics] = await Promise.all([
    CustomerAcquisitionCampaignRegistration.find(filter)
      .select("customerNameSnapshot normalizedMobile customerClassification campaignSnapshot registeredAt")
      .sort({ registeredAt: -1, _id: -1 })
      .skip((safePage - 1) * safeLimit)
      .limit(safeLimit)
      .lean(),
    CustomerAcquisitionCampaignRegistration.countDocuments(filter),
    campaignMetricsMap({ vendorId, campaigns: [campaign] }),
  ]);
  return {
    registrations: rows.map(serializeRegistration),
    metrics: metrics.get(String(campaign._id || campaign.id)),
    pagination: {
      page: safePage,
      limit: safeLimit,
      total,
      totalPages: Math.ceil(total / safeLimit),
    },
  };
}

function csvCell(value) {
  let text = value === null || value === undefined ? "" : String(value);
  if (/^[\s]*[=+\-@]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

function formatIstDateTime(value) {
  return new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  }).format(new Date(value));
}

function csvRow(row) {
  const loyalty = row.campaignSnapshot.rewardType === "LOYALTY_REWARD";
  return [
    row.customerNameSnapshot || "Customer",
    `'${row.normalizedMobile}`,
    row.customerClassification === "NEW_BUSINESS_CUSTOMER" ? "New" : "Existing",
    loyalty ? "Loyalty Reward" : "Percentage Discount",
    loyalty ? Number(row.campaignSnapshot.loyaltyPoints || 0) : "",
    loyalty ? "" : Number(row.campaignSnapshot.discountPercent || 0),
    row.campaignSnapshot.rewardValidFromDate,
    row.campaignSnapshot.rewardValidUntilDate,
    formatIstDateTime(row.registeredAt),
  ].map(csvCell).join(",");
}

async function exportCampaignRegistrationsCsv({ vendorId, campaign, search = "" }) {
  const filter = {
    vendorId: new mongoose.Types.ObjectId(vendorId),
    campaignId: new mongoose.Types.ObjectId(campaign._id || campaign.id),
    ...registrationSearchFilter(search),
  };
  const total = await CustomerAcquisitionCampaignRegistration.countDocuments(filter);
  if (total > MAX_EXPORT_ROWS) {
    throw new CustomerAcquisitionCampaignError(
      `CSV export is limited to ${MAX_EXPORT_ROWS.toLocaleString("en-IN")} registrations`,
      "campaign_export_too_large",
      413
    );
  }
  const rows = await CustomerAcquisitionCampaignRegistration.find(filter)
    .select("customerNameSnapshot normalizedMobile customerClassification campaignSnapshot registeredAt")
    .sort({ registeredAt: -1, _id: -1 })
    .limit(MAX_EXPORT_ROWS)
    .lean();
  const headers = [
    "Customer Name",
    "Mobile Number",
    "Customer Type",
    "Reward Type",
    "Loyalty Points",
    "Discount Percentage",
    "Reward Valid From",
    "Reward Valid Until",
    "Registration Date and Time (IST)",
  ].map(csvCell).join(",");
  return `\uFEFF${[headers, ...rows.map(csvRow)].join("\r\n")}\r\n`;
}

function campaignRegistrationCsvFilename(campaign) {
  const name = String(campaign.name || "campaign")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60) || "campaign";
  return `${name}-registrations.csv`;
}

module.exports = {
  MAX_EXPORT_ROWS,
  campaignMetricsMap,
  campaignRegistrationCsvFilename,
  csvCell,
  exportCampaignRegistrationsCsv,
  listCampaignRegistrations,
  metricsFromAggregate,
  serializeRegistration,
};
