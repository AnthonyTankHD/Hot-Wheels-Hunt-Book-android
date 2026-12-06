// Draft the CE name-cleanup mapping table (Ship 2, overhaul plan §5.3).
//   bun build-table.mjs [--write-table out.json] [--dump-odd] [--dump-shout N]
//
// cleanName(old): the reviewed cleanup for one display name.
//   1. exceptions (plan §5.1 FP buckets the rule would otherwise change)
//   2. strip a leading SKU prefix (castname() misses: glued, '-prefixed,
//      multi-SKU, bare-code, [None]/Copy-of-None artifacts)
//   3. unglue remaining "_" -> " " (variation suffixes, mid underscores)
//   4. collapse runs of whitespace (double-space warts)
//   5. title-case ONLY all-caps words, with the acronym allowlist;
//      mixed-case words are left exactly as-is (McLaren, '16 Honda...).
//      digit-bearing tokens stay as-is, except a 2-digit decade + S
//      ('70S -> '70s); dotted acronyms (K.I.T.T.) survive because their
//      letters are singletons; roman numerals stay uppercase.
// A name is a wart iff cleanName(name) !== name.
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "android-fix-3", "hot-wheels-hunt-book-open-source");
const at = (...p) => join(root, ...p);

// --- allowlist: tokens that stay UPPERCASE in a cleaned name ---------------
const ACRONYMS = new Set([
  // makes / marques
  "BMW", "VW", "GMC", "DMC", "AMC", "MG",
  // trims / model codes
  "GT", "GTO", "GTS", "GTB", "RS", "SS", "RX", "WRX", "STI", "SRT", "SVT",
  "AMG", "NISMO", "BWT", "HP", "LBWK", "LP", "COPO", "BRE",
  "BRZ", "CTS", "CX", "FD", "FKP", "ACR", "ATS", "AWB", "AE", "AAT", "COE",
  "ATV", "STP", "GRX", "GTP", "JZX", "MSCHF", "NHRA", "RST", "VFR", "VF",
  "AMX", "GTX", "TIE", "GR", "LM", "XJ", "SEL", "IROC", "ZL", "SX", "ZX",
  "FC", "ZR", "SC", "CJ", "FX", "GSR", "AAR", "XB", "LMP", "GM", "DBS",
  "FJ", "BCNR", "XT", "XGW", "EK", "SVO", "RSR", "LX", "RSC", "OK", "GTI",
  "XK", "HT", "LMS", "MC", "LT", "EV", "CCM", "HSC", "VT", "RC", "RTR",
  "GTV", "GTA", "EB", "DTM", "XP", "OCC", "ST", "SGX", "NCC", "XE", "XX",
  "FXX", "SLK", "XJS", "QV", "GTE", "VR", "FR", "MXR", "TRD", "SF", "RWB",
  "RV", "KH", "RR", "TNT", "SUT", "EXT", "BB", "USA", "ARC", "MS", "AA",
  "FA", "CL", "BNR", "TTS", "AKA", "MB", "TI", "SEC", "CSL", "MKIV", "GL",
  "SJ", "EX", "TT", "RSX", "LPI", "LFA", "MTV", "NBA", "SLC", "SLR", "SLS",
  "JCW", "TRX", "HD", "RPM", "DJ", "CCXR", "HF", "CLA", "ONI", "PT", "LH", "SHO", "IIA",
  "TGR", "TMNT", "UNSC", "WX", "VMAX", "TBA", "ACT", "XKE", "XKR", "XKSS",
  "GPZ", "MBK", "NASCAR", "BP", "TRK", "XLI", "XLII", "XLIII", "XLIV", "XLV", "XLVI",
  "XLVII", "XLVIII", "XLIX", "GSX", "CRX", "CAT", "SR", "DVD", "SP", "FF",
  "MKII", "MKI", "MKIII", "HSBC", "LTL", "HKS", "HWTF", "APXGP", "DS", "IG",
  // series / codes
  "HW", "RD", "XL", "GP", "MK", "AT", "TV", "DB", "DW", "MR",
  // trims / model codes that stay uppercase
  "GTR", "CR", "SV", "NSX", "SE", "MX", "EG", "GTD", "SL", "ID", "GTC", "LB",
  "CLK", "RT", "XJC", "GNX", "EF",
  // roman numerals
  "II", "III", "IV", "VI", "VII", "VIII", "IX",
]);
const SPECIAL = { MCLAREN: "McLaren", DELOREAN: "DeLorean" }; // NOTE: INDYCAR is deliberately NOT here — the base catalog already spells it "Indycar" (cars.csv:3990, 4075), so CE rows match the base side
// Plan §5.1 FP names the rule would otherwise change: do NOT touch.
const EXCEPTIONS = new Set([
  "BIG-AIR BEL-AIR", // plan's ACRONYM_ONLY example (all short tokens)
  "XS-IVE",          // stylized casting name, kept as-is
]);

// --- title-case one all-caps word ------------------------------------------
function titleWord(w) {
  if (ACRONYMS.has(w)) return w;
  if (SPECIAL[w]) return SPECIAL[w];
  if (w.length === 1) return w; // single letter stays uppercase
  if (/\d/.test(w)) {
    // digits-first + 3+ caps letters is a word glued to a number
    // (12CILINDRI -> 12Cilindri, 4RUNNER -> 4Runner); short ones stay
    // (4WD, 500SL, 500C are model codes).
    const dm = w.match(/^(\d+)([A-ZÀ-Þ]{3,})$/);
    if (dm) return dm[1] + dm[2].charAt(0) + dm[2].slice(1).toLowerCase();
    // digit-bearing token: keep, except a 2-digit decade + S ('70S -> '70s).
    // 3+ digits + S is a model suffix (928S) and stays.
    const m = w.match(/^(['’]?)(\d{2})S$/);
    if (m) return `${m[1]}${m[2]}s`;
    return w;
  }
  return w.charAt(0) + w.slice(1).toLowerCase();
}

// Title-case the all-caps words of a name (and all-lowercase multi-letter
// words, e.g. "headlights" in "Big headlights_2 ..." or "corvette" in
// "‘84 corvette"); mixed-case words are left exactly as-is (McLaren,
// '16 Honda...). Words are maximal runs of letters/digits + internal ' / ’,
// so "BNR32", "4Runner" and "500D" stay single tokens. Small words stay
// lowercase mid-name ("Back to the Future", "De Tomaso"); the first word
// is always capitalized. Brand stylizations are preserved verbatim
// ("LB-WORKS", "X-wing" ...); "quattro"/"tron" stay lowercase (Audi style).
const SMALL_WORDS = new Set(["an", "the", "and", "or", "of", "to", "in", "on", "for", "with", "at", "by", "from", "vs", "de", "del", "di", "aka", "la", "le", "el"]);
const KEEP_LOWER = new Set(["quattro", "tron", "ified", "ster"]);
const PHRASES = [["LB-WORKS", "LB-WORKS"], ["X-WING", "X-wing"], ["Y-WING", "Y-wing"], ["A-WING", "A-wing"], ["B-WING", "B-wing"], ["X-wing", "X-wing"], ["Y-wing", "Y-wing"], ["A-wing", "A-wing"], ["B-wing", "B-wing"], ["SILHOUETTE WORKS", "Silhouette WORKS"], ["Silhouette WORKS", "Silhouette WORKS"], ["R-TUNE", "R-tune"], ["R-tune", "R-tune"], ["V-SPEC", "V-spec"], ["V-spec", "V-spec"], ["U-WING", "U-wing"], ["U-wing", "U-wing"]];
function titleCaseName(n) {
  let work = n;
  const held = [];
  for (const [from, to] of PHRASES) {
    if (work.includes(from)) {
      const ph = `\u0001${held.length}\u0002`;
      work = work.replaceAll(from, ph);
      held.push([ph, to]);
    }
  }
  const parts = work.split(/([A-Za-zÀ-ÿ0-9]+(?:['’][A-Za-zÀ-ÿ0-9]+)*)/);
  let wordIdx = 0;
  let out = parts.map((word) => {
    if (!/^[A-Za-zÀ-ÿ0-9]/.test(word)) return word;
    const letters = word.replace(/[^A-Za-zÀ-ÿ]/g, "");
    if (!letters) return word;
    const idx = wordIdx++;
    const isAllCaps = letters === letters.toUpperCase() && /[A-ZÀ-Þ]/.test(letters);
    const isAllLower = letters === letters.toLowerCase() && /[a-zà-þ]/.test(letters) && letters.length > 1;
    const mc = word.match(/^Mc([A-ZÀ-Þ]{2,})$/);
    if (mc) return "Mc" + mc[1].charAt(0) + mc[1].slice(1).toLowerCase(); // McLAREN -> McLaren, McMURTRY -> McMurtry
    if (!isAllCaps && !isAllLower) return word; // mixed-case already: leave it
    const lower = word.toLowerCase();
    if (ACRONYMS.has(word)) return word; // acronyms never lowercase ("AT-ST", "GT")
    if (SPECIAL[word]) return SPECIAL[word]; // McLaren / DeLorean
    if (KEEP_LOWER.has(lower.replace(/[^a-z]/g, ""))) return lower; // Audi style: quattro / e-tron stay lowercase
    if (idx > 0 && letters.length > 1 && SMALL_WORDS.has(lower.replace(/[^a-z]/g, "")) && !/\d/.test(word)) return lower; // small word mid-name stays lowercase
    if (isAllLower) return word.charAt(0).toUpperCase() + word.slice(1); // "corvette" -> "Corvette"; "4runner" -> "4Runner"
    // all-caps word (may carry an internal apostrophe: FISH'D -> Fish'd).
    // A single letter after ' / ’ / $ is a suffix ('s, 'd, Mongoo$e) and
    // lowercases — except "N", which is the word "and" ('N, Rock'N'Roll).
    const parts = word.split(/(['’$])/);
    return parts.map((p, i) => {
      if (/['’$]/.test(p)) return p;
      if (i > 0 && parts[i - 1] && /['’$]/.test(parts[i - 1]) && p.length === 1 && p !== "N") return p.toLowerCase();
      return titleWord(p);
    }).join("");
  }).join("");
  for (const [ph, to] of held) out = out.replaceAll(ph, to);
  return out;
}

function stripPrefix(s) {
  // Only names carrying a SKU-prefix marker get stripped: an underscore,
  // a [None]/Copy-of-None artifact, or a leading "_N". Clean year-prefixed
  // names ("1969 Camaro", "2012 Volkswagen Beetle", "C6 Corvette") must
  // never reach the bare-code rule below.
  if (!s.includes("_") && !/^\[None\]/.test(s) && !/^None_\d/.test(s) && !/^(?:Copy of )+None_\d/.test(s)) return s;
  let t = s;
  // "Copy of [Copy of ]None_N " artifacts
  t = t.replace(/^(?:Copy of )+None_\d+\s+/, "");
  // "[None]_N " artifact
  t = t.replace(/^\[None\]_\d+\s+/, "");
  // leading "_N " (glued variation number at the front)
  t = t.replace(/^_\d+\s+/, "");
  // multi-code prefixes joined by space/comma/&: "GHD50, DTY11_1 ", "P6282 P7790_1 ",
  // "89388 & 47084_1 ", "29633 29506_1 ". Leading tokens must carry a digit
  // (real SKU codes) so "Big headlights_1 " is NOT eaten here.
  t = t.replace(/^(?:[A-Za-z0-9]*\d[A-Za-z0-9]*[ ,&]+)+[A-Za-z0-9][A-Za-z0-9-]*_\d+_?\s+/, "");
  // plain SKU-prefix run: "JKY10_1_ ", "BL030_JLB24_1_ ", "JBC41_ ", "L4809-0718_1 ",
  // "HG016_X6999 " is handled by the next step (bare code token).
  t = t.replace(/^(?:[A-Za-z0-9][A-Za-z0-9-]*_)+(?:\d+_)?/, "");
  // bare leftover SKU token (contains a digit) + space: "X6999 ", "JBM37 "
  t = t.replace(/^[A-Za-z0-9]*\d[A-Za-z0-9]*\s+/, "");
  return t;
}

// Hand-audited one-off corrections the rule gets wrong.
const MANUAL_FIXES = {
  "Nissan Silvia s13": "Nissan Silvia S13", // S13 is a chassis code (BMW i8 stays lowercase; Gruppo x24 stays as-is)
  "CUL8R": "Cul8r", // leetspeak word (see-you-later), not a model code — FC3S/DB4GT stay, they are chassis codes
};
export function cleanName(old) {
  if (EXCEPTIONS.has(old)) return old;
  let t = old;
  t = stripPrefix(t);
  t = t.replace(/_/g, " "); // unglue mid/end variation suffixes
  t = t.replace(/\s+/g, " ").trim(); // collapse double spaces
  t = titleCaseName(t);
  t = t.replace(/\s+/g, " ").trim();
  // Hand-audited fixes apply to the cleaned form too (the raw old name may
  // still carry its SKU prefix, e.g. JKX09_1_Nissan Silvia s13).
  return MANUAL_FIXES[t] ?? MANUAL_FIXES[old] ?? t;
}

// --- census with this classifier (same collapse as census.mjs) -------------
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
const squash = (s) => (s || "").toLowerCase().replace(/[^a-z0-9]/g, "");
function castname(title) {
  let t = (title || "").trim();
  const m = t.match(/^(?:[A-Za-z0-9]+_)+\d*\s+/);
  if (m) t = t.slice(m[0].length);
  t = t.replace(/^None_\d+\s+/, "");
  return t.trim();
}
const isQaRow = (r) => castname(r.title).startsWith("QA_Playground");

const srcRows = parseCsv(readFileSync(at("customize", "complete-edition-source.csv"), "utf8"));
const srcHead = (srcRows[0] ?? []).map((h) => h.trim());
const col = (n) => srcHead.indexOf(n);
const rows = srcRows.slice(1).map((r) => {
  const get = (n) => (col(n) < 0 ? "" : (r[col(n)] ?? "").trim());
  return { oid: get("objectID"), title: get("title"), series: get("series"), casting: get("casting_number"), year: get("release_year"), color: get("base_color"), wheels: get("wheel_type") };
});
const seenCollapse = new Map();
for (const [i, r] of rows.entries()) {
  if (isQaRow(r)) continue;
  const key = [squash(castname(r.title)), (r.casting || "").toLowerCase(), (r.series || "").toLowerCase(), (r.year || "").trim(), (r.color || "").toLowerCase(), (r.wheels || "").toLowerCase()].join("|");
  const slot = seenCollapse.get(key);
  if (slot) slot.count++;
  else seenCollapse.set(key, { rep: r, count: 1, idx: i });
}
const collapsed = [...seenCollapse.values()];
const fullNames = collapsed.map((c) => castname(c.rep.title));
const ceNames = parseCsv(readFileSync(at("customize", "complete-edition.csv"), "utf8")).slice(1).map((r) => r[0]);
const catalogTs = readFileSync(at("server", "src", "catalog.ts"), "utf8");
const catalogNames = [...catalogTs.matchAll(/"n":"((?:[^"\\]|\\.)*)"/g)].map((m) => JSON.parse(`"${m[1]}"`));
// base names (cars.csv + my-cars.csv) for the base-wart check
const baseNames = [];
for (const f of ["cars.csv", "my-cars.csv"]) {
  const parsed = parseCsv(readFileSync(at("customize", f), "utf8"));
  const head = (parsed[0] ?? []).map((h) => h.trim().toLowerCase());
  const nc = head.indexOf("name");
  for (const r of parsed.slice(1)) baseNames.push((r[nc] ?? "").trim());
}

const table = new Map(); // old -> clean
for (const n of new Set(fullNames)) {
  const c = cleanName(n);
  if (c !== n) table.set(n, c);
}
// NOTE: the table is built from the collapsed set ONLY. Base-catalog names
// are Anthony's own curated data — the plan counts exactly ONE base wart
// (Nissan Leaf NISMO RC_02), and it is already in the collapsed set, so it
// is in the table. Other base-only quirks ("Panoz Lmp 01 EVO", "(light bar)")
// are established base forms and are deliberately NOT cleaned.
const countWart = (list) => list.filter((n) => cleanName(n) !== n).length;
console.log(`collapsed ${fullNames.length} | CE ${ceNames.length} | catalog ${catalogNames.length} | base ${baseNames.length}`);
console.log(`TABLE entries: ${table.size} (plan 1832)`);
console.log(`wart rows FULL ${countWart(fullNames)} (plan 3174) | EMITTED ${countWart(ceNames)} (plan 1993) | CATALOG ${countWart(catalogNames)} (plan 1994) | BASE ${countWart(baseNames)}`);
console.log(`distinct wart FULL ${new Set(fullNames.filter((n) => cleanName(n) !== n)).size} | EMITTED ${new Set(ceNames.filter((n) => cleanName(n) !== n)).size} (plan 1069) | CATALOG ${new Set(catalogNames.filter((n) => cleanName(n) !== n)).size}`);
// chains: clean(old) is itself a table key?
const chains = [...table.entries()].filter(([o, c]) => table.has(c));
console.log(`chains (clean output is itself a wart old name): ${chains.length}`, chains.slice(0, 10));
// identity check + empty check
const bad = [...table.entries()].filter(([o, c]) => !c || c === o);
console.log(`bad entries (empty/identity): ${bad.length}`);
// identical-after-cleanup groups: clean names shared by 2+ distinct old names
const byClean = new Map();
for (const [o, c] of table) {
  if (!byClean.has(c)) byClean.set(c, []);
  byClean.get(c).push(o);
}
const multi = [...byClean.entries()].filter(([, olds]) => olds.length > 1);
console.log(`clean names fed by 2+ old names: ${multi.length}`);
for (const [c, olds] of multi) console.log(`   ${JSON.stringify(c)} <- ${olds.map(JSON.stringify).join(" + ")}`);
// FP spot-checks: these must be unchanged
for (const fp of ["BMW M3", "BMW M4", "AT-AT", "K.I.T.T.", "'92 BMW M3", "BIG-AIR BEL-AIR", "C6 Corvette", "F1 Racer", "4ward Speed", "60s Fiat 500D Modificado", "XS-IVE", "R2-D2", "MR11", "RD-06", "'64 GTO", "1969 AMX", "365 GTB4", "'51 GMC C.O.E.", "K.A.R.R.", "HW40", "BB-8"]) {
  const c = cleanName(fp);
  console.log(`FP ${JSON.stringify(fp)} -> ${JSON.stringify(c)} ${c === fp ? "UNCHANGED ok" : "*** CHANGED ***"}`);
}
// base wart
console.log(`base wart: "Nissan Leaf NISMO RC_02" -> ${JSON.stringify(cleanName("Nissan Leaf NISMO RC_02"))}`);

const args = process.argv.slice(2);
if (args.includes("--write-table")) {
  const out = {};
  for (const [o, c] of [...table.entries()].sort((a, b) => a[0].localeCompare(b[0]))) out[o] = c;
  writeFileSync(args[args.indexOf("--write-table") + 1], JSON.stringify(out, null, 2) + "\n");
  console.log("wrote table");
}
if (args.includes("--dump-odd")) {
  // every table entry whose old name is NOT a plain SHOUT (has _ / None / double-space / all-lower / leading digit-code)
  const isShoutOnly = (n) => !n.includes("_") && !/None/.test(n) && !/  /.test(n) && n !== n.toLowerCase();
  console.log("--- ODD-SHAPE mappings (hand-review list) ---");
  for (const [o, c] of [...table.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    if (!isShoutOnly(o)) console.log(`${JSON.stringify(o)} -> ${JSON.stringify(c)}`);
  }
}
if (args.includes("--dump-shout")) {
  const n = Number(args[args.indexOf("--dump-shout") + 1] ?? 40);
  console.log(`--- SHOUT sample (first ${n}) ---`);
  const isShoutOnly = (x) => !x.includes("_") && !/None/.test(x) && !/  /.test(x) && x !== x.toLowerCase();
  for (const [o, c] of [...table.entries()].sort((a, b) => a[0].localeCompare(b[0])).filter(([o]) => isShoutOnly(o)).slice(0, n)) {
    console.log(`${JSON.stringify(o)} -> ${JSON.stringify(c)}`);
  }
}

// --- debug dumps (only when run with --debug-deltas) ---
if (process.argv.includes("--debug-deltas")) {
  const isCapsOld = (n) => { const L = n.replace(/[^A-Za-z]/g, ""); return L.length >= 2 && n === n.toUpperCase(); };
  const preC = (n) => /^[A-Za-z0-9]+_/.test(n);
  const underMid = (n) => n.includes("_") && !preC(n);
  const alpha = (n) => n.split(/[^A-Za-z]+/).filter(Boolean);
  const oldWart = (n) => preC(n) || underMid(n) || (isCapsOld(n) && (Math.max(0, ...alpha(n).map((t) => t.length)) >= 5 || alpha(n).length >= 2)) || /None/.test(n) || /  /.test(n) || (/[a-z]/.test(n) && n === n.toLowerCase());
  console.log("--- distinct FULL wart names NOT flagged by the old (plan-style) classifier ---");
  const extra = [...new Set(fullNames.filter((n) => cleanName(n) !== n && !oldWart(n)))].sort();
  console.log("count:", extra.length);
  for (const n of extra) console.log(`  ${JSON.stringify(n)} -> ${JSON.stringify(cleanName(n))}`);
  console.log("--- BASE wart names ---");
  const baseWart = [...new Set(baseNames.filter((n) => cleanName(n) !== n))].sort();
  console.log("count:", baseWart.length);
  for (const n of baseWart) console.log(`  ${JSON.stringify(n)} -> ${JSON.stringify(cleanName(n))}`);
}
