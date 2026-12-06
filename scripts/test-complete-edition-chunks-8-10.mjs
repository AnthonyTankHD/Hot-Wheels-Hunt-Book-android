// Regression test for Complete Edition chunks 8–10, v95 (ship 4 of the
// import, after the chunk-1 pilot and the v90 chunks 2–4 / v91 chunks 5–7
// ships). Chunks 8–10 of the Complete Edition import
// (rabernethy/HotWheelsCompleteList — the Showcase catalog) add 4,911 new
// catalog entries:
//   chunk 8: 345 castings, 2,499 raw = 2,058 collapsed + 441
//     collapsed-away, 335 already represented, 1,723 new.
//   chunk 9: 411 castings, 2,497 raw = 2,005 collapsed + 492
//     collapsed-away, 382 already represented, 1,623 new
//     (incl. 1 non-car row: the blank-casting JGK64_Hot Wheels x Daniel
//     Arsham 1973 Porsche 911 RSA — the other two blank-casting
//     singletons in this chunk, Hot Wheels x Mitsubishi 3000GT x Futura
//     Laboratories and Hot Wheels x Kenny Scharf Custom T-Bird (Signed),
//     were already-represented drops: the base catalog already has
//     entries with those squashed names).
//   chunk 10: 383 castings, 2,497 raw = 1,935 collapsed + 562
//     collapsed-away, 370 already represented, 1,565 new
//     (its two blank-casting singletons, Lamborghini Temerario
//     Alleggerita and MiG-28, were already-represented drops too, so
//     chunk 10 has no non-car row).
// Final catalog after chunks 1–15 is 29,706 entries (26,844 + 2,862).
// The CSV is ordered by chunk (chunk 1 = rows 1–1,731, chunk 2 =
// 1,732–3,433, chunk 3 = 3,434–5,182, chunk 4 = 5,183–6,788,
// chunk 5 = 6,789–8,418, chunk 6 = 8,419–9,816, chunk 7 =
// 9,817–11,281, chunk 8 = 11,282–13,004, chunk 9 = 13,005–14,627,
// chunk 10 = 14,628–16,192); the "new rows" below are rows
// 11,282–16,192. No QA rows in these chunks.
// Chunk 1 keeps its own suite (test-complete-edition-chunk-1.mjs, now
// run against the cumulative catalog); the owned-state diff + backup
// round-trip live there and cover all 24,134 import rows. This suite
// covers the delta.
//
// Per-chunk verification checklist (plan §9) covered here:
//   1. Row counts reconcile per chunk (raw = collapsed +
//      collapsed-away + QA; collapsed - already represented = new).
//   2. A chunk-8/9/10 key each is a real, known key to the server:
//      marking one owned works and earns the normal +10 (proves the
//      new keys are live, not just text in catalog.ts). The full
//      seeded-book owned-state diff + backup round-trip is in the
//      chunk-1 suite.
//   3. Spot-checks: 5 deterministic entries per chunk (15 total)
//      opened in the real built client (title, series, year, color,
//      wheels render; search finds them by name and by series).
//   4. Key check: 0 collisions against the full existing key set
//      (re-run per chunk, cumulative — the generator fails the build
//      on duplicates anyway).
//   5. No duplicates: no two entries in the chunk share a display
//      signature (name, casting, series, year, color, wheels) —
//      unlike chunks 5–7, chunks 8–10 have ZERO same-signature pairs.
//   6. Search feel at 29,706: the live section types a query and
//      reports the wall time until the filtered list settles (printed,
//      not graded — the phone estimate is what the ship report judges).
//
// Source checks + a small live harness (real server actions against a
// fresh in-memory SQLite DB, bun:sqlite + drizzle) + a live
// headless-Chromium check against the real built client. The live
// Chromium section needs a Chromium binary (CHROMIUM_PATH, or the
// Playwright cache) and a built client (client/dist-android); it skips
// cleanly without either. Exits non-zero if any check fails.
//
//   bun scripts/test-complete-edition-chunks-8-10.mjs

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
  // New rows: everything after the 11,281 chunks 1–7 rows (CSV ordered
  // by chunk). Per-chunk slices: chunk 8 = rows 11,282–13,004, chunk 9 =
  // 13,005–14,627, chunk 10 = 14,628–16,192.
  const ceNew = ceData.slice(11281, 16192);
  const c8 = ceData.slice(11281, 13004);
  const c9 = ceData.slice(13004, 14627);
  const c10 = ceData.slice(14627, 16192);
  check("catalog has 29,706 entries (26,844 + 2,862)", CATALOG.length === 29706, `got ${CATALOG.length}`);
  check("complete-edition.csv has 24,134 data rows (chunks 1–15)", ceData.length === 24134, `got ${ceData.length}`);
  check("chunks 8–10 add 4,911 new rows", ceNew.length === 4911, `got ${ceNew.length}`);
  check("chunk slices are 1,723 / 1,623 / 1,565 rows", c8.length === 1723 && c9.length === 1623 && c10.length === 1565, `${c8.length} / ${c9.length} / ${c10.length}`);
  check("CSV chunk boundaries are the sentinels (chunk 8 first/last, chunk 9 first/last, chunk 10 first/last)", c8[0]?.key === "fordmustangmache1400-jjm61-1" && c8[1722]?.key === "fordjcar-6214-9" && c9[0]?.key === "bl027jlb241hotwheelsfordtransitconnect-bl027-1" && c9[1622]?.key === "hotheap-6219-13" && c10[0]?.key === "jjh921maseratishamal-jjh92-1" && c10[1564]?.key === "mercedesbenz280sl-6275-3", `${c8[0]?.key} / ${c8[1722]?.key} / ${c9[0]?.key} / ${c9[1622]?.key} / ${c10[0]?.key} / ${c10[1564]?.key}`);
  check("every new row has a name, details, and key", ceNew.every((r) => r.name.trim() !== "" && r.details.trim() !== "" && r.key.trim() !== ""));
  check("every new row's details start with a 4-digit year", ceNew.every((r) => /^\d{4}$/.test(r.segs[0] ?? "")), `${ceNew.filter((r) => !/^\d{4}$/.test(r.segs[0] ?? "")).length} rows fail`);
  check("every new row is present in the generated catalog", ceNew.every((r) => CATALOG.some((c) => c.k === r.key && c.n === r.name && (c.x ?? "") === r.details)), "a row's name/details differ from catalog.ts");
  check("no new row is a QA test row", !ceNew.some((r) => r.name.startsWith("QA_Playground")));
  const table = JSON.parse(read(["customize", "complete-edition-chunks.json"]));
  const [t8, t9, t10] = [table[7], table[8], table[9]];
  check("chunk table chunk 8 is 345 castings", t8.castings === 345, `got ${t8.castings}`);
  check("chunk table chunk 8 reconciles: 2,499 raw = 2,058 collapsed + 441 collapsed-away (+ 0 QA)", t8.raw_rows === 2499 && t8.collapsed_variants === 2058 && t8.raw_rows - t8.collapsed_variants === 441, JSON.stringify(t8));
  check("chunk table chunk 8: 2,058 collapsed - 335 already represented = 1,723 new", t8.collapsed_variants - t8.already_represented === 1723 && t8.new_entries === 1723, JSON.stringify(t8));
  check("chunk table chunk 9 is 411 castings", t9.castings === 411, `got ${t9.castings}`);
  check("chunk table chunk 9 reconciles: 2,497 raw = 2,005 collapsed + 492 collapsed-away (+ 0 QA)", t9.raw_rows === 2497 && t9.collapsed_variants === 2005 && t9.raw_rows - t9.collapsed_variants === 492, JSON.stringify(t9));
  check("chunk table chunk 9: 2,005 collapsed - 382 already represented = 1,623 new", t9.collapsed_variants - t9.already_represented === 1623 && t9.new_entries === 1623, JSON.stringify(t9));
  check("chunk table chunk 10 is 383 castings", t10.castings === 383, `got ${t10.castings}`);
  check("chunk table chunk 10 reconciles: 2,497 raw = 1,935 collapsed + 562 collapsed-away (+ 0 QA)", t10.raw_rows === 2497 && t10.collapsed_variants === 1935 && t10.raw_rows - t10.collapsed_variants === 562, JSON.stringify(t10));
  check("chunk table chunk 10: 1,935 collapsed - 370 already represented = 1,565 new", t10.collapsed_variants - t10.already_represented === 1565 && t10.new_entries === 1565, JSON.stringify(t10));
  check("chunks 8–10 new entries sum to 4,911", t8.new_entries + t9.new_entries + t10.new_entries === 4911, `${t8.new_entries + t9.new_entries + t10.new_entries}`);
  check("gen-complete-edition.mjs derives already-represented from the base catalog, not catalog.ts", has(read(["scripts", "gen-complete-edition.mjs"]), "loadBaseNames") && has(read(["scripts", "gen-complete-edition.mjs"]), "cars.csv") && !/appNames = new Set\(CATALOG\.map/.test(read(["scripts", "gen-complete-edition.mjs"])));
  check("catalog.ts header says 29706-entry literal", has(read(["server", "src", "catalog.ts"]), "29706-entry literal"));
  check("build stamp is v99-2026-12-05-complete-edition-name-cleanup", has(read(["client", "src", "build-stamp.ts"]), "v99-2026-12-05-complete-edition-name-cleanup"));
}

// --- keys: pattern + distinctness + no collisions ---------------------------
console.log("keys");
{
  const ceNew = ceData.slice(11281, 16192);
  const c8 = ceData.slice(11281, 13004);
  const c9 = ceData.slice(13004, 14627);
  const c10 = ceData.slice(14627, 16192);
  const keys = ceNew.map((r) => r.key);
  check("all 4,911 new import keys are distinct", new Set(keys).size === 4911, `got ${new Set(keys).size} distinct`);
  // Import key pattern (plan §7): strip(name)-sku-titlevariation, with
  // "-year" tiebreaker, or strip(name)-sku, or the -x<objectID[:8]>
  // fallback for rows with no sku. The sku is the source sku field
  // lowercased — and the source sku itself can carry punctuation
  // ("CHK68_X6999" on the Growler, "89388 & 47084", "65867-83",
  // "29633 29506" on earlier chunks), so the sku part of the pattern
  // allows the source's own spaces, "&", hyphens, and underscores.
  const keyRe = /^(?:x[a-z0-9]{8}|[a-z0-9][a-z0-9 &\-_]*)(-\d+)?(-\d{4})?$/;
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
  check("no new key carries source-sku spaces or & (chunks 8–10 have none)", punctuated.length === 0, JSON.stringify(punctuated.map((r) => r.key)));
  check("the one underscore-sku key is the Growler (source sku CHK68_X6999)", ceByKey.get("growler-chk68_x6999-685")?.name === "Growler", ceByKey.get("growler-chk68_x6999-685")?.name ?? "missing");
  const fb = (rs) => rs.filter((r) => /^x[a-z0-9]{8}$/.test(r.key.slice(strip(r.name).length + 1))).length;
  check("the -x<objectID[:8]> fallback counts are 8 / 7 / 5 per chunk", fb(c8) === 8 && fb(c9) === 7 && fb(c10) === 5, `${fb(c8)} / ${fb(c9)} / ${fb(c10)}`);
  const catalogKeys = CATALOG.map((c) => c.k);
  check("all 29,706 catalog keys are distinct", new Set(catalogKeys).size === 29706, `got ${new Set(catalogKeys).size} distinct`);
  // The v94 key space = catalog keys that are not new import rows
  // (5,572 pre-existing + 11,281 chunks 1–7 = 16,853). Chunks 11–15
  // landed after this suite's ship, so their keys are excluded too —
  // without that the space counts 24,795 (29,706 - 4,911).
  const newKeys = new Set(keys);
  const laterKeys = new Set(ceData.slice(16192).map((r) => r.key));
  const v94Keys = new Set(catalogKeys.filter((k) => !newKeys.has(k) && !laterKeys.has(k)));
  check("v94 key space is 16,853 keys", v94Keys.size === 16853, `got ${v94Keys.size}`);
  check("no new import key collides with the v94 key space", ceNew.every((r) => !v94Keys.has(r.key)));
  const oldChunksKeys = new Set(ceData.slice(0, 11281).map((r) => r.key));
  check("no new key is a chunks 1–7 key", ceNew.every((r) => !oldChunksKeys.has(r.key)));
  check("no new import key is a bare strip(name) (the old fallback) reused by a v94 entry", ceNew.every((r) => r.key !== strip(r.name) || !v94Keys.has(r.key)));
}

// --- no duplicates: display signature ---------------------------------------
console.log("no duplicates");
{
  // Display signature: name + year + series + color + wheels, derived
  // from each emitted row's details. The " · N variants" suffix and
  // origin/rarity segments are NOT part of the signature.
  const sig = (r) => [r.name, r.segs[0], r.segs[1], r.segs[2], r.segs[3]].join(" | ");
  const ceNew = ceData.slice(11281, 16192);
  const c8 = ceData.slice(11281, 13004);
  const c9 = ceData.slice(13004, 14627);
  const c10 = ceData.slice(14627, 16192);
  const seen = new Map();
  const dupes = [];
  for (const r of ceNew) {
    const s = sig(r);
    if (seen.has(s)) dupes.push([seen.get(s), r]);
    else seen.set(s, r);
  }
  // Unlike chunks 5–7 (seven known same-signature pairs), chunks 8–10
  // have NO same-signature pairs at all: the collapse key (which
  // includes the casting) already merged every indistinguishable row.
  check("no same-signature pairs in the new rows", dupes.length === 0, JSON.stringify(dupes.map(([a, b]) => [a.key, b.key])));
  const collCount = (rs) => rs.filter((r) => /· \d+ variants$/.test(r.details)).length;
  check("collapsed entries carry a '· N variants' count (216 / 189 / 186 per chunk)", collCount(c8) === 216 && collCount(c9) === 189 && collCount(c10) === 186, `${collCount(c8)} / ${collCount(c9)} / ${collCount(c10)}`);
  const sharedCount = (rs) => {
    const names = new Map();
    for (const r of rs) names.set(r.name, (names.get(r.name) ?? 0) + 1);
    return [...names.entries()].filter(([, n]) => n > 1);
  };
  // Rows sharing a name differ in signature — with zero dup pairs
  // there is no exception list to carry.
  check("rows sharing a name differ in signature (183 / 187 / 201 shared names)", [c8, c9, c10].every((rs) => {
    const shared = sharedCount(rs);
    return shared.every(([n]) => new Set(rs.filter((r) => r.name === n).map(sig)).size === rs.filter((r) => r.name === n).length);
  }), `${sharedCount(c8).length} / ${sharedCount(c9).length} / ${sharedCount(c10).length} shared names`);
  // The details line is NOT a unique identifier: 296 groups of new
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
    check("296 cross-name groups share one exact details line in the new rows (multi-pack siblings — expected, not duplicates)", crossName.length === 296, `got ${crossName.length}`);
  }
  // details have 3 segments instead of 4+ on exactly one new row:
  // Invisible Jet has no color and no wheels in the source (and the
  // JSON has nothing to backfill). Every other new row has >= 4.
  check("every new row's details have >= 3 segments", ceNew.every((r) => r.segs.length >= 3), `${ceNew.filter((r) => r.segs.length < 3).length} rows fail`);
  check("the only <4-segment row is the chunk-9 Invisible Jet", JSON.stringify(ceNew.filter((r) => r.segs.length < 4).map((r) => r.key)) === JSON.stringify(["invisiblejet-v8014-1"]), JSON.stringify(ceNew.filter((r) => r.segs.length < 4).map((r) => r.key)));
  check("the Invisible Jet details are the expected 3 segments", ceByKey.get("invisiblejet-v8014-1")?.details === "2010 · San Diego Comic-Con Exclusives · Malaysia", ceByKey.get("invisiblejet-v8014-1")?.details ?? "missing");
  // Non-car rows: exactly one in the whole ship, in chunk 9 — the
  // blank-casting JGK64_Hot Wheels x Daniel Arsham 1973 Porsche 911
  // RSA (Mattel Creations collab, no casting_number in the source).
  // The other blank-casting singletons in these chunks were
  // already-represented drops, so they must have NO emitted row.
  check("chunk 9's non-car row is the blank-casting JGK64 Daniel Arsham Porsche", ceByKey.get("jgk64hotwheelsxdanielarsham1973porsche911rsa-jgk64-1")?.details === "2025 · Mattel Creations Collaboratory Releases · Silver · RR-5SP Real Riders 5-Spoke · China", ceByKey.get("jgk64hotwheelsxdanielarsham1973porsche911rsa-jgk64-1")?.details ?? "missing");
  check("chunk 9's non-car row sits in the chunk-9 slice", c9.some((r) => r.key === "jgk64hotwheelsxdanielarsham1973porsche911rsa-jgk64-1") && !c8.some((r) => r.key === "jgk64hotwheelsxdanielarsham1973porsche911rsa-jgk64-1") && !c10.some((r) => r.key === "jgk64hotwheelsxdanielarsham1973porsche911rsa-jgk64-1"));
  check("the other chunk-9 blank-casting singletons have no emitted row (already-represented drops)", !ceNew.some((r) => ["hot wheels  x mitsubishi 3000gt x futura laboratories", "hot wheels x kenny scharf custom t-bird (signed)"].includes(r.name.toLowerCase())));
  check("chunk 10's blank-casting singletons have no emitted row (already-represented drops)", !ceNew.some((r) => ["lamborghini temerario alleggerita", "mig-28"].includes(r.name.toLowerCase())));
  check("chunk 8 has no non-car row", !c8.some((r) => r.key === "jgk64hotwheelsxdanielarsham1973porsche911rsa-jgk64-1"));
}

// --- perf patch (v95): cached group/sort keys + decorate-sort --------
// The patch (App.tsx): `castingGroupKey` / `sortKey` are pure functions
// of the name, and the Cars list used to recompute them once per car per
// keystroke — and once per comparison inside the A–Z sort, O(n log n)
// regex chains. Measured before the patch (exact app cycle, Bun, real
// 26,844-entry catalog): the empty-query cycle was ~241 ms, ~196 ms of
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
  const time3 = (fn) => {
    const ts = [];
    for (let i = 0; i < 3; i++) { const t0 = performance.now(); fn(); ts.push(performance.now() - t0); }
    return median(ts);
  };
  const oldOrder = [...CATALOG].sort(compareAz).map((c) => c.k);
  const newOrder = sortAz(CATALOG).map((c) => c.k);
  check("decorated A–Z order equals the old compareAz order on all 29,706 cars", eq(oldOrder, newOrder), `${oldOrder.length} vs ${newOrder.length} keys`);
  const cycleMs = time3(() => sortAz(CATALOG));
  console.log(`  empty-query A–Z sort (decorated, median of 3): ${cycleMs.toFixed(1)} ms`);
  check("empty-query A–Z sort is under the 150 ms search grade (VM)", cycleMs < 150, `${cycleMs.toFixed(1)} ms`);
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
  await call(ctx, "setCarState", { carKey: "fordmustangmache1400-jjm61-1", owned: true });
  await call(ctx, "setCarState", { carKey: "bl027jlb241hotwheelsfordtransitconnect-bl027-1", owned: true });
  await call(ctx, "setCarState", { carKey: "jjh921maseratishamal-jjh92-1", owned: true });
  const s1 = await call(ctx, "getState", {});
  check("chunk 8/9/10 keys are known: marking one per chunk owned works (+10 each)", s1.stats.owned === 3 && s1.points.lifetime === 30 && s1.points.balance === 30, `owned ${s1.stats.owned} lifetime ${s1.points.lifetime}`);
  check("chunk-8 key is known: the mark is on Ford Mustang Mach-E 1400", stateOf(s1, "fordmustangmache1400-jjm61-1")?.owned === true);
  check("chunk-9 key is known: the mark is on Hot Wheels Ford Transit Connect", stateOf(s1, "bl027jlb241hotwheelsfordtransitconnect-bl027-1")?.owned === true);
  check("chunk-10 key is known: the mark is on Maserati Shamal", stateOf(s1, "jjh921maseratishamal-jjh92-1")?.owned === true);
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
  // chunk 8
  "fordmustangmache1400-jjm61-1", "ghostbustersecto1-djf42-1", "fordgt40-n4074-2", "fiat500c-28644-2", "fordjcar-6214-9",
  // chunk 9
  "bl027jlb241hotwheelsfordtransitconnect-bl027-1", "hondacivicsi-fkd25-1", "humvee-w5440-1", "hwprototype12-c0601-1", "hotheap-6219-13",
  // chunk 10
  "jjh921maseratishamal-jjh92-1", "lindsterprototype-gry16-1", "lamborghinigallardolp5704superleggera-x1877-1", "montecarloconceptcar-57012-4", "mercedesbenz280sl-6275-3",
].map((key) => {
  const r = ceByKey.get(key);
  if (!r) throw new Error(`spot-check key ${key} is not in complete-edition.csv`);
  return { key, name: r.name, details: r.details, year: r.segs[0], series: r.segs[1], color: r.segs[2], wheels: r.segs[3], variants: /· (\d+) variants$/.exec(r.details)?.[1] ?? null };
});
check("spot-check set includes one collapsed entry per chunk (20 / 31 / 26 variants)", SPOTS.some((s) => s.key === "fordjcar-6214-9" && s.variants === "20") && SPOTS.some((s) => s.key === "hotheap-6219-13" && s.variants === "31") && SPOTS.some((s) => s.key === "mercedesbenz280sl-6275-3" && s.variants === "26"), JSON.stringify(SPOTS.map((s) => [s.key, s.variants])));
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
    const work = mkdtempSync(join(tmpdir(), "ce-chunks8-10-"));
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
      const profile = mkdtempSync(join(tmpdir(), "ce-chunks8-10-prof-"));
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
          const feelQueries = ["mustang", "porsche", "1968 original sixteen"];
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
