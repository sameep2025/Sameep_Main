const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const WhatsappMarketingCampaign = require("../models/WhatsappMarketingCampaign");
const { previewBulkMarketingConsent } = require("../services/whatsappMarketingConsentService");
const { resolveCampaignRecipients } = require("../services/whatsappMarketingCampaignService");
const {
  buildCustomerOccasions,
  filterDirectoryRowsForOccasions,
  normalizeOccasionFilters,
  pageCustomerOccasions,
} = require("../services/customerOccasionService");

function row(id, birthdayMonthDay = "", anniversaryMonthDay = "") {
  return {
    associationKey: `customer:${String(id).padStart(24, "0")}`,
    customerId: String(id).padStart(24, "0"),
    name: `Customer ${id}`,
    phone: String(9000000000 + Number(id)),
    birthdayMonthDay,
    anniversaryMonthDay,
    marketingConsentStatus: "UNKNOWN",
  };
}

const istInstant = (value) => new Date(value);

test("occasion ranges include today and exclude the next boundary day", () => {
  const rows = [row(1, "03/10"), row(2, "03/16"), row(3, "03/17")];
  const now = istInstant("2026-03-09T18:30:00.000Z");
  assert.deepEqual(
    buildCustomerOccasions(rows, { upcomingDays: 1 }, now).occasions.map((item) => item.customerId),
    [rows[0].customerId]
  );
  assert.deepEqual(
    buildCustomerOccasions(rows, { upcomingDays: 7 }, now).occasions.map((item) => item.customerId),
    [rows[0].customerId, rows[1].customerId]
  );
  assert.equal(buildCustomerOccasions(rows, { upcomingDays: 15 }, now).occasions.length, 3);
  assert.equal(buildCustomerOccasions(rows, { upcomingDays: 30 }, now).occasions.length, 3);
});

test("birthday and anniversary filters preserve both occasions but one marketing identity", () => {
  const rows = [row(1, "03/10", "03/11")];
  const now = istInstant("2026-03-09T18:30:00.000Z");
  const all = pageCustomerOccasions(rows, { occasionType: "ALL", upcomingDays: 7 }, {}, now);
  assert.equal(all.counts.customers, 1);
  assert.equal(all.counts.occasions, 2);
  assert.deepEqual(all.items.map((item) => item.occasionType), ["BIRTHDAY", "ANNIVERSARY"]);
  assert.equal(buildCustomerOccasions(rows, { occasionType: "BIRTHDAY", upcomingDays: 7 }, now).occasions.length, 1);
  assert.equal(buildCustomerOccasions(rows, { occasionType: "ANNIVERSARY", upcomingDays: 7 }, now).occasions.length, 1);
  assert.equal(filterDirectoryRowsForOccasions(rows, { occasionType: "ALL", upcomingDays: 7 }, now).length, 1);
});

test("December ranges cross into January and sort by nearest calendar date", () => {
  const rows = [row(1, "01/02"), row(2, "12/31"), row(3, "12/30")];
  const result = buildCustomerOccasions(rows, { upcomingDays: 7 }, istInstant("2026-12-29T18:30:00.000Z"));
  assert.deepEqual(result.occasions.map((item) => item.occurrenceDate), ["2026-12-30", "2026-12-31", "2027-01-02"]);
  assert.deepEqual(result.occasions.map((item) => item.daysRemaining), [0, 1, 3]);
});

test("February 29 remains stored while occurrence uses leap-aware dates", () => {
  const leapRow = row(1, "02/29");
  const nonLeap = buildCustomerOccasions([leapRow], { upcomingDays: 7 }, istInstant("2026-02-26T18:30:00.000Z")).occasions[0];
  assert.equal(nonLeap.occurrenceDate, "2026-02-28");
  assert.equal(nonLeap.storedMonthDay, "02/29");

  const leap = buildCustomerOccasions([leapRow], { upcomingDays: 7 }, istInstant("2028-02-27T18:30:00.000Z")).occasions[0];
  assert.equal(leap.occurrenceDate, "2028-02-29");
  assert.equal(leap.storedMonthDay, "02/29");
});

test("IST midnight, invalid dates, deterministic sorting and pagination are safe", () => {
  const rows = [
    { ...row(2, "12/12"), name: "Bina" },
    { ...row(1, "12/12"), name: "Asha" },
    row(3, "02/30"),
    row(4, ""),
  ];
  const beforeMidnight = buildCustomerOccasions(rows, { upcomingDays: 1 }, istInstant("2026-12-11T18:29:59.999Z"));
  assert.equal(beforeMidnight.occasions.length, 0);
  const atMidnight = pageCustomerOccasions(rows, { upcomingDays: 1 }, { limit: 1, offset: 0 }, istInstant("2026-12-11T18:30:00.000Z"));
  assert.equal(atMidnight.counts.customers, 2);
  assert.equal(atMidnight.counts.occasions, 2);
  assert.equal(atMidnight.items[0].name, "Asha");
  assert.equal(atMidnight.pagination.hasMore, true);
});

test("large occasion directories remain bounded by pagination without truncating counts", () => {
  const rows = Array.from({ length: 5000 }, (_, index) => row(index + 1, "12/12"));
  const startedAt = Date.now();
  const page = pageCustomerOccasions(rows, { upcomingDays: 1 }, { limit: 20, offset: 4980 }, istInstant("2026-12-11T18:30:00.000Z"));
  assert.equal(page.counts.customers, 5000);
  assert.equal(page.counts.occasions, 5000);
  assert.equal(page.items.length, 20);
  assert.equal(page.pagination.hasMore, false);
  assert.ok(Date.now() - startedAt < 1000);
});

test("invalid filters are rejected rather than silently broadened", () => {
  assert.throws(() => normalizeOccasionFilters({ occasionType: "OTHER" }), (error) => error.code === "invalid_occasion_filter");
  assert.throws(() => normalizeOccasionFilters({ upcomingDays: 2 }), (error) => error.code === "invalid_occasion_range");
  assert.throws(() => normalizeOccasionFilters({ upcomingDays: "invalid" }), (error) => error.code === "invalid_occasion_range");
});

test("occasion route is vendor authenticated and selection filters flow through existing marketing services", () => {
  const routes = fs.readFileSync(path.join(__dirname, "../routes/vendorCustomerRoutes.js"), "utf8");
  const directory = fs.readFileSync(path.join(__dirname, "../services/vendorCustomerDirectoryService.js"), "utf8");
  const consent = fs.readFileSync(path.join(__dirname, "../services/whatsappMarketingConsentService.js"), "utf8");
  const campaign = fs.readFileSync(path.join(__dirname, "../services/whatsappMarketingCampaignService.js"), "utf8");
  assert.match(routes, /"\/customer-occasions"[\s\S]*requireVendorAccessFromExistingAuth\(resolveVendorQueryId\)/);
  assert.match(directory, /filterDirectoryRowsForOccasions\(allRows, filters, now\)/);
  assert.match(directory, /directoryView && directoryView !== "occasions"/);
  assert.match(consent, /filters: normalized\.filters/);
  assert.match(campaign, /filters: normalized\.filters/);
  assert.deepEqual(WhatsappMarketingCampaign.schema.path("sourceSegment.filters.occasionType").enumValues, ["ALL", "BIRTHDAY", "ANNIVERSARY"]);
  assert.deepEqual(WhatsappMarketingCampaign.schema.path("sourceSegment.filters.upcomingDays").options.enum, [1, 7, 15, 30]);
});

test("bulk consent and campaign resolution pass the complete occasion audience to the shared directory resolver", async () => {
  const filters = { directoryView: "occasions", occasionType: "BIRTHDAY", upcomingDays: 15 };
  const captured = [];
  const directoryRow = {
    ...row(1, "12/12"),
    marketingConsentStatus: "OPTED_IN",
  };
  const resolveSelection = async (input) => {
    captured.push(input);
    return { rows: [directoryRow] };
  };

  const preview = await previewBulkMarketingConsent({
    vendorId: "692403a24d4d3a1b6a7f0ae5",
    selection: { mode: "ALL_MATCHING", segment: "directory", filters },
    dependencies: { resolveVendorCustomerDirectorySelection: resolveSelection },
  });
  assert.equal(preview.counts.selected, 1);

  const campaign = await resolveCampaignRecipients({
    vendorId: "692403a24d4d3a1b6a7f0ae5",
    selection: { mode: "ALL_MATCHING", segment: "directory", filters },
    dependencies: {
      resolveVendorCustomerDirectorySelection: resolveSelection,
      WhatsappMarketingConsentModel: {
        find: () => ({ lean: async () => [{ customerId: directoryRow.customerId, status: "OPTED_IN" }] }),
      },
      DummyVendorModel: { findById: () => ({ select: () => ({ lean: async () => ({ businessName: "YNOT" }) }) }) },
      VendorModel: { findById: () => ({ select: () => ({ lean: async () => null }) }) },
    },
  });
  assert.equal(campaign.counts.eligible, 1);
  assert.equal(captured.length, 2);
  captured.forEach((input) => {
    assert.equal(input.filters.directoryView, "occasions");
    assert.equal(input.filters.occasionType, "BIRTHDAY");
    assert.equal(input.filters.upcomingDays, 15);
  });
});
