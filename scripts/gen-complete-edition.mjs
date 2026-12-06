// Generates customize/complete-edition.csv from the Showcase catalog source
// (rabernethy/HotWheelsCompleteList — complete Hot Wheels list 1968–2026,
// recovered from Mattel's Showcase iOS app). Chunked import for the
// Complete Edition: 15 chunks grouped under each main casting, ~2,500 raw
// rows each, alphabetical by casting display name.
//
//   bun scripts/gen-complete-edition.mjs --chunks 1        (chunk 1 only)
//   bun scripts/gen-complete-edition.mjs --chunks 1-3      (chunks 1..3)
//   bun scripts/gen-complete-edition.mjs --chunks 1,2,3    (same)
//   bun scripts/gen-complete-edition.mjs --validate         (chunk table check only)
//   bun scripts/gen-complete-edition.mjs --chunks 5-7 --append
//       (generate chunks 5-7 only and APPEND them to the existing
//       customize/complete-edition.csv — the normal route for v91+)
//
// The file is regenerated from scratch for the requested chunks each run
// (idempotent) — later chunks are added by widening --chunks, never by
// hand-editing complete-edition.csv. With --append the requested chunks'
// rows are appended to the existing file instead (existing rows are kept
// byte-identical). `bun run build` then folds it into the
// generated catalog (scripts/apply-customize.mjs) — never hand-edit
// server/src/catalog.ts.
//
// "Already represented" is derived from the PRE-IMPORT base catalog
// (customize/cars.csv + customize/my-cars.csv), NOT from the generated
// server/src/catalog.ts. The old derivation re-ran against a catalog
// that already contained earlier chunks, so names those chunks added
// became "already represented" and shipped entries were silently
// dropped on a re-run (v90 trap: chunk 1 came out 1,690 instead of
// 1,731). The base catalog is exactly the name set the chunk table
// was computed against (plan §6), so generating any chunk subset
// against it reproduces the table counts. usedKeys still comes from
// the full generated catalog, so a new key can never collide with a
// shipped chunk-1..4 key.
//
// Source files (committed in customize/, so the repo stays self-contained
// for the remaining chunks):
//   customize/complete-edition-source.csv   trimmed Showcase CSV (36,819 rows)
//   customize/complete-edition-extras.json  per-objectID JSON extras {o: origin, c: body_color}
//   customize/complete-edition-chunks.json  the 15-chunk table (validated against)
//
// Rules (from ~/workspace/android-chat-build/complete-edition-import-plan.md,
// Anthony's decisions 2026-12-02):
//   - Collapse: indistinguishable variants (same name+casting+series+year+
//     color+wheels) collapse into ONE entry carrying a "N variants" count.
//   - Already represented: one collapsed variant per casting name the app
//     already has is dropped — the existing entry represents that casting.
//   - Keys: strip(name)-sku-titlevariation, "-year" tiebreaker, "-x<objectID[:8]>"
//     fallback for rows with no sku. Existing keys NEVER change.
//   - Name cleanup (v99, plan §5.2): the emitted display name is overridden
//     via scripts/ce-name-cleanup-table.json AFTER candidateKey() — the key
//     is derived from the raw castname and never changes. The same table is
//     applied in gen-complete-edition-index.mjs and apply-customize.mjs.
//   - QA test rows (QA_Playground) are chunked (they land in chunk 12) but
//     NEVER emitted. Non-car die-cast rows (starships, planes, R/C) ARE
//     included (decision 3).
//   - Field mapping: { n, k, t, x } — x = "year · series · color · wheels ·
//     origin · rarity · N variants". Country (origin) and richer colors come
//     from the fuller JSON where the CSV lacks them (decision 5).
//   - Rarity is additive display text only — never an ownership mark, never
//     points. No imported row is ever marked owned.
//   - Disney Cars (360) are not in the source and stay as-is.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { CATALOG } from "../server/src/catalog.ts";
import { cleanupName } from "./ce-name-cleanup.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const at = (...p) => join(root, ...p);

function fail(message) {
  throw new Error(`gen-complete-edition: ${message}`);
}

// --- CSV (RFC 4180) ---------------------------------------------------------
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

function csvField(v) {
  const s = String(v ?? "");
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

// --- Showcase row helpers (mirrors the analysis probe exactly) --------------
const squash = (s) => (s || "").toLowerCase().replace(/[^a-z0-9]/g, "");
const strip = (s) => (s || "").toLowerCase().replace(/[^a-z0-9]/g, "");

/** Display name: title minus the SKU prefix ("HFV88_1 Classic Nomad" -> "Classic Nomad"). */
function castname(title) {
  let t = (title || "").trim();
  const m = t.match(/^(?:[A-Za-z0-9]+_)+\d*\s+/);
  if (m) t = t.slice(m[0].length);
  t = t.replace(/^None_\d+\s+/, "");
  return t.trim();
}

/** Variation number encoded in the title ("HFV88_1" -> "1", "HG017_123" -> "123"). */
function titleVariation(title) {
  const m = (title || "").trim().match(/^(?:[A-Za-z0-9]+_)+(\d+)\s+/);
  return m ? m[1] : null;
}

function isQaRow(r) {
  return castname(r.title).startsWith("QA_Playground");
}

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

// --- chunking (validated against customize/complete-edition-chunks.json) -----
// Groups: one per casting_number (stripped; blank -> one singleton per row).
// Display name per group = most frequent lowercased castname (first-seen
// wins ties). Groups sort by (display name, first CSV occurrence). Chunks
// accumulate whole groups up to a 2,500-raw-row cap. QA rows are chunked
// (they land in chunk 12) but never emitted.
const groups = new Map();
rows.forEach((r, i) => {
  const key = r.casting ? r.casting : `__blank__:${r.oid}`;
  if (!groups.has(key)) groups.set(key, []);
  groups.get(key).push({ row: r, idx: i });
});
function groupDisplayName(members) {
  const counts = new Map();
  for (const { row } of members) {
    const name = castname(row.title).toLowerCase();
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  let best = null;
  let bestCount = -1;
  for (const [name, count] of counts) {
    if (count > bestCount) { best = name; bestCount = count; }
  }
  return best ?? "";
}
const sortedGroups = [...groups.entries()].sort((a, b) => {
  const da = groupDisplayName(a[1]);
  const db = groupDisplayName(b[1]);
  if (da < db) return -1;
  if (da > db) return 1;
  return Math.min(...a[1].map((m) => m.idx)) - Math.min(...b[1].map((m) => m.idx));
});
const chunks = [];
{
  let cur = [];
  let curRows = 0;
  for (const [key, members] of sortedGroups) {
    if (cur.length > 0 && curRows + members.length > 2500) {
      chunks.push(cur);
      cur = [];
      curRows = 0;
    }
    cur.push([key, members]);
    curRows += members.length;
  }
  if (cur.length > 0) chunks.push(cur);
}

const tablePath = at("customize", "complete-edition-chunks.json");
if (!existsSync(tablePath)) fail("missing customize/complete-edition-chunks.json");
const table = JSON.parse(readFileSync(tablePath, "utf8"));
if (!Array.isArray(table) || table.length !== chunks.length) {
  fail(`chunk table has ${Array.isArray(table) ? table.length : "?"} chunks, computed ${chunks.length}`);
}
for (let i = 0; i < chunks.length; i++) {
  const gotCastings = chunks[i].length;
  const gotRows = chunks[i].reduce((n, [, m]) => n + m.length, 0);
  const want = table[i];
  if (gotCastings !== want.castings || gotRows !== want.raw_rows) {
    fail(`chunk ${i + 1} mismatch vs table: got ${gotCastings} castings / ${gotRows} rows, table says ${want.castings} / ${want.raw_rows}`);
  }
}

// Per-chunk accounting: which chunk does each row belong to? (A casting's
// rows never split across chunks, so the row's group decides.)
const rowChunk = new Map(); // objectID -> chunk number (1-based)
chunks.forEach((chunk, ci) => {
  for (const [, members] of chunk) {
    for (const { row } of members) rowChunk.set(row.oid, ci + 1);
  }
});

// --- collapse + already-represented drop + keys ------------------------------
// Collapse key (analysis probe, exact): name + casting + series + year +
// color (base_color) + wheels. Representative = first row in CSV order.
// The drop: one collapsed variant per casting name the app already has.
// Attribution (plan §9) is to the chunk of the name's FIRST collapsed row
// in CHUNK order — i.e. collapsed rows are considered alphabetically by
// casting (chunk, then CSV order), and the first row per matched name is
// dropped. This reproduces the plan table's per-chunk already-represented
// counts exactly (verified: all 15 chunks). A plain CSV-order pass gives
// the same 4,905 total but the wrong per-chunk split.
const seenCollapse = new Map(); // collapse key -> { rep, count, idx }
for (const [i, r] of rows.entries()) {
  if (isQaRow(r)) continue;
  const key = [squash(castname(r.title)), (r.casting || "").toLowerCase(), (r.series || "").toLowerCase(), (r.year || "").trim(), (r.color || "").toLowerCase(), (r.wheels || "").toLowerCase()].join("|");
  const slot = seenCollapse.get(key);
  if (slot) slot.count++;
  else seenCollapse.set(key, { rep: r, count: 1, idx: i });
}
const collapsed = [...seenCollapse.values()]; // CSV order (first-seen)

// "Already represented": the squashed names of the PRE-IMPORT base
// catalog (customize/cars.csv + customize/my-cars.csv — the name set
// the chunk table was computed against). NOT the generated catalog:
// the generated catalog already contains earlier chunks' added names,
// and deriving from it silently drops shipped entries on a re-run
// (see the header note). Names are taken verbatim, as apply-customize
// does (it uses the CSV name as-is for catalog entry `n`).
function loadBaseNames() {
  const names = new Set();
  let entries = 0;
  for (const file of ["cars.csv", "my-cars.csv"]) {
    const path = at("customize", file);
    if (!existsSync(path)) fail(`missing customize/${file}`);
    const parsed = parseCsv(readFileSync(path, "utf8"));
    const head = (parsed[0] ?? []).map((h) => h.trim().toLowerCase());
    const nameCol = head.indexOf("name");
    if (nameCol < 0) fail(`customize/${file} needs a "name" column`);
    for (const r of parsed.slice(1)) {
      const n = (r[nameCol] ?? "").trim();
      if (!n) continue;
      entries++;
      names.add(squash(n));
    }
  }
  console.log(`gen-complete-edition: base catalog is ${entries} entries / ${names.size} squashed names (cars.csv + my-cars.csv)`);
  return names;
}
const appNames = loadBaseNames();
// usedKeys stays the FULL generated catalog: a new key must never
// collide with any shipped key, including earlier chunks' keys.
const usedKeys = new Set(CATALOG.map((c) => c.k));
const droppedRepOids = new Set();
{
  const seenNames = new Set();
  const inChunkOrder = [...collapsed].sort((a, b) => (rowChunk.get(a.rep.oid) - rowChunk.get(b.rep.oid)) || (a.idx - b.idx));
  for (const { rep } of inChunkOrder) {
    const sq = squash(castname(rep.title));
    if (appNames.has(sq) && !seenNames.has(sq)) {
      seenNames.add(sq);
      droppedRepOids.add(rep.oid);
    }
  }
}
const YEAR_CODE = {};
"abcdefghijklm".split("").forEach((c, i) => { YEAR_CODE[2015 + i] = c; });
const RARITY_LABEL = { "treasure hunt": "Treasure Hunt", "super treasure hunt": "Super Treasure Hunt", chase: "Chase" };

function candidateKey(r) {
  const base = squash(castname(r.title));
  const sku = (r.sku || "").toLowerCase();
  const v = titleVariation(r.title) || (r.skuVar || "").trim();
  let k = sku && v ? `${base}-${sku}-${v}` : sku ? `${base}-${sku}` : `${base}-x${r.oid.slice(0, 8)}`;
  if (usedKeys.has(k)) k += `-${(r.year || "").trim()}`;
  if (usedKeys.has(k)) fail(`key "${k}" still collides after the -year tiebreaker (row ${r.oid})`);
  usedKeys.add(k);
  return k;
}

function detailsFor(r, variantCount) {
  const color = r.colorDetailed || r.color || (extras[r.oid]?.c ?? "") || "";
  const origin = (extras[r.oid]?.o ?? "") || "";
  const parts = [r.year || null, r.series || null, color || null, r.wheels || null, origin || null].filter(Boolean);
  const rarity = RARITY_LABEL[(r.rarity || "").toLowerCase()];
  if (rarity) parts.push(rarity);
  if (variantCount > 1) parts.push(`${variantCount} variants`);
  return parts.join(" · ");
}

function tagsFor(r) {
  const y = parseInt(r.year, 10);
  const words = [];
  if (y >= 2015 && y <= 2027) words.push(String(y));
  if (r.segment === "Hot Wheels") words.push("Mainline");
  return words.join(" ");
}

// --- args -------------------------------------------------------------------
const args = process.argv.slice(2);
let wantChunks = [1];
let validateOnly = false;
let appendMode = false;
for (let ai = 0; ai < args.length; ai++) {
  const a = args[ai];
  if (a === "--validate") validateOnly = true;
  else if (a === "--append") appendMode = true;
  else if (a === "--chunks" || a.startsWith("--chunks=")) {
    const spec = a === "--chunks" ? args[++ai] : a.slice("--chunks=".length);
    if (spec === undefined) fail("--chunks needs a value (e.g. --chunks 1 or --chunks 1-3)");
    wantChunks = [];
    for (const part of spec.split(",")) {
      const m = part.match(/^(\d+)-(\d+)$/);
      if (m) {
        for (let n = Number(m[1]); n <= Number(m[2]); n++) wantChunks.push(n);
      } else if (/^\d+$/.test(part)) wantChunks.push(Number(part));
      else fail(`bad --chunks value "${part}" (want e.g. --chunks 1 or --chunks 1-3)`);
    }
  } else fail(`unknown arg "${a}"`);
}
for (const n of wantChunks) {
  if (n < 1 || n > chunks.length) fail(`chunk ${n} does not exist (1..${chunks.length})`);
}
if (validateOnly) {
  console.log(`gen-complete-edition: chunk table validates — ${chunks.length} chunks, ${rows.length} rows, ${collapsed.length} collapsed variants`);
  process.exit(0);
}

// --- emit -------------------------------------------------------------------
const outRows = []; // { name, tags, details, key, chunk, variants }
const report = [];
for (const n of wantChunks) {
  const chunkGroups = chunks[n - 1];
  const chunkRows = chunkGroups.flatMap(([, members]) => members.map((m) => m.row));
  const chunkCollapsed = collapsed.filter((c) => rowChunk.get(c.rep.oid) === n);
  let already = 0;
  let emitted = 0;
  let qaExcluded = 0;
  let nonCar = 0;
  for (const { rep, count } of chunkCollapsed) {
    if (isQaRow(rep)) { qaExcluded++; continue; }
    if (droppedRepOids.has(rep.oid)) {
      already++;
      continue;
    }
    if (!rep.casting) nonCar++;
    outRows.push({
      // v99 (plan §5.2): post-derivation display-name override. The key
      // (candidateKey, below) is derived from the RAW castname and never
      // changes; only the display name is cleaned.
      name: cleanupName(castname(rep.title)),
      tags: tagsFor(rep),
      details: detailsFor(rep, count),
      key: candidateKey(rep),
      chunk: n,
      variants: count,
    });
    emitted++;
  }
  report.push({
    chunk: n,
    castings: chunkGroups.length,
    raw_rows: chunkRows.length,
    collapsed_variants: chunkCollapsed.length,
    already_represented: already,
    qa_excluded: qaExcluded,
    non_car_rows: nonCar,
    collapsed_away: chunkRows.length - chunkCollapsed.length - qaExcluded,
    new_entries: emitted,
  });
}

const newCsvLines = outRows.map((r) => [r.name, r.tags, r.details, r.key].map(csvField).join(","));
let csvOut;
if (appendMode) {
  // Append to the existing file, keeping its shipped rows byte-identical
  // (text-level append, not a re-serialize). A new key that already
  // exists in the file is a hard failure — it would mean the chunk
  // was already emitted.
  const cePath = at("customize", "complete-edition.csv");
  if (!existsSync(cePath)) fail("--append needs an existing customize/complete-edition.csv");
  const existingText = readFileSync(cePath, "utf8");
  const existingRows = parseCsv(existingText);
  const existingHead = (existingRows[0] ?? []).map((h) => h.trim());
  if (JSON.stringify(existingHead) !== JSON.stringify(["name", "tags", "details", "key"])) {
    fail(`--append: customize/complete-edition.csv has an unexpected header (${existingHead.join(",")})`);
  }
  const existingKeys = new Set(existingRows.slice(1).map((r) => r[3] ?? ""));
  for (const r of outRows) {
    if (existingKeys.has(r.key)) fail(`--append: key "${r.key}" is already in complete-edition.csv (chunk ${r.chunk} already emitted?)`);
  }
  const base = existingText.endsWith("\n") ? existingText : existingText + "\n";
  csvOut = base + newCsvLines.join("\n") + "\n";
  console.log(`  appended ${outRows.length} rows to ${existingRows.length - 1} existing rows in customize/complete-edition.csv (chunks ${wantChunks.join(",")})`);
} else {
  csvOut = ["name,tags,details,key", ...newCsvLines].join("\n") + "\n";
  console.log(`  emitted ${outRows.length} rows -> customize/complete-edition.csv (chunks ${wantChunks.join(",")})`);
}
writeFileSync(at("customize", "complete-edition.csv"), csvOut);

// Reconciliation (printed; the parent reports these numbers).
console.log("gen-complete-edition: chunk table validates — 15 chunks, 36,819 rows");
for (const r of report) {
  console.log(
    `  chunk ${r.chunk}: ${r.castings} castings, ${r.raw_rows} raw rows = ${r.collapsed_variants} collapsed + ${r.collapsed_away} collapsed-away (+ ${r.qa_excluded} QA excluded) — ${r.already_represented} already represented, ${r.new_entries} NEW entries${r.non_car_rows ? ` (incl. ${r.non_car_rows} non-car rows)` : ""}`,
  );
}
console.log(`  catalog after: ${CATALOG.length} + ${outRows.length} = ${CATALOG.length + outRows.length} entries`);
