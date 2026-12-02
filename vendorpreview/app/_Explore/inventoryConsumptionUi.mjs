export function buildInventoryConsumptionPreviewItems(cartItems = []) {
  return (Array.isArray(cartItems) ? cartItems : []).map((item, index) => ({
    lineKey: String(item?.cartKey || item?.itemId || index),
    itemId: item?.itemId,
    itemSource: item?.itemSource,
    itemType: item?.itemType,
    name: item?.name,
    qty: Number(item?.qty) || 0,
    inventoryConsumptionOverrides: Array.isArray(item?.inventoryConsumptionOverrides)
      ? item.inventoryConsumptionOverrides.map((row) => ({
          mappingId: row.mappingId,
          totalConsumptionBaseUnits: row.totalConsumptionBaseUnits,
        }))
      : [],
  }));
}

export function createInventoryConsumptionPreviewKey(cartItems = []) {
  return JSON.stringify(buildInventoryConsumptionPreviewItems(cartItems));
}

export function indexInventoryConsumptionLines(snapshot) {
  return new Map(
    (snapshot?.lines || []).map((line) => [String(line.lineKey), line])
  );
}

export function validateInventoryConsumptionOverride(value, baseUnit) {
  const text = String(value ?? "").trim();
  if (!text) return { valid: true, reset: true, value: null };
  if (!/^\d+$/.test(text)) {
    return { valid: false, message: `Enter a whole-number quantity in ${baseUnit || "base units"}.` };
  }
  const quantity = Number(text);
  if (!Number.isSafeInteger(quantity) || quantity < 0 || quantity > 10_000_000) {
    return { valid: false, message: "Quantity must be a whole number from 0 to 10,000,000." };
  }
  return { valid: true, reset: false, value: quantity };
}

export function createInventoryConsumptionDrafts(item) {
  return Object.fromEntries(
    (Array.isArray(item?.inventoryConsumptionOverrides) ? item.inventoryConsumptionOverrides : [])
      .map((row) => [String(row.mappingId), String(row.totalConsumptionBaseUnits)])
  );
}

export function buildInventoryConsumptionOverrideCommit(consumptions = [], drafts = {}) {
  const errors = {};
  const overrides = [];
  consumptions.forEach((consumption) => {
    const mappingId = String(consumption.mappingId);
    const value = Object.prototype.hasOwnProperty.call(drafts, mappingId)
      ? drafts[mappingId]
      : "";
    const validation = validateInventoryConsumptionOverride(value, consumption.baseUnit);
    if (!validation.valid) {
      errors[mappingId] = validation.message;
    } else if (!validation.reset) {
      overrides.push({
        mappingId,
        totalConsumptionBaseUnits: validation.value,
      });
    }
  });
  return {
    valid: Object.keys(errors).length === 0,
    errors,
    overrides,
  };
}

export function updateInventoryConsumptionOverride(item, mappingId, quantity) {
  const current = Array.isArray(item?.inventoryConsumptionOverrides)
    ? item.inventoryConsumptionOverrides
    : [];
  const remaining = current.filter((row) => String(row.mappingId) !== String(mappingId));
  return {
    ...item,
    inventoryConsumptionOverrides: quantity === null
      ? remaining
      : [...remaining, { mappingId, totalConsumptionBaseUnits: quantity }],
  };
}
