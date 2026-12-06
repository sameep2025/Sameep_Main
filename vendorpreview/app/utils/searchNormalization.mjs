export function normalizeSearchText(value) {
  return String(value || "")
    .normalize("NFKC")
    .trim()
    .replace(/\s+/g, " ")
    .toLocaleLowerCase("en-IN");
}

export function matchesSearchText(query, ...values) {
  const needle = normalizeSearchText(query);
  if (!needle) return true;
  return normalizeSearchText(values.filter(Boolean).join(" ")).includes(needle);
}
