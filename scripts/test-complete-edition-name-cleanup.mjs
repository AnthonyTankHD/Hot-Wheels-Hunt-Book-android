// Harness for the Complete Edition name cleanup (Ship 2 / v99, overhaul
// plan §5.5 — the verification gate for the name-cleanup ship).
//
//   bun scripts/test-complete-edition-name-cleanup.mjs
//
// The plan's census (§5) said 3,174 wart rows in the full collapsed list
// (29,039), 1,993 in the emitted CE rows, 1,994 in the shipped catalog,
// and a 1,832-entry mapping table. Reproducing the census (don't trust it
// blindly) measured MORE: 3,325 / 2,114 / 2,121 table-key rows and a
// 1,883-entry table. The plan's SHOUT rule undercounted the short-word
// all-caps names (FORD GT, MOD ROD, THE BAT, OTTO, BOB, REX, REY, THOR,
// FIAT 500, OLDS 442, '68 NOVA, …), plus the mixed-case acronym-word
// fixes (TYPE R → Type R, F-TYPE → F-Type) and the leetspeak word
// CUL8R → Cul8r (27 rows; FC3S/DB4GT stay — they are chassis codes).
// The table is scripts/ce-name-cleanup-table.json; the derivation (rule
// + hand review + acronym allowlist) is scripts/ce-name-cleanup-build-table.mjs.
//
// Checks, against the durable artifacts (no live page fetch):
//  (a) the table itself: 1,883 entries, no empty/identity entries, no
//      chains (no clean value is itself a table key);
//  (b) catalog totals: 29,706 entries, 29,706 distinct keys, and the
//      full key set is BYTE-IDENTICAL to the pre-cleanup baseline
//      (sha256 07bf97ce… — ANY key diff fails the ship, plan §5.5(1));
//  (c) complete-edition.csv: 24,134 rows, keys byte-identical to the
//      pre-cleanup csv (sha256 cfc4926a…);
//  (d) importer index: 29,039 rows;
//  (e) zero wart rows left: no table key is a name in the catalog, the
//      csv, or the index (before: 3,325 index / 2,114 csv / 2,121
//      catalog table-key rows — after: 0 everywhere);
//  (f) table coverage: every table value appears as a name in the index
//      (no stale entries), and every table key matched a real collapsed
//      name (the table was built from the collapsed set — re-derived
//      here from the source + the generator's castname);
//  (g) no raw-pattern names anywhere (SKU prefix, underscore, None,
//      double space, all-lowercase);
//  (h) the only all-caps names left are exactly the 92-name
//      false-positive set (acronym/model-code names, plus the
//      base-curated "2023 RAM 1500 TRX") — this is the backstop that
//      catches a rule gap like CUL8R was;
//  (i) false-positive spot checks: BMW M3, K.I.T.T., AT-AT, C6 Corvette
//      and friends are byte-identical to before;
//  (j) the 3 known wart rows, by key, show their clean names;
//  (k) identical-after-cleanup pairs: (name+details) groups with 2+
//      rows number 20 (was 9 before — 5 renamed in place, 11 genuinely
//      new multi-row groups); every group has distinct keys, and no
//      group was merged — they leave as two (or three) tiles;
//  (l) no silent re-collapse: gen-complete-edition.mjs --validate still
//      reports 29,039 collapsed variants / 15 chunks;
//  (m) importer agreement: every csv name is an index name, and the 3
//      known wart rows' clean names are in the index (the full
//      "Already in catalog" status check lives in the importer suites);
//  (n) the build stamp is v99 and the shell is still 7.
//
// The rule would still change 30 base/custom names (25 in cars.csv, 5
// in my-cars.csv — e.g. "RAM 1500 Rebel", "'71 HEMI 'Cuda", "Panoz Lmp
// 01 EVO"). Those are Anthony's own curated forms and are deliberately
// NOT cleaned: the table is built from the collapsed CE set only, per
// the settled scope (the plan counted exactly one base wart, the
// Nissan Leaf, which IS in the table). They are not asserted here.
// Exits non-zero if any check fails.

import { execSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { CATALOG } from "../server/src/catalog.ts";
import { CLEANUP_TABLE } from "./ce-name-cleanup.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const at = (...p) => join(root, ...p);

let pass = 0;
let fail = 0;
const failures = [];
function check(name, ok, extra = "") {
  if (ok) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; failures.push(name); console.log(`  FAIL ${name}${extra ? ` — ${extra}` : ""}`); }
}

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

const sha256 = (lines) => createHash("sha256").update(lines.join("\n")).digest("hex");

// Baseline (pre-cleanup, v98) key hashes — ANY diff fails the ship.
const BASELINE_CATALOG_KEYS_SHA256 = "07bf97ce0740cea5ca8394679fc421b613771f9cdd65542c1662e89e638c5fd7";
const BASELINE_CSV_KEYS_SHA256 = "cfc4926aafdeea810e4abbae9f2f4451bb6ea6b4b26ba04e7559c856631e80a1";

const table = CLEANUP_TABLE;
const tableKeys = Object.keys(table);

// (a) the table itself
console.log("(a) mapping table");
check("table has 1,883 entries", tableKeys.length === 1883, `got ${tableKeys.length}`);
check("no empty table entries", tableKeys.every((k) => k.trim() !== "" && table[k].trim() !== ""));
check("no identity entries (old === clean)", tableKeys.every((k) => table[k] !== k));
check("no chains (a clean value is never itself a table key)", tableKeys.every((k) => table[k] === k || table[table[k]] === undefined));

// (b) catalog totals + key identity
console.log("(b) catalog totals + key identity");
check("catalog has 29,706 entries", CATALOG.length === 29706, `got ${CATALOG.length}`);
const keys = CATALOG.map((c) => c.k);
check("catalog has 29,706 distinct keys", new Set(keys).size === 29706, `got ${new Set(keys).size}`);
check("catalog key set byte-identical to the v98 baseline", sha256([...keys].sort()) === BASELINE_CATALOG_KEYS_SHA256);

// (c) complete-edition.csv keys
console.log("(c) complete-edition.csv");
const csv = parseCsv(readFileSync(at("customize", "complete-edition.csv"), "utf8"));
const csvRows = csv.slice(1);
check("csv has 24,134 data rows", csvRows.length === 24134, `got ${csvRows.length}`);
check("csv keys byte-identical to the v98 baseline", sha256(csvRows.map((r) => r[3]).sort()) === BASELINE_CSV_KEYS_SHA256);

// (d) importer index
console.log("(d) importer index");
const index = JSON.parse(readFileSync(at("client", "src", "complete-edition-index.json"), "utf8"));
check("index has 29,039 rows", index.rows.length === 29039, `got ${index.rows.length}`);

// (e) zero wart rows left
console.log("(e) zero wart rows left");
const catalogNames = new Set(CATALOG.map((c) => c.n));
const csvNames = new Set(csvRows.map((r) => r[0]));
const indexNames = new Set(index.rows.map((r) => r[0]));
const leftInCatalog = tableKeys.filter((k) => catalogNames.has(k));
const leftInCsv = tableKeys.filter((k) => csvNames.has(k));
const leftInIndex = tableKeys.filter((k) => indexNames.has(k));
check("no table key remains as a catalog name", leftInCatalog.length === 0, `left: ${JSON.stringify(leftInCatalog.slice(0, 3))}`);
check("no table key remains as a csv name", leftInCsv.length === 0, `left: ${JSON.stringify(leftInCsv.slice(0, 3))}`);
check("no table key remains as an index name", leftInIndex.length === 0, `left: ${JSON.stringify(leftInIndex.slice(0, 3))}`);

// (f) table coverage — every clean value is used, every key is a real collapsed name
console.log("(f) table coverage");
const unusedValues = [...new Set(Object.values(table))].filter((v) => !indexNames.has(v));
check("every table value appears as an index name (no stale entries)", unusedValues.length === 0, `unused: ${JSON.stringify(unusedValues.slice(0, 3))}`);
const source = parseCsv(readFileSync(at("customize", "complete-edition-source.csv"), "utf8"));
const castname = (title) => {
  let t = (title || "").trim();
  const m = t.match(/^(?:[A-Za-z0-9]+_)+\d*\s+/);
  if (m) t = t.slice(m[0].length);
  t = t.replace(/^None_\d+\s+/, "");
  return t.trim();
};
const titleCol = source[0].findIndex((h) => h.trim().toLowerCase() === "title");
const collapsedNames = new Set(source.slice(1).map((r) => castname(r[titleCol])));
const keysNotInCollapsed = tableKeys.filter((k) => !collapsedNames.has(k));
check("every table key is a real collapsed name", keysNotInCollapsed.length === 0, `not in collapsed set: ${JSON.stringify(keysNotInCollapsed.slice(0, 3))}`);

// (g) no raw-pattern names anywhere
console.log("(g) no raw-pattern names");
const isRawWart = (n) => /^[A-Za-z0-9]+_/.test(n) || n.includes("_") || /None/.test(n) || /  /.test(n) || (/[A-Za-z]/.test(n) && !/[A-Z]/.test(n));
const rawInCatalog = CATALOG.map((c) => c.n).filter(isRawWart);
const rawInCsv = csvRows.map((r) => r[0]).filter(isRawWart);
const rawInIndex = index.rows.map((r) => r[0]).filter(isRawWart);
check("no raw-pattern names in the catalog", rawInCatalog.length === 0, `e.g. ${JSON.stringify(rawInCatalog.slice(0, 3))}`);
check("no raw-pattern names in the csv", rawInCsv.length === 0, `e.g. ${JSON.stringify(rawInCsv.slice(0, 3))}`);
check("no raw-pattern names in the index", rawInIndex.length === 0, `e.g. ${JSON.stringify(rawInIndex.slice(0, 3))}`);

// (h) the only all-caps names left are exactly the 92-name false-positive set
console.log("(h) all-caps residual == false-positive set");
const FP_LIST = ["#43 STP","'10 BMW M3","'51 GMC C.O.E","'51 GMC C.O.E.","'64 GTO","'92 BMW M3","01 BMW M5","10 BMW M3","1951 GMC C O E","1969 AMX","1991 BMW M3","1991 BMW M5","1992 BMW M3","2001 BMW M3 GTR","2001 BMW M5","2006 BMW M3","2010 BMW M5","2016 BMW M2","2021 BMW M5","2023 RAM 1500 TRX","2025 BMW M5","288 GTO","365 GTB4","51 GMC C O E","91 BMW M5","A-OK","AMX 2","AMX/2","AT-AT","AT-ST","ATV","BB-8","BIG-AIR BEL-AIR","BMW 2002","BMW 323","BMW 507","BMW K 1300 R","BMW M1","BMW M3","BMW M3 (E46)","BMW M3 E36","BMW M3 E46","BMW M3 GT2","BMW M3 GTR","BMW M4","BMW M4 GT3","BMW M5","BMW Z4 M","C-3PO","D 0","DJ","F 14","FAB1","GP-2009","GRX","GT 03","GT-03","H2","H2G0","H2GO","HW-26","HW40","HW450F","K A R R","K.A.R.R.","K.I.T.T.","K.R.O.","MR11","P 911","P 917","P 928","P-911","P-917","P-928","R2 D2","R2 Q5","R2-D2","R5 D4","RD-01","RD-02","RD-03","RD-04","RD-05","RD-06","RD-08","RD-09","RD-10","T 4 2","T.J.","XS-IVE","XT 3","XT-3"];
const isAllCapsName = (n) => {
  const words = n.split(/[^A-Za-zÀ-ÿ]+/).filter(Boolean);
  return words.length > 0 && words.every((w) => w === w.toUpperCase() && /[A-Z]/.test(w));
};
const allCapsNow = [...new Set(CATALOG.map((c) => c.n).filter(isAllCapsName))].sort();
check("all-caps names in the catalog are exactly the 92-name FP set",
  allCapsNow.length === FP_LIST.length && allCapsNow.every((n, i) => n === [...FP_LIST].sort()[i]),
  `got ${allCapsNow.length}, extra: ${JSON.stringify(allCapsNow.filter((n) => !FP_LIST.includes(n)).slice(0, 3))}, missing: ${JSON.stringify(FP_LIST.filter((n) => !allCapsNow.includes(n)).slice(0, 3))}`);

// (i) false-positive spot checks — byte-identical to before
console.log("(i) false-positive spot checks");
for (const fp of ["BMW M3", "K.I.T.T.", "AT-AT", "'92 BMW M3", "BIG-AIR BEL-AIR", "C6 Corvette", "F1 Racer", "4ward Speed", "60s Fiat 500D Modificado", "XS-IVE", "R2-D2", "MR11", "RD-06", "'64 GTO", "1969 AMX", "365 GTB4", "'51 GMC C.O.E.", "K.A.R.R.", "HW40", "BB-8", "BMW i8 Roadster", "Gruppo x24"]) {
  check(`FP unchanged: ${fp}`, catalogNames.has(fp));
}

// (j) the 3 known wart rows, by key
console.log("(j) known wart rows by key");
const byKey = new Map(CATALOG.map((c) => [c.k, c.n]));
const KNOWN = [
  ["jky10106pontiacgto-jky10-1", "'06 Pontiac GTO"],
  ["jjh921maseratishamal-jjh92-1", "Maserati Shamal"],
  ["bl030jlb241loopcoupe-bl030-1", "Loop Coupe"],
];
for (const [key, want] of KNOWN) {
  check(`wart row ${key} -> ${want}`, byKey.get(key) === want, `got ${JSON.stringify(byKey.get(key))}`);
}

// (k) identical-after-cleanup pairs leave as two tiles
console.log("(k) identical-after-cleanup pairs");
const byNameDetails = new Map();
for (const c of CATALOG) {
  const gk = `${c.n}||${c.x ?? ""}`;
  if (!byNameDetails.has(gk)) byNameDetails.set(gk, []);
  byNameDetails.get(gk).push(c);
}
const identicalGroups = [...byNameDetails.values()].filter((v) => v.length > 1);
check("identical (name+details) groups number 20 (was 9 before cleanup)", identicalGroups.length === 20, `got ${identicalGroups.length}`);
check("every identical group has distinct keys (nothing merged)", identicalGroups.every((v) => new Set(v.map((c) => c.k)).size === v.length));

// (l) no silent re-collapse
console.log("(l) re-collapse check");
let validateOut = "";
try {
  validateOut = execSync("bun scripts/gen-complete-edition.mjs --validate", { cwd: root, encoding: "utf8" });
} catch (e) {
  validateOut = String(e.stdout ?? e.message ?? "");
}
check("gen --validate still reports 29,039 collapsed variants", validateOut.includes("29039 collapsed variants"), validateOut.trim().split("\n").pop() ?? "");
check("gen --validate still reports 15 chunks", validateOut.includes("15 chunks"));

// (m) importer agreement (light — the full status check lives in the importer suites)
console.log("(m) importer agreement");
check("every csv name is an index name", csvRows.every((r) => indexNames.has(r[0])));
for (const [, want] of KNOWN) {
  check(`clean name in index: ${want}`, indexNames.has(want));
}

// (n) stamp + shell
console.log("(n) stamp + shell");
const stamp = readFileSync(at("client", "src", "build-stamp.ts"), "utf8");
check("build stamp is v99-2026-12-05-complete-edition-name-cleanup", stamp.includes('"v99-2026-12-05-complete-edition-name-cleanup"'));
check("shell version is still 7", /SHELL_VERSION = 7/.test(stamp));

console.log(`\nname-cleanup: ${pass} passed, ${fail} failed${fail ? ` — ${failures.join("; ")}` : ""}`);
process.exit(fail ? 1 : 0);
