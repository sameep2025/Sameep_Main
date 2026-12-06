import { matchesSearchText, normalizeSearchText } from "../../utils/searchNormalization.mjs";

function activeMappingProductIds(mappings, selectedService) {
  if (!selectedService) return new Set();
  return new Set(
    (Array.isArray(mappings) ? mappings : [])
      .filter((mapping) =>
        mapping?.status === "ACTIVE" &&
        mapping?.service?.source === selectedService.source &&
        String(mapping?.service?.id || "") === String(selectedService.id)
      )
      .map((mapping) => String(mapping?.product?.id || ""))
      .filter(Boolean)
  );
}

export function getMappingProductSearchState({ products = [], mappings = [], selectedService = null, query = "" }) {
  const catalog = Array.isArray(products) ? products : [];
  const normalizedQuery = normalizeSearchText(query);
  const matchingProducts = catalog.filter((product) =>
    matchesSearchText(normalizedQuery, product?.name, product?.category)
  );
  const mappedProductIds = activeMappingProductIds(mappings, selectedService);
  const eligibleProducts = selectedService
    ? catalog.filter((product) =>
        product?.status === "ACTIVE" && !mappedProductIds.has(String(product?.id || ""))
      )
    : [];
  const eligibleProductIds = new Set(eligibleProducts.map((product) => String(product.id)));

  return {
    normalizedQuery,
    matchingProducts,
    eligibleProducts,
    availableProducts: selectedService
      ? matchingProducts.filter((product) => eligibleProductIds.has(String(product.id)))
      : [],
    archivedMatchCount: normalizedQuery
      ? matchingProducts.filter((product) => product?.status !== "ACTIVE").length
      : 0,
    alreadyMappedMatchCount: normalizedQuery
      ? matchingProducts.filter((product) =>
          product?.status === "ACTIVE" && mappedProductIds.has(String(product?.id || ""))
        ).length
      : 0,
  };
}
