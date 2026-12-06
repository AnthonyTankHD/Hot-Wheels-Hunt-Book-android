// Regression test for Complete Edition chunk 1 (pilot), v89 — now run
// against the cumulative v97 catalog (chunks 1–15). Chunk 1 of the
// Complete Edition import (rabernethy/HotWheelsCompleteList — the
// Showcase catalog) lands 1,731 new catalog entries in the Android
// app: 207 castings, 2,443 raw rows = 2,036 collapsed + 407 collapsed-away
// (+ 0 QA excluded), 305 already represented by entries the app already
// had. Final catalog after chunks 1–15 is 29,706 entries
// (5,572 + 24,134). Chunk-1-specific checks below are scoped to the
// first 1,731 rows of customize/complete-edition.csv (the CSV is
// ordered by chunk: chunk 1, then 2, then 3, then 4, then 5, then 6,
// then 7, then 8, then 9, then 10, then 11, then 12, then 13, then 14,
// then 15); the cumulative checks (catalog total, key distinctness,
// owned-state diff) cover all 24,134 import rows. Chunks 2–4 have their own suite:
// scripts/test-complete-edition-chunks-2-4.mjs. Chunks 5–7 have theirs:
// scripts/test-complete-edition-chunks-5-7.mjs. Chunks 8–10 have theirs:
// scripts/test-complete-edition-chunks-8-10.mjs.
//
// Per-chunk verification checklist (plan §9) covered here:
//   1. Row counts reconcile (raw = collapsed + collapsed-away + QA).
//   2. Owned-state diff: a seeded book's owned state (owned cars/copies,
//      points, streak, TH/STH, Disney marks) is exactly the seeded values
//      — the enlarged catalog changed nothing — plus a backup
//      export/import round-trip on that seeded book (plan §10.8 hazard:
//      restore silently drops unknown keys, so a key error would orphan
//      owned data).
//   3. Spot-checks: 5 deterministic chunk-1 entries opened in the real
//      built client (title, series, year, color, wheels render; search
//      finds them by name and by series).
//   4. Key check: 0 collisions against the full existing key set, every
//      key matches the import key pattern.
//   5. No duplicates: no two chunk-1 entries share a display signature
//      (name + year + series + color + wheels).
//   + Perf (plan §8 method): a Bun probe against the NEW 29,706-entry
//     catalog measuring haystack build, search scan, castingBase
//     grouping, full sort, and known-Map build; the steady-state
//     search+group+sort cycle must stay under the 150 ms search grade.
//
// Source checks + a live harness (real server actions against fresh
// in-memory SQLite DBs, bun:sqlite + drizzle) + a live headless-Chromium
// check against the real built client. The live Chromium section needs a
// Chromium binary (CHROMIUM_PATH, or the Playwright cache) and a built
// client (client/dist-android); it skips cleanly without either.
// Exits non-zero if any check fails.
//
//   bun scripts/test-complete-edition-chunk-1.mjs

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

const STAMP = "v99-2026-12-05-complete-edition-name-cleanup";
const strip = (s) => (s || "").toLowerCase().replace(/[^a-z0-9]/g, "");

// Chunk-1 import rows, keyed by key, with details split into segments.
// Details format (gen-complete-edition.mjs): "year · series · color ·
// wheels · origin [· rarity] [· N variants]" — the first four segments
// are always year/series/color/wheels (verified below: every row's
// first segment is a 4-digit year and every row has >= 4 segments).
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
  check("catalog has 29,706 entries (5,572 + 24,134)", CATALOG.length === 29706, `got ${CATALOG.length}`);
  check("catalog.ts header says 29706-entry literal", has(read(["server", "src", "catalog.ts"]), "29706-entry literal"));
  check("complete-edition.csv has 24,134 data rows (chunks 1–15)", ceData.length === 24134, `got ${ceData.length}`);
  // CSV is ordered by chunk (generator emits in chunk order, and the
  // chunk-1 file was restored byte-identical from the v89 ship before
  // the chunks 2–4 rows were appended; chunks 5–7 were appended by the
  // generator's --append mode): chunk 1 = rows 1–1,731,
  // chunk 2 = 1,732–3,433, chunk 3 = 3,434–5,182, chunk 4 = 5,183–6,788,
  // chunk 5 = 6,789–8,418, chunk 6 = 8,419–9,816, chunk 7 = 9,817–11,281,
  // chunk 8 = 11,282–13,004, chunk 9 = 13,005–14,627, chunk 10 = 14,628–16,192.
  check("CSV chunk boundaries are the sentinels (chunk 1 first/last, chunk 2 first, chunk 4 last)", ceData[0]?.key === "32ford-jkx50-1" && ceData[1730]?.key === "31doozie-9649-6" && ceData[1731]?.key === "jky31165mustang22fastback-jky31-1" && ceData[6787]?.key === "ambulance-6451-13", `${ceData[0]?.key} / ${ceData[1730]?.key} / ${ceData[1731]?.key} / ${ceData[6787]?.key}`);
  check("complete-edition.csv header is name,tags,details,key", eq(ceHeader, ["name", "tags", "details", "key"]));
  check("every import row has a name, details, and key", ceData.every((r) => r.name.trim() !== "" && r.details.trim() !== "" && r.key.trim() !== ""));
  check("every import row's details start with a 4-digit year", ceData.every((r) => /^\d{4}$/.test(r.segs[0] ?? "")), `${ceData.filter((r) => !/^\d{4}$/.test(r.segs[0] ?? "")).length} rows fail`);
  check("every chunk-1 row's details have >= 4 segments (year/series/color/wheels)", ceData.slice(0, 1731).every((r) => r.segs.length >= 4), `${ceData.slice(0, 1731).filter((r) => r.segs.length < 4).length} rows fail`);
  // Chunks 2–10 add eight sparse rows whose source lacks a field (no
  // wheels + no origin, or no series + no origin), chunks 11–13 add
  // eight more (three in chunk 11, four in chunk 12, one in chunk 13),
  // and chunks 14–15 add thirteen more (nine in chunk 14, four in
  // chunk 15), so the cumulative floor is 3 segments — and they are
  // exactly these twenty-nine known rows (two from chunks 2–4, five from
  // chunks 5–7, one from chunks 8–10, eight from chunks 11–13, thirteen
  // from chunks 14–15).
  check("every import row's details have >= 3 segments", ceData.every((r) => r.segs.length >= 3), `${ceData.filter((r) => r.segs.length < 3).length} rows fail`);
  check("the only <4-segment rows are the twenty-nine known sparse ones", (() => { const short = ceData.filter((r) => r.segs.length < 4).map((r) => r.key).sort(); return JSON.stringify(short) === JSON.stringify(["09auditts-r8480-2", "69dodgechargerdaytona-jjm52-1", "87buickregalgnx-hdg67-1", "batwing-hrw17-1", "bigheadlights1taurusstocker100-big headlights-1", "bigheadlights2taurusstocker100-big headlights-2", "blimp-54417-1", "casacristo50003pack-m5928-2", "chevymontecarlostocker100-27381-4", "deoraiii-hkk81-1", "invisiblejet-v8014-1", "pontiacgrandprixstocker100-17629-1", "pontiacgrandprixstocker100-26506-6", "porsche911-21539-1", "propperchopper-15260-1", "rangeroverclassic-hxn09-2", "rodgerdodger-l2117-1", "scoolbus-6468-5", "smallheadlights1taurusstocker100-small headlights-1", "smallheadlights2taurusstocker100-small headlights-2", "spiderman-w2387-3", "supervan-x8322-1", "taurusstocker100-27842-1", "tbucket-w4648-6", "thesaturnlightship-ba005-1", "tiefighter-drx09-1", "twinmill-6258-8", "twinmill-frn35-1", "zotic-x1111-2"]); })(), JSON.stringify(ceData.filter((r) => r.segs.length < 4).map((r) => r.key)));
  check("every import row is present in the generated catalog", ceData.every((r) => CATALOG.some((c) => c.k === r.key && c.n === r.name && (c.x ?? "") === r.details)), "a row's name/details differ from catalog.ts");
  check("no import row is a QA test row", !ceData.some((r) => r.name.startsWith("QA_Playground")));
  const carsRows = parseCsv(read(["customize", "cars.csv"])).length - 1;
  const disneyRows = parseCsv(read(["customize", "my-cars.csv"])).length - 1;
  check("pre-existing catalog is 5,572 entries (cars.csv + my-cars.csv)", carsRows + disneyRows === 5572, `got ${carsRows} + ${disneyRows}`);
  check("catalog = pre-existing 5,572 + chunks 1–15 24,134", CATALOG.length === carsRows + disneyRows + ceData.length);
  check("generator script exists", existsSync(at("scripts", "gen-complete-edition.mjs")));
  check("source CSV exists (36,819 rows + header)", parseCsv(read(["customize", "complete-edition-source.csv"])).length - 1 === 36819, `got ${parseCsv(read(["customize", "complete-edition-source.csv"])).length - 1}`);
  check("extras JSON exists and parses", (() => { try { return typeof JSON.parse(read(["customize", "complete-edition-extras.json"])) === "object"; } catch { return false; } })());
  check("chunk table exists with 15 chunks", (() => { try { return JSON.parse(read(["customize", "complete-edition-chunks.json"])).length === 15; } catch { return false; } })());
  const table = JSON.parse(read(["customize", "complete-edition-chunks.json"]));
  const c1 = table[0];
  check("chunk table chunk 1 is 207 castings", c1.castings === 207, `got ${c1.castings}`);
  check("chunk table chunk 1 reconciles: 2,443 raw = 2,036 collapsed + 407 collapsed-away (+ 0 QA)", c1.raw_rows === 2443 && c1.collapsed_variants === 2036 && c1.raw_rows - c1.collapsed_variants === 407, JSON.stringify(c1));
  check("chunk table chunk 1: 2,036 collapsed - 305 already represented = 1,731 new", c1.collapsed_variants - c1.already_represented === 1731 && c1.new_entries === 1731, JSON.stringify(c1));
  check("chunk table chunk 1 already-represented is 305", c1.already_represented === 305, `got ${c1.already_represented}`);
  check("apply-customize.mjs reads complete-edition.csv", has(read(["scripts", "apply-customize.mjs"]), 'readCars("complete-edition.csv"'));
  check("gen-complete-edition.mjs documents the key rule", has(read(["scripts", "gen-complete-edition.mjs"]), "strip(name)-sku-titlevariation"));
  const stamp = read(["client", "src", "build-stamp.ts"]);
  check(`stamp is ${STAMP}`, has(stamp, `"${STAMP}"`));
  check("shell stays 7 (no native change)", /SHELL_VERSION = 7/.test(stamp));
  check("package.json description says 29,706-car catalog", has(read(["package.json"]), "29,706-car catalog"));
  check("addCustomCar description says 29,706-car catalog", has(read(["server", "src", "actions.ts"]), "29,706-car catalog"));
  check("App.tsx search comment says up to 29,706-car", has(read(["client", "src", "App.tsx"]), "29,706-car"));
}

// --- keys: pattern + distinctness + no collisions ---------------------------
console.log("keys");
{
  // Chunk-1 rows are the first 1,731 of the cumulative CSV (see above).
  // Chunk-1-specific counts are scoped to them; the pattern and
  // collision checks run over all 24,134 import rows.
  const ceChunk1 = ceData.slice(0, 1731);
  const keys = ceChunk1.map((r) => r.key);
  check("all 1,731 chunk-1 import keys are distinct", new Set(keys).size === 1731, `got ${new Set(keys).size} distinct`);
  // Import key pattern (plan §7): strip(name)-sku-titlevariation, with
  // "-year" tiebreaker, or strip(name)-sku, or the -x<objectID[:8]>
  // fallback for rows with no sku. The sku is the source sku field
  // lowercased — and the source sku itself can carry punctuation
  // ("89388 & 47084", "65867-83", "CHK68_X6999", "GHD50, DTY11" on the
  // chunk-11 Nerve Hammer, and now "P6282 P7790" / "N3824 N1589" plus
  // the space-carrying "Big headlights" / "Small headlights" skus on
  // the chunk-14 Taurus Stocker variants), so the sku part of the pattern
  // allows the source's own spaces, "&", commas, hyphens, and
  // underscores.
  const keyRe = /^(?:x[a-z0-9]{8}|[a-z0-9][a-z0-9 &,\-_]*)(-\d+)?(-\d{4})?$/;
  // v99: keys are derived from the RAW (pre-cleanup) names — the display
  // name no longer matches the key prefix for cleaned rows. The pattern
  // check must use the raw name. A clean name can have several raw names
  // (79 clean names are fed by 2+ old names) — try each, and always try
  // the current name itself too (a row whose display name was already
  // clean has raw == current name).
  const reverseCleanup = {};
  for (const [raw, clean] of Object.entries(CLEANUP_TABLE)) (reverseCleanup[clean] ??= []).push(raw);
  const rawCandidates = (name) => [name, ...(reverseCleanup[name] ?? [])];
  const badPattern = ceData.filter((r) => {
    return !rawCandidates(r.name).some((raw) => {
      const base = strip(raw);
      if (!r.key.startsWith(`${base}-`)) return false;
      return keyRe.test(r.key.slice(base.length + 1));
    });
  });
  check("every import key matches the import key pattern", badPattern.length === 0, JSON.stringify(badPattern.slice(0, 3)));
  const punctuated = ceData.filter((r) => /[ &,]/.test(r.key.slice(strip(r.name).length + 1)));
  check("only 9 keys carry source-sku spaces/&/, (skus '89388 & 47084', '29633 29506', 'GHD50, DTY11', 'P6282 P7790', 'N3824 N1589', 'Big headlights', 'Small headlights')", punctuated.length === 9 && punctuated.some((r) => r.key === "8938847084157chevy-89388 & 47084-1") && punctuated.some((r) => r.key === "29633295061deora-29633 29506-1") && punctuated.some((r) => r.key === "ghd50dty111nervehammer-ghd50, dty11-1") && punctuated.some((r) => r.key === "p6282p77901subaruimpreza-p6282 p7790-1") && punctuated.some((r) => r.key === "n3824n15891volkswagennewbeetlecup-n3824 n1589-1") && punctuated.some((r) => r.key === "bigheadlights1taurusstocker100-big headlights-1") && punctuated.some((r) => r.key === "bigheadlights2taurusstocker100-big headlights-2") && punctuated.some((r) => r.key === "smallheadlights1taurusstocker100-small headlights-1") && punctuated.some((r) => r.key === "smallheadlights2taurusstocker100-small headlights-2"), JSON.stringify(punctuated.map((r) => r.key)));
  if (punctuated.length > 0) console.log(`  info sku-punctuation keys: ${punctuated.map((r) => r.key).join(" | ")}`);
  const fallback = ceChunk1.filter((r) => /^x[a-z0-9]{8}$/.test(r.key.slice(strip(r.name).length + 1)));
  check("the -x<objectID[:8]> fallback is exercised in chunk 1 (18 keys)", fallback.length === 18, `${fallback.length} fallback keys`);
  const catalogKeys = CATALOG.map((c) => c.k);
  check("all 29,706 catalog keys are distinct", new Set(catalogKeys).size === 29706, `got ${new Set(catalogKeys).size} distinct`);
  const oldKeys = new Set(catalogKeys.filter((k) => !ceByKey.has(k)));
  check("pre-existing key space is 5,572 keys", oldKeys.size === 5572, `got ${oldKeys.size}`);
  check("no import key collides with the pre-existing key space", ceData.every((r) => !oldKeys.has(r.key)));
  check("no import key is a bare strip(name) (the old fallback) reused by an old entry", ceData.every((r) => r.key !== strip(r.name) || !oldKeys.has(r.key)));
}

// --- no duplicates: display signature ---------------------------------------
console.log("no duplicates");
{
  // Display signature: name + year + series + color + wheels, derived
  // from each emitted row's details. The " · N variants" suffix and
  // origin/rarity segments are NOT part of the signature.
  const sig = (r) => [r.name, r.segs[0], r.segs[1], r.segs[2], r.segs[3]].join(" | ");
  const seen = new Map();
  const dupes = [];
  // Chunk-1 rows only (chunks 2–4 carry two known same-signature pairs
  // — see test-complete-edition-chunks-2-4.mjs).
  for (const r of ceData.slice(0, 1731)) {
    const s = sig(r);
    if (seen.has(s)) dupes.push([seen.get(s), r]);
    else seen.set(s, r);
  }
  check("no two chunk-1 entries share a display signature", dupes.length === 0, JSON.stringify(dupes.slice(0, 2).map(([a, b]) => [a.key, b.key])));
  const collapsed = ceData.slice(0, 1731).filter((r) => /· \d+ variants$/.test(r.details));
  check("collapsed entries carry a '· N variants' count (256 in chunk 1)", collapsed.length === 256, `got ${collapsed.length}`);
  check("the variants suffix is not part of the signature (a collapsed row still has a unique signature)", collapsed.every((r) => {
    const s = sig(r);
    return ceData.slice(0, 1731).filter((x) => sig(x) === s).length === 1;
  }));
  const names = new Map();
  for (const r of ceData.slice(0, 1731)) names.set(r.name, (names.get(r.name) ?? 0) + 1);
  const sharedNames = [...names.entries()].filter(([, n]) => n > 1);
  check("rows sharing a name differ in signature (175 shared names, all distinct)", sharedNames.length > 0 && sharedNames.every(([n]) => new Set(ceData.slice(0, 1731).filter((r) => r.name === n).map(sig)).size === ceData.slice(0, 1731).filter((r) => r.name === n).length), `${sharedNames.length} shared names`);
}

// --- owned-state diff + backup round-trip (live actions, no browser) --------
console.log("owned-state diff + backup round-trip");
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
  // Seeded book: a pre-existing catalog entry (16 Angels, TH, 2 copies),
  // another pre-existing entry (Custom Otto), and a Disney car with a
  // Chase mark (Lightning McQueen, dccarsm1). Points: 16 Angels
  // 10 + 2 (extra copy) + 50 (TH) = 62, Custom Otto 10, McQueen 10
  // (Chase awards nothing) = 82 lifetime / 82 spendable. No visits are
  // recorded, so the streak is 0 / 0.
  const db1 = openDb();
  const ctx1 = makeCtx(db1);
  await call(ctx1, "setCarState", { carKey: "16angels", owned: true, count: 2, isTh: true });
  await call(ctx1, "setCarState", { carKey: "customotto", owned: true });
  await call(ctx1, "setCarState", { carKey: "dccarsm1", owned: true, isChase: true });
  const s1 = await call(ctx1, "getState", {});
  check("seeded book: catalog total is 29,706", s1.stats.total === 29706, `got ${s1.stats.total}`);
  check("seeded book: 3 owned cars", s1.stats.owned === 3, `got ${s1.stats.owned}`);
  check("seeded book: 4 copies (16 Angels x2)", s1.stats.copies === 4, `got ${s1.stats.copies}`);
  check("seeded book: 1 Treasure Hunt, 0 Super Treasure Hunt", s1.stats.th === 1 && s1.stats.sth === 0, `got th ${s1.stats.th} sth ${s1.stats.sth}`);
  check("seeded book: points are 82 lifetime / 82 spendable", s1.points.lifetime === 82 && s1.points.balance === 82, `got ${s1.points.lifetime} / ${s1.points.balance}`);
  check("seeded book: streak is 0 / 0 (no visits recorded)", s1.streak.current === 0 && s1.streak.best === 0, JSON.stringify(s1.streak));
  check("seeded book: 16 Angels is owned x2 and TH", (() => { const r = stateOf(s1, "16angels"); return !!r && r.owned && r.count === 2 && r.isTh && !r.isSth; })(), JSON.stringify(stateOf(s1, "16angels")));
  check("seeded book: Custom Otto is owned x1, no marks", (() => { const r = stateOf(s1, "customotto"); return !!r && r.owned && r.count === 1 && !r.isTh && !r.isSth && !r.isChase; })(), JSON.stringify(stateOf(s1, "customotto")));
  check("seeded book: Lightning McQueen is owned with the Chase mark", (() => { const r = stateOf(s1, "dccarsm1"); return !!r && r.owned && r.count === 1 && r.isChase && !r.isSuperChase && !r.isScavenger; })(), JSON.stringify(stateOf(s1, "dccarsm1")));
  check("seeded book: exactly 3 car-state rows (nothing else marked)", s1.carStates.length === 3, `got ${s1.carStates.length}`);
  check("seeded book: no imported entry is owned or marked", !s1.carStates.some((r) => ceByKey.has(r.carKey)));
  check("seeded book: no photos (import brings no photos)", s1.stats.photoCount === 0 && s1.photos.length === 0);

  // Backup round-trip: export the seeded book, restore into a fresh DB.
  const exported = await call(ctx1, "exportBackup", {});
  const file = JSON.parse(exported.json);
  check("export carries the 3 owned cars", Object.keys(file.own ?? {}).filter((k) => file.own[k]).length === 3, JSON.stringify(Object.keys(file.own ?? {})));
  const db2 = openDb();
  const ctx2 = makeCtx(db2);
  const res = await call(ctx2, "importBackup", { json: JSON.stringify(file) });
  check("restore succeeds", res.ok === true, res.error ?? "");
  const s2 = await call(ctx2, "getState", {});
  check("restored book: catalog total is still 29,706", s2.stats.total === 29706, `got ${s2.stats.total}`);
  check("restored book: owned/copies/th/sth match the seed exactly", s2.stats.owned === 3 && s2.stats.copies === 4 && s2.stats.th === 1 && s2.stats.sth === 0, JSON.stringify(s2.stats));
  check("restored book: points are still 82 / 82", s2.points.lifetime === 82 && s2.points.balance === 82, `got ${s2.points.lifetime} / ${s2.points.balance}`);
  check("restored book: streak is still 0 / 0", s2.streak.current === 0 && s2.streak.best === 0, JSON.stringify(s2.streak));
  const seededFlags = (s) => s.carStates.map((r) => [r.carKey, r.owned, r.count, r.isTh, r.isSth, r.isChase, r.isSuperChase, r.isScavenger]).sort();
  check("restored book: car states match the seed row for row", eq(seededFlags(s2), seededFlags(s1)), JSON.stringify(seededFlags(s2)));
  check("restored book: still no imported entry owned or marked", !s2.carStates.some((r) => ceByKey.has(r.carKey)));

  // A chunk-1 key is a real, known key to the server: marking one owned
  // works and earns the normal +10 (proves the import is live, not just
  // text in catalog.ts).
  await call(ctx2, "setCarState", { carKey: "32ford-jkx50-1", owned: true });
  const s3 = await call(ctx2, "getState", {});
  check("chunk-1 key is known: marking '32 Ford owned works (+10)", s3.stats.owned === 4 && s3.points.lifetime === 92 && s3.points.balance === 92, `owned ${s3.stats.owned} lifetime ${s3.points.lifetime}`);
  check("chunk-1 key is known: the mark is on the chunk-1 entry", stateOf(s3, "32ford-jkx50-1")?.owned === true);
}

// --- perf (plan §8 method, Bun probe against the NEW catalog) ---------------
console.log("perf at 29,706 entries");
{
  // Replicates App.tsx's per-filter-cycle ops (same shapes as
  // ~/workspace/hotwheels-catalog-check/perf-probe.mjs, adapted to the
  // real 29,706-entry CATALOG instead of building a combined set): the
  // haystack is name + details + tag labels, the scan is a linear
  // includes(), grouping is castingBase over the whole set, then a full
  // sort by name, and the known-Map build is the getState one.
  const TAG_LABELS = "unleashed unleashed2 infinite rush mainline showcase disney fantasy dlc";
  const haystack = (c) => `${c.n} ${(c.x ?? "")} ${TAG_LABELS}`.toLowerCase();
  const castingBase = (n) =>
    n.replace(/^(19|20)\d\d\s+/, "").replace(/\s*\(.*?\)\s*$/, "").replace(/\s+(II|III|IV|2|3|4|5)\s*$/, "").trim().toLowerCase();
  const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
  const time3 = (fn) => {
    const ts = [];
    for (let i = 0; i < 3; i++) {
      const t0 = performance.now();
      fn();
      ts.push(performance.now() - t0);
    }
    return median(ts);
  };
  const list = CATALOG;
  const hay = time3(() => list.map(haystack));
  console.log(`  haystack build (one-time, WeakMap-cached in the app): ${hay.toFixed(1)} ms`);
  const queries = ["16 angels", "mustang", "2020", "treasure", "porsche", "x"];
  const scans = {};
  for (const q of queries) {
    scans[q] = time3(() => { let n = 0; for (const h of list.map(haystack)) if (h.includes(q)) n++; return n; });
  }
  // The scan above rebuilds haystacks per run on purpose (worst case);
  // the app caches them, so also time the cached scan the app pays.
  const cachedHay = list.map(haystack);
  const cachedScans = {};
  for (const q of queries) {
    cachedScans[q] = time3(() => { let n = 0; for (const h of cachedHay) if (h.includes(q)) n++; return n; });
  }
  const worstScan = Math.max(...Object.values(cachedScans));
  for (const q of queries) console.log(`  search "${q}": ${cachedScans[q].toFixed(1)} ms (uncached ${scans[q].toFixed(1)} ms)`);
  const grouping = time3(() => {
    const g = new Map();
    for (const c of list) { const b = castingBase(c.n); g.set(b, (g.get(b) || 0) + 1); }
    return g.size;
  });
  console.log(`  castingBase grouping (all): ${grouping.toFixed(1)} ms`);
  const sorting = time3(() => [...list].sort((a, b) => a.n.localeCompare(b.n)));
  console.log(`  full sort by name: ${sorting.toFixed(1)} ms`);
  const knownMap = time3(() => new Map(list.map((c) => [c.k, c])));
  console.log(`  known Map build (per getState): ${knownMap.toFixed(1)} ms`);
  const cycle = worstScan + grouping + sorting;
  console.log(`  steady-state search+group+sort cycle (worst query): ${cycle.toFixed(1)} ms`);
  check("haystack build is under 150 ms", hay < 150, `${hay.toFixed(1)} ms`);
  check("worst search scan is under 150 ms", worstScan < 150, `${worstScan.toFixed(1)} ms`);
  check("castingBase grouping is under 150 ms", grouping < 150, `${grouping.toFixed(1)} ms`);
  check("full sort is under 150 ms", sorting < 150, `${sorting.toFixed(1)} ms`);
  check("known Map build is under 150 ms", knownMap < 150, `${knownMap.toFixed(1)} ms`);
  check("steady-state search+group+sort cycle is under the 150 ms search grade", cycle < 150, `${cycle.toFixed(1)} ms`);
}

// --- live: 5 spot-checks in the real built client ---------------------------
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

// Five deterministic chunk-1 entries (keys from the task; expected
// title/series/year/color/wheels read from complete-edition.csv at
// runtime so the test asserts the app renders the imported data).
const SPOTS = ["32ford-jkx50-1", "47chevyfleetline-jjj16-1", "20toyotagrsupra-jhx87-1", "2017nissangtrr35-jky01-1", "21fordbronco-hyx50-1"].map((key) => {
  const r = ceByKey.get(key);
  if (!r) throw new Error(`spot-check key ${key} is not in complete-edition.csv`);
  return { key, name: r.name, details: r.details, year: r.segs[0], series: r.segs[1], color: r.segs[2], wheels: r.segs[3], variants: /· (\d+) variants$/.exec(r.details)?.[1] ?? null };
});
check("spot-check set includes a collapsed entry with a variants count", SPOTS.some((s) => s.key === "21fordbronco-hyx50-1" && s.variants === "2"), JSON.stringify(SPOTS.map((s) => [s.key, s.variants])));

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
    const work = mkdtempSync(join(tmpdir(), "ce-chunk1-"));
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
      const profile = mkdtempSync(join(tmpdir(), "ce-chunk1-prof-"));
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
