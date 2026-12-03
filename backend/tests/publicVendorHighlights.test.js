const assert = require("node:assert");
const test = require("node:test");
const mongoose = require("mongoose");

const DummyVendor = require("../models/DummyVendor");
const LoyaltyLedger = require("../models/LoyaltyLedger");
const MembershipPlan = require("../models/MembershipPlan");
const VendorCustomPackage = require("../models/VendorCustomPackage");
const VendorLoyaltyRule = require("../models/VendorLoyaltyRule");
const VendorMenuNode = require("../models/VendorMenuNode");
const VendorPriceNode = require("../models/VendorPriceNode");
const controller = require("../controllers/publicVendorHighlightsController");

const VENDOR_ID = "692403a24d4d3a1b6a7f0ae5";

function mockReq(vendorId = VENDOR_ID) {
  return { params: { vendorId } };
}

function mockRes() {
  return {
    statusCode: 200,
    payload: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.payload = payload;
      return this;
    },
  };
}

async function withMockedHighlightModels(fn, options = {}) {
  const originals = {
    dummyFindById: DummyVendor.findById,
    menuFind: VendorMenuNode.find,
    priceFind: VendorPriceNode.find,
    customFind: VendorCustomPackage.find,
    ruleFindOne: VendorLoyaltyRule.findOne,
    ledgerAggregate: LoyaltyLedger.aggregate,
    membershipFind: MembershipPlan.find,
    prepaidFlag: process.env.PREPAID_MEMBERSHIP_WALLETS_ENABLED,
  };

  try {
    DummyVendor.findById = () => ({
      select() {
        return this;
      },
      lean: async () => ({
        _id: new mongoose.Types.ObjectId(VENDOR_ID),
        businessName: "Highlights Salon",
        selectedTemplateKey: "ecommerce",
        subdomain: "highlightssalon",
      }),
    });

    VendorMenuNode.find = () => ({
      lean: async () => [
        {
          _id: new mongoose.Types.ObjectId("692403a24d4d3a1b6a7f0ae6"),
          name: "Offers",
          pricingStatus: "Active",
          visibleToUser: true,
        },
        {
          _id: new mongoose.Types.ObjectId("692403a24d4d3a1b6a7f0ae7"),
          parentNodeId: new mongoose.Types.ObjectId("692403a24d4d3a1b6a7f0ae6"),
          name: "Dushera Offers",
          offerText: "Additional 10% off on all items",
          price: 900,
          mrp: 1000,
          discountPercent: 10,
          imageUrl: "https://cdn.example.com/offer.png",
          pricingStatus: "Active",
          visibleToUser: true,
        },
        {
          _id: new mongoose.Types.ObjectId("692403a24d4d3a1b6a7f0ae8"),
          name: "Regular Product",
          offerText: "A normal product note should not become a popup offer",
          pricingStatus: "Active",
          visibleToUser: true,
        },
        {
          _id: new mongoose.Types.ObjectId("692403a24d4d3a1b6a7f0ae9"),
          parentNodeId: new mongoose.Types.ObjectId("692403a24d4d3a1b6a7f0ae6"),
          name: "Future Offer",
          offerText: "Starts later",
          offerStartDate: new Date("2999-01-01T00:00:00.000Z"),
          pricingStatus: "Active",
          visibleToUser: true,
        },
        {
          _id: new mongoose.Types.ObjectId("692403a24d4d3a1b6a7f0aea"),
          parentNodeId: new mongoose.Types.ObjectId("692403a24d4d3a1b6a7f0ae6"),
          name: "Expired Offer",
          offerText: "Already ended",
          offerEndDate: new Date("2000-01-01T00:00:00.000Z"),
          pricingStatus: "Active",
          visibleToUser: true,
        },
      ],
    });

    VendorPriceNode.find = () => ({ lean: async () => [] });
    VendorCustomPackage.find = () => ({ lean: async () => [] });
    VendorLoyaltyRule.findOne = () => ({
      lean: async () => ({
        isEnabled: true,
        earn: { percentPer100: 5 },
        minBillAmount: 500,
      }),
    });
    LoyaltyLedger.aggregate = async () => [{ earned: 1250, reversed: 200 }];
    process.env.PREPAID_MEMBERSHIP_WALLETS_ENABLED = options.prepaidEnabled === false ? "false" : "true";
    const plans = options.membershipPlans || [
      {
        _id: new mongoose.Types.ObjectId("692403a24d4d3a1b6a7f0aeb"),
        vendorId: new mongoose.Types.ObjectId(VENDOR_ID),
        planType: "DISCOUNT",
        name: "Gold Savings",
        description: "Internal team note",
        sellingPrice: 1200,
        duration: "ANNUAL",
        discountPercentage: 15,
        minimumBillAmount: 500,
        status: "ACTIVE",
        audit: { createdBy: "private" },
        serviceEligibilityRevisions: [{ scope: "private" }],
      },
      {
        _id: new mongoose.Types.ObjectId("692403a24d4d3a1b6a7f0aec"),
        planType: "PREPAID_VALUE",
        name: "Beauty Wallet",
        sellingPrice: 5000,
        duration: "HALF_YEARLY",
        status: "ACTIVE",
        prepaidValueConfig: { prepaidValue: 6500, bonusValue: 1500 },
      },
      {
        _id: new mongoose.Types.ObjectId("692403a24d4d3a1b6a7f0aed"),
        planType: "PREPAID_SESSIONS",
        name: "Facial Package",
        sellingPrice: 3000,
        duration: "QUARTERLY",
        status: "ACTIVE",
        prepaidSessionsConfig: { paidQuantity: 5, creditedQuantity: 6, eligibleItemId: "private" },
      },
    ];
    MembershipPlan.find = (query) => {
      options.onMembershipQuery?.(query);
      return {
        select() { return this; },
        sort() { return this; },
        lean: async () => plans.filter((plan) => (
          plan.status === query.status && query.planType.$in.includes(plan.planType)
        )),
      };
    };

    await fn();
  } finally {
    DummyVendor.findById = originals.dummyFindById;
    VendorMenuNode.find = originals.menuFind;
    VendorPriceNode.find = originals.priceFind;
    VendorCustomPackage.find = originals.customFind;
    VendorLoyaltyRule.findOne = originals.ruleFindOne;
    LoyaltyLedger.aggregate = originals.ledgerAggregate;
    MembershipPlan.find = originals.membershipFind;
    if (originals.prepaidFlag === undefined) delete process.env.PREPAID_MEMBERSHIP_WALLETS_ENABLED;
    else process.env.PREPAID_MEMBERSHIP_WALLETS_ENABLED = originals.prepaidFlag;
  }
}

test("public vendor highlights returns offers and net issued reward points without private data", async () => {
  await withMockedHighlightModels(async () => {
    const res = mockRes();
    await controller.getPublicVendorHighlights(mockReq(), res);

    assert.equal(res.statusCode, 200);
    assert.equal(res.payload.success, true);
    assert.equal(res.payload.data.vendor.businessName, "Highlights Salon");
    assert.equal(res.payload.data.hasHighlights, true);

    assert.equal(res.payload.data.offers.length, 1);
    assert.equal(res.payload.data.offers[0].title, "Dushera Offers");
    assert.equal(res.payload.data.offers[0].description, "Additional 10% off on all items");
    assert.equal(res.payload.data.offers[0].discountPercent, 10);

    assert.equal(res.payload.data.rewards.programEnabled, true);
    assert.equal(res.payload.data.rewards.earnPercent, 5);
    assert.equal(res.payload.data.rewards.minBillAmount, 500);
    assert.equal(res.payload.data.rewards.totalIssuedPoints, 1050);

    assert.deepEqual(res.payload.data.membershipPlans, [
      {
        id: "692403a24d4d3a1b6a7f0aeb",
        planType: "DISCOUNT",
        typeLabel: "Discount Membership",
        name: "Gold Savings",
        sellingPrice: 1200,
        validity: "1 year",
        benefits: ["15% discount on eligible services", "Valid on bills of ₹500 or more"],
      },
      {
        id: "692403a24d4d3a1b6a7f0aec",
        planType: "PREPAID_VALUE",
        typeLabel: "Prepaid Wallet",
        name: "Beauty Wallet",
        sellingPrice: 5000,
        validity: "6 months",
        benefits: ["Pay ₹5,000 and use ₹6,500", "Includes ₹1,500 bonus value"],
      },
      {
        id: "692403a24d4d3a1b6a7f0aed",
        planType: "PREPAID_SESSIONS",
        typeLabel: "Prepaid Package",
        name: "Facial Package",
        sellingPrice: 3000,
        validity: "3 months",
        benefits: ["Pay for 5 sessions and receive 6", "1 bonus session included"],
      },
    ]);

    const serialized = JSON.stringify(res.payload);
    assert.doesNotMatch(
      serialized,
      /customerId|phone|ledger|transactionId|remainingPoints|Internal team note|audit|revision|eligibleItemId/
    );
    for (const plan of res.payload.data.membershipPlans) {
      assert.deepEqual(
        Object.keys(plan).sort(),
        ["benefits", "id", "name", "planType", "sellingPrice", "typeLabel", "validity"]
      );
    }
  });
});

test("public membership lookup is scoped to the exact requested vendor", async () => {
  const vendorId = "692403a24d4d3a1b6a7f0b04";
  let membershipQuery;
  await withMockedHighlightModels(async () => {
    const res = mockRes();
    await controller.getPublicVendorHighlights(mockReq(vendorId), res);
    assert.equal(res.statusCode, 200);
    assert.equal(String(membershipQuery.vendorId), vendorId);
    assert.equal(membershipQuery.status, "ACTIVE");
  }, {
    membershipPlans: [],
    onMembershipQuery(query) {
      membershipQuery = query;
    },
  });
});

test("public vendor highlights excludes inactive plans and prepaid plans when the capability is disabled", async () => {
  const vendorId = "692403a24d4d3a1b6a7f0afe";
  await withMockedHighlightModels(async () => {
    const res = mockRes();
    await controller.getPublicVendorHighlights(mockReq(vendorId), res);

    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.payload.data.membershipPlans.map((plan) => plan.planType), ["DISCOUNT"]);
  }, {
    prepaidEnabled: false,
    membershipPlans: [
      {
        _id: new mongoose.Types.ObjectId("692403a24d4d3a1b6a7f0aff"),
        planType: "DISCOUNT",
        name: "Active Discount",
        sellingPrice: 500,
        duration: "MONTHLY",
        discountPercentage: 10,
        status: "ACTIVE",
      },
      {
        _id: new mongoose.Types.ObjectId("692403a24d4d3a1b6a7f0b00"),
        planType: "DISCOUNT",
        name: "Inactive Discount",
        sellingPrice: 500,
        duration: "MONTHLY",
        discountPercentage: 20,
        status: "INACTIVE",
      },
      {
        _id: new mongoose.Types.ObjectId("692403a24d4d3a1b6a7f0b01"),
        planType: "PREPAID_VALUE",
        name: "Hidden Wallet",
        sellingPrice: 1000,
        duration: "MONTHLY",
        status: "ACTIVE",
        prepaidValueConfig: { prepaidValue: 1200, bonusValue: 200 },
      },
    ],
  });
});

test("active memberships alone make public vendor highlights available", async () => {
  const vendorId = "692403a24d4d3a1b6a7f0b02";
  await withMockedHighlightModels(async () => {
    VendorMenuNode.find = () => ({ lean: async () => [] });
    VendorLoyaltyRule.findOne = () => ({ lean: async () => null });
    LoyaltyLedger.aggregate = async () => [];
    const res = mockRes();
    await controller.getPublicVendorHighlights(mockReq(vendorId), res);

    assert.equal(res.payload.data.offers.length, 0);
    assert.equal(res.payload.data.rewards.programEnabled, false);
    assert.equal(res.payload.data.membershipPlans.length, 1);
    assert.equal(res.payload.data.hasHighlights, true);
  }, {
    membershipPlans: [{
      _id: new mongoose.Types.ObjectId("692403a24d4d3a1b6a7f0b03"),
      planType: "DISCOUNT",
      name: "Membership Only",
      sellingPrice: 900,
      duration: "MONTHLY",
      discountPercentage: 10,
      status: "ACTIVE",
    }],
  });
});
