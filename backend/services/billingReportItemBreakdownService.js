const { calculateMembershipBillingPreview } = require("../utils/membershipBillingCalculator");

function toSafeNumber(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function hasStoredNumber(value) {
  return typeof value === "number" && Number.isFinite(value);
}

function getMembershipEligibilityIds(membership = {}) {
  if (
    Object.prototype.hasOwnProperty.call(membership.serviceEligibilityOverride || {}, "eligibleMenuItemIds") &&
    Array.isArray(membership.serviceEligibilityOverride.eligibleMenuItemIds)
  ) {
    return membership.serviceEligibilityOverride.eligibleMenuItemIds;
  }
  return Array.isArray(membership.planSnapshot?.eligibleMenuItemIds)
    ? membership.planSnapshot.eligibleMenuItemIds
    : [];
}

function getMembershipBenefitFlag(membership = {}, field, fallback) {
  if (Object.prototype.hasOwnProperty.call(membership.benefitRulesOverride || {}, field)) {
    return membership.benefitRulesOverride[field] === true;
  }
  if (Object.prototype.hasOwnProperty.call(membership.planSnapshot || {}, field)) {
    return membership.planSnapshot[field] === true;
  }
  return fallback === true;
}

function buildReportItemBreakdown(bill = {}, membershipMap = new Map()) {
  const cartItems = Array.isArray(bill.cartItems) ? bill.cartItems : [];
  const hasPersistedLineAmounts = cartItems.some((item) =>
    hasStoredNumber(item?.finalLineAmount) ||
    hasStoredNumber(item?.membershipDiscountAmount) ||
    hasStoredNumber(item?.manualDiscountAmount)
  );

  if (hasPersistedLineAmounts) {
    return {
      lines: cartItems.map((item) => {
        const hasExplicitDiscount = hasStoredNumber(item?.membershipDiscountAmount) ||
          hasStoredNumber(item?.manualDiscountAmount);
        const existingDiscountAmount = hasExplicitDiscount
          ? toSafeNumber(item?.membershipDiscountAmount) + toSafeNumber(item?.manualDiscountAmount)
          : undefined;
        return {
          item,
          existingDiscountAmount,
          finalLineAmount: hasStoredNumber(item?.finalLineAmount)
            ? toSafeNumber(item.finalLineAmount)
            : hasExplicitDiscount
              ? Math.max(toSafeNumber(item?.total) - existingDiscountAmount, 0)
              : undefined,
          manualDiscountEligible: item?.manualDiscountEligible,
        };
      }),
      membershipAllocationUnavailable: false,
    };
  }

  const gstLines = Array.isArray(bill.gstInvoiceSnapshot?.items)
    ? bill.gstInvoiceSnapshot.items
    : [];
  if (
    gstLines.length === cartItems.length &&
    gstLines.every((line) => Number.isSafeInteger(line?.totalDiscountPaise) && line.totalDiscountPaise >= 0)
  ) {
    return {
      lines: cartItems.map((item, index) => ({
        item,
        existingDiscountAmount: gstLines[index].totalDiscountPaise / 100,
        finalLineAmount: Math.max(
          toSafeNumber(item?.total) - gstLines[index].totalDiscountPaise / 100,
          0
        ),
        manualDiscountEligible: item?.manualDiscountEligible,
      })),
      membershipAllocationUnavailable: false,
    };
  }

  const membershipId = bill.membershipBillingSnapshot?.customerMembershipId
    ? String(bill.membershipBillingSnapshot.customerMembershipId)
    : "";
  const membership = membershipId ? membershipMap.get(membershipId) : null;
  if (membership && toSafeNumber(bill.membershipDiscountAmount) > 0) {
    const calculation = calculateMembershipBillingPreview({
      items: cartItems.map((item) => ({
        itemId: item?.itemId,
        id: item?.itemId,
        name: item?.name,
        qty: item?.qty,
        price: item?.price,
        total: item?.total,
      })),
      membership: {
        discountPercentage: bill.membershipBillingSnapshot?.discountPercentage,
        minimumBillAmount: bill.membershipBillingSnapshot?.minimumBillAmount,
        eligibleMenuItemIds: getMembershipEligibilityIds(membership),
        allowAdditionalDiscountOnMembershipItems: getMembershipBenefitFlag(
          membership,
          "allowAdditionalDiscountOnMembershipItems",
          bill.membershipBillingSnapshot?.allowAdditionalDiscountOnMembershipItems
        ),
        allowRewardsOnMembershipItems: getMembershipBenefitFlag(
          membership,
          "allowRewardsOnMembershipItems",
          bill.membershipBillingSnapshot?.allowRewardsOnMembershipItems
        ),
      },
      manualDiscount: {
        mode: bill.manualDiscountMode === "percent" ? "percent" : "amount",
        amount: toSafeNumber(bill.additionalManualDiscountAmount),
        percent: bill.manualDiscountMode === "percent" ? toSafeNumber(bill.manualDiscountPercent) : 0,
      },
      loyalty: { percentPer100: 0 },
    });
    return {
      lines: cartItems.map((item, index) => {
        const calculated = calculation.items?.[index] || {};
        return {
          item,
          existingDiscountAmount:
            toSafeNumber(calculated.membershipDiscountAmount) +
            toSafeNumber(calculated.manualDiscountAmount),
          finalLineAmount: hasStoredNumber(calculated.finalLineAmount)
            ? toSafeNumber(calculated.finalLineAmount)
            : toSafeNumber(item?.total),
          manualDiscountEligible: calculated.manualDiscountEligible,
        };
      }),
      membershipAllocationUnavailable: false,
    };
  }

  return {
    lines: cartItems.map((item) => ({ item })),
    membershipAllocationUnavailable: toSafeNumber(bill.membershipDiscountAmount) > 0,
  };
}

module.exports = { buildReportItemBreakdown };
