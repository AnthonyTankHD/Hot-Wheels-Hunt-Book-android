// Generates client/src/complete-edition-index.json — the compact,
// lazily-loaded search index for the Settings "Import from Complete
// Edition" importer (client/src/CeImportPanel.tsx).
//
//   bun scripts/gen-complete-edition-index.mjs
//
// Source: the same Showcase catalog as the chunked import
// (rabernethy/HotWheelsCompleteList):
//   customize/complete-edition-source.csv   trimmed Showcase CSV (36,819 rows)
//   customize/complete-edition-extras.json  per-objectID JSON extras {o: origin, c: body_color}
//
// The index is the FULL collapsed-variant list (29,039 rows), NOT the
// chunked subset: the importer searches the whole list and shows each
// row's status live (Already in catalog / Already imported / New) against
// the app's catalog + custom cars, so rows the chunks will later add must
// be searchable now. Chunked import state is computed at runtime, never
// baked into the index.
//
// Collapse rule, castname, titleVariation, and details/tags formatting
// MIRROR scripts/gen-complete-edition.mjs exactly (same collapse key,
// same representative = first row in CSV order, same details segment
// order) — the two generators must agree row for row, or the importer's
// details would differ from what the chunk import ships for the same
// release. If the chunk generator's rules change, change this file the
// same way. The test suite cross-checks the index against
// customize/complete-edition.csv (every emitted chunk row must match an
// index row with the same name + details).
//
// Output shape (compact arrays, positional — keep it small):
//   {"v":1,"rows":[[name, series, year, color, wheels, origin, rarity, variants, seg], ...]}
//   name     display name (title minus the SKU prefix)
//   series   Showcase series string
//   year     release year ("" when blank)
//   color    base_color_detailed || base_color || JSON body_color
//   wheels   wheel_type
//   origin   JSON origin ("" when absent)
//   rarity   "Treasure Hunt" | "Super Treasure Hunt" | "Chase" | ""
//   variants collapsed-variant count (1 when the release is unique)
//   seg      1-char segment code: H=Hot Wheels, A=Archives, P=Premium,
//            S=Silver Series, T=Themed Assortments, E=Events,
//            L=Licensed Entertainment, M=Mattel Creations, ""=blank/other
// QA test rows (QA_Playground) are excluded, same as the chunk import.
// The index is loaded LAZILY (dynamic import in
// client/src/completeEditionIndex.ts) only when the importer opens — it
// is never in the main bundle and never loaded at startup.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { cleanupName } from "./ce-name-cleanup.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const at = (...p) => join(root, ...p);

function fail(message) {
  throw new Error(`gen-complete-edition-index: ${message}`);
}

// --- CSV (RFC 4180) — same parser shape as scripts/gen-complete-edition.mjs
function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = "";
  let quoted = false;
  const src = text.replace(/^\uFEFF/, "");
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') { field += '"'; i++; } else quoted = false;
      } else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") { row.push(field); field = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i++;
      row.push(field); field = "";
      rows.push(row); row = [];
    } else field += ch;
  }
  if (field !== "" || row.length > 0) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim() !== ""));
}

// --- Showcase row helpers (mirror scripts/gen-complete-edition.mjs) --------
const squash = (s) => (s || "").toLowerCase().replace(/[^a-z0-9]/g, "");

/** Display name: title minus the SKU prefix ("HFV88_1 Classic Nomad" -> "Classic Nomad"). */
function castname(title) {
  let t = (title || "").trim();
  const m = t.match(/^(?:[A-Za-z0-9]+_)+\d*\s+/);
  if (m) t = t.slice(m[0].length);
  t = t.replace(/^None_\d+\s+/, "");
  return t.trim();
}

function isQaRow(r) {
  return castname(r.title).startsWith("QA_Playground");
}

const RARITY_LABEL = { "treasure hunt": "Treasure Hunt", "super treasure hunt": "Super Treasure Hunt", chase: "Chase" };
const SEG_CODE = {
  "Hot Wheels": "H",
  Archives: "A",
  Premium: "P",
  "Silver Series": "S",
  "Themed Assortments": "T",
  Events: "E",
  "Licensed Entertainment": "L",
  "Mattel Creations": "M",
};

// --- load source ------------------------------------------------------------
const srcPath = at("customize", "complete-edition-source.csv");
if (!existsSync(srcPath)) fail("missing customize/complete-edition-source.csv");
const srcRows = parseCsv(readFileSync(srcPath, "utf8"));
const srcHead = (srcRows[0] ?? []).map((h) => h.trim());
const col = (n) => srcHead.indexOf(n);
for (const n of ["objectID", "title", "series", "casting_number", "sku", "sku_variation", "release_year", "segment", "rarity", "base_color", "base_color_detailed", "wheel_type"]) {
  if (col(n) < 0) fail(`complete-edition-source.csv is missing column "${n}"`);
}
const rows = srcRows.slice(1).map((r) => {
  const get = (n) => (col(n) < 0 ? "" : (r[col(n)] ?? "").trim());
  return {
    oid: get("objectID"), title: get("title"), series: get("series"),
    casting: get("casting_number"), sku: get("sku"), skuVar: get("sku_variation"),
    year: get("release_year"), segment: get("segment"), rarity: get("rarity"),
    color: get("base_color"), colorDetailed: get("base_color_detailed"),
    wheels: get("wheel_type"),
  };
});
if (rows.length === 0) fail("complete-edition-source.csv has no rows");

const extrasPath = at("customize", "complete-edition-extras.json");
const extras = existsSync(extrasPath) ? JSON.parse(readFileSync(extrasPath, "utf8")) : {};

// --- collapse (same key + representative as gen-complete-edition.mjs) -------
// Collapse key: name + casting + series + year + color (base_color) +
// wheels. Representative = first row in CSV order. QA rows excluded.
const seenCollapse = new Map(); // collapse key -> { rep, count, idx }
let qaExcluded = 0;
for (const [i, r] of rows.entries()) {
  if (isQaRow(r)) { qaExcluded++; continue; }
  const key = [squash(castname(r.title)), (r.casting || "").toLowerCase(), (r.series || "").toLowerCase(), (r.year || "").trim(), (r.color || "").toLowerCase(), (r.wheels || "").toLowerCase()].join("|");
  const slot = seenCollapse.get(key);
  if (slot) slot.count++;
  else seenCollapse.set(key, { rep: r, count: 1, idx: i });
}
const collapsed = [...seenCollapse.values()]; // CSV order (first-seen)

// The plan's measured number (complete-edition-import-plan.md §5) is
// 29,041 — but that count includes the 2 QA test rows; the chunk
// generator excludes them from the collapse (same rule as here), so the
// generator itself reports 29,039 (`bun scripts/gen-complete-edition.mjs
// --validate`). 29,039 is the correct emitted count. If this changes,
// the chunk generator and the index generator have drifted — fail loudly
// instead of shipping a mismatched index.
if (collapsed.length !== 29039) {
  fail(`collapsed variants = ${collapsed.length}, expected 29,039 (plan §5's 29,041 minus the 2 QA rows) — the index generator has drifted from the chunk generator`);
}

// --- emit -------------------------------------------------------------------
const outRows = collapsed.map(({ rep, count }) => {
  const color = rep.colorDetailed || rep.color || (extras[rep.oid]?.c ?? "") || "";
  const origin = (extras[rep.oid]?.o ?? "") || "";
  const rarity = RARITY_LABEL[(rep.rarity || "").toLowerCase()] ?? "";
  const seg = SEG_CODE[rep.segment] ?? "";
  // v99 (plan §5.2): post-derivation display-name override — the collapse
  // key above is computed from the raw castname; only the display name is
  // cleaned, so the index agrees with the catalog and the csv.
  return [cleanupName(castname(rep.title)), rep.series, rep.year, color, rep.wheels, origin, rarity, count, seg];
});

const out = JSON.stringify({ v: 1, rows: outRows });
const outPath = at("client", "src", "complete-edition-index.json");
writeFileSync(outPath, out);
console.log(`gen-complete-edition-index: ${rows.length} source rows -> ${collapsed.length} collapsed variants (${qaExcluded} QA excluded) -> ${outPath} (${out.length.toLocaleString()} bytes)`);
