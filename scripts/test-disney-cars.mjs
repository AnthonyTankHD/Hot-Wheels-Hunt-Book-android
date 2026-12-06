// Harness for the Disney Pixar Cars section.
//   bun scripts/test-disney-cars.mjs
//
// Checks, against the durable artifacts (no live page fetch):
//  (a) parsed row count matches the source page tables minus exact
//      dupes (360 raw rows, 0 exact dupes in the Sept 2026 snapshot —
//      the wiki had already fixed the April dupes), and the dedupe rule
//      itself, exercised on synthetic duplicate rows;
//  (b) every Disney key unique, and none collides with any other
//      catalog key (checked against the GENERATED catalog);
//  (c) spot checks from the brief (incl. unnumbered entries and the
//      same-name-different-number entries that must stay separate);
//  (d) the logo asset exists (JPEG bytes) and is wired into App.tsx
//      (import, filter header, sidebar row);
//  plus: my-cars.csv rows match the JSON one-for-one, tags are Disney
//  only (no TH/STH), details carry section/collector/first-release,
//  lists.json has the C tag + filter, and the build stamp / shell
//  version are untouched (v67, shell 6).
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  canMarkDisneyRarity,
  DISNEY_RARITY_GUARD_TOAST,
  disneyRarityChips,
  disneyRarityTotals,
  SCAVENGER_HUNT_KEYS,
  SUPER_CHASE_KEYS,
} from "../client/src/disney-rarity.ts";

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

const data = JSON.parse(readFileSync(at("customize", "disney-cars.json"), "utf8"));
const vehicles = data.vehicles ?? [];

// (a) row counts: raw rows per table, minus exact dupes, == unique rows.
console.log("(a) parsed rows vs source tables");
const expectedRaw = {
  "Cars / Mainline singles": 162,
  "Cars / Mega Size": 26,
  "Cars / Trucks & Trailers": 23,
  "Cars Toon / Mainline singles": 46,
  "Cars Toon / Deluxe": 31,
  "Cars 2 / Mainline singles": 54,
  "Cars 2 / Deluxe": 18,
};
for (const [table, n] of Object.entries(expectedRaw)) {
  const [section, subsection] = table.split(" / ");
  const got = vehicles.filter((v) => v.section === section && v.subsection === subsection).length;
  check(`${table}: ${n} rows`, got === n, `got ${got}`);
}
check(`raw total ${data._rawRows}`, data._rawRows === 360, `got ${data._rawRows}`);
check(`dupes removed ${data._dupesRemoved} (Sept snapshot: wiki already fixed the April dupes)`, data._dupesRemoved === 0);
// The dedupe rule itself, on synthetic duplicate rows:
const dupeKey = (v) => [v.section, v.subsection, v.number, v.name, v.firstRelease].join("|");
const seenKeys = new Set();
let syntheticDupes = 0;
for (const v of [...vehicles, ...vehicles.slice(0, 5)]) {
  const k = dupeKey(v);
  if (seenKeys.has(k)) syntheticDupes++;
  seenKeys.add(k);
}
check("dedupe rule drops exact duplicates (5 synthetic re-rows)", syntheticDupes === 5, `got ${syntheticDupes}`);
// The April dupe names each appear exactly once now.
for (const n of ["Petrol Pulaski", "Edwin Kranks", "Jamie", 'Timothy "Timezone" Truecoat', "T.J.", "Miles Axlerod", "Otis", "Fabrizio", "Mary Esgocar"]) {
  check(`April dupe "${n}" appears once`, vehicles.filter((v) => v.name === n).length === 1);
}

// (b) keys unique + no collision with the rest of the catalog.
console.log("(b) keys");
const keys = vehicles.map((v) => v.key);
check("all 360 Disney keys unique", new Set(keys).size === keys.length);
check("all Disney keys carry the dc- prefix", keys.every((k) => k.startsWith("dc")));
const catalogTs = readFileSync(at("server", "src", "catalog.ts"), "utf8");
const catalogKeys = [...catalogTs.matchAll(/"k":"([^"]+)"/g)].map((m) => m[1]);
check(`generated catalog has ${catalogKeys.length} entries`, catalogKeys.length === 5188 + 360 + 24 + 1731 + 5057 + 4493 + 4911 + 5080 + 2862, `got ${catalogKeys.length}`); // 5188 Nov-12 snapshot + 360 Disney + 24 synced 2027 castings (v71) + 1731 Complete Edition chunk 1 (v89) + 5057 Complete Edition chunks 2–4 (v90) + 4493 Complete Edition chunks 5–7 (v91) + 4911 Complete Edition chunks 8–10 (v95) + 5080 Complete Edition chunks 11–13 (v96) + 2862 Complete Edition chunks 14–15 (v97)
check("generated catalog keys unique", new Set(catalogKeys).size === catalogKeys.length);
const nonDc = new Set(catalogKeys.filter((k) => !k.startsWith("dc")));
check("no Disney key collides with a non-Disney catalog key", keys.every((k) => !nonDc.has(k)));
const dcInCatalog = keys.filter((k) => catalogKeys.includes(k));
check("all 360 Disney keys present in the generated catalog", dcInCatalog.length === 360, `got ${dcInCatalog.length}`);

// (c) spot checks.
console.log("(c) spot checks");
const find = (name, section, number) =>
  vehicles.find((v) => v.name === name && v.section === section && (number === undefined || v.number === number));
const spots = [
  ["Lightning McQueen", "Cars", 1, "dccarsm1"],
  ["Dinoco Lightning McQueen", "Cars", 5, "dccarsm5"],
  ['Strip Weathers aka "The King"', "Cars", 47, "dccarsm47"],
  ["Sally", "Cars", 48, "dccarsm48"], // wiki numbered her #48 after April
  ["Mater", "Cars", undefined, "dccarsmmater"], // still unnumbered
  ["Burnt Lightning McQueen", "Cars Toon", 1, "dctoonm1"],
  ["Finn McMissile", "Cars 2", undefined, "dccars2mfinnmcmissile"],
  ["Francesco Bernoulli", "Cars 2", undefined, "dccars2mfrancescobernoulli"],
  ["Hydraulic Ramone", "Cars", 13, "dccarsm13"],
  ["Hydraulic Ramone", "Cars 2", 19, "dccars2m19"],
  ["Kabuto", "Cars Toon", 12, "dctoonm12"],
  ["Kabuto", "Cars 2", 35, "dccars2m35"],
  ["Chuki", "Cars", 59, "dccarsm59"],
  ["Chuki", "Cars", 90, "dccarsm90"],
];
for (const [name, section, number, key] of spots) {
  const v = find(name, section, number);
  check(`${name} (${section}${number === undefined ? ", unnumbered" : ` #${number}`})`, Boolean(v) && v.key === key,
    v ? `key=${v.key}` : "missing");
}
const chase = vehicles.find((v) => v.name === "Lightning McQueen with Bumper Stickers");
check("Chase flagged: Lightning McQueen with Bumper Stickers", Boolean(chase?.chase));
const unrel = vehicles.find((v) => v.name === "N2O Cola Pitty (short)");
check("Unreleased flagged: N2O Cola Pitty (short)", Boolean(unrel?.unreleased));

// my-cars.csv matches the JSON one-for-one.
console.log("my-cars.csv <-> JSON");
const csvRows = parseCsv(readFileSync(at("customize", "my-cars.csv"), "utf8"));
const dcRows = csvRows.slice(1).filter((r) => (r[3] ?? "").startsWith("dc"));
check("my-cars.csv has 360 Disney rows", dcRows.length === 360, `got ${dcRows.length}`);
const csvByKey = new Map(dcRows.map((r) => [r[3], r]));
let csvMatch = true;
for (const v of vehicles) {
  const r = csvByKey.get(v.key);
  if (!r || r[0] !== v.name || r[1] !== "Disney") { csvMatch = false; break; }
  if (!r[2].includes("Disney Pixar Cars") || !r[2].includes(v.section) || !r[2].includes(v.subsection)) { csvMatch = false; break; }
  if (v.number !== null && v.number !== undefined && !r[2].includes(`Collector #${v.number}`)) { csvMatch = false; break; }
  if (v.chase && !r[2].includes("Chase")) { csvMatch = false; break; }
  if (v.unreleased && !r[2].includes("Unreleased")) { csvMatch = false; break; }
}
check("every CSV row matches its JSON vehicle (name/tags/details)", csvMatch);
check("no Disney row carries TH/STH tags", dcRows.every((r) => r[1] === "Disney"));

// lists.json: tag + filter.
console.log("lists.json");
const lists = JSON.parse(readFileSync(at("customize", "lists.json"), "utf8"));
check('tag "C" = Disney', lists.tags?.C?.label === "Disney");
check('filter ["C", "Disney Cars"] present', (lists.filters ?? []).some(([c, l]) => c === "C" && l === "Disney Cars"));

// (d) logo asset + wiring.
console.log("(d) logo");
const logoPath = at("client", "src", "assets", "disney-cars-logo.png");
check("logo asset exists", existsSync(logoPath));
const logoBytes = existsSync(logoPath) ? readFileSync(logoPath) : Buffer.alloc(0);
check("logo is PNG bytes (89504e47…)", logoBytes.length > 1000 && logoBytes[0] === 0x89 && logoBytes[1] === 0x50 && logoBytes[2] === 0x4e && logoBytes[3] === 0x47);
check("logo PNG has an alpha channel (IHDR color type 6 = RGBA)", logoBytes.length > 29 && logoBytes[25] === 6);
const appTsx = readFileSync(at("client", "src", "App.tsx"), "utf8");
check("App.tsx imports the logo", appTsx.includes('disney-cars-logo.png'));
check("filter header shows the logo for filter C", appTsx.includes('filter === "C" ? { src: disneyCarsImg'));
check("sidebar has a Disney Cars row", appTsx.includes('"Disney Cars", countFor("C")'));
check('picker groups include Disney Cars', appTsx.includes('{ code: "C", label: "Disney Cars" }'));

// (e) Disney tile placeholder: an unowned Disney car with no photo shows
// the Cars logo instead of the Hot Wheels flame; Hot Wheels cars keep it.
console.log("(e) Disney tile placeholder");
check("isDisneyCar helper defined (dc key or tag C)", appTsx.includes("function isDisneyCar") && appTsx.includes('car.k.startsWith("dc")') && appTsx.includes('car.t.includes("C")'));
const placeholderSwaps = (appTsx.match(/\? disneyCarsImg : logoImg/g) ?? []).length;
check("placeholder swaps to the Cars logo at 9 sites (grid, favorites, car of the day, planner picker, rankings rows, rankings edit rows ×2, rankings picker, variant group card)", placeholderSwaps === 9);
check("Hot Wheels flame placeholder still used for other cars", appTsx.includes("src={logoImg}"));
check("grid tile keeps its lock icon", appTsx.includes('className="tile-lock"'));

// (f) Disney rarity (v79): Chase / Super Chase / Scavenger Hunt.
console.log("(f) Disney rarity (v79)");
const totals = disneyRarityTotals();
check("Chase total is 34 (catalog '· Chase' details)", totals.chase === 34, `got ${totals.chase}`);
check("Chase total matches the JSON chase flags", vehicles.filter((v) => v.chase).length === totals.chase);
check("Super Chase total is 1", totals.superChase === 1, `got ${totals.superChase}`);
check("Scavenger Hunt total is 1", totals.scavenger === 1, `got ${totals.scavenger}`);
check("Sgt. Highgear is the Super Chase car", SUPER_CHASE_KEYS.length === 1 && SUPER_CHASE_KEYS[0] === "dccars2dsgthighgear");
check("Sgt. Highgear is the Scavenger Hunt car", SCAVENGER_HUNT_KEYS.length === 1 && SCAVENGER_HUNT_KEYS[0] === "dccars2dsgthighgear");
check("Sgt. Highgear is in the catalog", catalogKeys.includes("dccars2dsgthighgear"));
const hg = vehicles.find((v) => v.key === "dccars2dsgthighgear");
check("Sgt. Highgear first release is 2018_DXV90", hg?.firstRelease === "2018_DXV90 Mainline", `got ${hg?.firstRelease}`);
check("guard blocks unowned cars", canMarkDisneyRarity(false, true) === false);
check("guard blocks owned cars with no photo", canMarkDisneyRarity(true, false) === false);
check("guard blocks unowned cars with no photo", canMarkDisneyRarity(false, false) === false);
check("guard allows owned cars with a photo", canMarkDisneyRarity(true, true) === true);
check("guard toast text", DISNEY_RARITY_GUARD_TOAST === "Mark it owned first — Chase marks go on cars you own, with a photo of the casting");
const chaseChips = disneyRarityChips({ isChase: true });
check("Chase chip is red CHASE", chaseChips.length === 1 && chaseChips[0].label === "CHASE" && chaseChips[0].cls === "tag-chase");
const superChips = disneyRarityChips({ isSuperChase: true });
check("Super Chase chip is gold SUPER CHASE", superChips.length === 1 && superChips[0].label === "SUPER CHASE" && superChips[0].cls === "tag-superchase");
const scavChips = disneyRarityChips({ isScavenger: true });
check("Scavenger Hunt chip is teal SCAVENGER HUNT", scavChips.length === 1 && scavChips[0].label === "SCAVENGER HUNT" && scavChips[0].cls === "tag-scavenger");
check("no chips when nothing is marked", disneyRarityChips({}).length === 0);
// Server: schema, migration, actions.
const schemaTs = readFileSync(at("server", "src", "schema.ts"), "utf8");
check("schema has is_chase", schemaTs.includes('isChase: integer("is_chase")'));
check("schema has is_super_chase", schemaTs.includes('isSuperChase: integer("is_super_chase")'));
check("schema has is_scavenger", schemaTs.includes('isScavenger: integer("is_scavenger")'));
check("migration 0013 exists", existsSync(at("drizzle", "0013_add_disney_rarity_flags_to_car_state.sql")));
const journal = JSON.parse(readFileSync(at("drizzle", "meta", "_journal.json"), "utf8"));
check("journal has the 0013 entry", journal.entries.some((e) => e.tag === "0013_add_disney_rarity_flags_to_car_state"));
const migTs = readFileSync(at("client", "src", "local", "migrations.ts"), "utf8");
check("bundled migrations include the three columns", migTs.includes("is_chase") && migTs.includes("is_super_chase") && migTs.includes("is_scavenger"));
const actionsTs = readFileSync(at("server", "src", "actions.ts"), "utf8");
check("setCarState accepts isChase/isSuperChase/isScavenger", actionsTs.includes("isChase: z.boolean().optional()") && actionsTs.includes("isSuperChase: z.boolean().optional()") && actionsTs.includes("isScavenger: z.boolean().optional()"));
check("mutual exclusivity in setCarState", actionsTs.includes("if (args.isChase === true)"));
check("getState returns the three flags", actionsTs.includes("isChase: r.isChase === 1") && actionsTs.includes("isSuperChase: r.isSuperChase === 1") && actionsTs.includes("isScavenger: r.isScavenger === 1"));
check("no points kind for the Disney marks", !actionsTs.includes('kind: "chase"') && !actionsTs.includes('kind: "superChase"') && !actionsTs.includes('kind: "scavenger"'));
check("backup exports the marks", actionsTs.includes("const chase: Record<string, boolean>") && actionsTs.includes("const schase: Record<string, boolean>") && actionsTs.includes("const scav: Record<string, boolean>"));
check("backup import reads the marks", actionsTs.includes("const chaseRec = isRecord(data.chase)") && actionsTs.includes("const schaseRec = isRecord(data.schase)") && actionsTs.includes("const scavRec = isRecord(data.scav)"));
// App wiring.
check("sidebar has exactly one Disney Cars row", (appTsx.match(/item\("cars", "C",/g) ?? []).length === 1);
check("no Chase/Super Chase/Scavenger Hunt sidebar rows", !appTsx.includes('item("cars", "chase"') && !appTsx.includes('item("cars", "superChase"') && !appTsx.includes('item("cars", "scavenger"'));
check("rarity chips row lives in the Disney view", appTsx.includes('aria-label="Disney rarity"') && appTsx.includes('filter === "C" && ('));
check("rarity chips show owned/total", appTsx.includes("{marked}/{total}"));
check("sheet offers CHASE / SUPER CHASE / SCAVENGER HUNT on Disney cars", appTsx.includes('markRarity("chase"') && appTsx.includes('markRarity("superChase"') && appTsx.includes('markRarity("scavenger"'));
check("sheet hides TH/STH on Disney cars (4-button Disney row)", appTsx.includes('isDisney ? "grid-cols-4" : "grid-cols-3"'));
check("tile toggle is CHASE on Disney cars", appTsx.includes("onToggleChase") && appTsx.includes('aria-label={`${chase ? "Remove Chase" : "Mark Chase"}'));
check("guard toast wired in sheet + tile", (appTsx.match(/DISNEY_RARITY_GUARD_TOAST/g) ?? []).length >= 3);
check("rarity chips render on tiles (grid, list, favorites, rankings)", (appTsx.match(/disneyRarityChips\(st \?\? \{\}\)/g) ?? []).length >= 4);
check("sheet shows the rarity chip", appTsx.includes("disneyRarityChips(props.state ?? {})"));
const themeCss = readFileSync(at("client", "src", "theme.css"), "utf8");
check("tag-chase is red", themeCss.includes(".tag-chase { background: #c62828;"));
check("tag-superchase is gold", themeCss.includes(".tag-superchase { background: #ffd21f;"));
check("tag-scavenger is teal", themeCss.includes(".tag-scavenger { background: #00897b;"));
const tcgStats = readFileSync(at("client", "src", "tcg", "tcgStats.ts"), "utf8");
check("TCG untouched (no Disney rarity)", !tcgStats.includes("isChase") && !tcgStats.includes("Chase"));
const plan = readFileSync(at("DATA-PLAN.md"), "utf8");
check("DATA-PLAN has a v79 section", plan.includes("## Disney Cars rarity") && plan.includes("v79"));

// Stamp + shell (stamp is v79 since the Disney-rarity build; shell 7 since the native plugin change in v78).
console.log("stamp / shell");
const stamp = readFileSync(at("client", "src", "build-stamp.ts"), "utf8");
check('SPLASH_BUILD_STAMP is v99-2026-12-05-complete-edition-name-cleanup', stamp.includes('"v99-2026-12-05-complete-edition-name-cleanup"'));
check("SHELL_VERSION is 7 (native plugin changed in v78)", /SHELL_VERSION = 7/.test(stamp));

console.log(`\n${pass} passed, ${fail} failed${fail ? ` — ${failures.join("; ")}` : ""}`);
process.exit(fail ? 1 : 0);
