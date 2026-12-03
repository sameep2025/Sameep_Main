import { useState, useEffect } from "react";
import { useLocation, useParams, useNavigate } from "react-router-dom";
import axios from "axios";
import { LocationPickerModal } from "../components/LocationPickerModal";
import BusinessLocationModal from "../components/BusinessLocationModal";
import BusinessHoursModal from "../components/BusinessHoursModal";
import {
  getPlans,
  getVendorSubscription,
  assignVendorPlan,
  updateVendorSubscription,
} from "../services/subscriptionService";
// Use the same API_BASE_URL as in api.js
import API_BASE_URL from "../config";
import { useVendorStatusTarget } from "../utils/vendorStatusNavigation";


// ---------------- Update Price Modal ----------------
function UpdatePriceModal({ show, onClose, category, vendorId, onUpdated }) {
  const [price, setPrice] = useState("");

  useEffect(() => {
    setPrice(category?.vendorPrice ?? category?.price ?? "");
  }, [category]);

  if (!show || !category || !vendorId) return null;

  const handleSubmit = async (e) => {
    e.preventDefault();

    const newPrice = parseFloat(price);
    if (isNaN(newPrice)) return alert("Enter a valid number");

    try {
      await axios.put(
        `${API_BASE_URL}/api/vendorPricing/${vendorId}/${
          category._id ?? category.id
        }`,
        { price: newPrice }
      );

      onUpdated(category._id ?? category.id, newPrice);
      onClose();
    } catch (err) {
      console.error(err);
      alert(err?.response?.data?.message || "Failed to update price");
    }
  };

  return (
    <div
      style={{
        position: "fixed",
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        backgroundColor: "rgba(0,0,0,0.5)",
        display: "flex",
        justifyContent: "center",
        alignItems: "center",
        zIndex: 1000,
      }}
    >
      <div
        style={{
          background: "#fff",
          padding: "20px",
          borderRadius: "10px",
          minWidth: "300px",
        }}
      >
        <h3>Update Price: {category.name}</h3>
        <form
          onSubmit={handleSubmit}
          style={{ display: "flex", flexDirection: "column", gap: "10px" }}
        >
          <input
            type="number"
            step="0.01"
            value={price}
            onChange={(e) => setPrice(e.target.value)}
            placeholder="Vendor Price"
            required
            style={{
              padding: "8px",
              borderRadius: "6px",
              border: "1px solid #ccc",
            }}
          />
          <div
            style={{ display: "flex", gap: "10px", justifyContent: "flex-end" }}
          >
            <button
              type="button"
              onClick={onClose}
              style={{
                padding: "8px 16px",
                borderRadius: "6px",
                background: "#ccc",
                border: "none",
              }}
            >
              Cancel
            </button>
            <button
              type="submit"
              style={{
                padding: "8px 16px",
                borderRadius: "6px",
                background: "#00AEEF",
                border: "none",
                color: "#fff",
              }}
            >
              Update
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

// ---------------- Flatten Tree Helper ----------------
function flattenTree(node, rows = [], parentLevels = []) {
  if (!node) return rows;
  const levels = [...parentLevels, node.name ?? "Unnamed"];
  if (!node.children || node.children.length === 0) {
    rows.push({
      id: node._id ?? node.id,
      levels,
      price:
        typeof node.vendorPrice === "number"
          ? node.vendorPrice
          : node.price ?? "-",
      categoryId: node._id ?? node.id,
    });
  } else {
    node.children.forEach((child) => flattenTree(child, rows, levels));
  }
  return rows;
}

// ---------------- Main Component ----------------
export default function VendorStatusListPage() {
  const { categoryId, status } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const devProxy = (() => {
    try {
      const loc = window.location;
      const isLocal = loc && (loc.hostname === 'localhost' || loc.hostname === '127.0.0.1');
      if (isLocal && String(loc.port) === '3001') return 'http://localhost:3000';
    } catch {}
    return '';
  })();
  const [vendors, setVendors] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [selectedVendor, setSelectedVendor] = useState(null);
  const [selectedVendorId, setSelectedVendorId] = useState(null);
  const { targetVendorId, targetMessage, registerVendorRow } = useVendorStatusTarget({
    search: location.search,
    vendors,
    loading,
    setSelectedVendorId,
    setSelectedVendor,
  });
  const [showAddText, setShowAddText] = useState(false);
  const [addHeading, setAddHeading] = useState("");
  const [addDescription, setAddDescription] = useState("");
  const [tree, setTree] = useState([]);
  const [categoriesLoading, setCategoriesLoading] = useState(false);
  const [vendorCategoriesCache, setVendorCategoriesCache] = useState({});

  const [modalCategory, setModalCategory] = useState(null);
  const [showBusinessModal, setShowBusinessModal] = useState(false);
  // New states
  const [showBusinessLocationModal, setShowBusinessLocationModal] =
    useState(false);
  const [selectedVendorForBusiness, setSelectedVendorForBusiness] =
    useState(null);
  const [businessLocations, setBusinessLocations] = useState([]);
  const [homeLocations, setHomeLocations] = useState([]);

  // New states for location modal
  const [showLocationModal, setShowLocationModal] = useState(false);
  const [selectedVendorForLocation, setSelectedVendorForLocation] =
    useState(null);

  const [vendorLocation, setVendorLocation] = useState(null);
  const [newNearby, setNewNearby] = useState("");

  const [selectedVendorForBusinessHours, setSelectedVendorForBusinessHours] =
    useState(null);
  const [showPlanModal, setShowPlanModal] = useState(false);
  const [plans, setPlans] = useState([]);
  const [vendorSubscription, setVendorSubscription] = useState(null);
  const [selectedPlanId, setSelectedPlanId] = useState("");
  const [expiryDate, setExpiryDate] = useState("");
  const [loadingSubscription, setLoadingSubscription] = useState(false);
  const [assignLoading, setAssignLoading] = useState(false);
  const [showScrollTop, setShowScrollTop] = useState(false);

  // Profile pictures upload state: { [vendorId]: File[] }
  const [profilePicsToUpload, setProfilePicsToUpload] = useState({});

  // Combos (Packages) state for combo price table
  const [combos, setCombos] = useState([]);
  const [combosLoading, setCombosLoading] = useState(false);
  const [combosError, setCombosError] = useState("");
  const [categoryNameCache, setCategoryNameCache] = useState({}); // {categoryId: name}
  const [variantEdit, setVariantEdit] = useState(null); // { comboId, itemIndex, variantIndex|null, price, terms, labels }

  const fetchCategoryName = async (id) => {
    if (!id) return "";
    if (categoryNameCache[id]) return categoryNameCache[id];
    try {
      const res = await axios.get(`${API_BASE_URL}/api/categories/${id}`);
      const name = res.data?.name || "";
      setCategoryNameCache((prev) => ({ ...prev, [id]: name }));
      return name;
    } catch {
      return "";
    }
  };

  const resetPlanModalState = () => {
    setShowPlanModal(false);
    setSelectedPlanId("");
    setExpiryDate("");
    setVendorSubscription(null);
  };

  const loadPlans = async () => {
    const res = await getPlans();
    setPlans(res.data?.data || []);
  };

  const loadVendorSubscription = async (vendorId) => {
    try {
      setLoadingSubscription(true);
      const res = await getVendorSubscription(vendorId);
      setVendorSubscription(res.data?.data || null);
    } catch {
      setVendorSubscription(null);
    } finally {
      setLoadingSubscription(false);
    }
  };

  const fetchCombos = async () => {
    if (!categoryId) return;
    setCombosLoading(true);
    setCombosError("");
    try {
      const res = await axios.get(`${API_BASE_URL}/api/combos`, { params: { parentCategoryId: categoryId } });
      const list = Array.isArray(res.data) ? res.data : [];
      setCombos(list);
      // Prime names for category-kind items
      const ids = [];
      list.forEach(c => (c.items||[]).forEach(it => { if (it.kind === 'category' && it.categoryId) ids.push(String(it.categoryId)); }));
      const uniq = Array.from(new Set(ids));
      await Promise.all(uniq.map(fetchCategoryName));
    } catch (e) {
      setCombosError(e?.response?.data?.message || "Failed to load combos");
      setCombos([]);
    } finally {
      setCombosLoading(false);
    }
  };

  useEffect(() => { fetchCombos(); }, [categoryId]);

  const fetchVendors = async () => {
    if (!status || !categoryId) return;
    setLoading(true);
    setError("");
    try {
      const res = await axios.get(
        `${API_BASE_URL}/api/vendors/byCategory/${categoryId}?status=${encodeURIComponent(
          status
        )}`
      );
      const vendorsData = Array.isArray(res.data) ? res.data : [];
      const vendorsWithLocation = await Promise.all(
        vendorsData.map(async (vendor) => {
          try {
            const locRes = await axios.get(
              `${API_BASE_URL}/api/vendors/${vendor._id}/location`
            );

            const locationData = locRes.data.location || {};
            // ensure nearbyLocations exists
            locationData.nearbyLocations = locationData.nearbyLocations || [
              "",
              "",
              "",
              "",
              "",
            ];

            return { ...vendor, location: locationData };
          } catch (locError) {
            return {
              ...vendor,
              location: { nearbyLocations: ["", "", "", "", ""] },
            };
          }
        })
      );

      setVendors(vendorsWithLocation);
    } catch (err) {
      console.error(err);
      setError("Failed to fetch vendors");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!status || !categoryId) return;
    fetchVendors();
  }, [status, categoryId]);

  useEffect(() => {
    const handleScroll = () => {
      setShowScrollTop(window.scrollY > 300);
    };

    handleScroll();
    window.addEventListener("scroll", handleScroll);

    return () => window.removeEventListener("scroll", handleScroll);
  }, []);

  const fetchVendorCategories = async (vendorId) => {
    // If we already have this vendor’s categories, show them instantly
    if (vendorCategoriesCache[vendorId]) {
      setTree(vendorCategoriesCache[vendorId]);
      return;
    }

    setCategoriesLoading(true); // show loading message
    try {
      const res = await axios.get(
        `${API_BASE_URL}/api/vendors/${vendorId}/categories`
      );
      let categories = res.data.categories;
      let treeData;
      if (!categories) treeData = [];
      else if (Array.isArray(categories))
        treeData = [{ _id: "root", name: "Root", children: categories }];
      else treeData = [{ ...categories, children: categories.children || [] }];

      // Save (cache) this vendor’s data so next click is instant
      setVendorCategoriesCache((prev) => ({ ...prev, [vendorId]: treeData }));
      setTree(treeData);
    } catch (err) {
      console.error(err);
      alert("Failed to fetch vendor categories");
    } finally {
      setCategoriesLoading(false);
    }
  };
  // Preload categories in background after vendor list loads
  useEffect(() => {
  if (vendors.length > 0) {
    vendors.forEach((v) => {
      // Skip if already cached
      if (vendorCategoriesCache[v._id]) return;

      axios
        .get(`${API_BASE_URL}/api/vendors/${v._id}/categories`)
        .then((res) => {
          let categories = res.data.categories;
          let treeData;
          if (!categories) treeData = [];
          else if (Array.isArray(categories))
            treeData = [{ _id: "root", name: "Root", children: categories }];
          else
            treeData = [{ ...categories, children: categories.children || [] }];

          setVendorCategoriesCache((prev) => ({
            ...prev,
            [v._id]: treeData,
          }));

          // ✅ Auto-select first vendor if none selected
          if (!targetVendorId && !selectedVendor) {
            setSelectedVendor(v);
            setTree(treeData);
            setSelectedVendorId(v._id);
          }
        })
        .catch(() => {});
    });
  }
}, [targetVendorId, vendors]);


  const handleVendorClick = (vendor) => {
    setSelectedVendor(vendor);
    fetchVendorCategories(vendor._id);
  };

  const handlePriceUpdate = (categoryId, newPrice) => {
    setTree((prevTree) => {
      const updateNode = (node) => {
        if (!node) return node;
        if ((node._id ?? node.id) === categoryId)
          return { ...node, vendorPrice: newPrice };
        if (node.children)
          return { ...node, children: node.children.map(updateNode) };
        return node;
      };
      return prevTree.map(updateNode);
    });
  };

  // Callback for the new LocationPickerModal
  // This function is called when the modal successfully saves a location.
  const onLocationUpdate = (newLocation) => {
    const vendorIdToUpdate = selectedVendorForLocation?._id;
    if (!vendorIdToUpdate) return;

    setVendors((currentVendors) =>
      currentVendors.map((v) => {
        if (v._id === vendorIdToUpdate) {
          // Merge old nearbyLocations with new home location
          const nearby = v.location?.nearbyLocations || [];
          return {
            ...v,
            location: {
              ...newLocation, // new lat, lng, area, city, etc
              nearbyLocations: nearby, // preserve business locations
            },
          };
        }
        return v;
      })
    );

    if (selectedVendor?._id === vendorIdToUpdate) {
      const nearby = selectedVendor.location?.nearbyLocations || [];
      setSelectedVendor({
        ...selectedVendor,
        location: {
          ...newLocation,
          nearbyLocations: nearby,
        },
      });
    }

    setSelectedVendorForLocation(null);
    setShowLocationModal(false);
  };

  const handleBusinessLocationUpdate = (vendorId, nearbyLocations) => {
    setVendors((prev) =>
      prev.map((v) =>
        v._id === vendorId
          ? { ...v, location: { ...v.location, nearbyLocations } }
          : v
      )
    );

    if (selectedVendor && selectedVendor._id === vendorId) {
      setSelectedVendor((s) => ({
        ...s,
        location: { ...s.location, nearbyLocations },
      }));
    }
  };

  const rows = tree.flatMap((root) => flattenTree(root));
  const maxLevels = rows.reduce(
    (max, row) => Math.max(max, row.levels.length),
    0
  );
  const levelHeaders = Array.from({ length: maxLevels }, (_, idx) =>
    idx === 0 ? "Category" : `Level ${idx + 1}`
  );

  if (loading) return <p>Loading...</p>;
  if (error) return <p style={{ color: "red" }}>{error}</p>;

  return (
    <div style={{ padding: 20 }}>
      <h1>{status} Vendors</h1>
      {/* Top navbar actions for selected vendor */}
      <div style={{ position: 'sticky', top: 0, zIndex: 20, display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', padding: 10, background: '#f8fafc', border: '1px solid #e5e7eb', borderRadius: 8, marginBottom: 12, boxShadow: '0 4px 10px rgba(15, 23, 42, 0.08)' }}>
        <div style={{ fontWeight: 600, color: '#334155', marginRight: 8 }}>Actions:</div>
        <button
          onClick={() => {
            const v = vendors.find(x => x._id === selectedVendorId);
            if (!v) return alert('Please select a vendor first');
            navigate(`/vendors/${v._id}/categories/${categoryId}`);
          }}
          style={{ padding: '6px 12px', borderRadius: 6, background: '#0ea5e9', color: '#fff', border: 'none' }}
        >View Categories</button>
        <button
          onClick={() => {
            const v = vendors.find(x => x._id === selectedVendorId);
            if (!v) return alert('Please select a vendor first');
            setSelectedVendorForLocation(v);
            setShowLocationModal(true);
          }}
          style={{ padding: '6px 12px', borderRadius: 6, background: '#16a34a', color: '#fff', border: 'none' }}
        >Set Home Location</button>
        <button
          onClick={() => {
            const v = vendors.find(x => x._id === selectedVendorId);
            if (!v) return alert('Please select a vendor first');
            setSelectedVendorForBusiness(v);
            setShowBusinessLocationModal(true);
          }}
          style={{ padding: '6px 12px', borderRadius: 6, background: '#f59e0b', color: '#fff', border: 'none' }}
        >Business Location</button>
        <button
          onClick={() => {
            const v = vendors.find(x => x._id === selectedVendorId);
            if (!v) return alert('Please select a vendor first');
            setSelectedVendorForBusinessHours(v);
          }}
          style={{ padding: '6px 12px', borderRadius: 6, background: '#7c3aed', color: '#fff', border: 'none' }}
        >Business Hours</button>
        <button
          onClick={() => {
            const v = vendors.find(x => x._id === selectedVendorId);
            if (!v) return alert('Please select a vendor first');
            (async () => {
              try {
                try {
                  const res = await axios.get(`${API_BASE_URL}/api/vendors/${v._id}/custom-fields`);
                  const cf = res.data || {};
                  setAddHeading(String(cf.freeText1 || ''));
                  setAddDescription(String(cf.freeText2 || ''));
                } catch (e1) {
                  try {
                    const r2 = await axios.get(`${API_BASE_URL}/api/vendors/${v._id}`);
                    const doc = r2.data || {};
                    const cf = (doc.customFields && typeof doc.customFields === 'object') ? doc.customFields : {};
                    setAddHeading(String(cf.freeText1 || ''));
                    setAddDescription(String(cf.freeText2 || ''));
                  } catch {
                    // Fallback: localStorage
                    try {
                      const raw = localStorage.getItem(`vendor_addon_${v._id}`);
                      if (raw) {
                        const ls = JSON.parse(raw);
                        setAddHeading(String(ls.freeText1 || ''));
                        setAddDescription(String(ls.freeText2 || ''));
                      } else {
                        setAddHeading('');
                        setAddDescription('');
                      }
                    } catch { setAddHeading(''); setAddDescription(''); }
                  }
                }
              } catch {}
              setShowAddText(true);
            })();
          }}
          style={{ padding: '6px 12px', borderRadius: 6, background: '#111827', color: '#fff', border: 'none' }}
        >Add on Text</button>
        <button
          onClick={() => {
            if (!selectedVendorId) return alert("Select vendor first");

            loadPlans();
            loadVendorSubscription(selectedVendorId);

            setShowPlanModal(true);
          }}
          style={{
            padding: '6px 12px',
            borderRadius: 6,
            background: '#111827',
            color: '#fff',
            border: 'none'
          }}
        >
          Assign Plan ⭐
        </button>
      </div>
      {targetMessage ? <div style={{ color: "#92400e", background: "#fffbeb", border: "1px solid #fde68a", padding: 10, borderRadius: 8, marginBottom: 10 }}>{targetMessage}</div> : null}
      {vendors.length === 0 ? (
        <p>No vendors found in this status.</p>
      ) : (

        <table style={{ borderCollapse: 'collapse', width: '100%' }}>
          <thead>
            <tr>
              <th style={{ border: '1px solid #ccc', padding: 8 }}>Select</th>
              <th style={{ border: '1px solid #ccc', padding: 8 }}>Vendor Name</th>
              <th style={{ border: '1px solid #ccc', padding: 8 }}>Contact Number</th>
              <th style={{ border: '1px solid #ccc', padding: 8 }}>Business Name</th>
              <th style={{ border: '1px solid #ccc', padding: 8 }}>Home Location</th>
              <th style={{ border: '1px solid #ccc', padding: 8 }}>Business Location</th>
              <th style={{ border: '1px solid #ccc', padding: 8 }}>Profile Pictures</th>
            </tr>
          </thead>
          <tbody>
            {vendors.map((v) => (
              <tr key={v._id} ref={(node) => registerVendorRow(v._id, node)} style={targetVendorId === String(v._id) ? { background: "#eff6ff" } : undefined}>
                <td style={{ border: '1px solid #ccc', padding: 8, textAlign: 'center' }}>
                  <input
                    type="radio"
                    name="selectedVendor"
                    checked={selectedVendorId === v._id}
                    onChange={() => { setSelectedVendorId(v._id); setSelectedVendor(v); }}
                  />
                </td>
                <td style={{ border: '1px solid #ccc', padding: 8 }}>{v.contactName || '-'}</td>
                <td style={{ border: '1px solid #ccc', padding: 8 }}>{v.customerId?.fullNumber || v.phone || '-'}</td>
                <td style={{ border: '1px solid #ccc', padding: 8 }}>{v.businessName || '-'}</td>
                <td style={{ border: '1px solid #ccc', padding: 8 }}>
                  {v.location ? [v.location.area, v.location.city].filter(Boolean).join(', ') : 'Not Set'}
                </td>
                <td style={{ border: '1px solid #ccc', padding: 8 }}>
                  {v.location?.nearbyLocations?.filter(Boolean).join(', ') || 'Not Set'}
                </td>
                <td style={{ border: '1px solid #ccc', padding: 8, verticalAlign: 'top' }}>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                      <div style={{ fontSize: 12, color: '#475569' }}>Uploaded: {(v.profilePictures || []).length}/5</div>
                    </div>
                    <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                      {(v.profilePictures || []).map((src, i) => {
                        const raw = String(src || '');
                        const url = raw.startsWith('http://') || raw.startsWith('https://') ? raw : `${API_BASE_URL}${raw}`;
                        return (
                          <div key={i} style={{ position: 'relative', width: 56 }}>
                            <img src={url} alt={`pic-${i}`} style={{ width: 56, height: 56, objectFit: 'cover', borderRadius: 6, border: '1px solid #eee' }} />
                            <div style={{ position: 'absolute', right: 2, top: 2, display: 'flex', gap: 4 }}>
                              <button
                                title="Replace"
                                onClick={() => {
                                  const input = document.createElement('input');
                                  input.type = 'file';
                                  input.accept = 'image/*';
                                  input.onchange = async (e) => {
                                    const file = (e.target.files || [])[0];
                                    if (!file) return;
                                    const form = new FormData();
                                    form.append('image', file);
                                    try {
                                      const res = await axios.put(`${API_BASE_URL}/api/vendors/${v._id}/profile-pictures/${i}`, form, { headers: { 'Content-Type': 'multipart/form-data' } });
                                      const pics = res.data?.profilePictures || [];
                                      setVendors((prev) => prev.map((x) => x._id === v._id ? { ...x, profilePictures: pics } : x));
                                      if (selectedVendor && selectedVendor._id === v._id) setSelectedVendor((s) => ({ ...s, profilePictures: pics }));
                                    } catch (e2) {
                                      alert(e2?.response?.data?.message || 'Replace failed');
                                    }
                                  };
                                  input.click();
                                }}
                                style={{ padding: 2, border: 'none', background: 'rgba(255,255,255,0.8)', borderRadius: 4, cursor: 'pointer' }}
                              >
                                ✎
                              </button>
                              <button
                                title="Delete"
                                onClick={async () => {
                                  if (!window.confirm('Delete this image?')) return;
                                  try {
                                    const res = await axios.delete(`${API_BASE_URL}/api/vendors/${v._id}/profile-pictures/${i}`);
                                    const pics = res.data?.profilePictures || [];
                                    setVendors((prev) => prev.map((x) => x._id === v._id ? { ...x, profilePictures: pics } : x));
                                    if (selectedVendor && selectedVendor._id === v._id) setSelectedVendor((s) => ({ ...s, profilePictures: pics }));
                                  } catch (e2) {
                                    alert(e2?.response?.data?.message || 'Delete failed');
                                  }
                                }}
                                style={{ padding: 2, border: 'none', background: 'rgba(255,255,255,0.8)', borderRadius: 4, cursor: 'pointer' }}
                              >
                                🗑️
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                    <input
                      type="file"
                      accept="image/*"
                      multiple
                      onChange={(e) => {
                        const existingCount = (v.profilePictures || []).length;
                        const remaining = Math.max(0, 5 - existingCount);
                        if (remaining <= 0) {
                          alert('Maximum 5 images allowed. Delete or replace to add more.');
                          e.target.value = '';
                          return;
                        }
                        const files = Array.from(e.target.files || []).slice(0, remaining);
                        setProfilePicsToUpload((prev) => ({ ...prev, [v._id]: files }));
                      }}
                    />
                    <button
                      onClick={async () => {
                        const files = profilePicsToUpload[v._id] || [];
                        if (!files.length) return alert('Select images to upload');
                        const existingCount = (v.profilePictures || []).length;
                        if (existingCount >= 5) return alert('Maximum 5 images allowed.');
                        const form = new FormData();
                        const remaining = Math.max(0, 5 - existingCount);
                        files.slice(0, remaining).forEach((f) => form.append('images', f));
                        try {
                          const res = await axios.post(`${API_BASE_URL}/api/vendors/${v._id}/profile-pictures`, form, { headers: { 'Content-Type': 'multipart/form-data' } });
                          const pics = res.data?.profilePictures || [];
                          setVendors((prev) => prev.map((x) => x._id === v._id ? { ...x, profilePictures: pics } : x));
                          if (selectedVendor && selectedVendor._id === v._id) setSelectedVendor((s) => ({ ...s, profilePictures: pics }));
                          setProfilePicsToUpload((prev) => ({ ...prev, [v._id]: [] }));
                        } catch (e) {
                          alert(e?.response?.data?.message || 'Upload failed');
                        }
                      }}
                      style={{ padding: '4px 10px', borderRadius: 6, background: '#0ea5e9', color: '#fff', border: 'none', alignSelf: 'start' }}
                    >
                      Upload
                    </button>
                    <div style={{ fontSize: 11, color: '#64748b' }}>You can upload up to 5 images.</div>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>

      )}

      {showAddText && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1200 }}>
          <div style={{ background: '#fff', padding: 16, borderRadius: 10, minWidth: 320, maxWidth: 480, width: '90%' }}>
            <h3 style={{ marginTop: 0, marginBottom: 12 }}>Add on Text</h3>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <input
                placeholder="Heading"
                value={addHeading}
                onChange={(e) => setAddHeading(e.target.value)}
                style={{ padding: 8, border: '1px solid #ddd', borderRadius: 6 }}
              />
              <textarea
                placeholder="Description"
                value={addDescription}
                onChange={(e) => setAddDescription(e.target.value)}
                rows={4}
                style={{ padding: 8, border: '1px solid #ddd', borderRadius: 6, resize: 'vertical' }}
              />
              <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 8 }}>
                <button onClick={() => setShowAddText(false)} style={{ padding: '6px 10px', borderRadius: 6, background: '#e5e7eb', border: 'none' }}>Cancel</button>
                <button onClick={async () => {
                  const v = vendors.find(x => x._id === selectedVendorId);
                  if (!v) { alert('Please select a vendor first'); return; }
                  try {
                    let saved = false;
                    try {
                      await axios.put(`${API_BASE_URL}/api/vendors/${v._id}/custom-fields`, {
                        freeText1: String(addHeading || ''),
                        freeText2: String(addDescription || ''),
                      });
                      saved = true;
                    } catch (e1) {
                      // No generic vendor PUT exists on some backends; use localStorage as last resort
                    }
                    if (!saved) {
                      try {
                        localStorage.setItem(`vendor_addon_${v._id}` , JSON.stringify({ freeText1: String(addHeading||''), freeText2: String(addDescription||'') }));
                        saved = true;
                      } catch {}
                    }
                    if (saved) setShowAddText(false);
                    else alert('Failed to save');
                  } catch (e) { alert('Failed to save'); }
                }} style={{ padding: '6px 10px', borderRadius: 6, background: '#0ea5e9', color: '#fff', border: 'none' }}>Save</button>
              </div>
            </div>
          </div>
        </div>
      )}

      {showScrollTop ? (
        <button
          type="button"
          onClick={() =>
            window.scrollTo({
              top: 0,
              behavior: "smooth",
            })
          }
          aria-label="Move to top"
          title="Move to top"
          style={{
            position: "fixed",
            right: 24,
            bottom: 24,
            width: 48,
            height: 48,
            borderRadius: "999px",
            border: "none",
            background: "#0ea5e9",
            color: "#fff",
            fontSize: 22,
            fontWeight: 700,
            cursor: "pointer",
            boxShadow: "0 10px 24px rgba(14, 165, 233, 0.28)",
            zIndex: 1100,
          }}
        >
          ↑
        </button>
      ) : null}

      {showPlanModal && (
        <div style={{
          position: 'fixed',
          inset: 0,
          background: 'rgba(0,0,0,0.5)',
          display: 'flex',
          justifyContent: 'center',
          alignItems: 'center',
          zIndex: 1200
        }}>
          <div style={{
            background: '#fff',
            padding: 20,
            borderRadius: 10,
            minWidth: 320
          }}>
            <h3>Subscription</h3>

            {loadingSubscription ? (
              <p>Loading...</p>
            ) : (
              <>
                {vendorSubscription ? (
                  <div style={{ marginBottom: 10 }}>
                    <b>Current Plan:</b>{" "}
                    {vendorSubscription.planId?.name || vendorSubscription.plan?.name || vendorSubscription.planId || "-"}
                    <br />
                    <b>Start:</b>{" "}
                    {vendorSubscription.startDate
                      ? new Date(vendorSubscription.startDate).toLocaleDateString()
                      : "-"}
                    <br />
                    <b>Expiry:</b>{" "}
                    {vendorSubscription.expiryDate
                      ? new Date(vendorSubscription.expiryDate).toLocaleDateString()
                      : "-"}
                  </div>
                ) : (
                  <p>No active subscription</p>
                )}

                <select
                  value={selectedPlanId}
                  onChange={(e) => setSelectedPlanId(e.target.value)}
                  style={{ width: '100%', marginBottom: 10 }}
                >
                  <option value="">Select Plan</option>
                  {plans.map((p) => (
                    <option key={p._id} value={p._id}>
                      {p.name} - ₹{p.price}
                    </option>
                  ))}
                </select>

                <input
                  type="date"
                  value={expiryDate}
                  onChange={(e) => setExpiryDate(e.target.value)}
                  style={{ width: '100%', marginBottom: 10 }}
                />

                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
                  <button onClick={resetPlanModalState}>
                    Cancel
                  </button>

                  <button
                    onClick={async () => {
                      if (!selectedPlanId || !expiryDate) {
                        return alert("Select plan and expiry");
                      }

                      setAssignLoading(true);

                      try {
                        await assignVendorPlan({
                          vendorId: selectedVendorId,
                          planId: selectedPlanId,
                          expiryDate
                        });

                        alert("Plan assigned successfully");
                        resetPlanModalState();
                      } catch (err) {
                        alert("Failed to assign plan");
                      } finally {
                        setAssignLoading(false);
                      }
                    }}
                    style={{
                      background: '#0ea5e9',
                      color: '#fff',
                      border: 'none',
                      padding: '6px 12px'
                    }}
                  >
                    {assignLoading ? "Saving..." : "Save"}
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* In-page tables removed. Use 'View Categories' to navigate to the details page (with Preview buttons). */}

      {/* Modals */}
      <UpdatePriceModal
        show={!!modalCategory}
        onClose={() => setModalCategory(null)}
        category={modalCategory}
        vendorId={selectedVendor?._id}
        onUpdated={handlePriceUpdate}
      />

      <LocationPickerModal
        show={showLocationModal}
        onClose={() => setShowLocationModal(false)}
        vendorId={selectedVendorForLocation?._id}
        initialLocation={selectedVendorForLocation?.location} // Pass the whole location object
        onLocationSave={onLocationUpdate}
      />

      <BusinessLocationModal
        show={showBusinessLocationModal}
        onClose={() => {
          setShowBusinessLocationModal(false);
          setSelectedVendorForBusiness(null);
        }}
        vendorId={selectedVendorForBusiness?._id}
        onUpdate={handleBusinessLocationUpdate}
      />

      {selectedVendorForBusinessHours && (
        <BusinessHoursModal
          vendor={selectedVendorForBusinessHours}
          onClose={() => setSelectedVendorForBusinessHours(null)}
          onUpdated={(updatedVendor) => {
            setVendors((prev) =>
              prev.map((v) => (v._id === updatedVendor._id ? updatedVendor : v))
            );
            if (selectedVendor?._id === updatedVendor._id)
              setSelectedVendor(updatedVendor);
          }}
        />
      )}

      {/* Variant/Item Price Edit Modal */}
      {variantEdit && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1100 }}>
          <div style={{ background: '#fff', padding: 16, borderRadius: 10, minWidth: 320 }}>
            <h3 style={{ marginTop: 0 }}>Edit Price/Terms</h3>
            <div style={{ fontSize: 12, color: '#475569', marginBottom: 8 }}>
              <div><b>Combo:</b> {variantEdit.labels.combo}</div>
              <div><b>Item:</b> {variantEdit.labels.item}</div>
              {variantEdit.labels.size ? <div><b>Size:</b> {variantEdit.labels.size}</div> : null}
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <input type="number" placeholder="Price" value={variantEdit.price} onChange={(e) => setVariantEdit((p) => ({ ...p, price: e.target.value }))} style={{ padding: 8, border: '1px solid #ddd', borderRadius: 6 }} />
              <input placeholder="Terms" value={variantEdit.terms} onChange={(e) => setVariantEdit((p) => ({ ...p, terms: e.target.value }))} style={{ padding: 8, border: '1px solid #ddd', borderRadius: 6 }} />
              <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 8 }}>
                <button onClick={() => setVariantEdit(null)} style={{ padding: '6px 10px', borderRadius: 6, background: '#e5e7eb', border: 'none' }}>Cancel</button>
                <button onClick={async () => {
                  try {
                    const { comboId, itemIndex, variantIndex, price, terms } = variantEdit;
                    const payload = { price: price === '' ? null : Number(price), terms };
                    if (variantIndex === null) {
                      await axios.put(`${API_BASE_URL}/api/combos/${comboId}/item/${itemIndex}`, payload);
                    } else {
                      await axios.put(`${API_BASE_URL}/api/combos/${comboId}/item/${itemIndex}/variant/${variantIndex}`, payload);
                    }
                    await fetchCombos();
                    setVariantEdit(null);
                  } catch (e) {
                    alert(e?.response?.data?.message || 'Failed to update');
                  }
                }} style={{ padding: '6px 10px', borderRadius: 6, background: '#0ea5e9', color: '#fff', border: 'none' }}>Save</button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
