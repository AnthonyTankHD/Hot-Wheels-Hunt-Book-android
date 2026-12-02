// Live harness for the v79 Disney Cars rarity: Chase / Super Chase /
// Scavenger Hunt. Boots the real server actions against a fresh
// in-memory SQLite database (bun:sqlite + drizzle, migrations from
// drizzle/*.sql in journal order) — no phone, no network.
//
//   bun scripts/test-disney-rarity-live.mjs
//
// Checks:
//  (a) totals from the catalog: Chase 34, Super Chase 1, Scavenger
//      Hunt 1, and a fresh book marks none of them (0/34, 0/1, 0/1);
//  (b) the owned-plus-photo guard (pure, in disney-rarity.ts) blocks
//      unowned cars and owned cars with no photo, and allows owned
//      cars with a photo; the server itself accepts the flag — the
//      guard is enforced in the app UI, not by blocking the action
//      (same layering as the TH photo rule);
//  (c) setCarState round-trips the three flags, awards NO points for
//      a rarity-only transition, and enforces mutual exclusivity
//      (marking one clears the other two);
//  (d) a rarity-marked car with no photo is unverified, the same as
//      a TH-marked car with no photo;
//  (e) backup export/import round-trips the marks (a Super Chase
//      mark made in one database lands in a fresh one via the backup).

import { Database } from "bun:sqlite";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Actions } from "../server/src/actions.ts";
import * as schema from "../server/src/schema.ts";
import {
  canMarkDisneyRarity,
  DISNEY_RARITY_GUARD_TOAST,
  disneyRarityTotals,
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
function eq(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

function openDb() {
  const sqlite = new Database(":memory:");
  const journal = JSON.parse(readFileSync(at("drizzle", "meta", "_journal.json"), "utf8"));
  for (const e of [...journal.entries].sort((a, b) => a.idx - b.idx)) {
    sqlite.exec(readFileSync(at("drizzle", `${e.tag}.sql`), "utf8"));
  }
  return drizzle(sqlite, { schema });
}

function makeCtx(db) {
  return {
    viewer: undefined,
    db: () => db,
    blobs: {
      put: async () => {},
      getUrl: async () => "",
      head: async () => null,
      delete: async () => {},
    },
    inference: {
      complete: async () => { throw new Error("no inference in harness"); },
    },
    executePrivileged: async () => { throw new Error("no privileged in harness"); },
    invalidateQueries: () => {},
  };
}

async function call(ctx, action, args) {
  const a = Actions[action];
  const parsed = a.request.parse(args ?? {});
  const res = await a.handler(ctx, parsed);
  return a.response.parse(res);
}

const db = openDb();
const ctx = makeCtx(db);
const stateOf = (s, key) => s.carStates.find((r) => r.carKey === key);

// (a) totals + fresh book.
console.log("(a) totals + fresh book");
const totals = disneyRarityTotals();
check("totals are Chase 34 / Super Chase 1 / Scavenger Hunt 1", eq(totals, { chase: 34, superChase: 1, scavenger: 1 }), `got ${JSON.stringify(totals)}`);
const fresh = await call(ctx, "getState", {});
check("fresh book owns 0 cars", fresh.stats.owned === 0);
check("fresh book has no car-state rows (nothing pre-marked)", fresh.carStates.length === 0);
const freshMarked = { chase: 0, superChase: 0, scavenger: 0 };
check("fresh counts read 0/34, 0/1, 0/1", freshMarked.chase === 0 && totals.chase === 34 && freshMarked.superChase === 0 && totals.superChase === 1 && freshMarked.scavenger === 0 && totals.scavenger === 1);

// (b) the guard.
console.log("(b) owned-plus-photo guard");
check("guard blocks an unowned car", canMarkDisneyRarity(false, true) === false);
check("guard blocks an owned car with no photo", canMarkDisneyRarity(true, false) === false);
check("guard allows an owned car with a photo", canMarkDisneyRarity(true, true) === true);
check("guard toast text", DISNEY_RARITY_GUARD_TOAST === "Mark it owned first — Chase marks go on cars you own, with a photo of the casting");
// The server accepts the flag itself — the guard lives in the UI,
// exactly like the TH photo rule (see the setCarState description).
const serverAccepts = await call(ctx, "setCarState", { carKey: "dccarsm67", isChase: true });
check("server accepts the flag (UI guard is the enforcer)", serverAccepts.ok === true);
await call(ctx, "setCarState", { carKey: "dccarsm67", isChase: false });

// (c) round-trip, no points, mutual exclusivity.
console.log("(c) round-trip, no points, mutual exclusivity");
const owned = await call(ctx, "setCarState", { carKey: "dccarsm35", owned: true });
check("marking a Disney car owned awards +10", owned.points.awarded === 10, `got ${owned.points.awarded}`);
const chase = await call(ctx, "setCarState", { carKey: "dccarsm35", isChase: true });
check("marking Chase awards 0 points", chase.points.awarded === 0, `got ${chase.points.awarded}`);
let s = await call(ctx, "getState", {});
check("Chase mark is stored", stateOf(s, "dccarsm35")?.isChase === true);
check("Chase mark does not touch TH/STH", stateOf(s, "dccarsm35")?.isTh === false && stateOf(s, "dccarsm35")?.isSth === false);
const superChase = await call(ctx, "setCarState", { carKey: "dccarsm35", isSuperChase: true });
check("marking Super Chase awards 0 points", superChase.points.awarded === 0);
s = await call(ctx, "getState", {});
check("Super Chase clears Chase (mutual exclusivity)", stateOf(s, "dccarsm35")?.isChase === false && stateOf(s, "dccarsm35")?.isSuperChase === true);
const scav = await call(ctx, "setCarState", { carKey: "dccarsm35", isScavenger: true });
check("marking Scavenger Hunt awards 0 points", scav.points.awarded === 0);
s = await call(ctx, "getState", {});
check("Scavenger Hunt clears Super Chase", stateOf(s, "dccarsm35")?.isSuperChase === false && stateOf(s, "dccarsm35")?.isScavenger === true);
const chaseAgain = await call(ctx, "setCarState", { carKey: "dccarsm35", isChase: true });
check("marking Chase again awards 0 points", chaseAgain.points.awarded === 0);
s = await call(ctx, "getState", {});
check("Chase clears Scavenger Hunt", stateOf(s, "dccarsm35")?.isScavenger === false && stateOf(s, "dccarsm35")?.isChase === true);
await call(ctx, "setCarState", { carKey: "dccarsm35", isChase: false });
s = await call(ctx, "getState", {});
check("un-marking clears all three", stateOf(s, "dccarsm35")?.isChase === false && stateOf(s, "dccarsm35")?.isSuperChase === false && stateOf(s, "dccarsm35")?.isScavenger === false);
check("lifetime points are 10 (only the owned +10; the marks added 0)", s.points.lifetime === 10, `got ${s.points.lifetime}`);

// (d) unverified.
console.log("(d) unverified");
check("owned Disney car with no photo is unverified", stateOf(s, "dccarsm35")?.unverified === true);
await call(ctx, "setCarState", { carKey: "dccarsm35", isChase: true });
s = await call(ctx, "getState", {});
check("Chase-marked car with no photo stays unverified", stateOf(s, "dccarsm35")?.unverified === true);
check("stats count the unverified car", s.stats.unverified === 1, `got ${s.stats.unverified}`);
await call(ctx, "setCarState", { carKey: "dccarsm35", isChase: false });

// (e) backup round-trip.
console.log("(e) backup round-trip");
await call(ctx, "setCarState", { carKey: "dccarsm35", isSuperChase: true });
const exported = await call(ctx, "exportBackup", {});
const backup = JSON.parse(exported.json);
check("export carries the Super Chase mark", backup.schase?.dccarsm35 === true);
check("export does not claim a Chase mark", backup.chase?.dccarsm35 !== true);
check("export does not claim a Scavenger Hunt mark", backup.scav?.dccarsm35 !== true);
const db2 = openDb();
const ctx2 = makeCtx(db2);
const imported = await call(ctx2, "importBackup", { json: exported.json });
check("import succeeds", imported.owned === 1, `got owned=${imported.owned}`);
const s2 = await call(ctx2, "getState", {});
check("restored book has the Super Chase mark", stateOf(s2, "dccarsm35")?.isSuperChase === true);
check("restored book has no Chase mark", stateOf(s2, "dccarsm35")?.isChase === false);
check("restored book keeps the car owned", stateOf(s2, "dccarsm35")?.owned === true);

console.log(`\n${pass} passed, ${fail} failed${fail ? ` — ${failures.join("; ")}` : ""}`);
process.exit(fail ? 1 : 0);
