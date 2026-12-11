import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (relativePath) => fs.readFileSync(path.join(root, relativePath), "utf8");

test("Excel menu upload is visible only for ADMIN_IMPERSONATION sessions", () => {
  const packages = read("app/PackagesPortal/PackagesPortal.jsx");

  assert.match(packages, /vendorAuthMethod === "ADMIN_IMPERSONATION"/);
  assert.match(packages, /isSelfManagedVendor && canImportMenuFromExcel/);
  assert.match(packages, /if \(!canImportMenuFromExcel\)/);
  assert.doesNotMatch(packages, /adminPasscode|Admin Passcode/);
});

test("Excel upload continues using the existing authenticated import endpoint", () => {
  const packages = read("app/PackagesPortal/PackagesPortal.jsx");

  assert.match(packages, /\/api\/vendor-menu\/\$\{vendorId\}\/import-excel/);
  assert.match(packages, /formData\.append\("archiveExisting", "true"\)/);
  assert.match(packages, /accept="\.xls,\.xlsx/);
});
