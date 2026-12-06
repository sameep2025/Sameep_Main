"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { FiBox, FiEdit3, FiLink, FiPlus, FiSearch, FiTrash2, FiX } from "react-icons/fi";
import { inventoryRequest } from "./inventoryApi";
import { getMappingConsumptionError } from "./inventoryUi.mjs";
import {
  buildCategorizedSelectionTree,
  collectExpandableIds,
  filterTreeBySearch,
} from "./selectionTreeUtils.mjs";
import { getMappingProductSearchState } from "./inventoryProductSearch.mjs";

function serviceKey(service) {
  return `${service.source}:${service.id}`;
}

function lifecycleLabel(mapping) {
  if (mapping.status === "INACTIVE") return "Removed";
  if (mapping.service.lifecycleState === "DELETED") return "Service deleted";
  if (mapping.service.lifecycleState !== "ACTIVE") return "Service archived";
  if (mapping.productLifecycleState !== "ACTIVE" || mapping.product.status !== "ACTIVE") {
    return "Product archived";
  }
  return "Active";
}

function ServiceTreeNode({ node, depth, expandedIds, selectedKey, forceExpanded, onToggle, onSelect }) {
  const children = Array.isArray(node.children) ? node.children : [];
  const hasChildren = children.length > 0;
  const expanded = forceExpanded || expandedIds.has(String(node.id));
  const selected = node.isBillable && selectedKey === String(node.id);

  return (
    <div className="inventory-service-tree-node">
      <div
        className={`inventory-service-tree-row ${selected ? "selected" : ""}`}
        style={{ "--inventory-service-depth": depth }}
      >
        <button
          type="button"
          className={`inventory-service-tree-expander ${hasChildren ? "" : "empty"}`}
          onClick={() => hasChildren && onToggle(node.id)}
          aria-label={expanded ? `Collapse ${node.name}` : `Expand ${node.name}`}
        >
          {hasChildren ? (expanded ? "−" : "+") : ""}
        </button>
        {node.isBillable ? (
          <input
            type="radio"
            name="inventoryMappingService"
            checked={selected}
            aria-label={`Select ${node.name}`}
            onChange={() => onSelect(node.service)}
          />
        ) : <span className="inventory-service-tree-placeholder" aria-hidden="true" />}
        <div className="inventory-service-tree-label">
          <strong>{node.name}</strong>
          <small>{node.isBillable ? (node.path || []).join(" / ") : `${node.eligibleDescendantCount} service${node.eligibleDescendantCount === 1 ? "" : "s"}`}</small>
        </div>
        <span className={`inventory-service-tree-type ${node.isBillable ? "leaf" : ""}`}>
          {node.isBillable ? "Service" : "Category"}
        </span>
      </div>
      {hasChildren && expanded ? (
        <div className="inventory-service-tree-children">
          {children.map((child) => (
            <ServiceTreeNode
              key={child.id}
              node={child}
              depth={depth + 1}
              expandedIds={expandedIds}
              selectedKey={selectedKey}
              forceExpanded={forceExpanded}
              onToggle={onToggle}
              onSelect={onSelect}
            />
          ))}
        </div>
      ) : null}
    </div>
  );
}

function MappingRow({ mapping, onUpdate, onRemove, saving }) {
  const [editing, setEditing] = useState(false);
  const [quantity, setQuantity] = useState(String(mapping.defaultConsumptionBaseUnits));
  const [error, setError] = useState("");
  const canEdit = mapping.status === "ACTIVE" && mapping.effective;

  async function save() {
    const validationError = getMappingConsumptionError(quantity, mapping.product.baseUnit);
    if (validationError) return setError(validationError);
    setError("");
    try {
      await onUpdate(mapping, Number(quantity));
      setEditing(false);
    } catch (updateError) {
      setError(updateError.message);
    }
  }

  return (
    <div className={`inventory-mapping-row ${mapping.effective ? "" : "inactive"}`}>
      <div className="inventory-mapping-product">
        <FiBox />
        <div><strong>{mapping.product.name || "Unavailable product"}</strong><small>{lifecycleLabel(mapping)}</small></div>
      </div>
      {editing ? (
        <label className="inventory-mapping-quantity-edit">
          <span>Consumption</span>
          <div><input type="number" inputMode="numeric" min="1" step="1" value={quantity} onChange={(event) => setQuantity(event.target.value)} /><span>{mapping.product.baseUnit}</span></div>
          {error ? <small className="inventory-field-error">{error}</small> : null}
        </label>
      ) : <div className="inventory-mapping-quantity"><span>Default consumption</span><strong>{mapping.defaultConsumptionBaseUnits.toLocaleString("en-IN")} {mapping.product.baseUnit}</strong></div>}
      <div className="inventory-mapping-actions">
        {editing ? <><button type="button" className="inventory-button primary compact" disabled={saving} onClick={save}>Save</button><button type="button" className="inventory-icon-button compact" onClick={() => { setEditing(false); setQuantity(String(mapping.defaultConsumptionBaseUnits)); setError(""); }} aria-label="Cancel mapping edit"><FiX /></button></> : null}
        {!editing && canEdit ? <button type="button" className="inventory-icon-button compact" onClick={() => setEditing(true)} aria-label={`Edit ${mapping.product.name} consumption`}><FiEdit3 /></button> : null}
        {mapping.status === "ACTIVE" ? <button type="button" className="inventory-icon-button compact danger" disabled={saving} onClick={() => onRemove(mapping)} aria-label={`Remove ${mapping.product.name} mapping`}><FiTrash2 /></button> : null}
      </div>
    </div>
  );
}

export default function InventoryServiceMapping({ vendorId, products, onNotice, onError }) {
  const [services, setServices] = useState([]);
  const [mappings, setMappings] = useState([]);
  const [serviceSearch, setServiceSearch] = useState("");
  const [servicePickerOpen, setServicePickerOpen] = useState(false);
  const [expandedServiceIds, setExpandedServiceIds] = useState(new Set());
  const [productSearch, setProductSearch] = useState("");
  const [productPickerOpen, setProductPickerOpen] = useState(false);
  const [highlightedProductIndex, setHighlightedProductIndex] = useState(0);
  const [selectedServiceKey, setSelectedServiceKey] = useState("");
  const [productId, setProductId] = useState("");
  const [quantity, setQuantity] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [validationError, setValidationError] = useState("");
  const initializeRef = useRef(null);
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;

  async function loadServices() {
    const first = await inventoryRequest(vendorId, "/services?page=1&limit=100");
    const pages = Math.max(1, Number(first.pagination?.pages || 1));
    const rest = await Promise.all(
      Array.from({ length: Math.max(0, pages - 1) }, (_, index) =>
        inventoryRequest(vendorId, `/services?page=${index + 2}&limit=100`)
      )
    );
    setServices([first, ...rest].flatMap((response) => response.data || []));
  }

  async function loadMappings() {
    const response = await inventoryRequest(vendorId, "/mappings?status=ALL");
    setMappings(response.data || []);
  }

  async function refresh() {
    await Promise.all([loadServices(), loadMappings()]);
  }

  initializeRef.current = async () => Promise.all([loadServices(), loadMappings()]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    initializeRef.current()
      .catch((error) => { if (!cancelled) onErrorRef.current(error.message); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [vendorId]);

  const selectedService = services.find((service) => serviceKey(service) === selectedServiceKey) || null;
  const serviceTree = useMemo(() => buildCategorizedSelectionTree(
    services.map((service) => ({
      key: serviceKey(service),
      sourceType: service.source,
      name: service.name,
      path: service.pathNames,
      itemKind: "SERVICE",
      service,
    })),
    { groupPrefix: "inventory-service-group", fallbackCategory: "Services" }
  ), [services]);
  const visibleServiceTree = useMemo(
    () => filterTreeBySearch(serviceTree, serviceSearch),
    [serviceSearch, serviceTree]
  );
  const productSearchState = useMemo(
    () => getMappingProductSearchState({ products, mappings, selectedService, query: productSearch }),
    [mappings, productSearch, products, selectedService]
  );
  const { availableProducts, eligibleProducts } = productSearchState;
  const selectedProduct = eligibleProducts.find((product) => product.id === productId) || null;
  const groupedMappings = useMemo(() => {
    const groups = new Map();
    mappings.forEach((mapping) => {
      const key = `${mapping.service.source}:${mapping.service.id}`;
      if (!groups.has(key)) groups.set(key, { service: mapping.service, mappings: [] });
      groups.get(key).mappings.push(mapping);
    });
    return Array.from(groups.values()).sort((left, right) => left.service.name.localeCompare(right.service.name, "en-IN"));
  }, [mappings]);

  function toggleServiceGroup(nodeId) {
    setExpandedServiceIds((current) => {
      const next = new Set(current);
      const id = String(nodeId);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function openServicePicker() {
    setExpandedServiceIds(new Set(collectExpandableIds(serviceTree).slice(0, 12)));
    setServicePickerOpen(true);
  }

  function selectService(service) {
    setSelectedServiceKey(serviceKey(service));
    setProductId("");
    setProductSearch("");
    setProductPickerOpen(false);
    setHighlightedProductIndex(0);
    setQuantity("");
    setValidationError("");
    setServicePickerOpen(false);
  }

  function selectProduct(product) {
    setProductId(product.id);
    setProductSearch("");
    setProductPickerOpen(false);
    setHighlightedProductIndex(0);
    setQuantity("");
    setValidationError("");
  }

  function clearProductSelection() {
    setProductId("");
    setProductSearch("");
    setProductPickerOpen(false);
    setHighlightedProductIndex(0);
    setQuantity("");
    setValidationError("");
  }

  function handleProductSearchKeyDown(event) {
    if (event.key === "Escape") {
      event.preventDefault();
      setProductSearch("");
      setProductPickerOpen(false);
      setHighlightedProductIndex(0);
      return;
    }
    if (!["ArrowDown", "ArrowUp", "Enter"].includes(event.key)) return;
    if (!availableProducts.length) return;
    event.preventDefault();
    if (event.key === "Enter") {
      if (productPickerOpen) selectProduct(availableProducts[highlightedProductIndex] || availableProducts[0]);
      else setProductPickerOpen(true);
      return;
    }
    setProductPickerOpen(true);
    setHighlightedProductIndex((current) => {
      const delta = event.key === "ArrowDown" ? 1 : -1;
      return (current + delta + availableProducts.length) % availableProducts.length;
    });
  }

  useEffect(() => {
    if (!productId) return;
    if (eligibleProducts.some((product) => product.id === productId)) return;
    setProductId("");
    setQuantity("");
    setValidationError("");
  }, [eligibleProducts, productId]);

  async function addMapping(event) {
    event.preventDefault();
    if (!selectedService || !selectedProduct) return setValidationError("Select a service and inventory product.");
    const error = getMappingConsumptionError(quantity, selectedProduct.baseUnit);
    if (error) return setValidationError(error);
    try {
      setSaving(true);
      setValidationError("");
      await inventoryRequest(vendorId, "/mappings", {
        method: "POST",
        body: {
          serviceSource: selectedService.source,
          serviceId: selectedService.id,
          productId: selectedProduct.id,
          defaultConsumptionBaseUnits: Number(quantity),
        },
      });
      setProductId("");
      setQuantity("");
      setProductSearch("");
      setProductPickerOpen(false);
      await loadMappings();
      onNotice("Service mapping added.");
    } catch (error) {
      setValidationError(error.message);
    } finally {
      setSaving(false);
    }
  }

  async function updateMapping(mapping, nextQuantity) {
    try {
      setSaving(true);
      await inventoryRequest(vendorId, `/mappings/${mapping.id}`, {
        method: "PATCH",
        body: { defaultConsumptionBaseUnits: nextQuantity },
      });
      await loadMappings();
      onNotice("Mapping consumption updated.");
    } catch (error) {
      onError(error.message);
      throw error;
    } finally {
      setSaving(false);
    }
  }

  async function removeMapping(mapping) {
    if (!window.confirm(`Remove ${mapping.product.name} from ${mapping.service.name}? Historical mapping details will be retained.`)) return;
    try {
      setSaving(true);
      await inventoryRequest(vendorId, `/mappings/${mapping.id}`, { method: "DELETE" });
      await loadMappings();
      onNotice("Service mapping removed.");
    } catch (error) {
      onError(error.message);
    } finally {
      setSaving(false);
    }
  }

  if (loading) return <section className="inventory-section"><div className="inventory-empty">Loading service mappings...</div></section>;

  return (
    <section className="inventory-section inventory-mapping-section">
      <div className="inventory-section-heading"><div><span>PRODUCT CONSUMPTION</span><h3>Service Mapping</h3><p>Set the default product quantity used whenever a service is performed. When inventory is active, completed bills deduct mapped consumption automatically.</p></div><button type="button" className="inventory-text-button" onClick={() => refresh().catch((error) => onError(error.message))}>Refresh</button></div>
      <form className="inventory-mapping-form" onSubmit={addMapping}>
        <div className="inventory-service-selection inventory-field-wide">
          <div className="inventory-service-selection-head">
            <div><span>MENU &amp; PRICING SERVICE *</span><p>{selectedService ? "One service selected for this mapping." : "Choose one service from your category hierarchy."}</p></div>
            <button type="button" className="inventory-button secondary compact" onClick={openServicePicker}>{selectedService ? "Change Service" : "Choose Service"}</button>
          </div>
          {selectedService ? <div className="inventory-selected-service"><strong>{selectedService.name}</strong><small>{(selectedService.pathNames || []).join(" / ") || "Service"}</small></div> : null}
          {servicePickerOpen ? (
            <div className="inventory-service-picker">
              <div className="inventory-service-picker-toolbar">
                <div className="inventory-input-with-icon"><FiSearch /><input type="search" value={serviceSearch} onChange={(event) => setServiceSearch(event.target.value)} placeholder="Search service or category" aria-label="Search mapping services" /></div>
                <div className="inventory-service-picker-actions">
                  <button type="button" onClick={() => setExpandedServiceIds(new Set(collectExpandableIds(serviceTree)))}>Expand</button>
                  <button type="button" onClick={() => setExpandedServiceIds(new Set())}>Collapse</button>
                  <button type="button" onClick={() => setServicePickerOpen(false)}>Close</button>
                </div>
              </div>
              <div className="inventory-service-tree" role="radiogroup" aria-label="Menu and Pricing services">
                {!services.length ? <div className="inventory-empty"><strong>No eligible services</strong><span>Add an active service in Menu &amp; Pricing first.</span></div> : !visibleServiceTree.length ? <div className="inventory-empty"><strong>No matching services</strong><span>Try another service or category name.</span></div> : visibleServiceTree.map((node) => (
                  <ServiceTreeNode key={node.id} node={node} depth={0} expandedIds={expandedServiceIds} selectedKey={selectedServiceKey} forceExpanded={Boolean(serviceSearch.trim())} onToggle={toggleServiceGroup} onSelect={selectService} />
                ))}
              </div>
            </div>
          ) : null}
        </div>
        <div className="inventory-product-selector inventory-field-wide">
          <label className="inventory-field" htmlFor="inventory-mapping-product-search"><span>Inventory Product *</span></label>
          {!selectedService ? <div className="inventory-product-selector-guidance">Choose a service before selecting the inventory product it consumes.</div> : <>
            <div className="inventory-input-with-icon inventory-product-search-input">
              <FiSearch />
              <input
                id="inventory-mapping-product-search"
                type="search"
                role="combobox"
                aria-autocomplete="list"
                aria-controls="inventory-mapping-product-results"
                aria-expanded={productPickerOpen}
                aria-activedescendant={productPickerOpen && availableProducts[highlightedProductIndex] ? `inventory-mapping-product-${availableProducts[highlightedProductIndex].id}` : undefined}
                value={productSearch}
                onFocus={() => setProductPickerOpen(true)}
                onChange={(event) => { setProductSearch(event.target.value); setProductPickerOpen(true); setHighlightedProductIndex(0); }}
                onKeyDown={handleProductSearchKeyDown}
                placeholder="Search active products by name or category"
              />
              {(productSearch || selectedProduct) ? <button type="button" className="inventory-product-search-clear" onClick={clearProductSelection} aria-label="Clear selected product and search"><FiX /></button> : null}
            </div>
            {selectedProduct ? <div className="inventory-selected-product"><div><strong>{selectedProduct.name}</strong><small>{selectedProduct.category || "Uncategorised"} · Base unit: {selectedProduct.baseUnit}</small></div><button type="button" onClick={clearProductSelection}>Change</button></div> : null}
            {productPickerOpen ? <div className="inventory-product-results" id="inventory-mapping-product-results" role="listbox" aria-label="Available inventory products">
              <div className="inventory-product-results-count">{availableProducts.length} matching product{availableProducts.length === 1 ? "" : "s"}</div>
              {productSearchState.normalizedQuery && (productSearchState.archivedMatchCount || productSearchState.alreadyMappedMatchCount) ? <div className="inventory-product-results-notes">{productSearchState.archivedMatchCount ? <span>{productSearchState.archivedMatchCount} archived match{productSearchState.archivedMatchCount === 1 ? "" : "es"} hidden</span> : null}{productSearchState.alreadyMappedMatchCount ? <span>{productSearchState.alreadyMappedMatchCount} already mapped</span> : null}</div> : null}
              {availableProducts.length ? availableProducts.map((product, index) => <button
                type="button"
                role="option"
                aria-selected={selectedProduct?.id === product.id}
                id={`inventory-mapping-product-${product.id}`}
                className={highlightedProductIndex === index ? "highlighted" : ""}
                key={product.id}
                onMouseEnter={() => setHighlightedProductIndex(index)}
                onClick={() => selectProduct(product)}
              ><span><strong>{product.name}</strong><small>{product.category || "Uncategorised"}</small></span><em>{product.baseUnit}</em></button>) : <div className="inventory-product-no-results"><strong>No available products match this search.</strong>{productSearchState.archivedMatchCount ? <span>{productSearchState.archivedMatchCount} matching archived product{productSearchState.archivedMatchCount === 1 ? " is" : "s are"} unavailable for new mappings.</span> : null}{productSearchState.alreadyMappedMatchCount ? <span>{productSearchState.alreadyMappedMatchCount} matching product{productSearchState.alreadyMappedMatchCount === 1 ? " is" : "s are"} already mapped to this service.</span> : null}{!productSearchState.archivedMatchCount && !productSearchState.alreadyMappedMatchCount ? <span>Try another product name or category.</span> : null}</div>}
            </div> : null}
          </>}
        </div>
        <label className="inventory-field"><span>Default Consumption *</span><div className="inventory-unit-input"><input type="number" inputMode="numeric" min="1" step="1" value={quantity} disabled={!selectedProduct} onChange={(event) => { setQuantity(event.target.value); setValidationError(""); }} /><span>{selectedProduct?.baseUnit || "unit"}</span></div></label>
        <button type="submit" className="inventory-button primary inventory-mapping-add" disabled={saving || !selectedService || !selectedProduct}><FiPlus /> {saving ? "Saving..." : "Add Mapping"}</button>
        {validationError ? <div className="inventory-error inventory-field-wide" role="alert">{validationError}</div> : null}
      </form>

      <div className="inventory-mapping-list">
        <div className="inventory-section-heading"><div><span>CONFIGURED SERVICES</span><h3>Existing Mappings</h3></div></div>
        {groupedMappings.length ? groupedMappings.map((group) => (
          <article className="inventory-mapping-card" key={`${group.service.source}:${group.service.id}`}>
            <header><FiLink /><div><strong>{group.service.name}</strong><small>{(group.service.pathNames || []).join(" / ")}</small></div><span>{group.mappings.filter((mapping) => mapping.status === "ACTIVE").length} product{group.mappings.filter((mapping) => mapping.status === "ACTIVE").length === 1 ? "" : "s"}</span></header>
            {group.mappings.map((mapping) => <MappingRow key={mapping.id} mapping={mapping} saving={saving} onUpdate={updateMapping} onRemove={removeMapping} />)}
          </article>
        )) : <div className="inventory-empty"><FiLink /><strong>No service mappings yet</strong><span>Select a service and add the products it consumes.</span></div>}
      </div>
    </section>
  );
}
