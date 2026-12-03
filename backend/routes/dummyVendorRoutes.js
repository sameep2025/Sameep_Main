const express = require("express");
const mongoose = require("mongoose");
const DummyVendor = require("../models/DummyVendor");
const PreviewTemplate = require("../models/PreviewTemplate");
const DummyCategory = require("../models/dummyCategory");
const DummySubcategory = require("../models/dummySubcategory");
const VendorSubscription = require("../models/VendorSubscription");
const Plan = require("../models/Plan");
const multer = require("multer");
const { v4: uuidv4 } = require("uuid");
const { uploadBufferToS3, uploadBufferToS3WithLabel, deleteS3ObjectByUrl } = require("../utils/s3Upload");
const { logAudit } = require("../utils/auditLogger");
const {
  buildPublishedCategoryCounts,
} = require("../services/categoryPopularityService");
const {
  requireVendorCreationAccess,
  requireVendorParamWriteAccess,
} = require("../utils/vendorWriteAuth");
const { requireAdminAuth } = require("../utils/adminAuthMiddleware");
const {
  finalizeOnboardingBypassSession,
} = require("../services/onboardingBypassService");

const router = express.Router();
const requireLegacyVendorMutation = requireVendorParamWriteAccess();
const PUBLIC_VENDOR_EXCLUSIONS =
  "-whatsappBusiness -gstSettings -billingPreferences";

function withoutVendorLogin(vendor) {
  if (!vendor || typeof vendor !== "object") return vendor;
  const safeVendor = { ...vendor };
  delete safeVendor.vendorLogin;
  return safeVendor;
}

router.use("/:vendorId", (req, res, next) => {
  if (!["POST", "PUT", "PATCH", "DELETE"].includes(req.method)) return next();
  return requireLegacyVendorMutation(req, res, next);
});

// Multer setup for dummy vendor images (memory -> S3)
const upload = multer({ storage: multer.memoryStorage() });

function extractBase64ImagesFromBody(body) {
  const candidates = [];
  const pushIf = (v) => { if (v) candidates.push(v); };
  // Common field names
  pushIf(body?.image);
  pushIf(body?.images);
  pushIf(body?.profilePictures);
  if (Array.isArray(body?.images)) {
    for (const v of body.images) pushIf(v);
  }
  if (Array.isArray(body?.profilePictures)) {
    for (const v of body.profilePictures) pushIf(v);
  }
  if (Array.isArray(body?.files)) {
    for (const v of body.files) pushIf(v);
  }
  // Flatten and normalize to strings
  const flat = [];
  for (const item of candidates.flat()) {
    if (typeof item === 'string') flat.push(item);
  }
  // Convert data URLs to { buffer, mimetype }
  const out = [];
  for (const s of flat) {
    const m = s.match(/^data:(.+);base64,(.+)$/);
    if (m) {
      const mimetype = m[1];
      try {
        const buffer = Buffer.from(m[2], 'base64');
        if (buffer && buffer.length) out.push({ buffer, mimetype });
      } catch {}
    }
  }
  return out;
}

async function getDummyPathSegments(nodeId) {
  if (!nodeId) return [];
  try {
    // Try as subcategory first
    let sub = await DummySubcategory.findById(nodeId).lean();
    if (sub) {
      const trail = [];
      let cur = sub;
      while (cur) {
        trail.unshift(cur.name);
        if (!cur.parentSubcategory) break;
        cur = await DummySubcategory.findById(cur.parentSubcategory).lean();
      }
      const top = await DummyCategory.findById(sub.category).lean();
      const segs = [];
      if (top) segs.push(top.name);
      segs.push(...trail);
      return segs;
    }
    // Fallback: treat as top-level category id
    const cat = await DummyCategory.findById(nodeId).lean();
    if (cat) return [cat.name];
  } catch {}
  return [];
}

async function getDummyTopCategoryNameById(categoryId) {
  try {
    const cat = await DummyCategory.findById(categoryId, "name").lean();
    return cat?.name || null;
  } catch { return null; }
}

function normalizeLogoUrl(value) {
  return typeof value === "string" ? value.trim() : "";
}

function normalizeSecondaryPhones(value) {
  if (!Array.isArray(value)) return [];

  const seen = new Set();
  return value
    .map((entry) => String(entry || "").replace(/\D/g, "").trim())
    .map((entry) => entry.slice(-10))
    .filter((entry) => {
      if (!entry) return false;
      if (seen.has(entry)) return false;
      seen.add(entry);
      return true;
    });
}

function normalizePrimaryPhone(value) {
  return String(value || "")
    .replace(/\D/g, "")
    .slice(-10);
}

function normalizeVendorPricingSource(pricingSource, menuSourceType) {
  const nextPricingSource =
    pricingSource === "self_managed" ? "self_managed" : "standard";

  let nextMenuSourceType = menuSourceType;
  if (nextPricingSource === "standard") {
    nextMenuSourceType = "admin_tree";
  }

  if (
    !["admin_tree", "excel_upload", "pdf_upload", "manual_upload"].includes(
      nextMenuSourceType
    )
  ) {
    nextMenuSourceType =
      nextPricingSource === "self_managed" ? "manual_upload" : "admin_tree";
  }

  return {
    pricingSource: nextPricingSource,
    menuSourceType: nextMenuSourceType,
  };
}

function getDummyVendorDisplayName(vendor) {
  return (
    vendor?.name || vendor?.contactName || vendor?.businessName || "Vendor"
  );
}

function deriveVendorCity(vendor) {
  const explicitCity =
    typeof vendor?.serviceAreas?.city === "string"
      ? vendor.serviceAreas.city.trim()
      : "";
  if (explicitCity) return explicitCity;

  const address =
    typeof vendor?.location?.address === "string"
      ? vendor.location.address.trim()
      : "";
  if (!address) return "";

  const parts = address
    .split(",")
    .map((part) => String(part || "").trim())
    .filter(Boolean);

  if (parts.length >= 2) {
    return parts[parts.length - 2];
  }

  return parts[0] || "";
}

function buildGoogleProfileUrl(vendor) {
  const placeId =
    typeof vendor?.googlePlace?.placeId === "string"
      ? vendor.googlePlace.placeId.trim()
      : "";
  if (placeId) {
    const query = encodeURIComponent(
      [
        vendor?.businessName || vendor?.contactName || "",
        vendor?.location?.address || "",
      ]
        .map((part) => String(part || "").trim())
        .filter(Boolean)
        .join(" ")
    );

    return `https://www.google.com/maps/search/?api=1&query=${query || encodeURIComponent(placeId)}&query_place_id=${encodeURIComponent(placeId)}`;
  }

  const mapsUrl =
    typeof vendor?.googlePlace?.mapsUrl === "string"
      ? vendor.googlePlace.mapsUrl.trim()
      : "";
  return mapsUrl || "";
}

async function buildDummyVendorPrefixedSegments(vendor, kind) {
  // kind: 'images' | 'profile pictures'
  const vendorName = getDummyVendorDisplayName(vendor);
  let topCategoryName = null;
  if (vendor?.categoryId) {
    topCategoryName = await getDummyTopCategoryNameById(vendor.categoryId);
  }
  const prefix = topCategoryName ? `${vendorName} - ${topCategoryName}` : vendorName;
  if (kind === 'profile pictures') return [prefix, 'profile pictures'];
  return [prefix, 'images'];
}

/** Non-inventory row images per category node (Dummy Vendor) **/
// Append up to 5 images for a category leaf node (row)
router.post("/:vendorId/rows/:nodeId/images", upload.any(), async (req, res) => {
  try {
    const { vendorId, nodeId } = req.params;
    const vendor = await DummyVendor.findById(vendorId);
    if (!vendor) return res.status(404).json({ message: "Vendor not found" });
    const anyFiles = Array.isArray(req.files) ? req.files : [];
    const files = anyFiles.filter(f => ["images","image","file","files"].includes(f.fieldname)).slice(0,5);
    const urls = [];
    const segs = await getDummyPathSegments(nodeId);
    const base = await buildDummyVendorPrefixedSegments(vendor, 'images');
    const extra = [];
    for (let i=1;i<=5;i++){ if (req.body?.[`level${i}`]) extra.push(String(req.body[`level${i}`])); }
    for (const f of files) {
      if (f && f.buffer && f.mimetype) {
        const merged = extra.length ? [...segs, ...extra] : segs;
        const finalSegs = merged.length ? [...base, ...merged] : base;
        const up = await uploadBufferToS3WithLabel(f.buffer, f.mimetype, "newvendor", uuidv4(), { segments: finalSegs });
        urls.push(up.url);
      }
    }
    const current = Array.isArray(vendor.rowImages?.[nodeId]) ? vendor.rowImages[nodeId] : [];
    const next = [...current, ...urls].slice(0, 5);
    vendor.rowImages = { ...(vendor.rowImages || {}), [nodeId]: next };
    vendor.markModified('rowImages');
    await vendor.save();
    res.json({ success: true, images: vendor.rowImages[nodeId] });
  } catch (err) {
    console.error("Append dummy row images error:", err);
    res.status(500).json({ message: "Server error", error: err.message });
  }
});

// Replace specific image by index for a row
router.put("/:vendorId/rows/:nodeId/images/:index", upload.any(), async (req, res) => {
  try {
    const { vendorId, nodeId, index } = req.params;
    const idxNum = Number(index);
    const vendor = await DummyVendor.findById(vendorId);
    if (!vendor) return res.status(404).json({ message: "Vendor not found" });
    const arr = Array.isArray(vendor.rowImages?.[nodeId]) ? vendor.rowImages[nodeId] : [];
    const anyFiles = Array.isArray(req.files) ? req.files : [];
    const file = anyFiles.find(f => ["image","images","file","files"].includes(f.fieldname));
    if (!file) return res.status(400).json({ message: "image file required" });
    if (idxNum < 0 || idxNum >= arr.length) return res.status(400).json({ message: "Invalid index" });
    const segs = await getDummyPathSegments(nodeId);
    const base = await buildDummyVendorPrefixedSegments(vendor, 'images');
    const extra = [];
    for (let i=1;i<=5;i++){ if (req.body?.[`level${i}`]) extra.push(String(req.body[`level${i}`])); }
    const merged = extra.length ? [...segs, ...extra] : segs;
    const finalSegs = merged.length ? [...base, ...merged] : base;
    const oldUrl = arr[idxNum];
    const up = await uploadBufferToS3WithLabel(file.buffer, file.mimetype, "newvendor", uuidv4(), { segments: finalSegs });
    arr[idxNum] = up.url;
    if (oldUrl) { try { await deleteS3ObjectByUrl(oldUrl); } catch {} }
    vendor.rowImages = { ...(vendor.rowImages || {}), [nodeId]: arr };
    vendor.markModified('rowImages');
    await vendor.save();
    res.json({ success: true, images: vendor.rowImages[nodeId] });
  } catch (err) {
    console.error("Replace dummy row image error:", err);
    res.status(500).json({ message: "Server error", error: err.message });
  }
});

// Delete image by index for a row
router.delete("/:vendorId/rows/:nodeId/images/:index", async (req, res) => {
  try {
    const { vendorId, nodeId, index } = req.params;
    const idxNum = Number(index);
    const vendor = await DummyVendor.findById(vendorId);
    if (!vendor) return res.status(404).json({ message: "Vendor not found" });
    const arr = Array.isArray(vendor.rowImages?.[nodeId]) ? vendor.rowImages[nodeId] : [];
    if (idxNum < 0 || idxNum >= arr.length) return res.status(400).json({ message: "Invalid index" });
    const removed = arr.splice(idxNum, 1)[0];
    if (removed) { try { await deleteS3ObjectByUrl(removed); } catch {} }
    vendor.rowImages = { ...(vendor.rowImages || {}), [nodeId]: arr };
    vendor.markModified('rowImages');
    await vendor.save();
    res.json({ success: true, images: vendor.rowImages[nodeId] });
  } catch (err) {
    console.error("Delete dummy row image error:", err);
    res.status(500).json({ message: "Server error", error: err.message });
  }
});

// Get all images for a non-inventory row (category node)
router.get("/:vendorId/rows/:nodeId/images", async (req, res) => {
  try {
    const { vendorId, nodeId } = req.params;
    const vendor = await DummyVendor.findById(vendorId);
    if (!vendor) return res.status(404).json({ message: "Vendor not found" });
    const arr = Array.isArray(vendor.rowImages?.[nodeId]) ? vendor.rowImages[nodeId] : [];
    res.json({ success: true, images: arr });
  } catch (err) {
    console.error("Get dummy row images error:", err);
    res.status(500).json({ message: "Server error", error: err.message });
  }
});

/** Inventory entry images (per item in dummy vendor inventorySelections[categoryId]) **/
// Append up to 5 images for a given inventory entry (key can be _id or at)
router.post("/:vendorId/inventory/:categoryId/:entryKey/images", upload.any(), async (req, res) => {
  try {
    const { vendorId, categoryId, entryKey } = req.params;
    const vendor = await DummyVendor.findById(vendorId);
    if (!vendor) return res.status(404).json({ message: "Vendor not found" });
    const list = Array.isArray(vendor.inventorySelections?.[categoryId]) ? vendor.inventorySelections[categoryId] : [];
    const idx = list.findIndex((it) => String(it._id || it.at) === String(entryKey));
    if (idx < 0) return res.status(404).json({ message: "Inventory entry not found" });
    const anyFiles = Array.isArray(req.files) ? req.files : [];
    const files = anyFiles.filter(f => ["images","image","file","files"].includes(f.fieldname)).slice(0,5);
    const urls = [];
    const segs = await getDummyPathSegments(categoryId);
    const base = await buildDummyVendorPrefixedSegments(vendor, 'images');
    const extra = [];
    for (let i=1;i<=5;i++){ if (req.body?.[`level${i}`]) extra.push(String(req.body[`level${i}`])); }
    for (const f of files) {
      if (f && f.buffer && f.mimetype) {
        const merged = extra.length ? [...segs, ...extra] : segs;
        const finalSegs = merged.length ? [...base, ...merged] : base;
        const up = await uploadBufferToS3(f.buffer, f.mimetype, "newvendor", { segments: finalSegs });
        urls.push(up.url);
      }
    }
    const current = Array.isArray(list[idx].images) ? list[idx].images : [];
    list[idx].images = [...current, ...urls].slice(0, 5);
    vendor.markModified('inventorySelections');
    await vendor.save();
    res.json({ success: true, images: list[idx].images });
  } catch (err) {
    console.error("Append dummy inventory images error:", err);
    res.status(500).json({ message: "Server error", error: err.message });
  }
});

// Replace specific image by index for an inventory entry
router.put("/:vendorId/inventory/:categoryId/:entryKey/images/:index", upload.any(), async (req, res) => {
  try {
    const { vendorId, categoryId, entryKey, index } = req.params;
    const idxNum = Number(index);
    const vendor = await DummyVendor.findById(vendorId);
    if (!vendor) return res.status(404).json({ message: "Vendor not found" });
    const list = Array.isArray(vendor.inventorySelections?.[categoryId]) ? vendor.inventorySelections[categoryId] : [];
    const i = list.findIndex((it) => String(it._id || it.at) === String(entryKey));
    if (i < 0) return res.status(404).json({ message: "Inventory entry not found" });
    const anyFiles = Array.isArray(req.files) ? req.files : [];
    const file = anyFiles.find(f => ["image","images","file","files"].includes(f.fieldname));
    if (!file) return res.status(400).json({ message: "image file required" });
    const arr = Array.isArray(list[i].images) ? list[i].images : [];
    if (idxNum < 0 || idxNum >= arr.length) return res.status(400).json({ message: "Invalid index" });
    const segs = await getDummyPathSegments(categoryId);
    const base = await buildDummyVendorPrefixedSegments(vendor, 'images');
    const extra = [];
    for (let i=1;i<=5;i++){ if (req.body?.[`level${i}`]) extra.push(String(req.body[`level${i}`])); }
    const merged = extra.length ? [...segs, ...extra] : segs;
    const finalSegs = merged.length ? [...base, ...merged] : base;
    const oldUrl = arr[idxNum];
    const up = await uploadBufferToS3(file.buffer, file.mimetype, "newvendor", { segments: finalSegs });
    arr[idxNum] = up.url;
    if (oldUrl) { try { await deleteS3ObjectByUrl(oldUrl); } catch {} }
    list[i].images = arr;
    vendor.markModified('inventorySelections');
    await vendor.save();
    res.json({ success: true, images: list[i].images });
  } catch (err) {
    console.error("Replace dummy inventory image error:", err);
    res.status(500).json({ message: "Server error", error: err.message });
  }
});

// Delete image by index for an inventory entry
router.delete("/:vendorId/inventory/:categoryId/:entryKey/images/:index", async (req, res) => {
  try {
    const { vendorId, categoryId, entryKey, index } = req.params;
    const idxNum = Number(index);
    const vendor = await DummyVendor.findById(vendorId);
    if (!vendor) return res.status(404).json({ message: "Vendor not found" });
    const list = Array.isArray(vendor.inventorySelections?.[categoryId]) ? vendor.inventorySelections[categoryId] : [];
    const i = list.findIndex((it) => String(it._id || it.at) === String(entryKey));
    if (i < 0) return res.status(404).json({ message: "Inventory entry not found" });
    const arr = Array.isArray(list[i].images) ? list[i].images : [];
    if (idxNum < 0 || idxNum >= arr.length) return res.status(400).json({ message: "Invalid index" });
    const removed = arr.splice(idxNum, 1)[0];
    if (removed) { try { await deleteS3ObjectByUrl(removed); } catch {} }
    list[i].images = arr;
    vendor.markModified('inventorySelections');
    await vendor.save();
    res.json({ success: true, images: list[i].images });
  } catch (err) {
    console.error("Delete dummy inventory image error:", err);
    res.status(500).json({ message: "Server error", error: err.message });
  }
});

// Get all images for an inventory entry
router.get("/:vendorId/inventory/:categoryId/:entryKey/images", async (req, res) => {
  try {
    const { vendorId, categoryId, entryKey } = req.params;
    const vendor = await DummyVendor.findById(vendorId);
    if (!vendor) return res.status(404).json({ message: "Vendor not found" });
    const list = Array.isArray(vendor.inventorySelections?.[categoryId]) ? vendor.inventorySelections[categoryId] : [];
    const idx = list.findIndex((it) => String(it._id || it.at) === String(entryKey));
    if (idx < 0) return res.status(404).json({ message: "Inventory entry not found" });
    const arr = Array.isArray(list[idx].images) ? list[idx].images : [];
    res.json({ success: true, images: arr });
  } catch (err) {
    console.error("Get dummy inventory images error:", err);
    res.status(500).json({ message: "Server error", error: err.message });
  }
});

// Create dummy vendor
// Create dummy vendor

router.post("/", requireVendorCreationAccess, async (req, res) => {
  console.log("🔥 HIT:", __filename);

  try {
    console.log(
  "CREATE_VENDOR req.body.googlePlaceDetails =",
  JSON.stringify(req.body.googlePlaceDetails, null, 2)
);

    const {
      customerId,
      phone,
      businessName,
      contactName,
      categoryId,
      location,
      businessHours,
      openingHoursText,
      status,
      googlePlaceDetails, // 👈 optional
      pricingSource,
      menuSourceType,
    } = req.body;

    const normalizedPricing = normalizeVendorPricingSource(
      pricingSource,
      menuSourceType
    );

    const normalizedPhone = normalizePrimaryPhone(phone);

    if (!customerId || !normalizedPhone || !businessName || !contactName || !categoryId) {
      return res.status(400).json({
        message: "customerId, phone, businessName, contactName, categoryId are required",
      });
    }

    const normalizeBusinessHours = () => {
      if (Array.isArray(businessHours) && businessHours.length) {
        return businessHours
          .map((h) => ({
            day: typeof h?.day === "string" ? h.day : "",
            hours: typeof h?.hours === "string" ? h.hours : "",
          }))
          .filter((h) => h.day && h.hours);
      }
      if (Array.isArray(openingHoursText) && openingHoursText.length) {
        return openingHoursText
          .map((line) => {
            const s = String(line || "").trim();
            const idx = s.indexOf(":");
            if (idx <= 0) return null;
            const day = s.slice(0, idx).trim();
            const hrs = s.slice(idx + 1).trim();
            if (!day || !hrs) return null;
            return { day, hours: hrs };
          })
          .filter(Boolean);
      }
      return [];
    };

    if (!mongoose.Types.ObjectId.isValid(categoryId)) {
      return res.status(400).json({ message: "Invalid categoryId" });
    }

    const cat = await DummyCategory.findById(categoryId).lean();
    if (!cat) return res.status(404).json({ message: "Dummy category not found" });

    // Idempotent: avoid duplicate vendors for same verified phone number
    console.log(
  "CHECK EXISTING vendor for",
  "customerId =", customerId,
  "phone =", normalizedPhone
);

    const existing = await DummyVendor.findOne({
      $or: [{ phone: normalizedPhone }, { customerId }],
    });

    /* ===========================
       UPDATE EXISTING VENDOR
       =========================== */
    if (existing) {
      if (req.vendorWriteAuth?.authType === "onboarding_bypass") {
        return res.status(409).json({
          message: "Existing vendor accounts must use normal login",
        });
      }
      existing.phone = normalizedPhone;
      existing.businessName = businessName;
      existing.contactName = contactName;

      if (typeof status === "string" && status.trim()) {
        existing.status = status.trim();
      }

      if (location && typeof location === "object") {
        existing.location = {
          lat: typeof location.lat === "number" ? location.lat : existing.location?.lat,
          lng: typeof location.lng === "number" ? location.lng : existing.location?.lng,
          address: typeof location.address === "string"
            ? location.address
            : existing.location?.address,
          nearbyLocations: Array.isArray(location.nearbyLocations)
            ? location.nearbyLocations
            : (existing.location?.nearbyLocations || []),
        };
      }

      const bh = normalizeBusinessHours();
      if (bh.length) existing.businessHours = bh;

      // ✅ NEW: persist Google Place data on UPDATE
      if (googlePlaceDetails && typeof googlePlaceDetails === "object") {
        existing.googlePlace = {
          placeId: googlePlaceDetails.placeId,
          rating: googlePlaceDetails.rating ?? null,
          userRatingsTotal: googlePlaceDetails.userRatingsTotal ?? 0,
          mapsUrl: googlePlaceDetails.mapsUrl ?? "",
          types: Array.isArray(googlePlaceDetails.types)
            ? googlePlaceDetails.types
            : [],
          lastSyncedAt: new Date(),
        };
      }

      existing.pricingSource = normalizedPricing.pricingSource;
      existing.menuSourceType = normalizedPricing.menuSourceType;
      existing.pricingSourceUpdatedAt = new Date();

      await existing.save();
      return res.json({
        ...existing.toObject(),
        success: true,
        existingVendor: true,
      });
    }

    /* ===========================
       CREATE NEW VENDOR
       =========================== */
    const vendorPayload = {
      customerId,
      phone: normalizedPhone,
      businessName,
      contactName,
      categoryId,
      status:
        typeof status === "string" && status.trim()
          ? status.trim()
          : "Registered",
      location:
        location && typeof location === "object"
          ? {
              lat: typeof location.lat === "number" ? location.lat : undefined,
              lng: typeof location.lng === "number" ? location.lng : undefined,
              address:
                typeof location.address === "string"
                  ? location.address
                  : undefined,
              nearbyLocations: Array.isArray(location.nearbyLocations)
                ? location.nearbyLocations
                : [],
            }
          : undefined,
      businessHours: normalizeBusinessHours(),
      pricingSource: normalizedPricing.pricingSource,
      menuSourceType: normalizedPricing.menuSourceType,
      pricingSourceUpdatedAt: new Date(),
    };

    // Google Place (CREATE)
    if (googlePlaceDetails && typeof googlePlaceDetails === "object") {
      vendorPayload.googlePlace = {
        placeId: googlePlaceDetails.placeId,
        rating: googlePlaceDetails.rating ?? null,
        userRatingsTotal: googlePlaceDetails.userRatingsTotal ?? 0,
        mapsUrl: googlePlaceDetails.mapsUrl ?? "",
        types: Array.isArray(googlePlaceDetails.types)
          ? googlePlaceDetails.types
          : [],
        lastSyncedAt: new Date(),
      };
    }

    const vendor = await DummyVendor.create(vendorPayload);
    let onboardingSessionToken = "";
    if (req.vendorWriteAuth?.authType === "onboarding_bypass") {
      const finalized = await finalizeOnboardingBypassSession({
        session: req.vendorWriteAuth.session,
        vendorId: vendor._id,
        categoryId,
      });
      onboardingSessionToken = finalized.token;
    }
    return res.status(201).json({
      ...vendor.toObject(),
      success: true,
      existingVendor: false,
      ...(onboardingSessionToken ? { onboardingSessionToken } : {}),
    });

  } catch (err) {
    console.error("POST /dummy-vendors error:", err);
    res.status(500).json({ message: "Server error" });
  }
});

router.get("/trusted-partners", async (req, res) => {
  try {
    const rawLimit = String(req.query?.limit || "").trim();
    const numericLimit = Number(rawLimit);
    const limit =
      rawLimit && Number.isFinite(numericLimit) && numericLimit > 0
        ? Math.floor(numericLimit)
        : null;
    const now = new Date();

    const subscriptions = await VendorSubscription.find({
      active: true,
      $or: [{ expiryDate: { $exists: false } }, { expiryDate: null }, { expiryDate: { $gte: now } }],
    })
      .populate({
        path: "planId",
        select: "name price active",
        model: Plan,
      })
      .lean();

    const paidVendorIds = subscriptions
      .filter((subscription) => {
        const plan = subscription?.planId;
        return Boolean(plan && plan.active !== false && Number(plan.price || 0) > 0);
      })
      .map((subscription) => String(subscription.vendorId || "").trim())
      .filter(Boolean);

    if (!paidVendorIds.length) {
      return res.json([]);
    }

    const vendors = await DummyVendor.find({
      _id: { $in: paidVendorIds },
      status: "Published",
    })
      .populate("categoryId", "name imageUrl")
      .select("businessName contactName logoUrl profilePictures serviceAreas location googlePlace categoryId subdomain")
      .sort({ businessName: 1, createdAt: -1 })
      .lean();

    const results = vendors
      .map((vendor) => ({
        vendorId: vendor._id,
        businessName: vendor.businessName || vendor.contactName || "Trusted Partner",
        city: deriveVendorCity(vendor),
        categoryName: vendor?.categoryId?.name || "",
        categoryImageUrl:
          (typeof vendor?.categoryId?.imageUrl === "string" &&
            vendor.categoryId.imageUrl.trim()) ||
          "",
        imageUrl:
          (typeof vendor.logoUrl === "string" && vendor.logoUrl.trim()) ||
          (Array.isArray(vendor.profilePictures) && vendor.profilePictures.find(Boolean)) ||
          "",
        subdomain: String(vendor.subdomain || "").trim().toLowerCase(),
        googleProfileUrl: buildGoogleProfileUrl(vendor),
      }))
      .filter((vendor) => vendor.businessName);

    return res.json(limit ? results.slice(0, limit) : results);
  } catch (err) {
    console.error("GET /dummy-vendors/trusted-partners error:", err);
    return res.status(500).json({ message: "Failed to load trusted partners" });
  }
});

// GET per-vendor social links (must be before generic :vendorId route)
router.get("/:vendorId/template", async (req, res) => {
  try {
    const vendor = await DummyVendor.findById(req.params.vendorId).lean();
    if (!vendor) return res.status(404).json({ success: false, message: "Vendor not found" });

    const selectedTemplateKey = String(vendor.selectedTemplateKey || "").trim().toLowerCase();
    const template =
      (selectedTemplateKey
        ? await PreviewTemplate.findOne({ key: selectedTemplateKey }).lean()
        : null) ||
      (await PreviewTemplate.findOne({ isDefault: true }).lean()) ||
      null;

    return res.json({
      success: true,
      selectedTemplateKey,
      nurseryColorScheme: String(vendor.nurseryColorScheme || "").trim().toLowerCase(),
      modernColorScheme: String(vendor.modernColorScheme || "").trim().toLowerCase(),
      classicColorScheme: String(vendor.classicColorScheme || "").trim().toLowerCase(),
      template,
    });
  } catch (err) {
    console.error("GET /dummy-vendors/:vendorId/template error:", err);
    return res.status(500).json({ success: false, message: "Server error" });
  }
});

router.put("/:vendorId/template", async (req, res) => {
  try {
    const vendor = await DummyVendor.findById(req.params.vendorId);
    if (!vendor) return res.status(404).json({ success: false, message: "Vendor not found" });

    const nurseryColorScheme = String(req.body?.nurseryColorScheme || "")
      .trim()
      .toLowerCase();
    const modernColorScheme = String(req.body?.modernColorScheme || "")
      .trim()
      .toLowerCase();
    const classicColorScheme = String(req.body?.classicColorScheme || "")
      .trim()
      .toLowerCase();
    const selectedTemplateKey = String(req.body?.selectedTemplateKey || "")
      .trim()
      .toLowerCase();

    if (!selectedTemplateKey) {
      vendor.selectedTemplateKey = "";
      vendor.nurseryColorScheme = nurseryColorScheme;
      vendor.modernColorScheme = modernColorScheme;
      vendor.classicColorScheme = classicColorScheme;
      await vendor.save();
      return res.json({
        success: true,
        selectedTemplateKey: "",
        nurseryColorScheme: vendor.nurseryColorScheme || "",
        modernColorScheme: vendor.modernColorScheme || "",
        classicColorScheme: vendor.classicColorScheme || "",
        vendor: vendor.toObject(),
      });
    }

    const template = await PreviewTemplate.findOne({
      key: selectedTemplateKey,
      status: "Active",
    }).lean();

    if (!template) {
      return res.status(400).json({
        success: false,
        message: "Selected template is not available",
      });
    }

    vendor.selectedTemplateKey = selectedTemplateKey;
    vendor.nurseryColorScheme = nurseryColorScheme;
    vendor.modernColorScheme = modernColorScheme;
    vendor.classicColorScheme = classicColorScheme;
    await vendor.save();

    return res.json({
      success: true,
      selectedTemplateKey,
      nurseryColorScheme: vendor.nurseryColorScheme || "",
      modernColorScheme: vendor.modernColorScheme || "",
      classicColorScheme: vendor.classicColorScheme || "",
      template,
      vendor: vendor.toObject(),
    });
  } catch (err) {
    console.error("PUT /dummy-vendors/:vendorId/template error:", err);
    return res.status(500).json({ success: false, message: "Server error" });
  }
});

// GET per-vendor social links (must be before generic :vendorId route)
router.get("/:vendorId/social-links", async (req, res) => {
  try {
    const v = await DummyVendor.findById(req.params.vendorId).lean();
    if (!v) return res.status(404).json({ success: false, message: "Vendor not found" });
    const links =
      v && v.socialLinks && typeof v.socialLinks === "object" && v.socialLinks !== null
        ? v.socialLinks
        : {};
    return res.json({ success: true, socialLinks: links });
  } catch (err) {
    console.error("GET /dummy-vendors/:vendorId/social-links error:", err);
    return res.status(500).json({ success: false, message: "Server error" });
  }
});

// PUT per-vendor social links
// PUT /api/dummy-vendors/:vendorId/social-links
// Body: { socialLinks: { [handle]: url } }
router.put("/:vendorId/social-links", async (req, res) => {
  try {
    const { vendorId } = req.params;
    const raw = req.body && req.body.socialLinks ? req.body.socialLinks : {};
    const cleaned = {};
    if (raw && typeof raw === "object") {
      Object.keys(raw).forEach((k) => {
        const key = String(k || "").trim();
        if (!key) return;
        const val = raw[k];
        const s = val == null ? "" : String(val);
        cleaned[key] = s.trim();
      });
    }
    const vdoc = await DummyVendor.findById(vendorId);
    if (!vdoc) return res.status(404).json({ success: false, message: "Vendor not found" });
    vdoc.socialLinks = cleaned;
    await vdoc.save();
    return res.json({ success: true, socialLinks: vdoc.socialLinks || {} });
  } catch (err) {
    console.error("PUT /dummy-vendors/:vendorId/social-links error:", err);
    return res.status(500).json({ success: false, message: "Server error" });
  }
});

// GET single dummy vendor
router.get("/:vendorId", async (req, res) => {
  try {
    const { vendorId } = req.params;
    if (!mongoose.Types.ObjectId.isValid(vendorId)) {
      return res.status(400).json({ message: "Invalid vendorId" });
    }
    const v = await DummyVendor.findById(vendorId)
      .select(PUBLIC_VENDOR_EXCLUSIONS)
      .lean();
    if (!v) return res.status(404).json({ message: "Vendor not found" });
    return res.json(withoutVendorLogin(v));
  } catch (err) {
    console.error("GET /dummy-vendors/:vendorId error:", err);
    res.status(500).json({ message: "Server error" });
  }
});

function sanitizeWhyUsPayload(input) {
  const source = input && typeof input === "object" ? input : {};
  const cards = Array.isArray(source.cards) ? source.cards : [];

  return {
    heading: String(source.heading || "").trim().slice(0, 120),
    subHeading: String(source.subHeading || "").trim().slice(0, 220),
    cards: cards.slice(0, 4).map((card) => ({
      title: String(card?.title || "").trim().slice(0, 60),
      description: String(card?.description || "").trim().slice(0, 180),
    })),
  };
}

function sanitizeFounderAboutPayload(input) {
  const source = input && typeof input === "object" ? input : {};
  return {
    heading: String(source.heading || "").trim().slice(0, 120),
    body: String(source.body || "").trim().slice(0, 2000),
    founderName: String(source.founderName || "").trim().slice(0, 80),
    founderRole: String(source.founderRole || "").trim().slice(0, 80),
    founderImageUrl: String(source.founderImageUrl || "").trim().slice(0, 500),
  };
}

function sanitizeShowcaseSectionPayload(input) {
  const source = input && typeof input === "object" ? input : {};
  const items = Array.isArray(source.items) ? source.items : [];

  return {
    heading: String(source.heading || "").trim().slice(0, 120),
    subHeading: String(source.subHeading || "").trim().slice(0, 260),
    itemLabel: String(source.itemLabel || "").trim().slice(0, 40),
    items: items
      .slice(0, 10)
      .map((item) => {
        const normalizedName = String(item?.name || item?.title || "").trim().slice(0, 90);
        return {
          name: normalizedName,
          title: String(item?.title || item?.name || "").trim().slice(0, 90),
          subtitle: String(item?.subtitle || "").trim().slice(0, 120),
          description: String(item?.description || "").trim().slice(0, 2200),
          imageUrls: Array.isArray(item?.imageUrls)
            ? item.imageUrls
                .map((url) => String(url || "").trim().slice(0, 500))
                .filter(Boolean)
                .slice(0, 10)
            : [],
        };
      })
      .filter(
        (item) =>
          item.name ||
          item.title ||
          item.subtitle ||
          item.description ||
          (Array.isArray(item.imageUrls) && item.imageUrls.length)
      ),
  };
}

function toPlainCustomFields(customFields) {
  if (!customFields) return {};
  if (typeof customFields.toObject === "function") {
    return customFields.toObject();
  }
  if (typeof customFields === "object") {
    return { ...customFields };
  }
  return {};
}

/**
 * GET /api/dummy-vendors/:vendorId/custom-fields
 * Returns { freeText1, freeText2, quickHighlights, founderAbout, whyUs, showcaseSection }
 */
router.get("/:vendorId/custom-fields", async (req, res) => {
  try {
    const v = await DummyVendor.findById(req.params.vendorId).lean();
    if (!v) return res.status(404).json({ message: "Vendor not found" });
    const cf = (v.customFields && typeof v.customFields === 'object') ? v.customFields : {};
    const quickHighlights = Array.isArray(cf.quickHighlights)
      ? cf.quickHighlights.map((item) => String(item || "").trim()).filter(Boolean).slice(0, 3)
      : [];
    return res.json({
      freeText1: typeof cf.freeText1 === 'string' ? cf.freeText1 : "",
      freeText2: typeof cf.freeText2 === 'string' ? cf.freeText2 : "",
      quickHighlights,
      founderAbout: sanitizeFounderAboutPayload(cf.founderAbout),
      whyUs: sanitizeWhyUsPayload(cf.whyUs),
      showcaseSection: sanitizeShowcaseSectionPayload(cf.showcaseSection),
    });
  } catch (err) {
    console.error("GET /dummy-vendors/:vendorId/custom-fields error:", err);
    return res.status(500).json({ message: "Server error" });
  }
});

/**
 * PUT /api/dummy-vendors/:vendorId/custom-fields
 * Body: { freeText1, freeText2, quickHighlights, founderAbout, whyUs, showcaseSection }
 */
router.put("/:vendorId/custom-fields", async (req, res) => {
  try {
    const { vendorId } = req.params;
    const vdoc = await DummyVendor.findById(vendorId);
    if (!vdoc) return res.status(404).json({ message: "Vendor not found" });
    const nextCustomFields = toPlainCustomFields(vdoc.customFields);

    if (req.body?.freeText1 !== undefined) {
      nextCustomFields.freeText1 =
        typeof req.body.freeText1 === "string" ? req.body.freeText1 : "";
    }
    if (req.body?.freeText2 !== undefined) {
      nextCustomFields.freeText2 =
        typeof req.body.freeText2 === "string" ? req.body.freeText2 : "";
    }
    if (req.body?.quickHighlights !== undefined) {
      nextCustomFields.quickHighlights = Array.isArray(req.body?.quickHighlights)
        ? req.body.quickHighlights
            .map((item) => String(item || "").trim().slice(0, 80))
            .filter(Boolean)
            .slice(0, 3)
        : [];
    }
    if (req.body?.founderAbout !== undefined) {
      nextCustomFields.founderAbout = sanitizeFounderAboutPayload(req.body?.founderAbout);
    }
    if (req.body?.whyUs !== undefined) {
      nextCustomFields.whyUs = sanitizeWhyUsPayload(req.body?.whyUs);
    }
    if (req.body?.showcaseSection !== undefined) {
      nextCustomFields.showcaseSection = sanitizeShowcaseSectionPayload(req.body?.showcaseSection);
    }

    vdoc.customFields = nextCustomFields;
    vdoc.markModified("customFields");
    await vdoc.save();
    return res.json({ success: true, customFields: vdoc.customFields });
  } catch (err) {
    console.error("PUT /dummy-vendors/:vendorId/custom-fields error:", err);
    return res.status(500).json({ message: "Server error" });
  }
});

router.put("/:vendorId", async (req, res) => {
  try {
    const { vendorId } = req.params;
    if (!mongoose.Types.ObjectId.isValid(vendorId)) {
      return res.status(400).json({ message: "Invalid vendorId" });
    }

    const update = { ...req.body };

    if (update.logoUrl !== undefined) {
      update.logoUrl = normalizeLogoUrl(update.logoUrl);
    }

    if (update.secondaryPhones !== undefined) {
      update.secondaryPhones = normalizeSecondaryPhones(update.secondaryPhones);
    }

    if (update.languagePreference !== undefined) {
      update.languagePreference =
        String(update.languagePreference || "").trim().toLowerCase() === "te"
          ? "te"
          : "en";
    }

    if (update.pricingSource !== undefined || update.menuSourceType !== undefined) {
      const normalizedPricing = normalizeVendorPricingSource(
        update.pricingSource,
        update.menuSourceType
      );
      update.pricingSource = normalizedPricing.pricingSource;
      update.menuSourceType = normalizedPricing.menuSourceType;
      update.pricingSourceUpdatedAt = new Date();
    }

    // Merge inventorySelections if provided as object
    if (update && typeof update.inventorySelections === 'object' && update.inventorySelections !== null) {
      const vdoc = await DummyVendor.findById(vendorId);
      if (!vdoc) return res.status(404).json({ message: "Vendor not found" });
      const existing = (vdoc.inventorySelections && typeof vdoc.inventorySelections === 'object') ? vdoc.inventorySelections : {};
      const beforeSelections = JSON.parse(JSON.stringify(existing));
      vdoc.inventorySelections = { ...existing, ...update.inventorySelections };
      // Allow updating a few other simple fields too
      ["businessName","contactName","phone","status","location","businessHours","profilePictures","rowImages","socialLinks","logoUrl","secondaryPhones","languagePreference"].forEach((k) => {
        if (update[k] !== undefined) vdoc[k] = update[k];
      });
      // If profilePictures provided, delete removed S3 objects
      if (Array.isArray(update.profilePictures)) {
        const prev = Array.isArray(existing.profilePictures) ? existing.profilePictures : (Array.isArray(vdoc.profilePictures) ? vdoc.profilePictures : []);
        const next = update.profilePictures.map(String);
        const removed = (prev || []).filter(u => !next.includes(u));
        for (const r of removed) { try { await deleteS3ObjectByUrl(r); } catch {} }
      }
      // If rowImages object provided, diff per nodeId and delete removed
      if (update.rowImages && typeof update.rowImages === 'object') {
        const prevObj = vdoc.rowImages && typeof vdoc.rowImages === 'object' ? vdoc.rowImages : {};
        for (const nodeId of Object.keys(update.rowImages)) {
          const nextArr = Array.isArray(update.rowImages[nodeId]) ? update.rowImages[nodeId].map(String) : [];
          const prevArr = Array.isArray(prevObj[nodeId]) ? prevObj[nodeId] : [];
          const removed = prevArr.filter(u => !nextArr.includes(u));
          for (const r of removed) { try { await deleteS3ObjectByUrl(r); } catch {} }
        }
      }
      await vdoc.save();

      try {
        const afterSelections = vdoc.inventorySelections || {};
        Object.keys(update.inventorySelections || {}).forEach((cid) => {
          const beforeList = Array.isArray(beforeSelections[cid]) ? beforeSelections[cid] : [];
          const afterList = Array.isArray(afterSelections[cid]) ? afterSelections[cid] : [];
          const byKey = (list) => {
            const map = {};
            list.forEach((it) => {
              const key = String(it._id || it.at);
              if (!key) return;
              map[key] = it;
            });
            return map;
          };
          const beforeMap = byKey(beforeList);
          const afterMap = byKey(afterList);
          Object.keys(afterMap).forEach((key) => {
            const prev = beforeMap[key] || {};
            const curr = afterMap[key] || {};
            if (prev.price !== curr.price) {
              logAudit(req, {
                action: "price_changed",
                field: "price",
                oldValue: prev.price ?? null,
                newValue: curr.price ?? null,
                entityType: "dummy_inventory_row",
                entityId: key,
                vendorId,
                categoryId: cid,
                meta: { scopeFamily: curr.scopeFamily || null, scopeLabel: curr.scopeLabel || null },
              });
            }
            const prevPbr = (prev.pricesByRow && typeof prev.pricesByRow === 'object') ? prev.pricesByRow : {};
            const currPbr = (curr.pricesByRow && typeof curr.pricesByRow === 'object') ? curr.pricesByRow : {};
            Object.keys(currPbr).forEach((rowKey) => {
              const oldVal = prevPbr[rowKey];
              const newVal = currPbr[rowKey];
              if (oldVal !== newVal) {
                logAudit(req, {
                  action: "price_changed",
                  field: "pricesByRow",
                  oldValue: oldVal ?? null,
                  newValue: newVal ?? null,
                  entityType: "dummy_inventory_row",
                  entityId: key,
                  vendorId,
                  categoryId: cid,
                  meta: { rowKey },
                });
              }
            });
            const prevStatusByRow = (prev.pricingStatusByRow && typeof prev.pricingStatusByRow === 'object') ? prev.pricingStatusByRow : {};
            const currStatusByRow = (curr.pricingStatusByRow && typeof curr.pricingStatusByRow === 'object') ? curr.pricingStatusByRow : {};
            Object.keys(currStatusByRow).forEach((rowKey) => {
              const oldStatus = prevStatusByRow[rowKey] || null;
              const newStatus = currStatusByRow[rowKey] || null;
              if (oldStatus === newStatus) return;
              logAudit(req, {
                action: "status_changed",
                field: "pricingStatusByRow",
                oldValue: oldStatus,
                newValue: newStatus,
                entityType: "dummy_inventory_row",
                entityId: key,
                vendorId,
                categoryId: cid,
                meta: { rowKey },
              });
            });
          });
        });
      } catch (e) {
        console.error("dummyVendor inventorySelections audit error", e && e.message ? e.message : e);
      }

      return res.json(vdoc.toObject());
    }

    // If nodePricingStatus is being updated, handle it explicitly so we can audit status changes
    if (update && typeof update.nodePricingStatus === 'object' && update.nodePricingStatus !== null) {
      const vdoc = await DummyVendor.findById(vendorId);
      if (!vdoc) return res.status(404).json({ message: "Vendor not found" });

      const beforeNode =
        vdoc.nodePricingStatus && typeof vdoc.nodePricingStatus === 'object'
          ? { ...vdoc.nodePricingStatus }
          : {};
      const nextNode = update.nodePricingStatus && typeof update.nodePricingStatus === 'object'
        ? update.nodePricingStatus
        : {};

      vdoc.nodePricingStatus = nextNode;
      // Apply any other simple fields as before
      Object.keys(update).forEach((k) => {
        if (k === 'nodePricingStatus') return;
        vdoc[k] = update[k];
      });

      await vdoc.save();

      try {
        Object.keys(nextNode || {}).forEach((nodeId) => {
          const oldVal = beforeNode[nodeId] || null;
          const newVal = nextNode[nodeId] || null;
          if (oldVal === newVal) return;
          logAudit(req, {
            action: 'status_changed',
            field: 'nodePricingStatus',
            oldValue: oldVal,
            newValue: newVal,
            entityType: 'dummy_category',
            entityId: String(nodeId),
            vendorId,
          });
        });
      } catch (e) {
        console.error('dummyVendor nodePricingStatus audit error', e && e.message ? e.message : e);
      }

      return res.json(vdoc.toObject());
    }

    const v = await DummyVendor.findByIdAndUpdate(
      vendorId,
      { $set: update },
      { new: true }
    ).lean();
    if (!v) return res.status(404).json({ message: "Vendor not found" });
    return res.json(v);
  } catch (err) {
    console.error("PUT /dummy-vendors/:vendorId error:", err);
    res.status(500).json({ message: "Server error" });
  }
});

// Category-level vendor counts (total and by status)
// GET /api/dummy-vendors/categories/counts?categoryId=<id>
router.get("/categories/counts", async (req, res) => {
  try {
    const { categoryId } = req.query;
    const match = {};
    if (categoryId) match.categoryId = new mongoose.Types.ObjectId(categoryId);

    const statusAgg = await DummyVendor.aggregate([
      { $match: match },
      { $group: { _id: { categoryId: "$categoryId", status: "$status" }, count: { $sum: 1 } } },
    ]);

    const cats = await DummyCategory.find(categoryId ? { _id: categoryId } : {}).lean();
    const result = buildPublishedCategoryCounts(cats, statusAgg);

    res.json(result);
  } catch (err) {
    console.error("GET /dummy-vendors/categories/counts error:", err);
    res.status(500).json({ message: "Server error" });
  }
});

// Vendors by category and optional status
// GET /api/dummy-vendors/byCategory/:categoryId?status=Accepted
router.get("/byCategory/:categoryId", requireAdminAuth, async (req, res) => {
  try {
    const { categoryId } = req.params;
    const { status } = req.query;
    if (!mongoose.Types.ObjectId.isValid(categoryId)) {
      return res.status(400).json({ message: "Invalid categoryId" });
    }

    const match = { categoryId: new mongoose.Types.ObjectId(categoryId) };
    if (status) match.status = new RegExp(`^${status}$`, "i");

    const vendors = await DummyVendor.find(match)
      .select(PUBLIC_VENDOR_EXCLUSIONS)
      .sort({ createdAt: -1, _id: -1 })
      .populate("customerId", "fullNumber phone")
      .populate("categoryId", "name price")
      .lean();

    res.json(vendors.map(withoutVendorLogin));
  } catch (err) {
    console.error("GET /dummy-vendors/byCategory error:", err);
    res.status(500).json({ message: "Server error" });
  }
});

// Build dummy category tree for a vendor starting at their top-level DummyCategory
async function buildDummyTreeForVendor(rootCategoryId, nodePricingStatus) {
  // Load all subcategories for this top-level category
  const allSubs = await DummySubcategory.find({ category: rootCategoryId })
    .sort({ sequence: 1, createdAt: -1 })
    .lean();

  const byParent = new Map(); // parentSubcategory (or null) -> array of subs
  allSubs.forEach((s) => {
    const key = s.parentSubcategory ? String(s.parentSubcategory) : "root";
    if (!byParent.has(key)) byParent.set(key, []);
    byParent.get(key).push(s);
  });

  const getNodeStatus = (idStr, fallback) => {
    try {
      if (!idStr) return fallback;
      const map = (nodePricingStatus && typeof nodePricingStatus === "object") ? nodePricingStatus : null;
      if (!map) return fallback;
      const v = map[idStr];
      if (v === "Active" || v === "Inactive") return v;
      return fallback;
    } catch {
      return fallback;
    }
  };

  const attach = (nodeId) => {
    const children = (byParent.get(String(nodeId)) || []).map((c) => ({
      id: c._id,
      _id: c._id,
      name: c.name,
      price: c.price,
      pricingStatus: getNodeStatus(String(c._id), c.pricingStatus),
      imageUrl: c.imageUrl || null,
      terms: c.terms || "",
      children: attach(c._id),
    }));
    return children;
  };

  const rootCat = await DummyCategory.findById(rootCategoryId).lean();
  if (!rootCat) return null;

  const topLevelChildren = (byParent.get("root") || []).map((c) => ({
    id: c._id,
    _id: c._id,
    name: c.name,
    price: c.price,
    pricingStatus: getNodeStatus(String(c._id), c.pricingStatus),
    imageUrl: c.imageUrl || null,
    terms: c.terms || "",
    children: attach(c._id),
  }));

  return {
    id: rootCat._id,
    _id: rootCat._id,
    name: rootCat.name,
    price: rootCat.price,
    pricingStatus: getNodeStatus(String(rootCat._id), rootCat.pricingStatus),
    imageUrl: rootCat.imageUrl || null,
    terms: rootCat.terms || "",
    children: topLevelChildren,
  };
}

// GET vendor's dummy category tree
// GET /api/dummy-vendors/:vendorId/categories
router.get("/:vendorId/categories", async (req, res) => {
  try {
    const { vendorId } = req.params;
    if (!mongoose.Types.ObjectId.isValid(vendorId)) {
      return res.status(400).json({ message: "Invalid vendorId" });
    }

    const vendor = await DummyVendor.findById(vendorId).lean();
    if (!vendor) return res.status(404).json({ message: "Vendor not found" });

    const tree = await buildDummyTreeForVendor(vendor.categoryId, vendor.nodePricingStatus);

    res.json({
      vendor: {
        id: vendor._id,
        contactName: vendor.contactName,
        businessName: vendor.businessName,
        phone: vendor.phone,
        location: vendor.location || null,
      },
      categories: tree,
    });
  } catch (err) {
    console.error("GET /dummy-vendors/:vendorId/categories error:", err);
    res.status(500).json({ message: "Server error" });
  }
});

// GET vendor's dummy category tree + inventory for a specific category
// GET /api/dummy-vendors/:vendorId/categories/:categoryId/inventory
router.get("/:vendorId/categories/:categoryId/inventory", async (req, res) => {
  try {
    const { vendorId, categoryId } = req.params;
    if (!mongoose.Types.ObjectId.isValid(vendorId)) {
      return res.status(400).json({ message: "Invalid vendorId" });
    }
    if (!mongoose.Types.ObjectId.isValid(categoryId)) {
      return res.status(400).json({ message: "Invalid categoryId" });
    }

    const vendorDoc = await DummyVendor.findById(vendorId);
    if (!vendorDoc) return res.status(404).json({ message: "Vendor not found" });

    const category = await DummyCategory.findById(categoryId).lean();
    if (!category) return res.status(404).json({ message: "Category not found" });

    const tree = await buildDummyTreeForVendor(vendorDoc.categoryId, vendorDoc.nodePricingStatus);
    const items = Array.isArray(vendorDoc.inventorySelections?.[String(categoryId)])
      ? vendorDoc.inventorySelections[String(categoryId)]
      : [];

    const vendor = vendorDoc.toObject ? vendorDoc.toObject() : vendorDoc;
    try {
      if (vendor && typeof vendor === "object") delete vendor.inventorySelections;
    } catch {}

    res.json({
      success: true,
      vendor,
      categories: tree,
      category,
      items,
    });
  } catch (err) {
    console.error("GET /dummy-vendors/:vendorId/categories/:categoryId/inventory error:", err);
    res.status(500).json({ message: "Server error" });
  }
});

// GET vendor's dummy category tree + inventory for a specific category (active-only)
// GET /api/dummy-vendors/:vendorId/categories/:categoryId/inventory/active
router.get("/:vendorId/categories/:categoryId/inventory/active", async (req, res) => {
  try {
    const { vendorId, categoryId } = req.params;
    if (!mongoose.Types.ObjectId.isValid(vendorId)) {
      return res.status(400).json({ message: "Invalid vendorId" });
    }
    if (!mongoose.Types.ObjectId.isValid(categoryId)) {
      return res.status(400).json({ message: "Invalid categoryId" });
    }

    const vendorDoc = await DummyVendor.findById(vendorId);
    if (!vendorDoc) return res.status(404).json({ message: "Vendor not found" });

    const category = await DummyCategory.findById(categoryId).lean();
    if (!category) return res.status(404).json({ message: "Category not found" });

    const tree = await buildDummyTreeForVendor(vendorDoc.categoryId, vendorDoc.nodePricingStatus);
    const rawItems = Array.isArray(vendorDoc.inventorySelections?.[String(categoryId)])
      ? vendorDoc.inventorySelections[String(categoryId)]
      : [];

    const isActiveStatus = (v) => {
      try {
        const s = String(v == null ? "" : v).trim().toLowerCase();
        if (!s) return true;
        return s === "active";
      } catch {
        return true;
      }
    };

    const filterInventoryActive = (items) => {
      try {
        const out = [];
        (Array.isArray(items) ? items : []).forEach((it) => {
          const statusMap = (it?.pricingStatusByRow && typeof it.pricingStatusByRow === "object")
            ? it.pricingStatusByRow
            : {};
          const pricesByRow = (it?.pricesByRow && typeof it.pricesByRow === "object")
            ? it.pricesByRow
            : {};

          const keys = new Set([
            ...Object.keys(statusMap),
            ...Object.keys(pricesByRow),
          ]);

          const nextStatusMap = {};
          const nextPricesByRow = {};
          keys.forEach((k) => {
            const s = String(statusMap?.[k] || "").trim().toLowerCase();
            if (s && s !== "active") return;
            if (statusMap && Object.prototype.hasOwnProperty.call(statusMap, k)) nextStatusMap[k] = statusMap[k];
            if (pricesByRow && Object.prototype.hasOwnProperty.call(pricesByRow, k)) nextPricesByRow[k] = pricesByRow[k];
          });

          if (Object.keys(nextStatusMap).length === 0) return;
          out.push({ ...it, pricingStatusByRow: nextStatusMap, pricesByRow: nextPricesByRow });
        });
        return out;
      } catch {
        return [];
      }
    };

    const items = filterInventoryActive(rawItems);

    // Categories may be stored as Inactive even when inventory rows are active.
    // Derive a set of categoryIds referenced by active rowKeys and keep those nodes.
    const activeCategoryIds = new Set();
    try {
      (Array.isArray(items) ? items : []).forEach((it) => {
        const statusMap = (it?.pricingStatusByRow && typeof it.pricingStatusByRow === "object")
          ? it.pricingStatusByRow
          : {};
        Object.entries(statusMap).forEach(([rk, v]) => {
          const s = String(v || "").trim().toLowerCase();
          if (s && s !== "active") return;
          String(rk || "")
            .split("|")
            .map((x) => String(x || "").trim())
            .filter(Boolean)
            .forEach((id) => activeCategoryIds.add(id));
        });
      });
    } catch {}

    const filterTreeActive = (node) => {
      try {
        if (!node || typeof node !== "object") return null;
        const children = Array.isArray(node.children) ? node.children : [];
        const filteredChildren = children
          .map((c) => filterTreeActive(c))
          .filter(Boolean);
        const selfActive = isActiveStatus(node.pricingStatus);
        const idStr = String(node._id ?? node.id ?? "");
        const referencedByInventory = idStr && activeCategoryIds.has(idStr);
        const keep = selfActive || referencedByInventory || filteredChildren.length > 0;
        if (!keep) return null;
        return { ...node, children: filteredChildren };
      } catch {
        return null;
      }
    };

    const filteredTreeWithInv = filterTreeActive(tree);

    const vendor = vendorDoc.toObject ? vendorDoc.toObject() : vendorDoc;
    try {
      if (vendor && typeof vendor === "object") delete vendor.inventorySelections;
    } catch {}

    res.json({
      success: true,
      vendor,
      categories: filteredTreeWithInv,
      category,
      items,
    });
  } catch (err) {
    console.error(
      "GET /dummy-vendors/:vendorId/categories/:categoryId/inventory/active error:",
      err
    );
    res.status(500).json({ message: "Server error" });
  }
});

/**
 * GET dummy vendor's location
 * GET /api/dummy-vendors/:vendorId/location
 */
router.get("/:vendorId/location", async (req, res) => {
  try {
    const { vendorId } = req.params;
    const v = await DummyVendor.findById(vendorId).lean();
    if (!v) return res.status(404).json({ success: false, message: "Vendor not found" });
    return res.json({ success: true, location: v.location || {} });
  } catch (err) {
    console.error("GET /dummy-vendors/:vendorId/location error:", err);
    res.status(500).json({ success: false, message: "Server error" });
  }
});

/**
 * PUT dummy vendor's location
 * PUT /api/dummy-vendors/:vendorId/location
 */
router.put("/:vendorId/location", async (req, res) => {
  try {
    const { vendorId } = req.params;
    const { lat, lng, address = "", nearbyLocations } = req.body;
    const update = { location: { lat, lng, address } };
    if (Array.isArray(nearbyLocations)) {
      update.location.nearbyLocations = nearbyLocations;
    }
    const v = await DummyVendor.findByIdAndUpdate(
      vendorId,
      { $set: update },
      { new: true }
    ).lean();
    if (!v) return res.status(404).json({ success: false, message: "Vendor not found" });
    return res.json({ success: true, location: v.location || {} });
  } catch (err) {
    console.error("PUT /dummy-vendors/:vendorId/location error:", err);
    res.status(500).json({ success: false, message: "Server error" });
  }
});

/**
 * GET dummy vendor business hours
 * GET /api/dummy-vendors/:vendorId/business-hours
 */
router.get("/:vendorId/business-hours", async (req, res) => {
  try {
    const { vendorId } = req.params;
    const v = await DummyVendor.findById(vendorId).lean();
    if (!v) return res.status(404).json({ success: false, message: "Vendor not found" });
    return res.json({ success: true, businessHours: Array.isArray(v.businessHours) ? v.businessHours : [] });
  } catch (err) {
    console.error("GET /dummy-vendors/:vendorId/business-hours error:", err);
    res.status(500).json({ success: false, message: "Server error" });
  }
});

/**
 * PUT dummy vendor business hours
 * PUT /api/dummy-vendors/:vendorId/business-hours
 * Body: { businessHours: [{ day, hours }, ...] }
 */
router.put("/:vendorId/business-hours", async (req, res) => {
  try {
    const { vendorId } = req.params;
    const list = Array.isArray(req.body?.businessHours) ? req.body.businessHours : [];
    const cleaned = list
      .filter((x) => x && x.day && x.hours)
      .map((x) => ({ day: String(x.day), hours: String(x.hours) }));
    const v = await DummyVendor.findByIdAndUpdate(
      vendorId,
      { $set: { businessHours: cleaned } },
      { new: true }
    ).lean();
    if (!v) return res.status(404).json({ success: false, message: "Vendor not found" });
    return res.json({ success: true, businessHours: v.businessHours || [] });
  } catch (err) {
    console.error("PUT /dummy-vendors/:vendorId/business-hours error:", err);
    res.status(500).json({ success: false, message: "Server error" });
  }
});

/**
 * Profile pictures (JSON-based management)
 */
router.get("/:vendorId/profile-pictures", async (req, res) => {
  try {
    const v = await DummyVendor.findById(req.params.vendorId).lean();
    if (!v) return res.status(404).json({ success: false, message: "Vendor not found" });
    return res.json({ success: true, profilePictures: Array.isArray(v.profilePictures) ? v.profilePictures : [] });
  } catch (err) {
    console.error("GET /dummy-vendors/:vendorId/profile-pictures error:", err);
    res.status(500).json({ success: false, message: "Server error" });
  }
});

// Replace profile pictures: supports multipart files, base64, or URL list
router.put("/:vendorId/profile-pictures", upload.any(), async (req, res) => {
  try {
    const vdoc = await DummyVendor.findById(req.params.vendorId);
    if (!vdoc) return res.status(404).json({ success: false, message: "Vendor not found" });

    // 1) If multipart files provided, replace with those
    const anyFiles = Array.isArray(req.files) ? req.files : [];
    const files = anyFiles.filter(f => ["images","image","file","files"].includes(f.fieldname)).slice(0,5);
    if (files.length) {
      const baseSegs = await buildDummyVendorPrefixedSegments(vdoc, 'profile pictures');
      const urls = [];
      for (const f of files) {
        if (f && f.buffer && f.mimetype) {
          const up = await uploadBufferToS3WithLabel(f.buffer, f.mimetype, "newvendor", uuidv4(), { segments: baseSegs });
          urls.push(up.url);
        }
      }
      vdoc.profilePictures = urls.slice(-5);
      await vdoc.save();
      return res.json({ success: true, profilePictures: vdoc.profilePictures });
    }

    // 2) Process profilePictures array in body: upload data URLs, keep http(s) URLs
    const list = Array.isArray(req.body?.profilePictures) ? req.body.profilePictures : [];
    if (list.length) {
      const baseSegs = await buildDummyVendorPrefixedSegments(vdoc, 'profile pictures');
      const prev = Array.isArray(vdoc.profilePictures) ? vdoc.profilePictures.slice() : [];
      const next = [];
      for (const entry of list.slice(-5)) {
        const s = String(entry || "");
        if (/^data:.+;base64,/.test(s)) {
          const m = s.match(/^data:(.+);base64,(.+)$/);
          if (m) {
            try {
              const buffer = Buffer.from(m[2], 'base64');
              const mimetype = m[1];
              const up = await uploadBufferToS3WithLabel(buffer, mimetype, "newvendor", uuidv4(), { segments: baseSegs });
              next.push(up.url);
            } catch {}
          }
        } else if (/^https?:\/\//i.test(s)) {
          next.push(s);
        }
      }
      vdoc.profilePictures = next;
      await vdoc.save();
      // Delete any removed S3 objects no longer referenced
      const removed = prev.filter(u => !next.includes(u));
      for (const r of removed) { try { await deleteS3ObjectByUrl(r); } catch {} }
      return res.json({ success: true, profilePictures: vdoc.profilePictures });
    }

    // Nothing provided
    return res.json({ success: true, profilePictures: Array.isArray(vdoc.profilePictures) ? vdoc.profilePictures : [] });
  } catch (err) {
    console.error("PUT /dummy-vendors/:vendorId/profile-pictures error:", err);
    res.status(500).json({ success: false, message: "Server error" });
  }
});

// Replace a profile picture by URL (kept for compatibility)
router.put("/:vendorId/profile-pictures/:index", async (req, res) => {
  try {
    const idx = Number(req.params.index);
    if (!Number.isInteger(idx) || idx < 0) return res.status(400).json({ success: false, message: "Invalid index" });
    const url = String(req.body?.url || "").trim();
    if (!url) return res.status(400).json({ success: false, message: "url required" });
    const vdoc = await DummyVendor.findById(req.params.vendorId);
    if (!vdoc) return res.status(404).json({ success: false, message: "Vendor not found" });
    const arr = Array.isArray(vdoc.profilePictures) ? vdoc.profilePictures : [];
    while (arr.length <= idx) arr.push("");
    arr[idx] = url;
    vdoc.profilePictures = arr.filter((s) => String(s || "").trim() !== "");
    await vdoc.save();
    return res.json({ success: true, profilePictures: vdoc.profilePictures });
  } catch (err) {
    console.error("PUT /dummy-vendors/:vendorId/profile-pictures/:index error:", err);
    return res.status(500).json({ success: false, message: "Server error" });
  }
});

router.post("/:vendorId/profile-pictures", upload.any(), async (req, res) => {
  try {
    const { vendorId } = req.params;
    const vdoc = await DummyVendor.findById(vendorId);
    if (!vdoc) return res.status(404).json({ success: false, message: "Vendor not found" });
    const anyFiles = Array.isArray(req.files) ? req.files : [];
    let files = anyFiles.filter(f => ["images","image","file","files"].includes(f.fieldname)).slice(0,5);
    const urls = [];
    const baseSegs = await buildDummyVendorPrefixedSegments(vdoc, 'profile pictures');
    // If no multipart files, try base64 in body
    if (!files.length) {
      const fromBody = extractBase64ImagesFromBody(req.body).slice(0,5);
      files = fromBody.map(x => ({ buffer: x.buffer, mimetype: x.mimetype }));
    }
    for (const f of files) {
      if (f && f.buffer && f.mimetype) {
        const up = await uploadBufferToS3WithLabel(f.buffer, f.mimetype, "newvendor", uuidv4(), { segments: baseSegs });
        urls.push(up.url);
      }
    }
    const existing = Array.isArray(vdoc.profilePictures) ? vdoc.profilePictures : [];
    vdoc.profilePictures = [...existing, ...urls].slice(-5);
    await vdoc.save();
    return res.json({ success: true, profilePictures: vdoc.profilePictures });
  } catch (err) {
    console.error("POST /dummy-vendors/:vendorId/profile-pictures error:", err);
    res.status(500).json({ success: false, message: "Server error" });
  }
});

// Upload and replace specific profile picture by index
router.post("/:vendorId/profile-pictures/:index", upload.any(), async (req, res) => {
  try {
    const idx = Number(req.params.index);
    if (!Number.isInteger(idx) || idx < 0) return res.status(400).json({ success: false, message: "Invalid index" });
    const vdoc = await DummyVendor.findById(req.params.vendorId);
    if (!vdoc) return res.status(404).json({ success: false, message: "Vendor not found" });
    const anyFiles = Array.isArray(req.files) ? req.files : [];
    let file = anyFiles.find(f => ["image","images","file","files"].includes(f.fieldname));
    // If no multipart file, try base64 in body
    if (!file) {
      const fromBody = extractBase64ImagesFromBody(req.body);
      if (fromBody.length) file = { buffer: fromBody[0].buffer, mimetype: fromBody[0].mimetype };
    }
    if (!file) return res.status(400).json({ success: false, message: "image file required" });
    const arr = Array.isArray(vdoc.profilePictures) ? vdoc.profilePictures : [];
    while (arr.length <= idx) arr.push("");
    const baseSegs = await buildDummyVendorPrefixedSegments(vdoc, 'profile pictures');
    const up = await uploadBufferToS3WithLabel(file.buffer, file.mimetype, "newvendor", uuidv4(), { segments: baseSegs });
    const oldUrl = arr[idx];
    arr[idx] = up.url;
    vdoc.profilePictures = arr.filter((s) => String(s || "").trim() !== "");
    await vdoc.save();
    if (oldUrl) { try { await deleteS3ObjectByUrl(oldUrl); } catch {} }
    return res.json({ success: true, profilePictures: vdoc.profilePictures });
  } catch (err) {
    console.error("POST /dummy-vendors/:vendorId/profile-pictures/:index error:", err);
    res.status(500).json({ success: false, message: "Server error" });
  }
});

router.delete("/:vendorId/profile-pictures/:index", async (req, res) => {
  try {
    const idx = Number(req.params.index);
    if (!Number.isInteger(idx) || idx < 0) return res.status(400).json({ success: false, message: "Invalid index" });
    const vdoc = await DummyVendor.findById(req.params.vendorId);
    if (!vdoc) return res.status(404).json({ success: false, message: "Vendor not found" });
    const arr = Array.isArray(vdoc.profilePictures) ? vdoc.profilePictures : [];
    if (idx >= arr.length) return res.json({ success: true, profilePictures: arr });
    const removed = arr.splice(idx, 1)[0];
    if (removed) { try { await deleteS3ObjectByUrl(removed); } catch {} }
    vdoc.profilePictures = arr;
    await vdoc.save();
    return res.json({ success: true, profilePictures: vdoc.profilePictures });
  } catch (err) {
    console.error("DELETE /dummy-vendors/:vendorId/profile-pictures/:index error:", err);
    res.status(500).json({ success: false, message: "Server error" });
  }
});

module.exports = router;
