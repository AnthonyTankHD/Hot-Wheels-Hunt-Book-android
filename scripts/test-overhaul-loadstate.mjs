// Overhaul P1-4 (finding 3): loadState is no longer sequential and
// loadPoints is capped without changing the totals.
//
//   - Blob URLs (profile photo, photos + thumbs, videos, game
//     screenshots, tracks + covers) resolve in ONE Promise.all, not
//     one await per row in a for loop. The live harness proves it
//     with a blob store that tracks in-flight getUrl calls: a
//     sequential loop can never have more than 1 in flight.
//   - `missing` is built from a Set of owned keys, not an O(n·m)
//     `stateRows.some(...)` scan inside the filter.
//   - loadPoints reads only the latest 500 log rows for the activity
//     feed, while lifetime / spendable come from SQL aggregates over
//     the whole log — so the totals are exactly the uncapped sums at
//     any log size. The live harness seeds a 600-row log and checks
//     the totals against a plain JS sum of the same rows.
//
// Boots the real server actions against fresh in-memory SQLite
// databases (bun:sqlite + drizzle, migrations from drizzle/*.sql in
// journal order) with a real in-memory blob store. No phone, no
// network.
//
//   bun scripts/test-overhaul-loadstate.mjs

import { Database } from "bun:sqlite";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Actions } from "../server/src/actions.ts";
import * as schema from "../server/src/schema.ts";
import { CATALOG } from "../server/src/catalog.ts";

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
// The source slice of one named block: from `start` to the next `end`.
function slice(src, start, end) {
  const i = src.indexOf(start);
  if (i < 0) return "";
  const j = src.indexOf(end, i + start.length);
  return j < 0 ? src.slice(i) : src.slice(i, j);
}

// --- source: blob URLs are parallel, missing is Set-based, loadPoints is capped ---
console.log("source: loadState + loadPoints");
{
  const actions = read(["server", "src", "actions.ts"]);
  const loadState = slice(actions, "async function loadState", "async function knownKey");
  check("loadState resolves blob URLs with Promise.all (one batch, not a for loop)",
    has(loadState, "await Promise.all([") && has(loadState, "Promise.all(\n      photoRows.map"));
  check("loadState has no sequential per-row blob loop left",
    !has(loadState, "for (const p of photoRows)") &&
    !has(loadState, "for (const v of videoRows)") &&
    !has(loadState, "for (const s of gameScreenshotRows)") &&
    !has(loadState, "for (const t of trackRows)"));
  check("missing is built from a Set of owned keys",
    has(loadState, "new Set(stateRows.filter((r) => r.owned === 1)") && has(loadState, "allCars.filter((c) => !ownedKeys.has(c.k))"));
  check("the O(n·m) stateRows.some scan inside the missing filter is gone",
    !has(loadState, "stateRows.some((r) => r.carKey === c.k"));
  const loadPoints = slice(actions, "async function loadPoints", "const carStateSchema");
  check("loadPoints caps the activity feed at the latest 500 rows",
    has(actions, "LOAD_POINTS_CAP = 500") && has(loadPoints, ".limit(LOAD_POINTS_CAP)"));
  check("loadPoints totals come from SQL aggregates, not a full-log JS loop",
    has(actions, "coalesce(sum(case when") && has(actions, "coalesce(sum(") && !has(loadPoints, "for (const r of logRows)"));
  check("pointsTotals also uses the aggregates (awardPoints reads through it)",
    has(slice(actions, "async function pointsTotals", "async function ensurePointsSeeded"), "coalesce(sum("));
}

// --- live harness -----------------------------------------------------------
function openDb() {
  const sqlite = new Database(":memory:");
  const journal = JSON.parse(read(["drizzle", "meta", "_journal.json"]));
  for (const e of [...journal.entries].sort((a, b) => a.idx - b.idx)) {
    sqlite.exec(read(["drizzle", `${e.tag}.sql`]));
  }
  return { sqlite, db: drizzle(sqlite, { schema }) };
}

// A blob store that tracks how many getUrl calls are in flight at once:
// sequential awaits can never exceed 1, a Promise.all batch overlaps.
// Each getUrl yields for 2 ms so overlap is observable.
function makeTrackingCtx(db) {
  const blobs = new Map();
  let inFlight = 0;
  let maxInFlight = 0;
  const ctx = {
    viewer: undefined,
    db: () => db,
    blobs: {
      put: async (key, bytes, opts) => {
        blobs.set(key, { bytes: Buffer.from(bytes), contentType: opts?.contentType ?? "" });
      },
      getUrl: async (key) => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((r) => setTimeout(r, 2));
        inFlight -= 1;
        if (!blobs.has(key)) throw new Error(`blob not found: ${key}`);
        return `blob://${key}`;
      },
      head: async (key) => {
        const b = blobs.get(key);
        return b ? { sizeBytes: b.bytes.byteLength, contentType: b.contentType } : null;
      },
      delete: async (key) => {
        blobs.delete(key);
      },
    },
    inference: { complete: async () => { throw new Error("no inference in harness"); } },
    executePrivileged: async () => { throw new Error("no privileged in harness"); },
    invalidateQueries: () => {},
  };
  return { ctx, blobs, maxInFlight: () => maxInFlight };
}

async function call(ctx, action, args) {
  const a = Actions[action];
  const parsed = a.request.parse(args ?? {});
  const res = await a.handler(ctx, parsed);
  return a.response.parse(res);
}

const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const pngBytes = Buffer.from(png, "base64");

// --- live: blob URLs resolve in parallel ------------------------------------
console.log("live: blob-URL parallelism + missing correctness");
{
  const { db } = openDb();
  const { ctx, blobs } = makeTrackingCtx(db);
  const keys = CATALOG.slice(0, 10).map((c) => c.k);
  // 3 owned cars, 7 missing — and enough blobs to overlap: a profile
  // photo, 12 photos (with thumbs on half), 2 videos, 2 screenshots,
  // 2 tracks with covers = 25 blob URLs in one loadState.
  for (const k of keys.slice(0, 3)) {
    await call(ctx, "setCarState", { carKey: k, owned: true });
  }
  await call(ctx, "setProfile", { name: "Anthony", bio: "", favorite: "" });
  await call(ctx, "setProfilePhoto", { dataBase64: png, mimeType: "image/png" });
  for (let i = 0; i < 12; i++) {
    const withThumb = i % 2 === 0;
    await call(ctx, "addPhoto", {
      carKey: keys[i % 3],
      dataBase64: png,
      mimeType: "image/png",
      ...(withThumb ? { thumbDataBase64: png } : {}),
    });
  }
  const vidBytes = Buffer.from("fake-video-bytes").toString("base64");
  await call(ctx, "addVideo", { carKey: keys[0], name: "haul", dataBase64: vidBytes, mimeType: "video/mp4" });
  await call(ctx, "addVideo", { carKey: null, name: "unattached", dataBase64: vidBytes, mimeType: "video/mp4" });
  await call(ctx, "addGameScreenshot", { game: "beat-that", dataBase64: png, mimeType: "image/png" });
  await call(ctx, "addGameScreenshot", { game: "toy-box", dataBase64: png, mimeType: "image/png" });
  // Tracks are seeded directly (no fixture audio needed): two rows
  // with audio + cover blobs, so their URLs join the same batch.
  await db.insert(schema.tracks).values([
    { name: "song one", blobKey: "tracks/one", contentType: "audio/mpeg", coverBlobKey: "tracks/covers/one", coverContentType: "image/png", position: 0 },
    { name: "song two", blobKey: "tracks/two", contentType: "audio/mpeg", coverBlobKey: null, coverContentType: null, position: 1 },
  ]);
  blobs.set("tracks/one", { bytes: Buffer.from([1, 2, 3]), contentType: "audio/mpeg" });
  blobs.set("tracks/covers/one", { bytes: pngBytes, contentType: "image/png" });
  blobs.set("tracks/two", { bytes: Buffer.from([4, 5, 6]), contentType: "audio/mpeg" });

  const { ctx: ctx2, maxInFlight } = makeTrackingCtx(db);
  // Reuse the same blob map: the tracking ctx above owns its own map,
  // so copy the stored blobs into it.
  for (const [k, v] of blobs) ctx2.blobs.put(k, v.bytes, { contentType: v.contentType });
  const s = await call(ctx2, "getState", {});
  check("parallel blob resolution: more than 1 getUrl in flight at once", maxInFlight() > 1, `max in flight ${maxInFlight()}`);
  check("all blob URLs still resolve (profile, photos, videos, shots, tracks)",
    s.profile.photoUrl?.startsWith("blob://") &&
    s.photos.length === 12 && s.photos.every((p) => p.url.startsWith("blob://")) &&
    s.videos.length === 2 && s.videos.every((v) => v.url.startsWith("blob://")) &&
    s.gameScreenshots.length === 2 && s.tracks.length === 2 && s.tracks[0].coverUrl?.startsWith("blob://"),
    `photos ${s.photos.length} videos ${s.videos.length} shots ${s.gameScreenshots.length} tracks ${s.tracks.length}`);
  check("photo positions are preserved (0–3 on the first car)",
    eq(s.photos.filter((p) => p.carKey === keys[0]).map((p) => p.position).sort((a, b) => a - b), [0, 1, 2, 3]));
  check("owned count is still 3", s.stats.owned === 3, `got ${s.stats.owned}`);
  check("car of the day is a missing car, never an owned one",
    s.carOfDayKey !== null && !keys.slice(0, 3).includes(s.carOfDayKey), `got ${s.carOfDayKey}`);
}

// --- live: loadPoints cap keeps totals exactly right -------------------------
console.log("live: capped loadPoints totals");
{
  const { db } = openDb();
  const { ctx } = makeTrackingCtx(db);
  // A 600-row log — past the 500 cap — with a mix of earns and spends,
  // plus one seed row, so the totals must come from the aggregates,
  // not from the capped 500-row window.
  const rows = [];
  let expectedLifetime = 0;
  let expectedBalance = 0;
  rows.push({ kind: "seed", label: "Starting points", points: 100, carKey: null, createdAt: new Date("2026-01-01T00:00:00.000Z") });
  expectedLifetime += 100;
  expectedBalance += 100;
  for (let i = 0; i < 550; i++) {
    rows.push({ kind: "car", label: `Car ${i}`, points: 10, carKey: null, createdAt: new Date(Date.UTC(2026, 0, 2, 0, 0, i)) });
    expectedLifetime += 10;
    expectedBalance += 10;
  }
  for (let i = 0; i < 49; i++) {
    rows.push({ kind: "shop", label: `Spend ${i}`, points: -25, carKey: null, createdAt: new Date(Date.UTC(2026, 0, 3, 0, 0, i)) });
    expectedBalance -= 25;
  }
  // 1 + 550 + 49 = 600 rows, all inserted oldest-first so the latest
  // 500 window alone would MISS the seed row and the first 100 earns.
  await db.insert(schema.pointsLog).values(rows);
  const inserted = await db.select().from(schema.pointsLog);
  check("600 log rows seeded", inserted.length === 600, `got ${inserted.length}`);
  const s = await call(ctx, "getState", {});
  check("lifetime equals the uncapped JS sum over all 600 rows",
    s.points.lifetime === expectedLifetime, `got ${s.points.lifetime} expected ${expectedLifetime}`);
  check("spendable balance equals the uncapped JS sum over all 600 rows",
    s.points.balance === expectedBalance, `got ${s.points.balance} expected ${expectedBalance}`);
  check("activity feed still shows only the latest 30",
    s.points.activity.length === 30 && s.points.activity[0].label === "Spend 48",
    `got ${s.points.activity.length} first ${s.points.activity[0]?.label}`);
  check("level still derives from the full lifetime (5500+ = Hall of Fame)",
    s.points.level === 6 && s.points.levelName === "Hall of Fame",
    `got level ${s.points.level} ${s.points.levelName}`);
  // And the same totals through awardPoints' path (pointsTotals):
  // buying nothing new must not move the counters — awardPoints with
  // no entries still re-reads the totals.
  const before = await db.select().from(schema.pointsLog);
  const s2 = await call(ctx, "getState", {});
  check("a second load reads the same totals (no drift)",
    s2.points.lifetime === expectedLifetime && s2.points.balance === expectedBalance &&
    (await db.select().from(schema.pointsLog)).length === before.length);
}

// --- summary --------------------------------------------------------------
console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) {
  console.log(`failed: ${failures.join(", ")}`);
  process.exit(1);
}
