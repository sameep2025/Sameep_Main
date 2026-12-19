import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (relative) => fs.readFileSync(path.join(root, relative), "utf8");

test("all revenue periods expose Revenue, Stylist Performance and Cancelled Bills tabs", () => {
  for (const file of ["TodayRevenue.jsx", "MonthRevenue.jsx", "YearRevenue.jsx"]) {
    const source = read(`app/components/dashboard/${file}`);
    assert.match(source, />\s*Revenue\s*</);
    assert.match(source, /hrPerformanceTitle/);
    assert.match(source, />\s*Cancelled Bills\s*</);
    assert.match(source, /<CancelledBills/);
  }
});

test("cancelled bills UI is paginated, stale-safe and read-only", () => {
  const source = read("app/components/dashboard/CancelledBills.jsx");
  assert.match(source, /requestSequence/);
  assert.match(source, /nextCursor/);
  assert.match(source, /Load More/);
  assert.match(source, /vendor-detail/);
  assert.match(source, /Read-only bill details/);
  assert.doesNotMatch(source, /resend-whatsapp|collectBillPayment|cancel\/request-otp/);
  assert.match(source, /No bills were cancelled during the selected period\./);
});

test("revenue navigation uses compact icon cards without descriptions", () => {
  const source = read("app/_Explore/Explore.jsx");
  const css = read("app/_Explore/ExploreInline.css");
  assert.match(source, /icon: LuIndianRupee/);
  assert.match(source, /icon: LuCalendarDays/);
  assert.match(source, /icon: LuTrendingUp/);
  assert.doesNotMatch(source, /Check the total revenue collected for today/);
  assert.match(css, /grid-template-columns: repeat\(5, minmax\(0, 1fr\)\)/);
});
