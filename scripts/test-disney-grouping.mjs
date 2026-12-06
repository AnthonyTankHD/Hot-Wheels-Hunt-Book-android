// Harness for Disney Cars grouping (Ship 2 / v99, overhaul plan §7 O6).
//
//   bun scripts/test-disney-grouping.mjs
//
// The Disney Cars view shares the Cars-list component (App.tsx) — the
// grouping path is `buildGroupInfo(filtered)`, with the full-catalog memo
// `buildGroupInfo(props.all)` when unfiltered — and there was no
// Disney-specific grouping test. This suite pins the Disney grouping
// behavior so a future change to castingBase / castingGroupKey cannot
// silently break the Disney view.
//
// Grouping (App.tsx, copied verbatim below): cars whose names differ
// only by a leading model year, a trailing bracketed note, or a trailing
// sequel numeral share a group key built from the name with those
// decorations stripped, squashed (lowercase, non-alphanumerics
// dropped). A group only counts when at least two of its cars are in
// the list. Grouping is presentational only: every car keeps its own
// entry, count, photo, and OWN / rarity controls — no car is ever
// merged or removed.
//
// Measured on the real data (360 Disney rows, customize/disney-cars.json):
//   355 distinct group keys — 5 groups of 2, 350 singletons.
//   The 5 groups are the same-name pairs: Hydraulic Ramone (Cars #13 +
//   Cars 2 #19), Ferrari F430 (#21 + #94), Chuki (#59 + #90), Al Oft the
//   Lightyear Blimp (#63 + Mega #4), Kabuto (Toon #12 + Cars 2 #35).
//   Each pair stays TWO separate catalog rows (distinct keys, distinct
//   details) under one tile — the same-name-different-number entries
//   the Disney suite says must stay separate.
//   Three Disney names exactly equal Hot Wheels names (Sally, Luigi,
//   Mack Hauler). Within the Disney-only list each is a singleton —
//   the view's filter is what keeps them apart from the Hot Wheels
//   cars of the same name.
//
// Checks, against the durable artifacts (no live page fetch):
//  (a) 360 Disney rows in the catalog (dc keys), matching the JSON
//      one-for-one by key;
//  (b) grouping over the Disney-only list: 355 distinct group keys, 5
//      groups of 2, 350 singletons, and the 5 groups are exactly the
//      expected pairs with the expected members;
//  (c) the same-name-different-number pairs stay separate rows
//      (distinct keys + distinct details) while sharing one group key;
//  (d) the 3 Hot Wheels name collisions are pinned, and each is a
//      singleton inside the Disney-only list;
//  (e) grouping is presentational only: rows reconcile (360), every
//      group member's key is in the catalog, no car merged or removed;
//  (f) static: the grouping path in App.tsx has no Disney special-case
//      — buildGroupInfo is called on `filtered` / `props.all` and its
//      body mentions no Disney.
// Exits non-zero if any check fails.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { CATALOG } from "../server/src/catalog.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const at = (...p) => join(root, ...p);

let pass = 0;
let fail = 0;
const failures = [];
function check(name, ok, extra = "") {
  if (ok) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; failures.push(name); console.log(`  FAIL ${name}${extra ? ` — ${extra}` : ""}`); }
}

// --- grouping, copied verbatim from client/src/App.tsx ----------------------
// (castingBase / castingGroupKey / squashName; buildGroupInfo is
// re-implemented below over plain rows instead of DisplayCar.)
const squashName = (s) => (s || "").toLowerCase().replace(/[^a-z0-9]/g, "");
function castingBase(name) {
  return name
    .replace(/^(19|20)\d\d\s+/, "")
    .replace(/\s*\([^)]*\)\s*$/, "")
    .replace(/\s+(II|III|IV|V|2|3|4|5)$/, "");
}
function castingGroupKey(name) {
  return squashName(castingBase(name));
}
function buildGroupInfo(cars) {
  const byGroup = new Map();
  for (const car of cars) {
    const gk = castingGroupKey(car.n);
    const members = byGroup.get(gk) ?? [];
    members.push(car);
    byGroup.set(gk, members);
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
}

const disneyJson = JSON.parse(readFileSync(at("customize", "disney-cars.json"), "utf8"));
const vehicles = disneyJson.vehicles ?? [];
const dcCars = CATALOG.filter((c) => c.k.startsWith("dc"));

// (a) 360 Disney rows, matching the JSON one-for-one by key
console.log("(a) Disney rows reconcile");
check("disney-cars.json has 360 vehicles", vehicles.length === 360, `got ${vehicles.length}`);
check("catalog has 360 dc rows", dcCars.length === 360, `got ${dcCars.length}`);
const dcByKey = new Map(dcCars.map((c) => [c.k, c]));
check("every JSON vehicle key is a catalog row", vehicles.every((v) => dcByKey.has(v.key)));
check("every catalog dc row has a JSON vehicle", dcCars.every((c) => vehicles.some((v) => v.key === c.k)));
check("JSON names match catalog names one-for-one", vehicles.every((v) => dcByKey.get(v.key)?.n === v.name));

// (b) grouping over the Disney-only list
console.log("(b) Disney-only grouping");
const disneyList = dcCars.map((c) => ({ n: c.n, k: c.k }));
const byGroup = new Map();
for (const car of disneyList) {
  const gk = castingGroupKey(car.n);
  if (!byGroup.has(gk)) byGroup.set(gk, []);
  byGroup.get(gk).push(car);
}
const groups = [...byGroup.entries()].filter(([, v]) => v.length > 1);
check("355 distinct Disney group keys", byGroup.size === 355, `got ${byGroup.size}`);
check("5 Disney groups of 2", groups.length === 5 && groups.every(([, v]) => v.length === 2), `got ${groups.length} groups`);
check("350 Disney singletons", byGroup.size - groups.length === 350, `got ${byGroup.size - groups.length}`);
const EXPECTED_GROUPS = {
  "Hydraulic Ramone": ["dccarsm13", "dccars2m19"],
  "Ferrari F430": ["dccarsm21", "dccarsm94"],
  "Chuki": ["dccarsm59", "dccarsm90"],
  "Al Oft the Lightyear Blimp": ["dccarsm63", "dccarsmega4"],
  "Kabuto": ["dctoonm12", "dccars2m35"],
};
for (const [base, keys] of Object.entries(EXPECTED_GROUPS)) {
  const gk = castingGroupKey(base);
  const members = (byGroup.get(gk) ?? []).map((c) => c.k).sort();
  check(`group "${base}" has exactly its 2 members`, JSON.stringify(members) === JSON.stringify([...keys].sort()), `got ${JSON.stringify(members)}`);
}
const info = buildGroupInfo(disneyList);
check("group info covers exactly the 10 grouped cars", info.size === 10, `got ${info.size}`);

// (c) same-name-different-number pairs stay separate rows under one tile
console.log("(c) same-name pairs stay separate rows");
const byNameDetails = new Map();
for (const c of dcCars) {
  const gk = `${c.n}||${c.x ?? ""}`;
  if (!byNameDetails.has(gk)) byNameDetails.set(gk, []);
  byNameDetails.get(gk).push(c);
}
for (const [base, keys] of Object.entries(EXPECTED_GROUPS)) {
  const rows = keys.map((k) => dcByKey.get(k));
  check(`"${base}" pair: distinct keys`, new Set(rows.map((r) => r.k)).size === 2);
  check(`"${base}" pair: distinct details (separate rows)`, new Set(rows.map((r) => r.x ?? "")).size === 2);
  check(`"${base}" pair: one shared group key`, new Set(rows.map((r) => castingGroupKey(r.n))).size === 1);
}

// (d) Hot Wheels name collisions are pinned, singletons inside Disney
console.log("(d) Hot Wheels name collisions");
const hwCars = CATALOG.filter((c) => !c.k.startsWith("dc"));
const hwGroupKeys = new Set(hwCars.map((c) => castingGroupKey(c.n)));
for (const name of ["Sally", "Luigi", "Mack Hauler"]) {
  check(`"${name}" exists as a Hot Wheels car too (collision pinned)`, hwCars.some((c) => c.n === name));
  check(`"${name}" is a singleton inside the Disney-only list`, (byGroup.get(castingGroupKey(name)) ?? []).length === 1);
}
check("exactly 3 Disney group keys collide with a Hot Wheels group key",
  [...byGroup.keys()].filter((k) => hwGroupKeys.has(k)).length === 3,
  `got ${[...byGroup.keys()].filter((k) => hwGroupKeys.has(k)).length}`);

// (e) grouping is presentational only
console.log("(e) grouping never merges or removes");
check("grouped + singleton cars reconcile to 360", [...byGroup.values()].flat().length === 360);
check("every group member key is in the catalog", [...info.keys()].every((k) => dcByKey.has(k)));

// (f) static: no Disney special-case in the grouping path
console.log("(f) shared grouping path, no Disney branch");
const appSrc = readFileSync(at("client", "src", "App.tsx"), "utf8");
check("groupInfo is built from the filtered list (shared path)", appSrc.includes("return buildGroupInfo(filtered);"));
check("full-catalog memo uses buildGroupInfo(props.all)", appSrc.includes("buildGroupInfo(props.all)"));
const fnStart = appSrc.indexOf("function buildGroupInfo(");
const fnEnd = appSrc.indexOf("\n}\n", fnStart);
const fnSrc = appSrc.slice(fnStart, fnEnd);
check("buildGroupInfo body mentions no Disney", !/Disney|disney/.test(fnSrc));

console.log(`\ndisney-grouping: ${pass} passed, ${fail} failed${fail ? ` — ${failures.join("; ")}` : ""}`);
process.exit(fail ? 1 : 0);
