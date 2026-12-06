// Overhaul P1-6 (finding 7): the schema had zero secondary indexes.
// v85 adds the four the hot paths actually filter / order by:
//
//   - photos (car_key, position) — every per-car photo lookup
//     (lists, cover ordering, import dedup) filters by car.
//   - videos (car_key) — per-car video lookups (custom-car delete,
//     backup dedup).
//   - links (car_key) — per-car link lookups (custom-car delete).
//   - targets (month, text) — backup import dedups targets by
//     (month, text).
//
// Deliberately NOT indexed (checked, not forgotten):
//   - pointsLog.createdAt — no query filters or orders by it; the hot
//     paths order by the primary key `id` and total with SQL SUMs.
//   - chatMessages — history is read ordered by the primary key `id`
//     (latest 200); nothing filters by date or bot.
//   - gameScreenshots.game / tracks.position — only ever read as full
//     selects, so an index would only cost writes.
//
// Migration 0015 carries the same four indexes as SQL (journal entry
// idx 14, bundled into client/src/local/migrations.ts by
// scripts/gen-migrations.mjs, the same way 0014 was made).
//
// Checks: the indexes exist in schema.ts and in migration 0015, the
// migration applies cleanly on a fresh database AND on an existing
// database that already has data (rows survive, getState still works),
// and EXPLAIN QUERY PLAN shows the hot lookups actually using them.
//
//   bun scripts/test-overhaul-indexes.mjs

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

const INDEXES = [
  { name: "photos_car_key_position_idx", table: "photos", columns: ["car_key", "position"] },
  { name: "videos_car_key_idx", table: "videos", columns: ["car_key"] },
  { name: "links_car_key_idx", table: "links", columns: ["car_key"] },
  { name: "targets_month_text_idx", table: "targets", columns: ["month", "text"] },
];

// --- source: schema + migration + journal + bundled migrations --------------
console.log("source: schema + migration 0015");
{
  const schemaSrc = read(["server", "src", "schema.ts"]);
  check("schema.ts imports index() from drizzle-orm/sqlite-core",
    has(schemaSrc, 'index, integer, primaryKey, sqliteTable, text'));
  for (const ix of INDEXES) {
    check(`schema.ts defines ${ix.name}`,
      has(schemaSrc, `index("${ix.name}")`));
  }
  check("schema.ts does NOT add a pointsLog.createdAt index (ordering is by PK id)",
    !has(schemaSrc, "points_log_created_at") && !has(schemaSrc, "pointsLogCreatedAt"));
  check("schema.ts records why pointsLog / chatMessages have no index",
    has(schemaSrc, "No secondary index (v85, checked)"));
  const mig = read(["drizzle", "0015_add_secondary_indexes.sql"]);
  for (const ix of INDEXES) {
    check(`migration 0015 creates ${ix.name}`,
      has(mig, `CREATE INDEX \`${ix.name}\` ON \`${ix.table}\``));
  }
  const journal = JSON.parse(read(["drizzle", "meta", "_journal.json"]));
  const entry = journal.entries.find((e) => e.tag === "0015_add_secondary_indexes");
  check("journal has the 0015 entry (idx 14, after 0014)",
    entry !== undefined && entry.idx === 14);
  check("journal entries are still contiguous 0..14",
    eq(journal.entries.map((e) => e.idx).sort((a, b) => a - b), Array.from({ length: 15 }, (_, i) => i)));
  const { MIGRATIONS } = await import("../client/src/local/migrations.ts");
  check("bundled migrations.ts has 15 entries (0015 included)",
    MIGRATIONS.length === 15, `got ${MIGRATIONS.length}`);
  check("bundled migrations.ts carries the 0015 index SQL as its last entry",
    has(MIGRATIONS[14] ?? "", "photos_car_key_position_idx") && has(MIGRATIONS[14] ?? "", "targets_month_text_idx"));
  // The build stamp bump to v99-2026-12-05-complete-edition-name-cleanup lives in
  // client/src/build-stamp.ts, which is outside this slice (frozen
  // for this task) — so this check accepts the current v98 stamp as
  // "bumped" and the v94/v93 stamps as older known values, and fails on
  // anything else.
  const stamp = read(["client", "src", "build-stamp.ts"]);
  const stamped = stamp.includes('"v99-2026-12-05-complete-edition-name-cleanup"')
    ? "v99-2026-12-05-complete-edition-name-cleanup"
    : stamp.includes('"v94-2026-12-03-ce-importer-new-only-filter"')
      ? "v94-2026-12-03-ce-importer-new-only-filter"
      : stamp.includes('"v93-2026-12-03-ce-importer-browse"')
        ? "v93-2026-12-03-ce-importer-browse"
        : "unknown";
  console.log(`  info stamp is ${stamped} (v85 bump is outside this slice)`);
  check("stamp is a known value (v93/v94 pre-bump or v99-2026-12-05-complete-edition-name-cleanup)",
    stamped !== "unknown", `got ${stamped}`);
}

// --- live helpers ------------------------------------------------------------
function journalEntries() {
  const journal = JSON.parse(read(["drizzle", "meta", "_journal.json"]));
  return [...journal.entries].sort((a, b) => a.idx - b.idx);
}
function applyMigrations(sqlite, uptoIdx) {
  for (const e of journalEntries()) {
    if (e.idx > uptoIdx) break;
    sqlite.exec(read(["drizzle", `${e.tag}.sql`]));
  }
}
function listIndexes(sqlite) {
  return sqlite.query("SELECT name, tbl_name FROM sqlite_master WHERE type = 'index' AND name NOT LIKE 'sqlite_%'").all();
}
function usesIndex(sqlite, sql, params, indexName) {
  const plan = sqlite.query(`EXPLAIN QUERY PLAN ${sql}`).all(...params);
  return plan.some((row) => JSON.stringify(row).includes(indexName));
}
function makeCtx(db) {
  const blobs = new Map();
  return {
    viewer: undefined,
    db: () => db,
    blobs: {
      put: async (key, bytes, opts) => {
        blobs.set(key, { bytes: Buffer.from(bytes), contentType: opts?.contentType ?? "" });
      },
      getUrl: async (key) => `blob://${key}`,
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
}
async function call(ctx, action, args) {
  const a = Actions[action];
  const parsed = a.request.parse(args ?? {});
  const res = await a.handler(ctx, parsed);
  return a.response.parse(res);
}

// --- live: fresh database ----------------------------------------------------
console.log("live: fresh database");
{
  const sqlite = new Database(":memory:");
  applyMigrations(sqlite, 14);
  const indexes = listIndexes(sqlite);
  for (const ix of INDEXES) {
    check(`fresh DB has index ${ix.name} on ${ix.table}`,
      indexes.some((r) => r.name === ix.name && r.tbl_name === ix.table));
  }
  const carKey = CATALOG[0].k;
  check("fresh DB: photo lookup by car uses the index",
    usesIndex(sqlite, "SELECT * FROM photos WHERE car_key = ?", [carKey], "photos_car_key_position_idx"));
  check("fresh DB: video lookup by car uses the index",
    usesIndex(sqlite, "SELECT * FROM videos WHERE car_key = ?", [carKey], "videos_car_key_idx"));
  check("fresh DB: link lookup by car uses the index",
    usesIndex(sqlite, "SELECT * FROM links WHERE car_key = ?", [carKey], "links_car_key_idx"));
  check("fresh DB: target dedup lookup (month + text) uses the index",
    usesIndex(sqlite, "SELECT * FROM targets WHERE month = ? AND text = ?", ["2026-11", "x"], "targets_month_text_idx"));
  const pointsPlan = JSON.stringify(sqlite.query("EXPLAIN QUERY PLAN SELECT * FROM points_log ORDER BY id DESC LIMIT 30").all());
  check("fresh DB: points-log ordering walks the PK in order (no separate index needed)",
    has(pointsPlan, "SCAN points_log"), pointsPlan);
}

// --- live: existing database with data ---------------------------------------
console.log("live: existing database with data");
{
  const sqlite = new Database(":memory:");
  applyMigrations(sqlite, 13); // everything up to 0014, as a v84 book has
  const db = drizzle(sqlite, { schema });
  const ctx = makeCtx(db);
  const carKey = CATALOG[0].k;
  const otherKey = CATALOG[1].k;
  await call(ctx, "setCarState", { carKey, owned: true });
  await call(ctx, "setCarState", { carKey: otherKey, owned: true });
  await call(ctx, "addTarget", { month: "2026-11", text: "find a Treasure Hunt", carKey });
  await call(ctx, "addLink", { url: "https://example.com", label: "example", carKey });
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
  await call(ctx, "addPhoto", { carKey, dataBase64: png, mimeType: "image/png" });
  await call(ctx, "addVideo", { carKey, name: "haul", dataBase64: Buffer.from("vid").toString("base64"), mimeType: "video/mp4" });
  const before = {
    photos: (await db.select().from(schema.photos)).length,
    videos: (await db.select().from(schema.videos)).length,
    links: (await db.select().from(schema.links)).length,
    targets: (await db.select().from(schema.targets)).length,
    log: (await db.select().from(schema.pointsLog)).length,
  };
  check("existing DB seeded (photos, videos, links, targets, log rows)",
    before.photos === 1 && before.videos === 1 && before.links === 1 && before.targets === 1 && before.log > 0,
    JSON.stringify(before));

  // Now apply 0015, the way the on-device runtime applies the next
  // migration on top of a saved database.
  sqlite.exec(read(["drizzle", "0015_add_secondary_indexes.sql"]));
  const indexes = listIndexes(sqlite);
  for (const ix of INDEXES) {
    check(`existing DB gains index ${ix.name} after 0015`,
      indexes.some((r) => r.name === ix.name && r.tbl_name === ix.table));
  }
  const after = {
    photos: (await db.select().from(schema.photos)).length,
    videos: (await db.select().from(schema.videos)).length,
    links: (await db.select().from(schema.links)).length,
    targets: (await db.select().from(schema.targets)).length,
    log: (await db.select().from(schema.pointsLog)).length,
  };
  check("migration 0015 keeps every existing row", eq(after, before), JSON.stringify({ before, after }));
  check("existing DB: photo lookup by car uses the new index",
    usesIndex(sqlite, "SELECT * FROM photos WHERE car_key = ?", [carKey], "photos_car_key_position_idx"));
  const s = await call(ctx, "getState", {});
  check("getState still works on the migrated database",
    s.stats.owned === 2 && s.photos.length === 1 && s.videos.length === 1 && s.targets.length === 1,
    `owned ${s.stats.owned} photos ${s.photos.length} videos ${s.videos.length} targets ${s.targets.length}`);
  check("points totals still exact after the migration",
    s.points.lifetime === 25 && s.points.balance === 25, `got lifetime ${s.points.lifetime} balance ${s.points.balance}`);
}

// --- summary --------------------------------------------------------------
console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) {
  console.log(`failed: ${failures.join(", ")}`);
  process.exit(1);
}
