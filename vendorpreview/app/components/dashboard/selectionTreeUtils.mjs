function normalizedText(value) {
  return String(value || "").trim();
}

export function buildCategorizedSelectionTree(items = [], options = {}) {
  const roots = [];
  const groups = new Map();
  const groupPrefix = normalizedText(options.groupPrefix) || "selection-group";
  const uniqueItems = Array.from(
    new Map((Array.isArray(items) ? items : []).map((item) => [normalizedText(item?.key), item])).values()
  ).filter((item) => normalizedText(item?.key));

  uniqueItems.forEach((item) => {
    const name = normalizedText(item?.name) || "Unnamed item";
    const rawPath = (Array.isArray(item?.path) ? item.path : [])
      .map(normalizedText)
      .filter(Boolean);
    const categoryPath = rawPath[rawPath.length - 1]?.toLocaleLowerCase("en-IN") === name.toLocaleLowerCase("en-IN")
      ? rawPath.slice(0, -1)
      : rawPath;
    const fallback = typeof options.fallbackCategory === "function"
      ? options.fallbackCategory(item)
      : options.fallbackCategory;
    const categories = categoryPath.length ? categoryPath : [normalizedText(fallback) || "Services"];
    let children = roots;
    let parentKey = "";

    categories.forEach((category) => {
      const groupKey = `${parentKey}/${category.toLocaleLowerCase("en-IN")}`;
      let group = groups.get(groupKey);
      if (!group) {
        group = {
          id: `${groupPrefix}:${groupKey}`,
          name: category,
          isBillable: false,
          children: [],
        };
        groups.set(groupKey, group);
        children.push(group);
      }
      children = group.children;
      parentKey = groupKey;
    });

    children.push({
      ...item,
      id: normalizedText(item.key),
      name,
      path: rawPath,
      isLeaf: true,
      isBillable: true,
      children: [],
    });
  });

  const addCounts = (nodes) => nodes.map((node) => {
    const children = addCounts(node.children || []);
    return {
      ...node,
      children,
      eligibleDescendantCount: node.isBillable
        ? 1
        : children.reduce((total, child) => total + child.eligibleDescendantCount, 0),
    };
  });

  return addCounts(roots);
}

export function collectSelectableIds(nodes = []) {
  const ids = new Set();
  const walk = (node) => {
    if (node?.isBillable) ids.add(String(node.id));
    (node?.children || []).forEach(walk);
  };
  nodes.forEach(walk);
  return Array.from(ids);
}

export function collectExpandableIds(nodes = []) {
  const ids = [];
  const walk = (node) => {
    if ((node?.children || []).length > 0) ids.push(String(node.id));
    (node?.children || []).forEach(walk);
  };
  nodes.forEach(walk);
  return ids;
}

export function filterTreeBySearch(nodes = [], rawQuery = "") {
  const query = String(rawQuery || "").trim().toLocaleLowerCase("en-IN");
  if (!query) return nodes;

  return nodes
    .map((node) => {
      const children = filterTreeBySearch(node.children || [], rawQuery);
      const haystack = [
        node?.name,
        ...(Array.isArray(node?.path) ? node.path : []),
        node?.sourceType,
        node?.itemKind,
      ]
        .filter(Boolean)
        .join(" ")
        .toLocaleLowerCase("en-IN");
      return haystack.includes(query) || children.length ? { ...node, children } : null;
    })
    .filter(Boolean);
}
