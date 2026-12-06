// Regression test for Complete Edition chunks 5–7, v91 (ship 3 of the
// import, after the chunk-1 pilot and the v90 chunks 2–4 ship). Chunks
// 5–7 of the Complete Edition import (rabernethy/HotWheelsCompleteList —
// the Showcase catalog) add 4,493 new catalog entries:
//   chunk 5: 349 castings, 2,500 raw = 1,992 collapsed + 508
//     collapsed-away, 362 already represented, 1,630 new.
//   chunk 6: 225 castings, 2,441 raw = 1,624 collapsed + 817
//     collapsed-away, 226 already represented, 1,398 new
//     (incl. 1 non-car row: the blank-casting 1968 Custom Cougar).
//   chunk 7: 299 castings, 2,498 raw = 1,757 collapsed + 741
//     collapsed-away, 292 already represented, 1,465 new
//     (incl. 1 non-car row: the blank-casting 1968 Custom T-Bird).
// Final catalog after chunks 1–7 is 16,853 entries (12,360 + 4,493);
// the cumulative catalog is now 29,706 after chunks 14–15 (v97).
// The CSV is ordered by chunk (chunk 1 = rows 1–1,731, chunk 2 =
// 1,732–3,433, chunk 3 = 3,434–5,182, chunk 4 = 5,183–6,788,
// chunk 5 = 6,789–8,418, chunk 6 = 8,419–9,816, chunk 7 =
// 9,817–11,281, chunk 8 = 11,282–13,004, chunk 9 = 13,005–14,627,
// chunk 10 = 14,628–16,192); the "new rows" below are rows 6,789–11,281.
// Chunk 1 keeps its own suite (test-complete-edition-chunk-1.mjs, now
// run against the cumulative catalog); the owned-state diff + backup
// round-trip live there and cover all 24,134 import rows. This suite
// covers the delta.
//
// Generator note (v91 fix): gen-complete-edition.mjs now derives
// "already represented" from the pre-import base catalog
// (customize/cars.csv + customize/my-cars.csv), not from the
// generated catalog.ts — the old derivation silently dropped shipped
// entries on a re-run. Chunks 5–7 were generated with
// `bun scripts/gen-complete-edition.mjs --chunks 5-7 --append` and the
// per-chunk counts match the chunk table exactly on the first run, so
// no earlier chunk's added name collides with a chunk 5–7 name.
//
// Per-chunk verification checklist (plan §9) covered here:
//   1. Row counts reconcile per chunk (raw = collapsed +
//      collapsed-away + QA; collapsed - already represented = new).
//   2. A chunk-5/6/7 key each is a real, known key to the server:
//      marking one owned works and earns the normal +10 (proves the
//      new keys are live, not just text in catalog.ts). The full
//      seeded-book owned-state diff + backup round-trip is in the
//      chunk-1 suite.
//   3. Spot-checks: 5 deterministic entries per chunk (15 total)
//      opened in the real built client (title, series, year, color,
//      wheels render; search finds them by name and by series).
//   4. Key check: 0 collisions against the 12,360-key v90 key space,
//      every key matches the import key pattern.
//   5. No duplicates: exactly fifteen known same-signature pairs across
//      the new rows (three Batmobile pairs — two castings of one
//      release each; one Custom Camaro RLC pair — two castings; one
//      Chrysler 300C Hemi pair — same casting/sku, the CSV color is
//      blank on one row and the JSON backfills Black; and the two
//      non-car pairs — a blank-casting 1968 row vs the casted row of
//      the same release, Custom Cougar and Custom T-Bird) plus eight
//      v99 cleanup pairs (see the "no duplicates" section) —
//      documented, not silently dropped, because the chunk table
//      counts reconcile exactly only with them in.
//
// Source checks + a small live harness (real server actions against a
// fresh in-memory SQLite DB, bun:sqlite + drizzle) + a live
// headless-Chromium check against the real built client. The live
// Chromium section needs a Chromium binary (CHROMIUM_PATH, or the
// Playwright cache) and a built client (client/dist-android); it skips
// cleanly without either. Exits non-zero if any check fails.
//
//   bun scripts/test-complete-edition-chunks-5-7.mjs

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
import { CATALOG } from "../server/src/catalog.ts";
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

// Chunk-5/6/7 import rows, keyed by key, with details split into segments.
// Details format (gen-complete-edition.mjs): "year · series · color ·
// wheels · origin [· rarity] [· N variants]" — the first four segments
// are always year/series/color/wheels except for five known sparse
// rows whose source lacks a field (see the "no duplicates" section).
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
  // New rows: everything after the 6,788 chunks 1–4 rows (CSV ordered
  // by chunk). Per-chunk slices: chunk 5 = rows 6,789–8,418, chunk 6 =
  // 8,419–9,816, chunk 7 = 9,817–11,281.
  const ceNew = ceData.slice(6788, 11281);
  const c5 = ceData.slice(6788, 8418);
  const c6 = ceData.slice(8418, 9816);
  const c7 = ceData.slice(9816, 11281);
  check("catalog has 29,706 entries (26,844 + 2,862)", CATALOG.length === 29706, `got ${CATALOG.length}`);
  check("complete-edition.csv has 24,134 data rows (chunks 1–15)", ceData.length === 24134, `got ${ceData.length}`);
  check("chunks 5–7 add 4,493 new rows", ceNew.length === 4493, `got ${ceNew.length}`);
  check("chunk slices are 1,630 / 1,398 / 1,465 rows", c5.length === 1630 && c6.length === 1398 && c7.length === 1465, `${c5.length} / ${c6.length} / ${c7.length}`);
  check("CSV chunk boundaries are the sentinels (chunk 5 first/last, chunk 6 first/last, chunk 7 first/last)", c5[0]?.key === "mm013jkg08jln101blvdbruiser-mm013-1" && c5[1629]?.key === "beatnikbandit-6217-26" && c6[0]?.key === "jky381cosmiccoupe-jky38-1" && c6[1397]?.key === "customcamaro-6208-50" && c7[0]?.key === "deoraii-jjk70-1" && c7[1464]?.key === "customfirebird-6212-29", `${c5[0]?.key} / ${c5[1629]?.key} / ${c6[0]?.key} / ${c6[1397]?.key} / ${c7[0]?.key} / ${c7[1464]?.key}`);
  check("every new row has a name, details, and key", ceNew.every((r) => r.name.trim() !== "" && r.details.trim() !== "" && r.key.trim() !== ""));
  check("every new row's details start with a 4-digit year", ceNew.every((r) => /^\d{4}$/.test(r.segs[0] ?? "")), `${ceNew.filter((r) => !/^\d{4}$/.test(r.segs[0] ?? "")).length} rows fail`);
  check("every new row is present in the generated catalog", ceNew.every((r) => CATALOG.some((c) => c.k === r.key && c.n === r.name && (c.x ?? "") === r.details)), "a row's name/details differ from catalog.ts");
  check("no new row is a QA test row", !ceNew.some((r) => r.name.startsWith("QA_Playground")));
  const table = JSON.parse(read(["customize", "complete-edition-chunks.json"]));
  const [t5, t6, t7] = [table[4], table[5], table[6]];
  check("chunk table chunk 5 is 349 castings", t5.castings === 349, `got ${t5.castings}`);
  check("chunk table chunk 5 reconciles: 2,500 raw = 1,992 collapsed + 508 collapsed-away (+ 0 QA)", t5.raw_rows === 2500 && t5.collapsed_variants === 1992 && t5.raw_rows - t5.collapsed_variants === 508, JSON.stringify(t5));
  check("chunk table chunk 5: 1,992 collapsed - 362 already represented = 1,630 new", t5.collapsed_variants - t5.already_represented === 1630 && t5.new_entries === 1630, JSON.stringify(t5));
  check("chunk table chunk 6 is 225 castings", t6.castings === 225, `got ${t6.castings}`);
  check("chunk table chunk 6 reconciles: 2,441 raw = 1,624 collapsed + 817 collapsed-away (+ 0 QA)", t6.raw_rows === 2441 && t6.collapsed_variants === 1624 && t6.raw_rows - t6.collapsed_variants === 817, JSON.stringify(t6));
  check("chunk table chunk 6: 1,624 collapsed - 226 already represented = 1,398 new", t6.collapsed_variants - t6.already_represented === 1398 && t6.new_entries === 1398, JSON.stringify(t6));
  check("chunk table chunk 7 is 299 castings", t7.castings === 299, `got ${t7.castings}`);
  check("chunk table chunk 7 reconciles: 2,498 raw = 1,757 collapsed + 741 collapsed-away (+ 0 QA)", t7.raw_rows === 2498 && t7.collapsed_variants === 1757 && t7.raw_rows - t7.collapsed_variants === 741, JSON.stringify(t7));
  check("chunk table chunk 7: 1,757 collapsed - 292 already represented = 1,465 new", t7.collapsed_variants - t7.already_represented === 1465 && t7.new_entries === 1465, JSON.stringify(t7));
  check("chunks 5–7 new entries sum to 4,493", t5.new_entries + t6.new_entries + t7.new_entries === 4493, `${t5.new_entries + t6.new_entries + t7.new_entries}`);
  check("gen-complete-edition.mjs derives already-represented from the base catalog, not catalog.ts", has(read(["scripts", "gen-complete-edition.mjs"]), "loadBaseNames") && has(read(["scripts", "gen-complete-edition.mjs"]), "cars.csv") && !/appNames = new Set\(CATALOG\.map/.test(read(["scripts", "gen-complete-edition.mjs"])));
}

// --- keys: pattern + distinctness + no collisions ---------------------------
console.log("keys");
{
  const ceNew = ceData.slice(6788, 11281);
  const c5 = ceData.slice(6788, 8418);
  const c6 = ceData.slice(8418, 9816);
  const c7 = ceData.slice(9816, 11281);
  const keys = ceNew.map((r) => r.key);
  check("all 4,493 new import keys are distinct", new Set(keys).size === 4493, `got ${new Set(keys).size} distinct`);
  // Import key pattern (plan §7): strip(name)-sku-titlevariation, with
  // "-year" tiebreaker, or strip(name)-sku, or the -x<objectID[:8]>
  // fallback for rows with no sku. The sku is the source sku field
  // lowercased — and the source sku itself can carry punctuation
  // ("89388 & 47084", "65867-83", "29633 29506"), so the sku part of
  // the pattern allows the source's own spaces, "&", and hyphens.
  const keyRe = /^(?:x[a-z0-9]{8}|[a-z0-9][a-z0-9 &\-]*)(-\d+)?(-\d{4})?$/;
  // v99: keys are derived from the RAW (pre-cleanup) names — the display
  // name no longer matches the key prefix for cleaned rows. The pattern
  // check must use the raw name. A clean name can have several raw names
  // (79 clean names are fed by 2+ old names) — try each, and always try
  // the current name itself too (a row whose display name was already
  // clean has raw == current name).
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
  const punctuated = ceNew.filter((r) => /[ &]/.test(r.key.slice(strip(r.name).length + 1)));
  check("only 1 new key carries source-sku spaces (sku '29633 29506')", punctuated.length === 1 && punctuated[0]?.key === "29633295061deora-29633 29506-1", JSON.stringify(punctuated.map((r) => r.key)));
  // v99: the fallback suffix is measured from the RAW name — keys
  // derive from raw names, so the clean name shortens the base on
  // cleaned rows and the old strip(name) slice misses 2 chunk-6 rows.
  const fb = (rs) => rs.filter((r) => rawCandidates(r.name).some((raw) => /^x[a-z0-9]{8}$/.test(r.key.slice(strip(raw).length + 1)))).length;
  check("the -x<objectID[:8]> fallback counts are 8 / 7 / 9 per chunk", fb(c5) === 8 && fb(c6) === 7 && fb(c7) === 9, `${fb(c5)} / ${fb(c6)} / ${fb(c7)}`);
  const catalogKeys = CATALOG.map((c) => c.k);
  check("all 29,706 catalog keys are distinct", new Set(catalogKeys).size === 29706, `got ${new Set(catalogKeys).size} distinct`);
  // The v90 key space = catalog keys that are not new import rows
  // (5,572 pre-existing + 6,788 chunks 1–4 = 12,360) — and not
  // chunks 8–10 rows either, which landed after v90 (v95).
  const newKeys = new Set(keys);
  const laterKeys = new Set(ceData.slice(11281).map((r) => r.key));
  const v90Keys = new Set(catalogKeys.filter((k) => !newKeys.has(k) && !laterKeys.has(k)));
  check("v90 key space is 12,360 keys", v90Keys.size === 12360, `got ${v90Keys.size}`);
  check("no new import key collides with the v90 key space", ceNew.every((r) => !v90Keys.has(r.key)));
  const oldChunksKeys = new Set(ceData.slice(0, 6788).map((r) => r.key));
  check("no new key is a chunks 1–4 key", ceNew.every((r) => !oldChunksKeys.has(r.key)));
  check("no new import key is a bare strip(name) (the old fallback) reused by a v90 entry", ceNew.every((r) => r.key !== strip(r.name) || !v90Keys.has(r.key)));
  // One key's title-variation token is the model year, not a variant
  // index: the source title is "JBC38_1975 Datsun Sunny Truck (B120)",
  // so the §7 rule (title variation wins over sku_variation) yields
  // "datsunsunnytruckb120-jbc38-1975". Not a tiebreaker — there is no
  // other jbc38 row.
  check("the Datsun Sunny Truck (B120) key carries the title's 1975 token", ceByKey.get("datsunsunnytruckb120-jbc38-1975")?.name === "Datsun Sunny Truck (B120)");
}

// --- no duplicates: display signature ---------------------------------------
console.log("no duplicates");
{
  // Display signature: name + year + series + color + wheels, derived
  // from each emitted row's details. The " · N variants" suffix and
  // origin/rarity segments are NOT part of the signature.
  const sig = (r) => [r.name, r.segs[0], r.segs[1], r.segs[2], r.segs[3]].join(" | ");
  const ceNew = ceData.slice(6788, 11281);
  const c5 = ceData.slice(6788, 8418);
  const c6 = ceData.slice(8418, 9816);
  const c7 = ceData.slice(9816, 11281);
  const seen = new Map();
  const dupes = [];
  for (const r of ceNew) {
    const s = sig(r);
    if (seen.has(s)) dupes.push([seen.get(s), r]);
    else seen.set(s, r);
  }
  // Exactly fifteen known same-signature pairs, all documented in
  // the header: three Batmobile pairs (two castings of one release
  // each), one Custom Camaro RLC pair (two castings), one Chrysler
  // 300C Hemi pair (same casting/sku — the CSV color is blank on one
  // row and the JSON backfills Black), and the two non-car pairs (a
  // blank-casting 1968 row vs the casted row of the same release).
  // Plus eight v99 pairs: a fourth Batmobile pair (the JJH83 wart
  // row cleaned onto "Batmobile"), a Blown Truck TRIPLE — three rows
  // (89850-92-2, 89850-93-1, 89311-1) whose raw names differed and
  // cleaned onto one name, so they surface as two pairs sharing the
  // 89850-93-1 row — plus a fourth Blown Truck pair, two Classic
  // Cobra pairs (the Copy of / None wart rows cleaned onto
  // "Classic Cobra"), a Deora II pair (the JJH93 wart row), and a
  // Deora pair (the "29633 29506" punctuated-sku row). They are kept,
  // not dropped — the chunk table counts reconcile exactly only with
  // them in — and the variant grouping (v90) shows each pair as one
  // group card expanding to two (or three) variants. Separately, the
  // details line itself is not unique: 218 groups of new rows share
  // one exact details string across different names (multi-pack
  // siblings), so the live spot-checks are picked unambiguous to a
  // details-only finder (see the guard next to SPOTS).
  // (Pairs are listed in encounter order, each pair in sorted-key
  // order, matching the sorted comparison below.)
  const KNOWN_DUPES = [
    ["batmobile-jjk97-1", "jjh831batmobile-jjh83-1"],
    ["batmobile-jby07-1", "batmobile-jby12-1"],
    ["batmobile-fyx89-1", "batmobile-fyx92-1"],
    ["batmobile-g5511-1", "batmobile-g5512-1"],
    ["89850922blowntruck-89850-92-2", "89850931blowntruck-89850-93-1"],
    ["89850931blowntruck-89850-93-1", "blowntruck-89311-1"],
    ["89850911blowntruck-89850-91-1", "blowntruck-89850-15"],
    ["customcamaro-hgw24-1", "customcamaro-hpj20-1"],
    ["chrysler300chemi-j3245-1", "chrysler300chemi-j3245-4"],
    ["classiccobra-xblt5854f", "copyofnone3classiccobra-xbltad602"],
    ["classiccobra-xbltf5a5b", "copyofcopyofnone4classiccobra-xbltaa8fc"],
    ["customcougar-6205-21", "customcougar-6205-30"],
    ["deoraii-jjk70-1", "jjh931deoraii-jjh93-1"],
    ["29633295061deora-29633 29506-1", "deora-6210-312"],
    ["customtbird-6207-24", "customtbird-6207-7"],
  ];
  const dupePairs = dupes.map(([a, b]) => [a.key, b.key].sort());
  check("the only same-signature pairs are the fifteen known ones", JSON.stringify(dupePairs) === JSON.stringify(KNOWN_DUPES), JSON.stringify(dupePairs));
  // Why they did not collapse: the collapse key includes the casting,
  // and the source rows prove it — the Batmobile and Custom Camaro
  // pairs are different castings, the Chrysler pair shares a casting
  // but differs in the CSV base_color (blank vs Black), which the JSON
  // backfill then evens out in the displayed color, and the Cougar /
  // T-Bird pairs are one casted row vs one blank-casting (non-car) row.
  {
    const srcRows = parseCsv(read(["customize", "complete-edition-source.csv"]));
    const srcHead = srcRows[0];
    const col = (n) => srcHead.indexOf(n);
    const bySkuVar = (sku, vr) => srcRows.slice(1).find((r) => r[col("sku")] === sku && (r[col("sku_variation")] ?? "").trim() === String(vr));
    const castingOf = (sku, vr) => bySkuVar(sku, vr)?.[col("casting_number")];
    check("Batmobile JBY pair are different castings (GRL75 vs DHP34)", castingOf("JBY12", 1) === "GRL75" && castingOf("JBY07", 1) === "DHP34", `${castingOf("JBY12", 1)} / ${castingOf("JBY07", 1)}`);
    check("Batmobile FYX pair are different castings (DHP34 vs B3542)", castingOf("FYX89", 1) === "DHP34" && castingOf("FYX92", 1) === "B3542", `${castingOf("FYX89", 1)} / ${castingOf("FYX92", 1)}`);
    check("Batmobile G55 pair are different castings (B5991 vs G5512)", castingOf("G5511", 1) === "B5991" && castingOf("G5512", 1) === "G5512", `${castingOf("G5511", 1)} / ${castingOf("G5512", 1)}`);
    check("Custom Camaro pair are different castings (FNC24 vs 6208)", castingOf("HGW24", 1) === "FNC24" && castingOf("HPJ20", 1) === "6208", `${castingOf("HGW24", 1)} / ${castingOf("HPJ20", 1)}`);
    check("Chrysler pair share casting J3245", castingOf("J3245", 1) === "J3245" && castingOf("J3245", 4) === "J3245", `${castingOf("J3245", 1)} / ${castingOf("J3245", 4)}`);
    check("Chrysler pair differ in CSV base_color (blank vs Black) — the JSON backfill evens the display out", (bySkuVar("J3245", 1)?.[col("base_color")] ?? "") === "" && bySkuVar("J3245", 4)?.[col("base_color")] === "Black", JSON.stringify([bySkuVar("J3245", 1)?.[col("base_color")], bySkuVar("J3245", 4)?.[col("base_color")]]));
    check("Custom Cougar pair are one casted row (6205) vs the blank-casting non-car row", castingOf("6205", 21) === "6205" && (castingOf("6205", 30) ?? "") === "", `${castingOf("6205", 21)} / ${JSON.stringify(castingOf("6205", 30))}`);
    check("Custom T-Bird pair are one casted row (6207) vs the blank-casting non-car row", castingOf("6207", 7) === "6207" && (castingOf("6207", 24) ?? "") === "", `${castingOf("6207", 7)} / ${JSON.stringify(castingOf("6207", 24))}`);
  }
  const collCount = (rs) => rs.filter((r) => /· \d+ variants$/.test(r.details)).length;
  check("collapsed entries carry a '· N variants' count (202 / 206 / 197 per chunk)", collCount(c5) === 202 && collCount(c6) === 206 && collCount(c7) === 197, `${collCount(c5)} / ${collCount(c6)} / ${collCount(c7)}`);
  // v99: a same-signature TRIPLE (the Blown Truck rows) can share one
  // sig — allow 2+ matches when every matching key is a known-pair key.
  const knownPairKeys = new Set(KNOWN_DUPES.flat());
  check("the variants suffix is not part of the signature", ceNew.filter((r) => /· \d+ variants$/.test(r.details)).every((r) => {
    const s = sig(r);
    const matches = ceNew.filter((x) => sig(x) === s);
    return matches.length === 1 || (matches.length === 2 && KNOWN_DUPES.some(([a, b]) => matches.map((m) => m.key).sort().join() === [a, b].sort().join())) || (matches.length >= 2 && matches.every((m) => knownPairKeys.has(m.key)));
  }));
  const sharedCount = (rs) => {
    const names = new Map();
    for (const r of rs) names.set(r.name, (names.get(r.name) ?? 0) + 1);
    return [...names.entries()].filter(([, n]) => n > 1);
  };
  // Rows sharing a name differ in signature — except the fifteen known
  // dup-pair names, which share both name and signature.
  const dupNames = new Set(KNOWN_DUPES.flat().map((k) => ceByKey.get(k)?.name).filter(Boolean));
  check("rows sharing a name differ in signature (173 / 131 / 150 shared names, except the fifteen known dup pairs)", [c5, c6, c7].every((rs) => {
    const shared = sharedCount(rs);
    return shared.every(([n]) => dupNames.has(n) || new Set(rs.filter((r) => r.name === n).map(sig)).size === rs.filter((r) => r.name === n).length);
  }), `${sharedCount(c5).length} / ${sharedCount(c6).length} / ${sharedCount(c7).length} shared names`);
  // The details line is NOT a unique identifier: 223 groups of new
  // rows share one exact details string across different names
  // (multi-pack siblings share year/series/color/wheels, or the source
  // leaves color/wheels blank on several rows of one release). That is
  // why the collapse key includes the name, and why the live
  // spot-checks below are picked unambiguous (see the guard next to
  // SPOTS): a details-only finder cannot tell such siblings apart.
  // One of them is the BATMOBILE pair that broke the first spot pick:
  // "BATMAN: ARKHAM ASYLUM BATMOBILE" (batmanarkhamasylumbatmobile-x4329-1)
  // and "BATMOBILE" (batmobile-x4331-1) share "2012 · Batman Vehicles
  // Then and Now (2012) · ZAMAC · 5SP 5-Spoke · Malaysia".
  {
    const byDetails = new Map();
    for (const r of ceNew) {
      const l = byDetails.get(r.details) ?? [];
      l.push(r);
      byDetails.set(r.details, l);
    }
    const crossName = [...byDetails.values()].filter((l) => l.length > 1 && new Set(l.map((r) => r.name)).size > 1);
    check("218 cross-name groups share one exact details line in the new rows (multi-pack siblings — expected, not duplicates)", crossName.length === 218, `got ${crossName.length}`);
    check("the Arkham/Batmobile pair shares one details line (the spot that had to be swapped)", byDetails.get("2012 · Batman Vehicles Then and Now (2012) · ZAMAC · 5SP 5-Spoke · Malaysia")?.map((r) => r.key).sort().join() === ["batmanarkhamasylumbatmobile-x4329-1", "batmobile-x4331-1"].sort().join(), JSON.stringify(byDetails.get("2012 · Batman Vehicles Then and Now (2012) · ZAMAC · 5SP 5-Spoke · Malaysia")?.map((r) => r.key)));
  }
  // details have 3 segments instead of 4+ (Batwing: no wheels, no
  // origin; Saturn Lightship / Blimp / Monte Carlo Stocker: no color,
  // no wheels; Deora III: no series, no origin). Every other new row
  // has >= 4 segments.
  const SPARSE = ["batwing-hrw17-1", "blimp-54417-1", "chevymontecarlostocker100-27381-4", "deoraiii-hkk81-1", "thesaturnlightship-ba005-1"];
  check("every new row's details have >= 3 segments", ceNew.every((r) => r.segs.length >= 3), `${ceNew.filter((r) => r.segs.length < 3).length} rows fail`);
  check("the only <4-segment rows are the five known sparse ones", JSON.stringify(ceNew.filter((r) => r.segs.length < 4).map((r) => r.key).sort()) === JSON.stringify(SPARSE), JSON.stringify(ceNew.filter((r) => r.segs.length < 4).map((r) => r.key)));
  // Non-car rows: exactly one per chunk in 6 and 7, none in 5 — the
  // blank-casting 1968 rows (Custom Cougar in chunk 6, Custom T-Bird
  // in chunk 7), pinned by key with the expected details.
  check("chunk 6's non-car row is the blank-casting 1968 Custom Cougar", ceByKey.get("customcougar-6205-30")?.details === "1968 · 1968 Original Sixteen · ZAMAC · RL Red Lines · USA", ceByKey.get("customcougar-6205-30")?.details ?? "missing");
  check("chunk 7's non-car row is the blank-casting 1968 Custom T-Bird", ceByKey.get("customtbird-6207-24")?.details === "1968 · 1968 Original Sixteen · ZAMAC · RL Red Lines · USA", ceByKey.get("customtbird-6207-24")?.details ?? "missing");
  check("chunk 5 has no non-car row (no blank-casting rep in its slice)", !c5.some((r) => ["customcougar-6205-30", "customtbird-6207-24"].includes(r.key)));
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
  await call(ctx, "setCarState", { carKey: "mm013jkg08jln101blvdbruiser-mm013-1", owned: true });
  await call(ctx, "setCarState", { carKey: "jky381cosmiccoupe-jky38-1", owned: true });
  await call(ctx, "setCarState", { carKey: "deoraii-jjk70-1", owned: true });
  const s1 = await call(ctx, "getState", {});
  check("chunk 5/6/7 keys are known: marking one per chunk owned works (+10 each)", s1.stats.owned === 3 && s1.points.lifetime === 30 && s1.points.balance === 30, `owned ${s1.stats.owned} lifetime ${s1.points.lifetime}`);
  check("chunk-5 key is known: the mark is on Blvd Bruiser", stateOf(s1, "mm013jkg08jln101blvdbruiser-mm013-1")?.owned === true);
  check("chunk-6 key is known: the mark is on Cosmic Coupe", stateOf(s1, "jky381cosmiccoupe-jky38-1")?.owned === true);
  check("chunk-7 key is known: the mark is on Deora II", stateOf(s1, "deoraii-jjk70-1")?.owned === true);
}

// --- live: 15 spot-checks in the real built client (5 per chunk) ------------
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

// Fifteen deterministic entries, 5 per chunk, spread across each
// chunk's slice (expected title/series/year/color/wheels read from
// complete-edition.csv at runtime so the test asserts the app renders
// the imported data). One collapsed entry per chunk is included so
// the "N variants" count is checked in the detail sheet.
const SPOTS = [
  // chunk 5
  "mm013jkg08jln101blvdbruiser-mm013-1", "bunsofsteel-fjv59-1", "brickingtrails-hct36-1", "catapult-b3857-3", "beatnikbandit-6217-26",
  // chunk 6
  "jky381cosmiccoupe-jky38-1", "custom69volkswagensquareback-fkv18-1", "convoycustom-v0509-1", "customcougar-b3631-6", "customcamaro-6208-50",
  // chunk 7
  "deoraii-jjk70-1", "customfordmaverick-fyf86-1", "ducati1098r-x2080-1", "enzoferrari-c4362-1", "customfirebird-6212-29",
].map((key) => {
  const r = ceByKey.get(key);
  if (!r) throw new Error(`spot-check key ${key} is not in complete-edition.csv`);
  return { key, name: r.name, details: r.details, year: r.segs[0], series: r.segs[1], color: r.segs[2], wheels: r.segs[3], variants: /· (\d+) variants$/.exec(r.details)?.[1] ?? null };
});
check("spot-check set includes one collapsed entry per chunk (3 / 2 / 2 variants)", SPOTS.some((s) => s.key === "beatnikbandit-6217-26" && s.variants === "3") && SPOTS.some((s) => s.key === "customcamaro-6208-50" && s.variants === "2") && SPOTS.some((s) => s.key === "enzoferrari-c4362-1" && s.variants === "2"), JSON.stringify(SPOTS.map((s) => [s.key, s.variants])));
// The live finder below matches tiles by their details line alone, so
// a spot is only usable if no details-twin can come before it under
// its own name search: no other catalog entry shares the spot's
// details AND has a name containing the spot's name AND sorts before
// the spot's name. (BATMOBILE failed this: "BATMAN: ARKHAM ASYLUM
// BATMOBILE" shares its exact details line, its name contains
// "batmobile", and it sorts first — the finder opened the Arkham car.
// Bricking Trails replaced it. The two remaining twin spots are safe:
// "JKY37_1_FORD ESCORT" shares the Cosmic Coupe's details but its
// name does not contain the spot name, and "JJH93_1_DEORA II" contains
// "deora ii" but sorts after "DEORA II".)
check("every spot is unambiguous to the details-only finder (no earlier-sorting details-twin under its own name search)", SPOTS.every((s) => {
  const q = s.name.toLowerCase();
  return !CATALOG.some((c) => c.k !== s.key && (c.x ?? "") === s.details && c.n.toLowerCase().includes(q) && c.n.localeCompare(s.name) < 0);
}), JSON.stringify(SPOTS.filter((s) => CATALOG.some((c) => c.k !== s.key && (c.x ?? "") === s.details && c.n.toLowerCase().includes(s.name.toLowerCase()) && c.n.localeCompare(s.name) < 0)).map((s) => s.key)));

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
    const work = mkdtempSync(join(tmpdir(), "ce-chunks5-7-"));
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
      const profile = mkdtempSync(join(tmpdir(), "ce-chunks5-7-prof-"));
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
              const found = await evalJs(`(() => [...document.querySelectorAll('.tile-details')].some((p) => (p.textContent || '').trim() === ${JSON.stringify(details)}))()`).catch(() => false);
              if (found) return true;
              await evalJs(`(() => { const g = document.querySelector('[data-group="${groupKey}"]'); if (!g) return false; const b = g.querySelector('button[aria-expanded="false"]'); if (!b) return false; b.click(); return true; })()`).catch(() => false);
              await evalJs(`(() => { const b = [...document.querySelectorAll('button')].find((x) => (x.textContent || '').trim() === 'Show more cars'); if (b) b.click(); return true; })()`).catch(() => false);
              await sleep(500);
            }
            return false;
          };
          const openTile = async (spot) =>
            evalJs(`(() => { const p = [...document.querySelectorAll('.tile-details')].find((x) => (x.textContent || '').trim() === ${JSON.stringify(spot.details)}); if (!p) return false; const tile = p.closest('.tile'); if (!tile) return false; const btn = tile.querySelector('button[aria-label^="Open "]'); if (btn) { btn.click(); return true; } const tt = tile.querySelector('.tt'); if (tt) { tt.click(); return true; } return false; })()`).catch(() => false);

          await click(`document.querySelector('.mb')?.click()`);
          await sleep(800);
          check("navigated to All Cars", (await nav("All Cars")) === true);
          await sleep(1200);
          // Switch to list layout so tiles carry their details line.
          await click(`(() => { const g = document.querySelector('[aria-label="Collection layout"]'); const b = g ? [...g.querySelectorAll('button')].find((x) => (x.textContent || '').includes('List')) : null; b?.click(); return !!b; })()`);
          await sleep(1000);
          check("list layout shows tile details lines", (await evalJs(`document.querySelectorAll('.tile-details').length`)) > 0);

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
