// Regression test for Complete Edition chunks 14–15, v97 (ship 6 of the
// import — the FINAL chunk ship; after it, the Complete Edition import
// is complete: 24,134 genuinely new entries over the 5,572 base, final
// catalog 29,706). Chunks 14–15 of the Complete Edition import
// (rabernethy/HotWheelsCompleteList — the Showcase catalog) add 2,862 new
// catalog entries:
//   chunk 14: 322 castings, 2,500 raw = 1,871 collapsed + 629
//     collapsed-away, 299 already represented, 1,572 new
//     (Subaru Brat … Tred Shredder; the chunk's last group is Tred
//     Shredder (casting HTB31, 1 raw row) but its single collapsed
//     variant was dropped as already-represented, so 0 Tred Shredder
//     rows are emitted in chunk 14 — the 6 emitted Tred Shredder
//     rows all land in chunk 15. (v99: the chunk also carried 8
//     raw-SKU display-name warts, the same wart class as the 51
//     already in v96 — the Ship 2 name cleanup cleaned all 8; the
//     keys are unchanged, see the keys section.)
//   chunk 15: 287 castings, 1,991 raw = 1,570 collapsed + 421
//     collapsed-away, 280 already represented, 1,290 new
//     (Tred Shredder … '98 Subaru Impreza WRX STi; the chunk's last
//     group is '98 Subaru Impreza WRX STi (casting JCP09, 2 rows)
//     but BOTH its collapsed variants were dropped as
//     already-represented — the base catalog already has "98 Subaru
//     Impreza WRX STI" and "1998 Subaru Impreza 22b STI Version" —
//     so 0 '98 Impreza rows are emitted in chunk 15.)
// Final catalog after chunks 1–15 is 29,706 entries (26,844 + 2,862).
// The CSV is ordered by chunk (chunk 1 = rows 1–1,731, chunk 2 =
// 1,732–3,433, chunk 3 = 3,434–5,182, chunk 4 = 5,183–6,788,
// chunk 5 = 6,789–8,418, chunk 6 = 8,419–9,816, chunk 7 =
// 9,817–11,281, chunk 8 = 11,282–13,004, chunk 9 = 13,005–14,627,
// chunk 10 = 14,628–16,192, chunk 11 = 16,193–17,899,
// chunk 12 = 17,900–19,702, chunk 13 = 19,703–21,272,
// chunk 14 = 21,273–22,844, chunk 15 = 22,845–24,134); the "new rows"
// below are rows 21,273–24,134. Neither chunk holds QA rows (the 2 QA
// rows sorted under Q in chunk 12 and were excluded there).
// Chunk 1 keeps its own suite (test-complete-edition-chunk-1.mjs, now
// run against the cumulative catalog); the owned-state diff + backup
// round-trip live there and cover all 24,134 import rows. This suite
// covers the delta.
//
// Per-chunk verification checklist (plan §9) covered here:
//   1. Row counts reconcile per chunk (raw = collapsed +
//      collapsed-away + QA; collapsed - already represented = new).
//      Plan §9's table has a typo for chunk 14 (it says 1,554 new);
//      the chunk table JSON says 1,572 and the generator agrees —
//      the JSON is right, same as the chunk-13 typo in v96.
//   2. A chunk-14/15 key each is a real, known key to the server:
//      marking one owned works and earns the normal +10 (proves the
//      new keys are live, not just text in catalog.ts). The full
//      seeded-book owned-state diff + backup round-trip is in the
//      chunk-1 suite.
//   3. Spot-checks: 5 deterministic entries per chunk (10 total)
//      opened in the real built client (title, series, year, color,
//      wheels render; search finds them by name and by series).
//   4. Key check: 0 collisions against the full existing key set
//      (re-run per chunk, cumulative — the generator fails the build
//      on duplicates anyway).
//   5. No duplicates: no two entries in the chunk share a display
//      signature (name, casting, series, year, color, wheels) —
//      except the ONE known same-signature pair, both in chunk 14:
//      two T-Bird Stocker castings (12404 vs 5900) sharing every
//      displayed field (see the "no duplicates" section).
//   6. Search feel at 29,706: the live section types a query and
//      reports the wall time until the filtered list settles (printed,
//      not graded — the phone estimate is what the ship report judges).
//      The live section also runs at 360px width (in addition to
//      390px) and checks the five sort modes' first tile against the
//      order computed from the real catalog (v97 perf patch check).
//   7. Perf patch (v97): the non-A–Z full-list sorts (series / new /
//      old / own / miss) are decorate-sort-undecorate, like the v95
//      A–Z sort — they used to recompute seriesRank / carYear / the
//      owned flag on every comparison (~170 ms VM for series at
//      29,706, ~510–850 ms phone est. — over the 150 ms grade).
//      The v96 A–Z memo (fullCatalogAz / fullGroupInfo) is still
//      pinned here too.
//
// Source checks + a small live harness (real server actions against a
// fresh in-memory SQLite DB, bun:sqlite + drizzle) + a live
// headless-Chromium check against the real built client. The live
// Chromium section needs a Chromium binary (CHROMIUM_PATH, or the
// Playwright cache) and a built client (client/dist-android); it skips
// cleanly without either. Exits non-zero if any check fails.
//
//   bun scripts/test-complete-edition-chunks-14-15.mjs

import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer as netCreateServer } from "node:net";
import { Database } from "bun:sqlite";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { Actions } from "../server/src/actions.ts";
import * as schema from "../server/src/schema.ts";
import { CATALOG, FILTERS, GAME_DLC_FILTERS, TAG_LEGEND } from "../server/src/catalog.ts";
import { CLEANUP_TABLE } from "./ce-name-cleanup.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const at = (...p) => join(root, ...p);
const read = (p) => readFileSync(at(...p), "utf8");
const has = (s, sub) => s.includes(sub);

let pass = 0;
let fail = 0;
const failures = [];
function check(name, ok, extra = "") {
  if (ok) {
    pass++;
    console.log(`  ok   ${name}`);
  } else {
    fail++;
    failures.push(name);
    console.log(`  FAIL ${name}${extra ? ` — ${extra}` : ""}`);
  }
}
function eq(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

// --- CSV (RFC 4180, same parser shape as scripts/gen-complete-edition.mjs) ---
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

const strip = (s) => (s || "").toLowerCase().replace(/[^a-z0-9]/g, "");

// Chunk-8/9/10 import rows, keyed by key, with details split into segments.
// Details format (gen-complete-edition.mjs): "year · series · color ·
// wheels · origin [· rarity] [· N variants]" — the first four segments
// are always year/series/color/wheels except for one known sparse row
// (see the "no duplicates" section).
const ceRows = parseCsv(read(["customize", "complete-edition.csv"]));
const ceHeader = ceRows[0] ?? [];
const ceData = ceRows.slice(1).map((r) => {
  const o = Object.fromEntries(ceHeader.map((h, i) => [h, r[i] ?? ""]));
  const segs = (o.details || "").split(" · ");
  return { name: o.name, tags: o.tags, details: o.details, key: o.key, segs };
});
const ceByKey = new Map(ceData.map((r) => [r.key, r]));

// --- source wiring ----------------------------------------------------------
console.log("source wiring");
{
  // New rows: everything after the 21,272 chunks 1–13 rows (CSV ordered
  // by chunk). Per-chunk slices: chunk 14 = rows 21,273–22,844,
  // chunk 15 = rows 22,845–24,134. Emitted rows follow source-CSV
  // order within a chunk, NOT alphabetical order, so the first/last
  // rows are not the chunk table's from/to casting names (those are
  // the first/last casting display names in sorted group order).
  const ceNew = ceData.slice(21272);
  const c14 = ceData.slice(21272, 22844);
  const c15 = ceData.slice(22844);
  check("catalog has 29,706 entries (26,844 + 2,862)", CATALOG.length === 29706, `got ${CATALOG.length}`);
  check("complete-edition.csv has 24,134 data rows (chunks 1–15)", ceData.length === 24134, `got ${ceData.length}`);
  check("chunks 14–15 add 2,862 new rows", ceNew.length === 2862, `got ${ceNew.length}`);
  check("chunk slices are 1,572 / 1,290 rows", c14.length === 1572 && c15.length === 1290, `${c14.length} / ${c15.length}`);
  check("CSV chunk boundaries are the sentinels (chunk 14 first/last, chunk 15 first/last)", c14[0]?.key === "jkw931thedarkknightbatmobile-jkw93-1" && c14[1571]?.key === "thedemon-6401-16" && c15[0]?.key === "visacashappracingbullsformulaoneteam-jkd79-1" && c15[1289]?.key === "twinmill-6258-7", `${c14[0]?.key} / ${c14[1571]?.key} / ${c15[0]?.key} / ${c15[1289]?.key}`);
  check("every new row has a name, details, and key", ceNew.every((r) => r.name.trim() !== "" && r.details.trim() !== "" && r.key.trim() !== ""));
  check("every new row's details start with a 4-digit year", ceNew.every((r) => /^\d{4}$/.test(r.segs[0] ?? "")), `${ceNew.filter((r) => !/^\d{4}$/.test(r.segs[0] ?? "")).length} rows fail`);
  check("every new row is present in the generated catalog", ceNew.every((r) => CATALOG.some((c) => c.k === r.key && c.n === r.name && (c.x ?? "") === r.details)), "a row's name/details differ from catalog.ts");
  check("no new row is a QA test row", !ceNew.some((r) => r.name.startsWith("QA_Playground")));
  const table = JSON.parse(read(["customize", "complete-edition-chunks.json"]));
  const [t14, t15] = [table[13], table[14]];
  check("chunk table chunk 14 is 322 castings", t14.castings === 322, `got ${t14.castings}`);
  check("chunk table chunk 14 reconciles: 2,500 raw = 1,871 collapsed + 629 collapsed-away (+ 0 QA)", t14.raw_rows === 2500 && t14.collapsed_variants === 1871 && t14.raw_rows - t14.collapsed_variants === 629, JSON.stringify(t14));
  check("chunk table chunk 14: 1,871 collapsed - 299 already represented = 1,572 new (plan §9's 1,554 is a typo — the JSON is right)", t14.collapsed_variants - t14.already_represented === 1572 && t14.new_entries === 1572, JSON.stringify(t14));
  check("chunk table chunk 15 is 287 castings", t15.castings === 287, `got ${t15.castings}`);
  check("chunk table chunk 15 reconciles: 1,991 raw = 1,570 collapsed + 421 collapsed-away (+ 0 QA)", t15.raw_rows === 1991 && t15.collapsed_variants === 1570 && t15.raw_rows - t15.collapsed_variants === 421, JSON.stringify(t15));
  check("chunk table chunk 15: 1,570 collapsed - 280 already represented = 1,290 new", t15.collapsed_variants - t15.already_represented === 1290 && t15.new_entries === 1290, JSON.stringify(t15));
  check("chunks 14–15 table new entries sum to 2,862 (1,572 + 1,290)", t14.new_entries + t15.new_entries === 2862, `${t14.new_entries + t15.new_entries}`);
  check("final import total: 24,134 new entries over the 5,572 base (29,706 - 5,572)", CATALOG.length - 5572 === 24134, `${CATALOG.length - 5572}`);
  check("gen-complete-edition.mjs derives already-represented from the base catalog, not catalog.ts", has(read(["scripts", "gen-complete-edition.mjs"]), "loadBaseNames") && has(read(["scripts", "gen-complete-edition.mjs"]), "cars.csv") && !/appNames = new Set\(CATALOG\.map/.test(read(["scripts", "gen-complete-edition.mjs"])));
  check("catalog.ts header says 29706-entry literal", has(read(["server", "src", "catalog.ts"]), "29706-entry literal"));
  check("build stamp is v99-2026-12-05-complete-edition-name-cleanup", has(read(["client", "src", "build-stamp.ts"]), "v99-2026-12-05-complete-edition-name-cleanup"));
  // Boundary accounting: the chunk table's from/to casting names are
  // the first/last groups in sorted order, but a boundary group can
  // emit 0 rows when its variants were already represented. Chunk
  // 14's last group is Tred Shredder (casting HTB31, 1 raw row) —
  // dropped, so chunk 14 emits 0 Tred Shredder rows and the 6
  // emitted Tred Shredder rows all land in chunk 15. Chunk 15's
  // last group is '98 Subaru Impreza WRX STi (casting JCP09, 2
  // rows: "'98 Subaru Impreza WRX STi" + "1998 Subaru Impreza
  // 22B-STi Version") — both dropped, so chunk 15 emits 0 '98
  // Impreza rows.
  check("chunk 14 contains Subaru Brat variants (9 rows)", c14.filter((r) => /subaru brat/i.test(r.name)).length === 9, `${c14.filter((r) => /subaru brat/i.test(r.name)).length}`);
  check("chunk 14 emits 0 Tred Shredder rows (HTB31 variant already represented)", c14.filter((r) => /tred shredder/i.test(r.name)).length === 0);
  check("chunk 15 emits 6 Tred Shredder rows", c15.filter((r) => /tred shredder/i.test(r.name)).length === 6, c15.filter((r) => /tred shredder/i.test(r.name)).map((r) => r.key).join(", "));
  check("chunk 15 emits 0 '98 Subaru Impreza WRX STi rows (both JCP09 variants already represented)", c15.filter((r) => /98 subaru impreza wrx sti/i.test(r.name)).length === 0);
  // The Settings importer's index already covers the full list
  // (29,039 collapsed variants) — it must still validate at v97:
  // same row count, same shape, 0 QA rows, and it must cover every
  // chunk 14–15 name (the index is the full list, not the catalog).
  {
    const idx = JSON.parse(read(["client", "src", "complete-edition-index.json"]));
    check("Settings importer index still has 29,039 rows (v 1)", idx.v === 1 && Array.isArray(idx.rows) && idx.rows.length === 29039, `v=${idx.v} rows=${idx.rows?.length}`);
    check("importer index rows are the 9-field shape [name, series, year, color, wheels, origin, rarity, variants, seg]", idx.rows.every((r) => Array.isArray(r) && r.length === 9 && typeof r[0] === "string" && typeof r[7] === "number"), "a row has the wrong shape");
    check("importer index has 0 QA rows", !idx.rows.some((r) => String(r[0]).startsWith("QA_Playground")));
    const idxNames = new Set(idx.rows.map((r) => String(r[0]).toLowerCase()));
    check("importer index covers every chunk 14–15 name", ceNew.every((r) => idxNames.has(r.name.toLowerCase())), `${ceNew.filter((r) => !idxNames.has(r.name.toLowerCase())).length} names missing`);
  }
}

// --- keys: pattern + distinctness + no collisions ---------------------------
console.log("keys");
{
  const ceNew = ceData.slice(21272);
  const c14 = ceData.slice(21272, 22844);
  const c15 = ceData.slice(22844);
  const keys = ceNew.map((r) => r.key);
  check("all 2,862 new import keys are distinct", new Set(keys).size === 2862, `got ${new Set(keys).size} distinct`);
  // Import key pattern (plan §7): strip(name)-sku-titlevariation, with
  // "-year" tiebreaker, or strip(name)-sku, or the -x<objectID[:8]>
  // fallback for rows with no sku. The sku is the source sku field
  // lowercased — and the source sku itself can carry punctuation
  // ("CHK68_X6999" on the Growler, "89388 & 47084", "65867-83",
  // "29633 29506", "GHD50, DTY11" on the chunk-11 Nerve Hammer, and
  // now "P6282 P7790" / "N3824 N1589" plus the space-carrying
  // "Big headlights" / "Small headlights" skus below), so the sku
  // part of the pattern allows the source's own spaces, "&", commas,
  // hyphens, and underscores.
  const keyRe = /^(?:x[a-z0-9]{8}|[a-z0-9][a-z0-9 &,\-_]*)(-\d+)?(-\d{4})?$/;
  // v99: keys are derived from the RAW (pre-cleanup) names — the display
  // name no longer matches the key prefix for cleaned rows ("The Dark
  // Knight Batmobile" vs key jkw931thedarkknightbatmobile-…). The
  // pattern check must use the raw name. A clean name can have several
  // raw names (79 clean names are fed by 2+ old names) — try each, and
  // always try the current name itself too (a row whose display name
  // was already clean has raw == current name, e.g. "Track Hammer").
  const reverseCleanup = {};
  for (const [raw, clean] of Object.entries(CLEANUP_TABLE)) (reverseCleanup[clean] ??= []).push(raw);
  const rawCandidates = (name) => [name, ...(reverseCleanup[name] ?? [])];
  const badPattern = ceNew.filter((r) => {
    return !rawCandidates(r.name).some((raw) => {
      const base = strip(raw);
      if (!r.key.startsWith(`${base}-`)) return false;
      return keyRe.test(r.key.slice(base.length + 1));
    });
  });
  check("every new import key matches the import key pattern", badPattern.length === 0, JSON.stringify(badPattern.slice(0, 3)));
  const punctuated = ceNew.filter((r) => /[ &,]/.test(r.key.slice(strip(r.name).length + 1)));
  check("the six punctuated-sku keys are the Subaru Impreza, the four Taurus Stocker headlights variants, and the VW New Beetle Cup", JSON.stringify(punctuated.map((r) => r.key).sort()) === JSON.stringify(["p6282p77901subaruimpreza-p6282 p7790-1", "bigheadlights2taurusstocker100-big headlights-2", "bigheadlights1taurusstocker100-big headlights-1", "smallheadlights2taurusstocker100-small headlights-2", "smallheadlights1taurusstocker100-small headlights-1", "n3824n15891volkswagennewbeetlecup-n3824 n1589-1"].sort()), JSON.stringify(punctuated.map((r) => r.key)));
  // The emitted names kept the SKU prefix on those six in v97: the titles
  // ("P6282 P7790_1 Subaru Impreza", "Big headlights_2 Taurus
  // Stocker (100%)", ...) carry a space inside the SKU token, which
  // defeats the SKU-prefix strip, so the display name was the whole
  // title. Display-name warts, kept as-is in v97 (same class as the
  // chunk-11 Nerve Hammer wart) — v99 cleaned them (plan §5): the six
  // now show their clean names, keys unchanged.
  check("the punctuated-sku entries show their clean names (v99 cleanup)", ceByKey.get("p6282p77901subaruimpreza-p6282 p7790-1")?.name === "Subaru Impreza" && ceByKey.get("bigheadlights2taurusstocker100-big headlights-2")?.name === "Big Headlights 2 Taurus Stocker (100%)" && c14.some((r) => r.key === "p6282p77901subaruimpreza-p6282 p7790-1") && c14.some((r) => r.key === "bigheadlights2taurusstocker100-big headlights-2"), JSON.stringify([ceByKey.get("p6282p77901subaruimpreza-p6282 p7790-1")?.name, ceByKey.get("bigheadlights2taurusstocker100-big headlights-2")?.name]));
  // The 8 raw-SKU display-name warts: titles whose SKU prefix is
  // underscore-joined to the name ("JKW93_1_The Dark Knight
  // Batmobile", "JKX85_1_SUBARU BRAT", ...), so castname's regex —
  // which needs a space after the prefix — leaves the name raw. Same
  // wart class as the 51 already in v96. v99 cleaned all 8 (plan §5):
  // zero raw-SKU warts remain, and the 8 keys now carry clean names.
  const warts = ceNew.filter((r) => /^[A-Z0-9]+_\d+_/.test(r.name));
  check("zero raw-SKU display-name warts in chunks 14–15 after the v99 cleanup", warts.length === 0, warts.map((r) => r.name).join(" | "));
  const WART_CLEAN = {
    "jkw931thedarkknightbatmobile-jkw93-1": "The Dark Knight Batmobile",
    "jkx851subarubrat-jkx85-1": "Subaru Brat",
    "jjh821trackripper-jjh82-1": "Track Ripper",
    "jkx591subaruwrxsti-jkx59-1": "Subaru WRX STI",
    "jkx981volkswagensp2-jkx98-1": "Volkswagen SP2",
    "jkx931volvo850estate-jkx93-1": "Volvo 850 Estate",
    "jky351volkswagenclassicbug-jky35-1": 'Volkswagen "Classic Bug"',
    "jky511twinmilliii-jky51-1": "Twin Mill III",
  };
  check("the 8 former warts now carry clean names (keys unchanged)", Object.entries(WART_CLEAN).every(([key, want]) => ceByKey.get(key)?.name === want), JSON.stringify(Object.entries(WART_CLEAN).filter(([key, want]) => ceByKey.get(key)?.name !== want).map(([key]) => [key, ceByKey.get(key)?.name])));
  const fb = (rs) => rs.filter((r) => /^x[a-z0-9]{8}$/.test(r.key.slice(strip(r.name).length + 1))).length;
  check("the -x<objectID[:8]> fallback counts are 7 / 12 per chunk", fb(c14) === 7 && fb(c15) === 12, `${fb(c14)} / ${fb(c15)}`);
  const catalogKeys = CATALOG.map((c) => c.k);
  check("all 29,706 catalog keys are distinct", new Set(catalogKeys).size === 29706, `got ${new Set(catalogKeys).size} distinct`);
  // The v96 key space = catalog keys that are not new import rows
  // (5,572 pre-existing + 21,272 chunks 1–13 = 26,844).
  const newKeys = new Set(keys);
  const v96Keys = new Set(catalogKeys.filter((k) => !newKeys.has(k)));
  check("v96 key space is 26,844 keys", v96Keys.size === 26844, `got ${v96Keys.size}`);
  check("no new import key collides with the v96 key space", ceNew.every((r) => !v96Keys.has(r.key)));
  const oldChunksKeys = new Set(ceData.slice(0, 21272).map((r) => r.key));
  check("no new key is a chunks 1–13 key", ceNew.every((r) => !oldChunksKeys.has(r.key)));
  check("no new import key is a bare strip(name) (the old fallback) reused by a v96 entry", ceNew.every((r) => r.key !== strip(r.name) || !v96Keys.has(r.key)));
}

// --- no duplicates: display signature ---------------------------------------
console.log("no duplicates");
{
  // Display signature: name + year + series + color + wheels, derived
  // from each emitted row's details. The " · N variants" suffix and
  // origin/rarity segments are NOT part of the signature.
  const sig = (r) => [r.name, r.segs[0], r.segs[1], r.segs[2], r.segs[3]].join(" | ");
  const ceNew = ceData.slice(21272);
  const c14 = ceData.slice(21272, 22844);
  const c15 = ceData.slice(22844);
  const seen = new Map();
  const dupes = [];
  for (const r of ceNew) {
    const s = sig(r);
    if (seen.has(s)) dupes.push([seen.get(s), r]);
    else seen.set(s, r);
  }
  // Chunks 14–15 have exactly ONE same-signature pair — and it is a
  // genuinely different pair of castings sharing every displayed
  // field, not a collapse miss: the collapse key includes the
  // casting, and the source lists the car under two casting numbers
  // (a Showcase data conflict). Both members are in chunk 14:
  // T-Bird Stocker casting 12404 ("13366_2", Track System 5-Pack
  // (1995), 1995, Unpainted, UH Ultra Hots) vs casting 5900
  // ("13366_17", same series/year/color/wheels). Both are kept.
  check("exactly one same-signature pair in the new rows (both in chunk 14)", dupes.length === 1 && dupes.filter(([a]) => c14.some((r) => r.key === a.key)).length === 1, JSON.stringify(dupes.map(([a, b]) => [a.key, b.key])));
  check("the pair is the T-Bird Stocker (castings 12404 vs 5900)", JSON.stringify(dupes.map(([a, b]) => [a.key, b.key])) === JSON.stringify([["tbirdstocker-13366-2", "tbirdstocker-13366-17"]]), JSON.stringify(dupes.map(([a, b]) => [a.key, b.key])));
  check("both T-Bird Stocker pair members sit in the chunk-14 slice", ["tbirdstocker-13366-2", "tbirdstocker-13366-17"].every((k) => c14.some((r) => r.key === k)) && !c15.some((r) => ["tbirdstocker-13366-2", "tbirdstocker-13366-17"].includes(r.key)));
  const collCount = (rs) => rs.filter((r) => /· \d+ variants$/.test(r.details)).length;
  check("collapsed entries carry a '· N variants' count (195 / 156 per chunk)", collCount(c14) === 195 && collCount(c15) === 156, `${collCount(c14)} / ${collCount(c15)}`);
  const sharedCount = (rs) => {
    const names = new Map();
    for (const r of rs) names.set(r.name, (names.get(r.name) ?? 0) + 1);
    return [...names.entries()].filter(([, n]) => n > 1);
  };
  // Rows sharing a name differ in signature — except the one known
  // chunk-14 pair above (T-Bird Stocker), which shares a name AND a
  // signature because the source lists it under two casting numbers.
  const allowedDupNames = new Set(["T-Bird Stocker"]);
  check("rows sharing a name differ in signature (174 / 146 shared names), except the known chunk-14 pair", [c14, c15].every((rs, ci) => {
    const shared = sharedCount(rs);
    return shared.every(([n]) => {
      if (ci === 0 && allowedDupNames.has(n)) return true;
      return new Set(rs.filter((r) => r.name === n).map(sig)).size === rs.filter((r) => r.name === n).length;
    });
  }), `${sharedCount(c14).length} / ${sharedCount(c15).length} shared names`);
  // The details line is NOT a unique identifier: 90 groups of new
  // rows share one exact details string across different names
  // (multi-pack siblings share year/series/color/wheels, or the source
  // leaves color/wheels blank on several rows of one release). That is
  // why the collapse key includes the name, and why the live
  // spot-checks below are picked unambiguous (see the guard next to
  // SPOTS): a details-only finder cannot tell such siblings apart —
  // the live finder now matches name AND details, so such twins can
  // no longer open the wrong car.
  {
    const byDetails = new Map();
    for (const r of ceNew) {
      const l = byDetails.get(r.details) ?? [];
      l.push(r);
      byDetails.set(r.details, l);
    }
    const crossName = [...byDetails.values()].filter((l) => l.length > 1 && new Set(l.map((r) => r.name)).size > 1);
    check("90 cross-name groups share one exact details line in the new rows (multi-pack siblings — expected, not duplicates)", crossName.length === 90, `got ${crossName.length}`);
  }
  // details have 3 segments instead of 4+ on exactly thirteen new
  // rows: the source leaves color/wheels (or the series) blank on
  // them, and the JSON has nothing to backfill. Every other new row
  // has >= 4. Split: 9 in chunk 14, 4 in chunk 15.
  check("every new row's details have >= 3 segments", ceNew.every((r) => r.segs.length >= 3), `${ceNew.filter((r) => r.segs.length < 3).length} rows fail`);
  check("the thirteen <4-segment rows are the known sparse-source rows (9 / 4 per chunk)", JSON.stringify(ceNew.filter((r) => r.segs.length < 4).map((r) => r.key).sort()) === JSON.stringify(["tiefighter-drx09-1", "supervan-x8322-1", "tbucket-w4648-6", "casacristo50003pack-m5928-2", "bigheadlights2taurusstocker100-big headlights-2", "bigheadlights1taurusstocker100-big headlights-1", "smallheadlights2taurusstocker100-small headlights-2", "taurusstocker100-27842-1", "smallheadlights1taurusstocker100-small headlights-1", "twinmill-frn35-1", "zotic-x1111-2", "09auditts-r8480-2", "twinmill-6258-8"].sort()), JSON.stringify(ceNew.filter((r) => r.segs.length < 4).map((r) => r.key)));
  check("the chunk-14 sparse rows sit in the chunk-14 slice", ["tiefighter-drx09-1", "supervan-x8322-1", "tbucket-w4648-6", "casacristo50003pack-m5928-2", "bigheadlights2taurusstocker100-big headlights-2", "bigheadlights1taurusstocker100-big headlights-1", "smallheadlights2taurusstocker100-small headlights-2", "taurusstocker100-27842-1", "smallheadlights1taurusstocker100-small headlights-1"].every((k) => c14.some((r) => r.key === k)) && !c15.some((r) => ["tiefighter-drx09-1", "supervan-x8322-1", "tbucket-w4648-6", "casacristo50003pack-m5928-2", "bigheadlights2taurusstocker100-big headlights-2", "bigheadlights1taurusstocker100-big headlights-1", "smallheadlights2taurusstocker100-small headlights-2", "taurusstocker100-27842-1", "smallheadlights1taurusstocker100-small headlights-1"].includes(r.key)));
  check("the chunk-15 sparse rows sit in the chunk-15 slice", ["twinmill-frn35-1", "zotic-x1111-2", "09auditts-r8480-2", "twinmill-6258-8"].every((k) => c15.some((r) => r.key === k)));
  check("the sparse rows' details are the expected 3 segments", ceByKey.get("tiefighter-drx09-1")?.details === "2016 · Star Wars Starships 2016 · Light Blue" && ceByKey.get("supervan-x8322-1")?.details === "2013 · 2013 Pop Culture The Muppets · Thailand" && ceByKey.get("twinmill-6258-8")?.details === "1998 · Toy Fair · Black", JSON.stringify([ceByKey.get("tiefighter-drx09-1")?.details, ceByKey.get("supervan-x8322-1")?.details, ceByKey.get("twinmill-6258-8")?.details]));
  // Non-car rows: ZERO in this ship. Six blank-casting singletons
  // sort into chunks 14–15 (chunk 14: Suppdog Hauler, TIE Avenger,
  // TIE Interceptor; chunk 15: U-Wing, X-Wing Fighter, Y-Wing
  // Fighter — all 2025 Star Wars Starships Select 2025 except the
  // 2011 Suppdog Hauler), but every one of them was an
  // already-represented drop (the base catalog already has those
  // names), so no blank-casting row is emitted. The starship names
  // that DO appear in the new rows are casting rows, not the blank
  // singletons: TIE Interceptor (HMH95, DML96), X-Wing Fighter
  // (FGX75, FND16, DHH82, DPV26), Y-Wing Fighter (FBB39, DXX94).
  check("no emitted row is named exactly Suppdog Hauler, TIE Avenger, or U-Wing (the blank singletons with no casting row of the name)", !ceNew.some((r) => ["suppdog hauler", "tie avenger", "u-wing"].includes(r.name.toLowerCase())));
  check("no emitted row carries the blank singletons' 2025 Star Wars Starships Select 2025 details", !ceNew.some((r) => r.details.startsWith("2025 · Star Wars Starships Select 2025")));
  check("the emitted TIE Interceptor rows are the casting rows (HMH95, DML96)", ["tieinterceptor-hmh95-2", "tieinterceptor-dml96-3"].every((k) => ceByKey.has(k)) && ceByKey.get("tieinterceptor-hmh95-2")?.details === "2023 · Star Wars Starships Select 2023 · Blue · China", JSON.stringify(["tieinterceptor-hmh95-2", "tieinterceptor-dml96-3"].map((k) => ceByKey.get(k)?.details)));
  check("the emitted X-Wing / Y-Wing Fighter rows are the casting rows", ["xwingfighter-fgx75-1", "xwingfighter-fnd16-1", "xwingfighter-dhh82-1", "xwingfighter-dpv26-1", "ywingfighter-fbb39-1", "ywingfighter-dxx94-1"].every((k) => ceByKey.has(k)), JSON.stringify(["xwingfighter-fgx75-1", "xwingfighter-fnd16-1", "xwingfighter-dhh82-1", "xwingfighter-dpv26-1", "ywingfighter-fbb39-1", "ywingfighter-dxx94-1"].filter((k) => !ceByKey.has(k))));
}

// --- perf patch (v95): cached group/sort keys + decorate-sort --------
// The patch (App.tsx): `castingGroupKey` / `sortKey` are pure functions
// of the name, and the Cars list used to recompute them once per car per
// keystroke — and once per comparison inside the A–Z sort, O(n log n)
// regex chains. Measured before the patch (exact app cycle, Bun, real
// 26,844-entry v96 catalog): the empty-query cycle was ~241 ms, ~196 ms of
// it inside the sort comparator. After: ~31 ms with the identical
// order. This section pins both halves: the patch is present in the
// source, and the decorated A–Z order equals the old comparator's
// order on the real catalog while the empty-query cycle stays under
// the 150 ms search grade (VM; phone runs 3–5x slower at this string
// work, so ~31 ms VM is ~95–155 ms on the phone for the worst case).
console.log("perf patch");
{
  const app = read(["client", "src", "App.tsx"]);
  check("App.tsx caches the group key per name (castingGroupKeyCached)", has(app, "function castingGroupKeyCached") && has(app, "groupKeyCache"));
  check("App.tsx caches the sort key per name (sortKeyCached)", has(app, "function sortKeyCached") && has(app, "sortKeyCache"));
  check("App.tsx A–Z order is decorate-sort-undecorate (sortAz)", has(app, "const sortAz = (cars: DisplayCar[])") && has(app, "decorated.sort"));
  check("App.tsx groupInfo finds the shortest member by linear scan", has(app, "linear scan, not") && has(app, "let shortest = members[0]!"));
  check("App.tsx no longer has a compareAz comparator", !/const compareAz = /.test(app) && !/\.sort\(compareAz\)/.test(app));
  // Replicate both orders over the real catalog: the old comparator
  // (three regexes + squash per call) and the patch's decorated sort.
  // They must agree exactly, and the decorated cycle must be fast.
  const squash = (s) => (s || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const castingBase = (n) =>
    n.replace(/^(19|20)\d\d\s+/, "").replace(/\s*\([^)]*\)\s*$/, "").replace(/\s+(II|III|IV|V|2|3|4|5)$/, "");
  const gk = (n) => squash(castingBase(n));
  const sk = (n) => n.replace(/^[^A-Za-z0-9]+/, "").toLowerCase();
  const compareCars = (a, b) => {
    const x = sk(a.n);
    const y = sk(b.n);
    const dx = /^\d/.test(x);
    const dy = /^\d/.test(y);
    if (dx !== dy) return dx ? -1 : 1;
    return x < y ? -1 : x > y ? 1 : 0;
  };
  const gkCache = new Map();
  const gkCached = (n) => {
    let k = gkCache.get(n);
    if (k === undefined) { k = gk(n); gkCache.set(n, k); }
    return k;
  };
  const skCache = new Map();
  const skCached = (n) => {
    let k = skCache.get(n);
    if (k === undefined) { k = sk(n); skCache.set(n, k); }
    return k;
  };
  const groupInfo = (() => {
    const byGroup = new Map();
    for (const car of CATALOG) {
      const key = gkCached(car.n);
      const members = byGroup.get(key) ?? [];
      members.push(car);
      byGroup.set(key, members);
    }
    const info = new Map();
    for (const members of byGroup.values()) {
      if (members.length < 2) continue;
      let shortest = members[0];
      for (let i = 1; i < members.length; i++) {
        const m = members[i];
        if (m.n.length < shortest.n.length || (m.n.length === shortest.n.length && compareCars(m, shortest) < 0)) shortest = m;
      }
      const base = castingBase(shortest.n);
      for (const m of members) info.set(m.k, { base, size: members.length });
    }
    return info;
  })();
  const compareAz = (a, b) => {
    const ka = groupInfo.has(a.k) ? gk(a.n) : sk(a.n);
    const kb = groupInfo.has(b.k) ? gk(b.n) : sk(b.n);
    const da = /^\d/.test(ka);
    const db = /^\d/.test(kb);
    if (da !== db) return da ? -1 : 1;
    if (ka !== kb) return ka < kb ? -1 : 1;
    return compareCars(a, b);
  };
  const sortAz = (cars) => {
    const decorated = cars.map((car) => {
      const primary = groupInfo.has(car.k) ? gkCached(car.n) : skCached(car.n);
      return [(/^\d/.test(primary) ? "0" : "1") + primary, skCached(car.n), car];
    });
    decorated.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0));
    return decorated.map((d) => d[2]);
  };
  const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
  const time5 = (fn) => {
    const ts = [];
    for (let i = 0; i < 5; i++) { const t0 = performance.now(); fn(); ts.push(performance.now() - t0); }
    return median(ts);
  };
  const oldOrder = [...CATALOG].sort(compareAz).map((c) => c.k);
  const newOrder = sortAz(CATALOG).map((c) => c.k);
  check("decorated A–Z order equals the old compareAz order on all 29,706 cars", eq(oldOrder, newOrder), `${oldOrder.length} vs ${newOrder.length} keys`);
  const cycleMs = time5(() => sortAz(CATALOG));
  console.log(`  empty-query A–Z sort (decorated, median of 5): ${cycleMs.toFixed(1)} ms`);
  check("empty-query A–Z sort is under the 150 ms search grade (VM)", cycleMs < 150, `${cycleMs.toFixed(1)} ms`);
  // (v96 perf patch) The full-catalog A–Z order is memoized: the app
  // builds the grouping + A–Z order once per catalog and the
  // empty-query cycle reuses it instead of re-sorting 29,706 cars per
  // keystroke. The memo must be present in the source, must produce
  // the same order as the fresh sort, and the memoized cycle (filter
  // pass + short-circuit) must be ~free. Measured before the patch
  // (VM, 26,844 catalog): empty-query group+sort ~41–43 ms (~122–129 ms
  // at 3x phone, ~203–215 ms at pessimistic 5x — over the grade at
  // 5x). After: ~0.5 ms VM (~1–2 ms phone).
  check("App.tsx memoizes the full-catalog A–Z order (fullCatalogAz)", has(app, "const fullCatalogAz = useMemo") && has(app, "sortAzWith(props.all, fullGroupInfo)"));
  check("App.tsx memoizes the full-catalog grouping (fullGroupInfo)", has(app, "const fullGroupInfo = useMemo") && has(app, "buildGroupInfo(props.all)"));
  check("App.tsx reuses the full-catalog grouping when the filter yields the whole catalog", has(app, "if (filtered.length === props.all.length) return fullGroupInfo;"));
  check("App.tsx reuses the full-catalog A–Z order when the filter yields the whole catalog", has(app, 'if (sort === "az" && filtered.length === props.all.length) return fullCatalogAz;'));
  check("App.tsx factored the grouping into buildGroupInfo and the sort into sortAzWith", has(app, "function buildGroupInfo(cars: DisplayCar[])") && has(app, "function sortAzWith(cars: DisplayCar[], groupInfo:"));
  // The test's local sortAz closes over the full-catalog groupInfo
  // built above, so sortAz(CATALOG) IS the memoized full-catalog
  // order — the memo just reuses that array instead of rebuilding it.
  const fullAz = sortAz(CATALOG);
  const memoCycleMs = time5(() => {
    const filtered = CATALOG.filter(() => true);
    return filtered.length === CATALOG.length ? fullAz : sortAz(filtered);
  });
  console.log(`  empty-query cycle, memoized (median of 5): ${memoCycleMs.toFixed(1)} ms`);
  check("memoized A–Z order equals the old compareAz order on all 29,706 cars", eq(fullAz.map((c) => c.k), oldOrder), `${fullAz.length} vs ${oldOrder.length} keys`);
  check("memoized empty-query cycle is under 10 ms (VM)", memoCycleMs < 10, `${memoCycleMs.toFixed(1)} ms`);
  // (v97 perf patch) The non-A–Z full-list sorts are
  // decorate-sort-undecorate, like the v95 A–Z sort. Before the
  // patch the "series" / "new" / "old" / "own" / "miss" sorts
  // recomputed seriesRank / carYear / the owned flag on every
  // comparison — O(n log n) tag scans the A–Z memo never covered.
  // Measured before the patch at 29,706 (exact app cycle, Bun,
  // median of 5): series ~170 ms VM (~510–850 ms phone est.), new
  // ~126 ms, old ~123 ms, own/miss ~41 ms — all over the 150 ms
  // search grade at the pessimistic 5x phone factor. After: each
  // mode computes its rank / year / owned flag once per car, sorts
  // precomputed tuples, and lands at ~18–25 ms VM (~55–125 ms
  // phone est.). The patch must be present in the source, must
  // produce the identical order to the old comparators on the real
  // catalog, and every mode's decorated cycle must be under grade.
  check("App.tsx has the v97 sort helpers (sortBySeries / sortByYear / sortByOwned)", has(app, "function sortBySeries(cars: DisplayCar[])") && has(app, "function sortByYear(cars: DisplayCar[], newestFirst: boolean)") && has(app, "function sortByOwned(cars: DisplayCar[], stateMap: Map<string, CarState>, ownedFirst: boolean)"));
  // v99 (overhaul plan §6.5 option 1): `ordered` no longer calls the
  // v97 helpers on the filtered list — it derives the filtered order
  // from memoized full-catalog orders (fullCatalogSeries / New / Old /
  // Own / Miss), so a typed query pays O(n) Set lookups instead of an
  // O(m log m) sort of its hits. The helpers themselves are unchanged
  // (they build the memos now), and own/miss memos key on stateMap.
  check("App.tsx has the v99 full-catalog memos (series/new/old/own/miss)", has(app, "const fullCatalogSeries = useMemo(() => sortBySeries(props.all), [props.all]);") && has(app, "const fullCatalogNew = useMemo(() => sortByYear(props.all, true), [props.all]);") && has(app, "const fullCatalogOld = useMemo(() => sortByYear(props.all, false), [props.all]);") && has(app, "const fullCatalogOwn = useMemo(") && has(app, "const fullCatalogMiss = useMemo("));
  check("App.tsx own/miss memos key on stateMap", has(app, "[props.all, props.stateMap],") && has(app, "sortByOwned(props.all, props.stateMap, true)") && has(app, "sortByOwned(props.all, props.stateMap, false)"));
  check("App.tsx ordered derives filtered orders from the memos", has(app, 'if (sort === "series") return deriveOrdered(fullCatalogSeries);') && has(app, 'if (sort === "new") return deriveOrdered(fullCatalogNew);') && has(app, 'if (sort === "old") return deriveOrdered(fullCatalogOld);') && has(app, 'if (sort === "own") return deriveOrdered(fullCatalogOwn);') && has(app, 'if (sort === "miss") return deriveOrdered(fullCatalogMiss);'));
  check("App.tsx no longer sorts series/new/old/own/miss with inline comparators", !/\[...filtered\]\.sort\(\(a, b\) =>/.test(app));
  {
    // App's seriesRank / carYear (App.tsx:399,505), replicated exactly.
    const YEAR_CODES = "abcdefghijklm".split("");
    const carYear = (tags) => {
      for (const code of YEAR_CODES) if (tags.includes(code)) return 2015 + YEAR_CODES.indexOf(code);
      return null;
    };
    const seriesRank = (car) => {
      const t = car.t;
      if (t.includes("1")) return [0, 0];
      if (t.includes("2")) return [1, 0];
      if (t.includes("R")) return [2, 0];
      if (t.includes("D")) return [3, 0];
      const year = carYear(t);
      if (year !== null) return [4, year];
      if (t.includes("S")) return [5, 0];
      if (t.includes("F")) return [6, 0];
      if (t.includes("X")) return [7, 0];
      return [8, 0];
    };
    const stateMap = new Map(); // all-unowned: comparator cost is the same shape as owned
    const oldCmps = {
      series: (a, b) => { const [ra, ya] = seriesRank(a); const [rb, yb] = seriesRank(b); return ra - rb || ya - yb || compareCars(a, b); },
      new: (a, b) => (carYear(b.t) ?? 0) - (carYear(a.t) ?? 0) || compareCars(a, b),
      old: (a, b) => (carYear(a.t) ?? 9999) - (carYear(b.t) ?? 9999) || compareCars(a, b),
      own: (a, b) => Number(stateMap.get(b.k)?.owned ?? false) - Number(stateMap.get(a.k)?.owned ?? false) || compareCars(a, b),
      miss: (a, b) => Number(stateMap.get(a.k)?.owned ?? false) - Number(stateMap.get(b.k)?.owned ?? false) || compareCars(a, b),
    };
    // The v97 helpers, replicated exactly (same tuple shapes as App.tsx).
    const sortBySeries = (cars) => {
      const d = cars.map((car) => { const [r, y] = seriesRank(car); return [r, y, skCached(car.n), car]; });
      d.sort((a, b) => a[0] - b[0] || a[1] - b[1] || (a[2] < b[2] ? -1 : a[2] > b[2] ? 1 : 0));
      return d.map((x) => x[3]);
    };
    const sortByYear = (cars, newestFirst) => {
      const fallback = newestFirst ? 0 : 9999;
      const d = cars.map((car) => [carYear(car.t) ?? fallback, skCached(car.n), car]);
      d.sort((a, b) => (newestFirst ? b[0] - a[0] : a[0] - b[0]) || (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0));
      return d.map((x) => x[2]);
    };
    const sortByOwned = (cars, ownedFirst) => {
      const d = cars.map((car) => [Number(stateMap.get(car.k)?.owned ?? false), skCached(car.n), car]);
      d.sort((a, b) => (ownedFirst ? b[0] - a[0] : a[0] - b[0]) || (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0));
      return d.map((x) => x[2]);
    };
    const newSorts = {
      series: (cars) => sortBySeries(cars),
      new: (cars) => sortByYear(cars, true),
      old: (cars) => sortByYear(cars, false),
      own: (cars) => sortByOwned(cars, true),
      miss: (cars) => sortByOwned(cars, false),
    };
    for (const mode of Object.keys(oldCmps)) {
      const oldKeys = [...CATALOG].sort(oldCmps[mode]).map((c) => c.k);
      const newKeys = newSorts[mode](CATALOG).map((c) => c.k);
      check(`decorated "${mode}" order equals the old comparator order on all 29,706 cars`, eq(oldKeys, newKeys), `${oldKeys.length} vs ${newKeys.length} keys`);
      const ms = time5(() => newSorts[mode](CATALOG));
      console.log(`  empty-query sort "${mode}" (decorated, median of 5): ${ms.toFixed(1)} ms VM | phone est 3x: ${(ms * 3).toFixed(0)} ms, 5x: ${(ms * 5).toFixed(0)} ms`);
      check(`decorated "${mode}" cycle is under the 150 ms search grade at the pessimistic 5x phone factor (VM)`, ms * 5 < 150, `${ms.toFixed(1)} ms VM -> ${(ms * 5).toFixed(0)} ms at 5x`);
    }
  }
}

// --- typed-query cycles at 29,706 (v99 / overhaul plan §6.4) ----------------
// The unmeasured worst case: "20" in series sort. The plan's probe said
// 24,729 matches; the app's REAL haystack (name + details + tag-legend
// labels + filter labels + DLC labels, App.tsx carSearchHaystack — the
// year legend adds e.g. "2020" for a 2020-tagged car) matches 25,057 on
// this catalog, so 25,057 is the worst case measured here. The cycle is
// the app's per-keystroke work with the actual memo path: filter over
// the WARM haystack cache + fresh buildGroupInfo(filtered) + derive
// from the memoized full-catalog series order (v99, plan §6.5 option 1)
// + the search auto-expand pass. Medians of 5.
console.log("typed-query cycles (series sort, median of 5)");
{
  const median5 = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
  const time5 = (fn) => {
    const ts = [];
    for (let i = 0; i < 5; i++) { const t0 = performance.now(); fn(); ts.push(performance.now() - t0); }
    return median5(ts);
  };
  // carSearchHaystack + carMatchesFilter, replicated exactly from App.tsx.
  const FILTER_LABEL_BY_CODE = new Map(FILTERS);
  const carMatchesFilter = (car, code) => { for (const ch of code) if (!car.t.includes(ch)) return false; return true; };
  const haystackOf = (car) => {
    const parts = [car.n, car.x ?? ""];
    for (const ch of car.t) {
      const leg = TAG_LEGEND[ch];
      if (leg) parts.push(leg[0]);
      const fl = FILTER_LABEL_BY_CODE.get(ch);
      if (fl) parts.push(fl);
    }
    for (const dlcCode of Object.values(GAME_DLC_FILTERS)) {
      if (carMatchesFilter(car, dlcCode)) {
        const dlcLabel = FILTER_LABEL_BY_CODE.get(dlcCode);
        if (dlcLabel) parts.push(dlcLabel);
      }
    }
    return parts.join(" ").toLowerCase();
  };
  // Grouping + series sort, same shapes as the A–Z / v97 blocks above.
  const squash = (s) => (s || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const castingBase = (n) => n.replace(/^(19|20)\d\d\s+/, "").replace(/\s*\([^)]*\)\s*$/, "").replace(/\s+(II|III|IV|V|2|3|4|5)$/, "");
  const gkCache = new Map();
  const gk = (n) => { let k = gkCache.get(n); if (k === undefined) { k = squash(castingBase(n)); gkCache.set(n, k); } return k; };
  const skCache = new Map();
  const sk = (n) => { let k = skCache.get(n); if (k === undefined) { k = n.replace(/^[^A-Za-z0-9]+/, "").toLowerCase(); skCache.set(n, k); } return k; };
  const buildGroupInfo = (cars) => {
    const byGroup = new Map();
    for (const car of cars) {
      const key = gk(car.n);
      const m = byGroup.get(key) ?? [];
      m.push(car);
      byGroup.set(key, m);
    }
    const info = new Map();
    for (const members of byGroup.values()) {
      if (members.length < 2) continue;
      let shortest = members[0];
      for (let i = 1; i < members.length; i++) {
        const m = members[i];
        if (m.n.length < shortest.n.length) shortest = m;
      }
      const base = castingBase(shortest.n);
      for (const m of members) info.set(m.k, { base, size: members.length });
    }
    return info;
  };
  const YEAR_CODES = "abcdefghijklm".split("");
  const carYear = (tags) => {
    for (const code of YEAR_CODES) if (tags.includes(code)) return 2015 + YEAR_CODES.indexOf(code);
    return null;
  };
  const seriesRank = (car) => {
    const t = car.t;
    if (t.includes("1")) return [0, 0];
    if (t.includes("2")) return [1, 0];
    if (t.includes("R")) return [2, 0];
    if (t.includes("D")) return [3, 0];
    const year = carYear(t);
    if (year !== null) return [4, year];
    if (t.includes("S")) return [5, 0];
    if (t.includes("F")) return [6, 0];
    if (t.includes("X")) return [7, 0];
    return [8, 0];
  };
  const sortBySeries = (cars) => {
    const d = cars.map((car) => { const [r, y] = seriesRank(car); return [r, y, sk(car.n), car]; });
    d.sort((a, b) => a[0] - b[0] || a[1] - b[1] || (a[2] < b[2] ? -1 : a[2] > b[2] ? 1 : 0));
    return d.map((x) => x[3]);
  };

  // Haystack cold build: every car's haystack built once, fresh cache.
  // (The app builds them lazily per car and caches in a WeakMap, so this
  // one-time cost is spread across the first searches, not paid per keystroke.)
  const tCold0 = performance.now();
  const haystacks = CATALOG.map(haystackOf);
  const coldMs = performance.now() - tCold0;
  console.log(`  haystack cold build (all 29,706 cars, one pass): ${coldMs.toFixed(1)} ms`);
  check("haystack cold build is under 150 ms (VM)", coldMs < 150, `${coldMs.toFixed(1)} ms`);

  // Known-set build: the importer's "Already in catalog" set
  // (CeImportPanel.tsx:70 — new Set(CATALOG.map(c => squash(c.n)))).
  let knownSize = 0;
  const knownMs = time5(() => {
    const known = new Set(CATALOG.map((c) => squash(c.n)));
    knownSize = known.size;
    return known;
  });
  console.log(`  known-set build (median of 5): ${knownMs.toFixed(1)} ms | ${knownSize} distinct squashed names`);
  check("known-set build is under 150 ms (VM)", knownMs < 150, `${knownMs.toFixed(1)} ms`);
  check("known-set has 5,946 distinct squashed names", knownSize === 5946, `got ${knownSize}`);

  // Typed-query cycles in series sort (the worst-case mode).
  // v99: the app derives the filtered order from the memoized
  // full-catalog series order (fullCatalogSeries, plan §6.5 option 1)
  // instead of re-sorting the hits — the memo is built once, outside
  // the timed cycle, exactly like the app's useMemo. Before the patch
  // this cycle was a fresh sortBySeries(filtered) per keystroke.
  const fullSeries = sortBySeries(CATALOG);
  const deriveOrdered = (filtered) => {
    const keys = new Set(filtered.map((c) => c.k));
    return fullSeries.filter((c) => keys.has(c.k));
  };
  // Deriving preserves the order exactly (filtering a sorted list).
  const twentyFiltered = CATALOG.filter((c, i) => haystacks[i].includes("20"));
  check("derive-from-memo order equals the fresh series sort on the 25,057 \"20\" hits",
    JSON.stringify(deriveOrdered(twentyFiltered).map((c) => c.k)) === JSON.stringify(sortBySeries(twentyFiltered).map((c) => c.k)));
  const cycleFor = (q) => {
    const idxs = [];
    for (let i = 0; i < CATALOG.length; i++) if (haystacks[i].includes(q)) idxs.push(i);
    const filtered = idxs.map((i) => CATALOG[i]);
    const groupInfo = buildGroupInfo(filtered);
    const ordered = deriveOrdered(filtered);
    // Search auto-expand pass (App.tsx searchExpandedGroups): one pass
    // over the filtered list. (Every filtered car already passed the
    // haystack check, so the app's re-check inside the pass is a no-op
    // here — same resulting set.)
    const sq = squash(q);
    const expanded = new Set();
    for (const car of filtered) {
      const g = groupInfo.get(car.k);
      if (!g) continue;
      if (sq && squash(g.base).includes(sq)) continue;
      expanded.add(gk(car.n));
    }
    return { filtered, ordered, expanded };
  };
  const hitCount = (q) => CATALOG.filter((c, i) => haystacks[i].includes(q)).length;
  check('"20" matches 25,057 cars (the worst case; plan probe said 24,729)', hitCount("20") === 25057, `got ${hitCount("20")}`);
  for (const q of ["mustang", "porsche", "1968 original sixteen", "20"]) {
    const n = hitCount(q);
    const ms = time5(() => cycleFor(q));
    console.log(`  typed query "${q}" (${n.toLocaleString()} matches) in series sort (median of 5): ${ms.toFixed(1)} ms VM | phone est 3x: ${(ms * 3).toFixed(0)} ms, 5x: ${(ms * 5).toFixed(0)} ms`);
    check(`typed query "${q}" in series sort is under the 150 ms search grade at the pessimistic 5x phone factor (VM)`, ms * 5 < 150, `${ms.toFixed(1)} ms VM -> ${(ms * 5).toFixed(0)} ms at 5x`);
  }
}

// --- new keys are live (live actions, no browser) ---------------------------
console.log("new keys are live");
{
  function openDb() {
    const sqlite = new Database(":memory:");
    const journal = JSON.parse(read(["drizzle", "meta", "_journal.json"]));
    for (const e of [...journal.entries].sort((a, b) => a.idx - b.idx)) {
      sqlite.exec(read(["drizzle", `${e.tag}.sql`]));
    }
    return drizzle(sqlite, { schema });
  }
  function makeCtx(db) {
    const blobs = new Map();
    return {
      viewer: undefined,
      db: () => db,
      blobs: {
        put: async (key, bytes, opts) => { blobs.set(key, { bytes: Buffer.from(bytes), contentType: opts?.contentType ?? "" }); },
        getUrl: async (key) => `blob://${key}`,
        head: async (key) => { const b = blobs.get(key); return b ? { sizeBytes: b.bytes.byteLength, contentType: b.contentType } : null; },
        delete: async (key) => { blobs.delete(key); },
      },
      inference: { complete: async () => { throw new Error("no inference in harness"); } },
      executePrivileged: async () => { throw new Error("no privileged in harness"); },
      invalidateQueries: () => {},
    };
  }
  async function call(ctx, action, args) {
    const a = Actions[action];
    return a.response.parse(await a.handler(ctx, a.request.parse(args ?? {})));
  }
  const stateOf = (s, key) => s.carStates.find((r) => r.carKey === key);
  // The full seeded-book owned-state diff + backup round-trip lives in
  // the chunk-1 suite and covers all 24,134 import rows. Here: one key
  // per new chunk is a real, known key to the server — marking each
  // owned works and earns the normal +10 (proves the new keys are
  // live, not just text in catalog.ts).
  const db = openDb();
  const ctx = makeCtx(db);
  const s0 = await call(ctx, "getState", {});
  check("fresh book: catalog total is 29,706", s0.stats.total === 29706, `got ${s0.stats.total}`);
  check("fresh book: nothing is owned or marked", s0.stats.owned === 0 && s0.carStates.length === 0, `owned ${s0.stats.owned}, ${s0.carStates.length} states`);
  await call(ctx, "setCarState", { carKey: "jkw931thedarkknightbatmobile-jkw93-1", owned: true });
  await call(ctx, "setCarState", { carKey: "visacashappracingbullsformulaoneteam-jkd79-1", owned: true });
  const s1 = await call(ctx, "getState", {});
  check("chunk 14/15 keys are known: marking one per chunk owned works (+10 each)", s1.stats.owned === 2 && s1.points.lifetime === 20 && s1.points.balance === 20, `owned ${s1.stats.owned} lifetime ${s1.points.lifetime}`);
  check("chunk-14 key is known: the mark is on JKW93_1_The Dark Knight Batmobile", stateOf(s1, "jkw931thedarkknightbatmobile-jkw93-1")?.owned === true);
  check("chunk-15 key is known: the mark is on Visa Cash App Racing Bulls Formula One Team", stateOf(s1, "visacashappracingbullsformulaoneteam-jkd79-1")?.owned === true);
}

// --- live: 10 spot-checks in the real built client (5 per chunk) ------------
console.log("live (headless Chromium)");
const findChromium = () => {
  if (process.env.CHROMIUM_PATH && existsSync(process.env.CHROMIUM_PATH)) return process.env.CHROMIUM_PATH;
  const cache = join(process.env.HOME ?? "", ".cache", "ms-playwright");
  if (!existsSync(cache)) return null;
  for (const dir of readdirSync(cache)) {
    for (const rel of ["chrome-linux/chrome", "chrome-headless-shell-linux64/chrome-headless-shell"]) {
      const p = join(cache, dir, rel);
      if (existsSync(p)) return p;
    }
  }
  return null;
};
const builtIndex = at("client", "dist-android", "index.html");

// Ten deterministic entries, 5 per chunk, spread across each
// chunk's slice (expected title/series/year/color/wheels read from
// complete-edition.csv at runtime so the test asserts the app renders
// the imported data). One collapsed entry per chunk is included so
// the "N variants" count is checked in the detail sheet.
const SPOTS = [
  // chunk 14
  "jkw931thedarkknightbatmobile-jkw93-1", "thekhetannajabbassailbarge-ftt62-1", "toyotarsc-x3366-3", "trailbuster-50065-1", "thedemon-6401-16",
  // chunk 15
  "visacashappracingbullsformulaoneteam-jkd79-1", "velocita-fjx56-1", "twinmill-w1559-2", "volkswagendragbus-56313-1", "twinmill-6258-7",
].map((key) => {
  const r = ceByKey.get(key);
  if (!r) throw new Error(`spot-check key ${key} is not in complete-edition.csv`);
  return { key, name: r.name, details: r.details, year: r.segs[0], series: r.segs[1], color: r.segs[2], wheels: r.segs[3], variants: /· (\d+) variants$/.exec(r.details)?.[1] ?? null };
});
check("spot-check set includes one collapsed entry per chunk (11 / 2 variants)", SPOTS.some((s) => s.key === "thedemon-6401-16" && s.variants === "11") && SPOTS.some((s) => s.key === "twinmill-6258-7" && s.variants === "2"), JSON.stringify(SPOTS.map((s) => [s.key, s.variants])));
// The live finder below matches tiles by name AND details (v96 —
// details alone are not unique: the Fiat 500C spot's details line is
// shared with the '56 Ford F-100 Truck), so a spot is only usable if
// no details-twin can come before it under its own name search: no
// other catalog entry shares the spot's details AND has a name
// containing the spot's name AND sorts before the spot's name. The
// guard below is the old details-only condition — stricter than the
// finder needs, kept as-is.
check("every spot is unambiguous to the details-only finder (no earlier-sorting details-twin under its own name search)", SPOTS.every((s) => {
  const q = s.name.toLowerCase();
  return !CATALOG.some((c) => c.k !== s.key && (c.x ?? "") === s.details && c.n.toLowerCase().includes(q) && c.n.localeCompare(s.name) < 0);
}), JSON.stringify(SPOTS.filter((s) => CATALOG.some((c) => c.k !== s.key && (c.x ?? "") === s.details && c.n.toLowerCase().includes(s.name.toLowerCase()) && c.n.localeCompare(s.name) < 0)).map((s) => s.key)));

// Expected first tile per sort mode (v97 perf patch live check): the
// first row of the list with an empty query, computed from the real
// catalog with the same grouping + decorated sorts as the app. A
// grouped first car renders as its group card, titled with the
// group's base name — so the expectation is the group base when the
// first car is grouped, else the car's own name. The live section
// reads the first `.tile .tt` (stripping the card's ▸/▾ marker) after
// switching #car-sort to each mode.
const EXPECTED_FIRST_TILE = (() => {
  const sq = (s) => (s || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const cBase = (n) => n.replace(/^(19|20)\d\d\s+/, "").replace(/\s*\([^)]*\)\s*$/, "").replace(/\s+(II|III|IV|V|2|3|4|5)$/, "");
  const sKey = (n) => n.replace(/^[^A-Za-z0-9]+/, "").toLowerCase();
  const gkC = new Map();
  const gk = (n) => { let k = gkC.get(n); if (k === undefined) { k = sq(cBase(n)); gkC.set(n, k); } return k; };
  const skC = new Map();
  const sk = (n) => { let k = skC.get(n); if (k === undefined) { k = sKey(n); skC.set(n, k); } return k; };
  const compareCars = (a, b) => {
    const x = sk(a.n);
    const y = sk(b.n);
    const dx = /^\d/.test(x);
    const dy = /^\d/.test(y);
    if (dx !== dy) return dx ? -1 : 1;
    return x < y ? -1 : x > y ? 1 : 0;
  };
  const byGroup = new Map();
  for (const car of CATALOG) {
    const key = gk(car.n);
    const m = byGroup.get(key) ?? [];
    m.push(car);
    byGroup.set(key, m);
  }
  const info = new Map();
  for (const members of byGroup.values()) {
    if (members.length < 2) continue;
    let shortest = members[0];
    for (let i = 1; i < members.length; i++) {
      const m = members[i];
      if (m.n.length < shortest.n.length || (m.n.length === shortest.n.length && compareCars(m, shortest) < 0)) shortest = m;
    }
    const base = cBase(shortest.n);
    for (const m of members) info.set(m.k, { base, size: members.length });
  }
  const YC = "abcdefghijklm".split("");
  const cYear = (t) => { for (const c of YC) if (t.includes(c)) return 2015 + YC.indexOf(c); return null; };
  const sRank = (car) => {
    const t = car.t;
    if (t.includes("1")) return [0, 0];
    if (t.includes("2")) return [1, 0];
    if (t.includes("R")) return [2, 0];
    if (t.includes("D")) return [3, 0];
    const y = cYear(t);
    if (y !== null) return [4, y];
    if (t.includes("S")) return [5, 0];
    if (t.includes("F")) return [6, 0];
    if (t.includes("X")) return [7, 0];
    return [8, 0];
  };
  const stateMap = new Map();
  const firstTitle = (ordered) => {
    const first = ordered[0];
    const g = info.get(first.k);
    return g ? g.base : first.n;
  };
  const sortAz = (cars) => {
    const d = cars.map((car) => {
      const primary = info.has(car.k) ? gk(car.n) : sk(car.n);
      return [(/^\d/.test(primary) ? "0" : "1") + primary, sk(car.n), car];
    });
    d.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0));
    return d.map((x) => x[2]);
  };
  const sortBySeries = (cars) => {
    const d = cars.map((car) => { const [r, y] = sRank(car); return [r, y, sk(car.n), car]; });
    d.sort((a, b) => a[0] - b[0] || a[1] - b[1] || (a[2] < b[2] ? -1 : a[2] > b[2] ? 1 : 0));
    return d.map((x) => x[3]);
  };
  const sortByYear = (cars, newestFirst) => {
    const fb = newestFirst ? 0 : 9999;
    const d = cars.map((car) => [cYear(car.t) ?? fb, sk(car.n), car]);
    d.sort((a, b) => (newestFirst ? b[0] - a[0] : a[0] - b[0]) || (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0));
    return d.map((x) => x[2]);
  };
  const sortByOwned = (cars, ownedFirst) => {
    const d = cars.map((car) => [Number(stateMap.get(car.k)?.owned ?? false), sk(car.n), car]);
    d.sort((a, b) => (ownedFirst ? b[0] - a[0] : a[0] - b[0]) || (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0));
    return d.map((x) => x[2]);
  };
  return {
    az: firstTitle(sortAz(CATALOG)),
    series: firstTitle(sortBySeries(CATALOG)),
    new: firstTitle(sortByYear(CATALOG, true)),
    old: firstTitle(sortByYear(CATALOG, false)),
    own: firstTitle(sortByOwned(CATALOG, true)),
    miss: firstTitle(sortByOwned(CATALOG, false)),
  };
})();
console.log("  expected first tiles per sort mode:", JSON.stringify(EXPECTED_FIRST_TILE));

// Empty seeded book (Movies needs no collection data; neither does this
// — the catalog is bundled). Same seed pattern as test-movie-section.
function buildSeedDb(dir) {
  const file = join(dir, "seed.db");
  const sqlite = new Database(file);
  const journal = JSON.parse(read(["drizzle", "meta", "_journal.json"]));
  for (const e of [...journal.entries].sort((a, b) => a.idx - b.idx)) {
    sqlite.exec(read(["drizzle", `${e.tag}.sql`]));
  }
  sqlite.exec("PRAGMA user_version = 15");
  sqlite.close();
  return file;
}
const SEED_HTML = `<!doctype html><html><head><title>seeding</title></head><body><script>
(async () => {
  const seed = await (await fetch('/seed.json')).json();
  const bytes = Uint8Array.from(atob(seed.dbBase64), (c) => c.charCodeAt(0));
  const req = indexedDB.open('hunt-book-local-v1', 1);
  req.onupgradeneeded = () => {
    const d = req.result;
    if (!d.objectStoreNames.contains('meta')) d.createObjectStore('meta');
    if (!d.objectStoreNames.contains('blobs')) d.createObjectStore('blobs');
  };
  req.onsuccess = () => {
    const db = req.result;
    const tx = db.transaction(['meta', 'blobs'], 'readwrite');
    tx.objectStore('meta').put(bytes, 'sqlite-db');
    tx.oncomplete = () => { document.title = 'SEEDED'; };
    tx.onerror = () => { document.title = 'SEED-FAIL'; };
  };
  req.onerror = () => { document.title = 'SEED-FAIL'; };
})();
</script></body></html>`;

{
  const chromium = findChromium();
  if (!chromium || !existsSync(builtIndex)) {
    console.log(
      `  skip live (${!chromium ? "no Chromium binary found" : "no built client"} — set CHROMIUM_PATH and run bun run build:android for the live check)`,
    );
  } else {
    const work = mkdtempSync(join(tmpdir(), "ce-chunks14-15-"));
    let seedJson = "";
    try {
      const file = buildSeedDb(work);
      seedJson = JSON.stringify({ dbBase64: readFileSync(file).toString("base64"), blobs: {} });
    } catch (e) {
      check("seed DB builds", false, String(e).slice(0, 200));
    }
    if (seedJson) {
      const freePort = () =>
        new Promise((resolve) => {
          const s = netCreateServer();
          s.listen(0, "127.0.0.1", () => {
            const port = s.address().port;
            s.close(() => resolve(port));
          });
        });
      const httpPort = await freePort();
      const cdpPort = await freePort();
      const profile = mkdtempSync(join(tmpdir(), "ce-chunks14-15-prof-"));
      const dist = at("client", "dist-android");
      const MIME = {
        ".html": "text/html",
        ".js": "text/javascript",
        ".css": "text/css",
        ".json": "application/json",
        ".wasm": "application/wasm",
        ".png": "image/png",
        ".jpg": "image/jpeg",
        ".webp": "image/webp",
        ".svg": "image/svg+xml",
      };
      const server = createServer((req, res) => {
        const p = decodeURIComponent((req.url || "/").split("?")[0]);
        if (p === "/seed.json") {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(seedJson);
          return;
        }
        if (p === "/seed.html") {
          res.writeHead(200, { "content-type": "text/html" });
          res.end(SEED_HTML);
          return;
        }
        const file = join(dist, p === "/" ? "index.html" : p);
        if (!file.startsWith(dist) || !existsSync(file)) {
          res.writeHead(404);
          res.end("nf");
          return;
        }
        res.writeHead(200, { "content-type": MIME[extname(file)] || "application/octet-stream" });
        res.end(readFileSync(file));
      });
      await new Promise((r) => server.listen(httpPort, "127.0.0.1", r));
      const chrome = spawn(
        chromium,
        [
          "--headless=new",
          "--disable-gpu",
          "--no-sandbox",
          `--remote-debugging-port=${cdpPort}`,
          "--window-size=390,844",
          `--user-data-dir=${profile}`,
          `http://127.0.0.1:${httpPort}/seed.html`,
        ],
        { stdio: "ignore", detached: true },
      );
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      try {
        const listPages = async () => {
          try {
            const list = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
            return list.filter((t) => t.type === "page");
          } catch {
            return [];
          }
        };
        const getTarget = async () => {
          for (let i = 0; i < 40; i++) {
            const pages = await listPages();
            if (pages.length > 0) return pages[0];
            await sleep(250);
          }
          return null;
        };
        const target = await getTarget();
        check("chromium target opens", target !== null);
        if (target) {
          const ws = new WebSocket(target.webSocketDebuggerUrl);
          await new Promise((resolve, reject) => {
            ws.onopen = resolve;
            ws.onerror = reject;
          });
          let mid = 0;
          const pending = new Map();
          ws.onmessage = (ev) => {
            const m = JSON.parse(ev.data);
            if (m.id && pending.has(m.id)) {
              pending.get(m.id)(m);
              pending.delete(m.id);
            }
          };
          const send = (method, params = {}) =>
            new Promise((resolve) => {
              const id = ++mid;
              pending.set(id, resolve);
              ws.send(JSON.stringify({ id, method, params }));
            });
          const evalJs = async (expression) => {
            const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
            if (r.result?.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails).slice(0, 300));
            return r.result?.result?.value;
          };
          await send("Runtime.enable");
          await send("Page.enable");
          await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2.67, mobile: true });
          for (let i = 0; i < 40; i++) {
            if ((await evalJs(`document.title`).catch(() => "")) === "SEEDED") break;
            await sleep(250);
          }
          check("seed lands in IndexedDB", (await evalJs(`document.title`)) === "SEEDED");
          await send("Page.navigate", { url: `http://127.0.0.1:${httpPort}/` });
          for (let i = 0; i < 60; i++) {
            if (await evalJs(`!!document.querySelector('.hdr')`).catch(() => false)) break;
            await sleep(500);
          }
          await sleep(1500);
          await evalJs(`(() => { const s = document.querySelector('.splash'); if (s) s.remove(); return true; })()`);
          await sleep(500);
          const nav = async (label) =>
            evalJs(`(() => { const el = [...document.querySelectorAll('.hw-side .nv')].find(e => (e.textContent || '').includes(${JSON.stringify(label)})); if (!el) return false; el.click(); return true; })()`).catch(() => false);
          const click = async (js) => evalJs(js).catch(() => false);
          // React-controlled search input: set via the native setter so
          // React picks the change up, then fire a bubbling input event.
          const setSearch = async (q) =>
            evalJs(`(() => { const input = document.querySelector('input[aria-label="Search cars by name or series"]'); if (!input) return false; const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set; setter.call(input, ${JSON.stringify(q)}); input.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`).catch(() => false);
          // List layout renders the full details line per tile
          // (.tile-details); grid/compact do not. Reveal the exact
          // tile, paging "Show more cars" (+120) while it is missing.
          // Variant groups (v90): a variant's tile only renders once
          // its group card is expanded, so the finder expands the
          // spot's group first — the group key is the squashed
          // castingBase of the name (App.tsx castingGroupKey), and
          // the card carries it as data-group. A search hit on a
          // member's details auto-expands the group in the app, so
          // this is a no-op there; it matters for name searches,
          // where the collapsed group card is the hit.
          const castingBase = (n) =>
            n.replace(/^(19|20)\d\d\s+/, "").replace(/\s*\([^)]*\)\s*$/, "").replace(/\s+(II|III|IV|V|2|3|4|5)$/, "");
          const findTile = async (spot) => {
            const details = spot.details;
            const groupKey = strip(castingBase(spot.name));
            // Poll: the search runs on a deferred value, so the tile may
            // take a beat to appear even with no "Show more" button.
            for (let i = 0; i < 24; i++) {
              // Tile-level match: the name AND the details must both
              // match the spot (v96 — the Fiat 500C spot's details line
              // is shared with the '56 Ford F-100 Truck, and a
              // details-only find returns whichever tile renders
              // first, including a stale tile from the previous
              // search while the deferred query settles).
              const found = await evalJs(`(() => [...document.querySelectorAll('.tile')].some((t) => { const tt = t.querySelector('.tt'); const pd = t.querySelector('.tile-details'); return tt && pd && (tt.textContent || '').trim() === ${JSON.stringify(spot.name)} && (pd.textContent || '').trim() === ${JSON.stringify(details)}; }))()`).catch(() => false);
              if (found) return true;
              await evalJs(`(() => { const g = document.querySelector('[data-group="${groupKey}"]'); if (!g) return false; const b = g.querySelector('button[aria-expanded="false"]'); if (!b) return false; b.click(); return true; })()`).catch(() => false);
              await evalJs(`(() => { const b = [...document.querySelectorAll('button')].find((x) => (x.textContent || '').trim() === 'Show more cars'); if (b) b.click(); return true; })()`).catch(() => false);
              await sleep(500);
            }
            return false;
          };
          const openTile = async (spot) =>
            evalJs(`(() => { const tile = [...document.querySelectorAll('.tile')].find((t) => { const tt = t.querySelector('.tt'); const pd = t.querySelector('.tile-details'); return tt && pd && (tt.textContent || '').trim() === ${JSON.stringify(spot.name)} && (pd.textContent || '').trim() === ${JSON.stringify(spot.details)}; }); if (!tile) return false; const btn = tile.querySelector('button[aria-label^="Open "]'); if (btn) { btn.click(); return true; } const tt = tile.querySelector('.tt'); if (tt) { tt.click(); return true; } return false; })()`).catch(() => false);
          // Search-feel timing: type a query and measure wall time
          // until the filtered tile count settles (the steady-state
          // search+group+sort cycle the app pays per keystroke at
          // 29,706 entries). Reported, not graded — the ship report
          // judges it against the <150 ms grade.
          const timedSearch = async (q) => {
            const t0 = Date.now();
            await setSearch(q);
            let last = -1;
            let stableSince = Date.now();
            for (let i = 0; i < 40; i++) {
              const n = await evalJs(`document.querySelectorAll('.tile-details').length`).catch(() => -1);
              if (n === last) {
                if (Date.now() - stableSince >= 300) return Date.now() - t0 - 300;
              } else {
                last = n;
                stableSince = Date.now();
              }
              await sleep(50);
            }
            return -1;
          };

          await click(`document.querySelector('.mb')?.click()`);
          await sleep(800);
          check("navigated to All Cars", (await nav("All Cars")) === true);
          await sleep(1200);
          // Switch to list layout so tiles carry their details line.
          await click(`(() => { const g = document.querySelector('[aria-label="Collection layout"]'); const b = g ? [...g.querySelectorAll('button')].find((x) => (x.textContent || '').includes('List')) : null; b?.click(); return !!b; })()`);
          await sleep(1000);
          check("list layout shows tile details lines", (await evalJs(`document.querySelectorAll('.tile-details').length`)) > 0);

          // Search feel at 29,706 (headless Chromium in this VM — a
          // phone WebView is typically 3–5x slower at this string work).
          const feelQueries = ["mustang", "porsche", "1968 original sixteen", "20"];
          const feelTimes = [];
          for (const q of feelQueries) {
            const ms = await timedSearch(q);
            feelTimes.push(ms);
            console.log(`  search feel "${q}": ${ms >= 0 ? `${ms} ms to settle` : "did not settle"}`);
          }
          await setSearch("");
          await sleep(600);

          for (const spot of SPOTS) {
            check(
              `search by name finds ${spot.name}`,
              (await setSearch(spot.name)) && (await findTile(spot)),
              spot.key,
            );
            check(
              `search by series finds ${spot.name} ("${spot.series}")`,
              (await setSearch(spot.series)) && (await findTile(spot)),
              spot.key,
            );
            // Re-find by name, then open the tile: the detail sheet must
            // show the title plus year, series, color, and wheels.
            await setSearch(spot.name);
            const tileThere = await findTile(spot);
            const opened = tileThere && (await openTile(spot));
            await sleep(1200);
            const dlg = await evalJs(`(() => { const d = document.querySelector('div[role="dialog"]'); if (!d) return null; return { title: (d.querySelector('h2')?.textContent || '').trim(), text: d.textContent || '' }; })()`).catch(() => null);
            check(`detail opens for ${spot.name}`, opened === true && dlg !== null, spot.key);
            check(
              `detail shows title, year, series, color, wheels for ${spot.name}`,
              dlg !== null && dlg.title === spot.name && [spot.year, spot.series, spot.color, spot.wheels].every((seg) => dlg.text.includes(seg)),
              dlg ? JSON.stringify(dlg).slice(0, 300) : "no dialog",
            );
            if (spot.variants) {
              check(
                `detail shows the collapsed "${spot.variants} variants" count for ${spot.name}`,
                dlg !== null && dlg.text.includes(`${spot.variants} variants`),
                dlg ? JSON.stringify(dlg).slice(0, 300) : "no dialog",
              );
            }
            await click(`document.querySelector('button[aria-label="Close"]')?.click()`);
            await sleep(800);
            await setSearch("");
            await sleep(600);
          }

          // v97 perf patch, live: switch #car-sort through every mode
          // with an empty query and check the first tile against the
          // order computed from the real catalog (EXPECTED_FIRST_TILE).
          // This proves the decorated sorts run in the built app and
          // order the list the same way — the old inline comparators
          // would have produced the same first tiles, but at ~170 ms
          // VM per cycle for series; the patch keeps the cycle fast.
          const setSort = async (mode) =>
            evalJs(`(() => { const sel = document.querySelector('#car-sort'); if (!sel) return false; const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value').set; setter.call(sel, ${JSON.stringify(mode)}); sel.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`).catch(() => false);
          const firstTileTitle = async () =>
            evalJs(`(() => { const t = document.querySelector('.tile .tt'); if (!t) return null; return (t.textContent || '').replace(/[▾▸]/g, '').trim(); })()`).catch(() => null);
          for (const mode of ["series", "new", "old", "own", "miss", "az"]) {
            const ok = await setSort(mode);
            await sleep(1500);
            const title = await firstTileTitle();
            const tiles = await evalJs(`document.querySelectorAll('.tile').length`).catch(() => 0);
            check(`sort "${mode}" renders the list (first tile "${EXPECTED_FIRST_TILE[mode]}")`, ok === true && tiles > 0 && title === EXPECTED_FIRST_TILE[mode], `got ${JSON.stringify(title)} (${tiles} tiles)`);
            console.log(`  sort "${mode}": first tile ${JSON.stringify(title)} (expected ${JSON.stringify(EXPECTED_FIRST_TILE[mode])})`);
          }

          // 360px pass: the narrower phone width. Resize, reload, and
          // re-run search feel plus one spot per chunk — the list,
          // search, and detail sheet must all work at 360px too.
          await send("Emulation.setDeviceMetricsOverride", { width: 360, height: 780, deviceScaleFactor: 2.67, mobile: true });
          await send("Page.navigate", { url: `http://127.0.0.1:${httpPort}/` });
          for (let i = 0; i < 60; i++) {
            if (await evalJs(`!!document.querySelector('.hdr')`).catch(() => false)) break;
            await sleep(500);
          }
          await sleep(1500);
          await evalJs(`(() => { const s = document.querySelector('.splash'); if (s) s.remove(); return true; })()`);
          await sleep(500);
          await click(`document.querySelector('.mb')?.click()`);
          await sleep(800);
          check("360px: navigated to All Cars", (await nav("All Cars")) === true);
          await sleep(1200);
          await click(`(() => { const g = document.querySelector('[aria-label="Collection layout"]'); const b = g ? [...g.querySelectorAll('button')].find((x) => (x.textContent || '').includes('List')) : null; b?.click(); return !!b; })()`);
          await sleep(1000);
          check("360px: list layout shows tile details lines", (await evalJs(`document.querySelectorAll('.tile-details').length`)) > 0);
          const ms360 = await timedSearch("mustang");
          console.log(`  search feel "mustang" at 360px: ${ms360 >= 0 ? `${ms360} ms to settle` : "did not settle"}`);
          check("360px: search settles", ms360 >= 0, `${ms360} ms`);
          for (const spot of [SPOTS[0], SPOTS[5]]) {
            check(
              `360px: search by name finds ${spot.name}`,
              (await setSearch(spot.name)) && (await findTile(spot)),
              spot.key,
            );
            await setSearch("");
            await sleep(600);
          }
          ws.close();
        }
      } catch (e) {
        check("chromium runs the spot-checks", false, String(e).slice(0, 200));
      } finally {
        try {
          process.kill(-chrome.pid, "SIGKILL");
        } catch {
          chrome.kill("SIGKILL");
        }
        server.close();
        try {
          rmSync(profile, { recursive: true, force: true });
          rmSync(work, { recursive: true, force: true });
        } catch {}
      }
    } else {
      try {
        rmSync(work, { recursive: true, force: true });
      } catch {}
    }
  }
}

// --- summary --------------------------------------------------------------
console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) {
  for (const f of failures) console.log(`failed: ${f}`);
  process.exit(1);
}
