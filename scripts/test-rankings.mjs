// Harness for editable rankings (client/src/rankings.ts + the
// updateRankings wiring). Runs the pure edit helpers against fixtures
// and checks the source wiring — no phone, no network. Exits non-zero
// if any check fails.
//
//   bun scripts/test-rankings.mjs

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_RANKINGS,
  addHonorable,
  clearRankSlot,
  moveRank,
  normalizeRankings,
  pickForTop10,
  rankedWhere,
  removeHonorable,
  setFavorite,
} from "../client/src/rankings.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const at = (...p) => join(root, ...p);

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
    console.log(`  FAIL ${name} ${extra}`);
  }
}
function eq(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}
function has(text, sub) {
  return typeof text === "string" && text.includes(sub);
}

// --- defaults ---------------------------------------------------------
console.log("defaults");
check("default Top 10 has 10 cars", DEFAULT_RANKINGS.top10.length === 10);
check("default Top 10 starts with FusionBusta", DEFAULT_RANKINGS.top10[0] === "FusionBusta");
check("default Top 10 has Revenger S/T at #8", DEFAULT_RANKINGS.top10[7] === "Revenger S/T");
check("default honorable mentions has 5", DEFAULT_RANKINGS.honorable.length === 5);
check("default favorite is the Legendary Bone Shaker", DEFAULT_RANKINGS.favorite === "Legendary Bone Shaker");
check("normalize(null) returns the defaults", eq(normalizeRankings(null), DEFAULT_RANKINGS));
check("normalize(undefined) returns the defaults", eq(normalizeRankings(undefined), DEFAULT_RANKINGS));

// --- normalize --------------------------------------------------------
console.log("normalize");
check(
  "short Top 10 pads to 10 with nulls",
  eq(normalizeRankings({ top10: ["Twin Mill"], honorable: [], favorite: "Bone Shaker" }).top10, [
    "Twin Mill",
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
  ]),
);
check(
  "duplicate Top 10 entry empties the later slot",
  normalizeRankings({ top10: ["Twin Mill", "Twin Mill"], honorable: [], favorite: "X" }).top10[1] === null,
);
check(
  "honorable mention duplicating the Top 10 is dropped",
  eq(normalizeRankings({ top10: ["Twin Mill"], honorable: ["Twin Mill", "Croc Rod"], favorite: "X" }).honorable, ["Croc Rod"]),
);
check(
  "honorable mentions cap at 5",
  normalizeRankings({ top10: [], honorable: ["A", "B", "C", "D", "E", "F"], favorite: "X" }).honorable.length === 5,
);
check(
  "empty favorite falls back to the default",
  normalizeRankings({ top10: [], honorable: [], favorite: "  " }).favorite === "Legendary Bone Shaker",
);
check(
  "garbage input falls back to the defaults",
  eq(normalizeRankings("nope"), DEFAULT_RANKINGS),
);

// --- Top 10 picks -----------------------------------------------------
console.log("top10 picks");
{
  const base = normalizeRankings(DEFAULT_RANKINGS);
  const set = pickForTop10(base, 0, "Bone Shaker");
  check("picking a new car sets the slot", set.top10[0] === "Bone Shaker");
  check("picking leaves the other slots alone", set.top10[1] === "24 Ours");
  const swapped = pickForTop10(base, 0, "Twin Mill");
  check(
    "picking a car from another slot swaps the two",
    swapped.top10[0] === "Twin Mill" && swapped.top10[8] === "FusionBusta",
  );
  const same = pickForTop10(base, 0, "FusionBusta");
  check("picking the car already in the slot is a no-op", same === base);
  const fromHm = pickForTop10(base, 0, "Croc Rod");
  check(
    "picking a car from the honorable mentions moves it up",
    fromHm.top10[0] === "Croc Rod" && !fromHm.honorable.includes("Croc Rod"),
  );
  const moved = moveRank(base, 1, -1);
  check("move up swaps with the slot above", moved.top10[0] === "24 Ours" && moved.top10[1] === "FusionBusta");
  const movedDown = moveRank(base, 8, 1);
  check("move down swaps with the slot below", movedDown.top10[8] === "Power Rocket" && movedDown.top10[9] === "Twin Mill");
  check("move up from #1 is a no-op", moveRank(base, 0, -1) === base);
  check("move down from #10 is a no-op", moveRank(base, 9, 1) === base);
  const cleared = clearRankSlot(base, 2);
  check("clearing a slot empties it", cleared.top10[2] === null && cleared.top10[3] === "Phantom Racer");
  const intoEmpty = pickForTop10(cleared, 2, "16 Angels");
  check("picking into an empty slot fills it", intoEmpty.top10[2] === "16 Angels");
}

// --- honorable mentions ----------------------------------------------
console.log("honorable mentions");
{
  const base = normalizeRankings(DEFAULT_RANKINGS);
  const added = addHonorable({ ...base, honorable: [] }, "Croc Rod");
  check("adding a fresh car works", added.error === null && added.rankings.honorable.includes("Croc Rod"));
  const dupTop = addHonorable(base, "Twin Mill");
  check(
    "adding a Top 10 car is refused plainly",
    dupTop.error !== null && has(dupTop.error, "already in your Top 10") && dupTop.rankings === base,
  );
  const dupHm = addHonorable(base, "Croc Rod");
  check(
    "adding a car already mentioned is refused plainly",
    dupHm.error !== null && has(dupHm.error, "already in your honorable mentions"),
  );
  const full = addHonorable(base, "Bone Shaker");
  check(
    "adding a sixth mention is refused plainly",
    full.error !== null && has(full.error, "5 honorable mentions"),
  );
  const removed = removeHonorable(base, 0);
  check("removing a mention drops it", removed.honorable.length === 4 && !removed.honorable.includes("Croc Rod"));
  check("removing out of range is a no-op", removeHonorable(base, 99) === base);
}

// --- favorite + placement --------------------------------------------
console.log("favorite + placement");
{
  const base = normalizeRankings(DEFAULT_RANKINGS);
  check("favorite can be a Top 10 car", setFavorite(base, "Twin Mill").favorite === "Twin Mill");
  check("favorite can be a car in no list", setFavorite(base, "Bone Shaker").favorite === "Bone Shaker");
  check("empty favorite pick is a no-op", setFavorite(base, "   ") === base);
  check("rankedWhere finds a Top 10 car", rankedWhere(base, "Twin Mill") === "top10");
  check("rankedWhere finds a mention", rankedWhere(base, "Croc Rod") === "honorable");
  check("rankedWhere returns null for an unranked car", rankedWhere(base, "Bone Shaker") === null);
  check("rankedWhere is case/punctuation-insensitive", rankedWhere(base, "twinmill") === "top10");
}

// --- source wiring ----------------------------------------------------
console.log("source wiring");
const appTsx = readFileSync(at("client", "src", "App.tsx"), "utf8");
const actionsTs = readFileSync(at("server", "src", "actions.ts"), "utf8");
check("Rankings view has an Edit my rankings button", has(appTsx, "Edit my rankings"));
check("Rankings view has a Reset to default button", has(appTsx, "Reset to default"));
check("Rankings view has an empty-slot prompt", has(appTsx, "Tap to pick a car"));
check("Rankings view saves through updateRankings", has(appTsx, "api.updateRankings"));
check("Rankings view reads the stored rankings", has(appTsx, "rankings={data.rankings}"));
check("updateRankings action exists", has(actionsTs, "updateRankings: defineAction"));
check("rankings stored in the meta table", has(actionsTs, '"rankings"'));
check("rankings returned by getState", has(actionsTs, "rankings,"));
check("no TcgView refs in App.tsx", !has(appTsx, "TcgView"));

console.log(`\n${pass} passed, ${fail} failed${fail ? ` — ${failures.join("; ")}` : ""}`);
process.exit(fail ? 1 : 0);
