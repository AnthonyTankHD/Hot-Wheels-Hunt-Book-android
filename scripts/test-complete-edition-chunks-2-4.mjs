// Regression test for Complete Edition chunks 2–4, v90 (ship 2 of the
// import, after the chunk-1 pilot passed its phone test). Chunks 2–4
// of the Complete Edition import (rabernethy/HotWheelsCompleteList —
// the Showcase catalog) add 5,057 new catalog entries:
//   chunk 2: 168 castings, 2,476 raw = 1,964 collapsed + 512
//     collapsed-away, 262 already represented, 1,702 new.
//   chunk 3: 233 castings, 2,497 raw = 2,105 collapsed + 392
//     collapsed-away, 356 already represented, 1,749 new.
//   chunk 4: 409 castings, 2,493 raw = 2,115 collapsed + 378
//     collapsed-away, 509 already represented, 1,606 new.
// Final catalog after chunks 1–4 is 12,360 entries (7,303 + 5,057);
// the cumulative catalog is now 29,706 after chunks 14–15 (v97).
// The CSV is ordered by chunk (chunk 1 = rows 1–1,731, chunk 2 =
// 1,732–3,433, chunk 3 = 3,434–5,182, chunk 4 = 5,183–6,788; chunks
// 5–7 follow as rows 6,789–11,281, chunks 8–10 as rows 11,282–16,192); the
// "new rows" below are rows 1,732–6,788. Chunk 1 keeps its own suite
// (test-complete-edition-chunk-1.mjs, now run against the cumulative
// catalog); the owned-state diff + backup round-trip live there and
// cover all 24,134 import rows. This suite covers the delta.
//
// Per-chunk verification checklist (plan §9) covered here:
//   1. Row counts reconcile per chunk (raw = collapsed +
//      collapsed-away + QA; collapsed - already represented = new).
//   2. A chunk-2 key is a real, known key to the server: marking one
//      owned works and earns the normal +10 (proves the new keys are
//      live, not just text in catalog.ts). The full seeded-book
//      owned-state diff + backup round-trip is in the chunk-1 suite.
//   3. Spot-checks: 5 deterministic entries per chunk (15 total)
//      opened in the real built client (title, series, year, color,
//      wheels render; search finds them by name and by series).
//   4. Key check: 0 collisions against the 7,303-key v89 key space,
//      every key matches the import key pattern.
//   5. No duplicates: exactly five known same-signature pairs across
//      the new rows (two castings of one '67 Camaro ZAMAC release;
//      one casting's two SKUs of one '99 F-150 SVT Lightning where
//      the CSV color is blank on one row and the JSON backfills
//      Black; plus three v99 pairs — a second '67 Camaro pair and a
//      '58 Corvette Coupe TRIPLE — whose raw names differed and
//      cleaned onto one name in the v99 name cleanup) — documented,
//      not silently dropped, because the chunk table counts
//      reconcile exactly only with them in.
//
// Source checks + a small live harness (real server actions against a
// fresh in-memory SQLite DB, bun:sqlite + drizzle) + a live
// headless-Chromium check against the real built client. The live
// Chromium section needs a Chromium binary (CHROMIUM_PATH, or the
// Playwright cache) and a built client (client/dist-android); it skips
// cleanly without either. Exits non-zero if any check fails.
//
//   bun scripts/test-complete-edition-chunks-2-4.mjs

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
  // New rows: everything after the 1,731 chunk-1 rows (CSV ordered by
  // chunk). Per-chunk slices: chunk 2 = rows 1,732–3,433, chunk 3 =
  // 3,434–5,182, chunk 4 = 5,183–6,788.
  const ceNew = ceData.slice(1731, 6788); // chunks 2–4 only: the file now continues with chunks 5–7
  const c2 = ceData.slice(1731, 3433);
  const c3 = ceData.slice(3433, 5182);
  const c4 = ceData.slice(5182, 6788);
  check("catalog has 29,706 entries (26,844 + 2,862)", CATALOG.length === 29706, `got ${CATALOG.length}`);
  check("complete-edition.csv has 24,134 data rows (chunks 1–15)", ceData.length === 24134, `got ${ceData.length}`);
  check("chunks 2–4 add 5,057 new rows", ceNew.length === 5057, `got ${ceNew.length}`);
  check("chunk slices are 1,702 / 1,749 / 1,606 rows", c2.length === 1702 && c3.length === 1749 && c4.length === 1606, `${c2.length} / ${c3.length} / ${c4.length}`);
  check("CSV chunk boundaries are the sentinels (chunk 2 first/last, chunk 3 first/last, chunk 4 first/last)", c2[0]?.key === "jky31165mustang22fastback-jky31-1" && c2[1701]?.key === "57tbird-2013-3" && c3[0]?.key === "83chevysilverado-jkl06-1" && c3[1748]?.key === "vettevan-1135-1" && c4[0]?.key === "hondacrx-jkx99-85" && c4[1605]?.key === "ambulance-6451-13", `${c2[0]?.key} / ${c2[1701]?.key} / ${c3[0]?.key} / ${c3[1748]?.key} / ${c4[0]?.key} / ${c4[1605]?.key}`);
  check("every new row has a name, details, and key", ceNew.every((r) => r.name.trim() !== "" && r.details.trim() !== "" && r.key.trim() !== ""));
  check("every new row's details start with a 4-digit year", ceNew.every((r) => /^\d{4}$/.test(r.segs[0] ?? "")), `${ceNew.filter((r) => !/^\d{4}$/.test(r.segs[0] ?? "")).length} rows fail`);
  check("every new row is present in the generated catalog", ceNew.every((r) => CATALOG.some((c) => c.k === r.key && c.n === r.name && (c.x ?? "") === r.details)), "a row's name/details differ from catalog.ts");
  check("no new row is a QA test row", !ceNew.some((r) => r.name.startsWith("QA_Playground")));
  const table = JSON.parse(read(["customize", "complete-edition-chunks.json"]));
  const [t2, t3, t4] = [table[1], table[2], table[3]];
  check("chunk table chunk 2 is 168 castings", t2.castings === 168, `got ${t2.castings}`);
  check("chunk table chunk 2 reconciles: 2,476 raw = 1,964 collapsed + 512 collapsed-away (+ 0 QA)", t2.raw_rows === 2476 && t2.collapsed_variants === 1964 && t2.raw_rows - t2.collapsed_variants === 512, JSON.stringify(t2));
  check("chunk table chunk 2: 1,964 collapsed - 262 already represented = 1,702 new", t2.collapsed_variants - t2.already_represented === 1702 && t2.new_entries === 1702, JSON.stringify(t2));
  check("chunk table chunk 3 is 233 castings", t3.castings === 233, `got ${t3.castings}`);
  check("chunk table chunk 3 reconciles: 2,497 raw = 2,105 collapsed + 392 collapsed-away (+ 0 QA)", t3.raw_rows === 2497 && t3.collapsed_variants === 2105 && t3.raw_rows - t3.collapsed_variants === 392, JSON.stringify(t3));
  check("chunk table chunk 3: 2,105 collapsed - 356 already represented = 1,749 new", t3.collapsed_variants - t3.already_represented === 1749 && t3.new_entries === 1749, JSON.stringify(t3));
  check("chunk table chunk 4 is 409 castings", t4.castings === 409, `got ${t4.castings}`);
  check("chunk table chunk 4 reconciles: 2,493 raw = 2,115 collapsed + 378 collapsed-away (+ 0 QA)", t4.raw_rows === 2493 && t4.collapsed_variants === 2115 && t4.raw_rows - t4.collapsed_variants === 378, JSON.stringify(t4));
  check("chunk table chunk 4: 2,115 collapsed - 509 already represented = 1,606 new", t4.collapsed_variants - t4.already_represented === 1606 && t4.new_entries === 1606, JSON.stringify(t4));
  check("chunks 2–4 new entries sum to 5,057", t2.new_entries + t3.new_entries + t4.new_entries === 5057, `${t2.new_entries + t3.new_entries + t4.new_entries}`);
  const stamp = read(["client", "src", "build-stamp.ts"]);
  check(`stamp is ${STAMP}`, has(stamp, `"${STAMP}"`));
}

// --- keys: pattern + distinctness + no collisions ---------------------------
console.log("keys");
{
  const ceNew = ceData.slice(1731, 6788); // chunks 2–4 only: the file now continues with chunks 5–7
  const c2 = ceData.slice(1731, 3433);
  const c3 = ceData.slice(3433, 5182);
  const c4 = ceData.slice(5182, 6788);
  const keys = ceNew.map((r) => r.key);
  check("all 5,057 new import keys are distinct", new Set(keys).size === 5057, `got ${new Set(keys).size} distinct`);
  // Import key pattern (plan §7): strip(name)-sku-titlevariation, with
  // "-year" tiebreaker, or strip(name)-sku, or the -x<objectID[:8]>
  // fallback for rows with no sku. The sku is the source sku field
  // lowercased — and the source sku itself can carry punctuation
  // ("89388 & 47084", "65867-83"), so the sku part of the pattern
  // allows the source's own spaces, "&", and hyphens.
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
  check("no new key carries source-sku spaces/&", punctuated.length === 0, JSON.stringify(punctuated.map((r) => r.key)));
  const fb = (rs) => rs.filter((r) => /^x[a-z0-9]{8}$/.test(r.key.slice(strip(r.name).length + 1))).length;
  check("the -x<objectID[:8]> fallback counts are 10 / 6 / 10 per chunk", fb(c2) === 10 && fb(c3) === 6 && fb(c4) === 10, `${fb(c2)} / ${fb(c3)} / ${fb(c4)}`);
  const catalogKeys = CATALOG.map((c) => c.k);
  check("all 29,706 catalog keys are distinct", new Set(catalogKeys).size === 29706, `got ${new Set(catalogKeys).size} distinct`);
  // The v89 key space = catalog keys that are not new import rows
  // (5,572 pre-existing + 1,731 chunk-1 = 7,303).
  const chunk1Keys = new Set(ceData.slice(0, 1731).map((r) => r.key));
  const v89Keys = new Set(catalogKeys.filter((k) => !ceByKey.has(k) || chunk1Keys.has(k)));
  check("v89 key space is 7,303 keys", v89Keys.size === 7303, `got ${v89Keys.size}`);
  check("no new import key collides with the v89 key space", ceNew.every((r) => !v89Keys.has(r.key)));
  check("no new key is a chunk-1 key", ceNew.every((r) => !chunk1Keys.has(r.key)));
  check("no new import key is a bare strip(name) (the old fallback) reused by a v89 entry", ceNew.every((r) => r.key !== strip(r.name) || !v89Keys.has(r.key)));
}

// --- no duplicates: display signature ---------------------------------------
console.log("no duplicates");
{
  // Display signature: name + year + series + color + wheels, derived
  // from each emitted row's details. The " · N variants" suffix and
  // origin/rarity segments are NOT part of the signature.
  const sig = (r) => [r.name, r.segs[0], r.segs[1], r.segs[2], r.segs[3]].join(" | ");
  const ceNew = ceData.slice(1731, 6788); // chunks 2–4 only: the file now continues with chunks 5–7
  const c2 = ceData.slice(1731, 3433);
  const c3 = ceData.slice(3433, 5182);
  const c4 = ceData.slice(5182, 6788);
  const seen = new Map();
  const dupes = [];
  for (const r of ceNew) {
    const s = sig(r);
    if (seen.has(s)) dupes.push([seen.get(s), r]);
    else seen.set(s, r);
  }
  // Exactly five known same-signature pairs, documented in the
  // header: two castings of one '67 Camaro ZAMAC release (R8391 vs
  // DTY99), and one casting's two SKUs of one '99 F-150 SVT Lightning
  // (HYX37's CSV color is blank, the JSON backfills Black). Plus
  // three v99 pairs: a second '67 Camaro pair (J2836 / L0492 — two
  // SKUs of one release whose raw names differed and cleaned onto
  // one name), and a '58 Corvette Coupe TRIPLE — three rows
  // (65612-92-1, 65715-1, 65867-91-2) whose raw names differed and
  // cleaned onto one name, so they surface as two pairs sharing the
  // 65867-91-2 row. They are kept, not dropped — the chunk table
  // counts reconcile exactly only with them in — and the variant
  // grouping (v90) shows them as one group card expanding to two
  // (or three) variants.
  // (Pairs are listed in encounter order, each pair in sorted-key
  // order, matching the comparison below.)
  const KNOWN_DUPES = [
    ["67camaro-dty99-1", "67camaro-dwc86-1"],
    ["67camaro-j2836-1", "67camaro-l0492-1"],
    ["6561292158corvettecoupe-65612-92-1", "6586791258corvettecoupe-65867-91-2"],
    ["58corvettecoupe-65715-1", "6586791258corvettecoupe-65867-91-2"],
    ["99fordf150svtlightning-hyx37-1", "99fordf150svtlightning-jbb53-1"],
  ];
  const dupePairs = dupes.map(([a, b]) => [a.key, b.key].sort());
  check("the only same-signature pairs are the five known ones", JSON.stringify(dupePairs) === JSON.stringify(KNOWN_DUPES), JSON.stringify(dupePairs));
  // Why they did not collapse: the collapse key includes the casting,
  // and the source rows prove it — the Camaro pair are different
  // castings, the F-150 pair share a casting but differ in the CSV
  // base_color (blank vs Black), which the JSON backfill then evens
  // out in the displayed color.
  {
    const srcRows = parseCsv(read(["customize", "complete-edition-source.csv"]));
    const srcHead = srcRows[0];
    const col = (n) => srcHead.indexOf(n);
    const bySku = (sku) => srcRows.slice(1).find((r) => r[col("sku")] === sku);
    const camA = bySku("DWC86");
    const camB = bySku("DTY99");
    const fA = bySku("HYX37");
    const fB = bySku("JBB53");
    check("Camaro pair are different castings (R8391 vs DTY99)", camA?.[col("casting_number")] === "R8391" && camB?.[col("casting_number")] === "DTY99", `${camA?.[col("casting_number")]} / ${camB?.[col("casting_number")]}`);
    check("F-150 pair share casting GHB33", fA?.[col("casting_number")] === "GHB33" && fB?.[col("casting_number")] === "GHB33", `${fA?.[col("casting_number")]} / ${fB?.[col("casting_number")]}`);
    check("F-150 pair differ in CSV base_color (blank vs Black) — the JSON backfill evens the display out", (fA?.[col("base_color")] ?? "") === "" && fB?.[col("base_color")] === "Black", JSON.stringify([fA?.[col("base_color")], fB?.[col("base_color")]]));
  }
  const collCount = (rs) => rs.filter((r) => /· \d+ variants$/.test(r.details)).length;
  check("collapsed entries carry a '· N variants' count (292 / 259 / 204 per chunk)", collCount(c2) === 292 && collCount(c3) === 259 && collCount(c4) === 204, `${collCount(c2)} / ${collCount(c3)} / ${collCount(c4)}`);
  check("the variants suffix is not part of the signature", ceNew.filter((r) => /· \d+ variants$/.test(r.details)).every((r) => {
    const s = sig(r);
    const matches = ceNew.filter((x) => sig(x) === s);
    return matches.length === 1 || (matches.length === 2 && KNOWN_DUPES.some(([a, b]) => matches.map((m) => m.key).sort().join() === [a, b].sort().join()));
  }));
  const sharedCount = (rs) => {
    const names = new Map();
    for (const r of rs) names.set(r.name, (names.get(r.name) ?? 0) + 1);
    return [...names.entries()].filter(([, n]) => n > 1);
  };
  // Rows sharing a name differ in signature — except the five known
  // dup-pair names, which share both name and signature.
  const dupNames = new Set(KNOWN_DUPES.flat().map((k) => ceByKey.get(k)?.name).filter(Boolean));
  check("rows sharing a name differ in signature (135 / 181 / 217 shared names, except the five known dup pairs)", [c2, c3, c4].every((rs) => {
    const shared = sharedCount(rs);
    return shared.every(([n]) => dupNames.has(n) || new Set(rs.filter((r) => r.name === n).map(sig)).size === rs.filter((r) => r.name === n).length);
  }), `${sharedCount(c2).length} / ${sharedCount(c3).length} / ${sharedCount(c4).length} shared names`);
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
  check("fresh book: no new-chunk entry is owned or marked", !s0.carStates.some((r) => ceByKey.has(r.carKey) && !ceData.slice(0, 1731).some((x) => x.key === r.carKey)));
  await call(ctx, "setCarState", { carKey: "jky31165mustang22fastback-jky31-1", owned: true });
  await call(ctx, "setCarState", { carKey: "83chevysilverado-jkl06-1", owned: true });
  await call(ctx, "setCarState", { carKey: "hondacrx-jkx99-85", owned: true });
  const s1 = await call(ctx, "getState", {});
  check("chunk 2/3/4 keys are known: marking one per chunk owned works (+10 each)", s1.stats.owned === 3 && s1.points.lifetime === 30 && s1.points.balance === 30, `owned ${s1.stats.owned} lifetime ${s1.points.lifetime}`);
  check("chunk-2 key is known: the mark is on '65 Mustang 2+2 Fastback", stateOf(s1, "jky31165mustang22fastback-jky31-1")?.owned === true);
  check("chunk-3 key is known: the mark is on '83 Chevy Silverado", stateOf(s1, "83chevysilverado-jkl06-1")?.owned === true);
  check("chunk-4 key is known: the mark is on Honda CR-X", stateOf(s1, "hondacrx-jkx99-85")?.owned === true);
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
  // chunk 2
  "65dodgecoronet-fvn72-1", "69dodgecharger500-dhx91-1", "65corvette-k5904-4", "58thunderbird-h9089-1", "65mustangconvertible-13871-2",
  // chunk 3
  "91gmcsyclone-hyy60-1", "71plymouthgtx-grt38-1", "84hurstolds-bdr43-1", "72fordranchero-n9856-25", "94audiavantrs2-hyw82-1",
  // chunk 4
  "2018bentleycontinentalgt3-hrv93-1", "5alarm-ghp61-3", "amcrebelmachine-w4652-1", "1995dodgeram1500truck-57134-1", "amarugtc-hyw36-1",
].map((key) => {
  const r = ceByKey.get(key);
  if (!r) throw new Error(`spot-check key ${key} is not in complete-edition.csv`);
  return { key, name: r.name, details: r.details, year: r.segs[0], series: r.segs[1], color: r.segs[2], wheels: r.segs[3], variants: /· (\d+) variants$/.exec(r.details)?.[1] ?? null };
});
check("spot-check set includes one collapsed entry per chunk (3 / 2 / 2 variants)", SPOTS.some((s) => s.key === "69dodgecharger500-dhx91-1" && s.variants === "3") && SPOTS.some((s) => s.key === "94audiavantrs2-hyw82-1" && s.variants === "2") && SPOTS.some((s) => s.key === "amarugtc-hyw36-1" && s.variants === "2"), JSON.stringify(SPOTS.map((s) => [s.key, s.variants])));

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
    const work = mkdtempSync(join(tmpdir(), "ce-chunks2-4-"));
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
      const profile = mkdtempSync(join(tmpdir(), "ce-chunks2-4-prof-"));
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
