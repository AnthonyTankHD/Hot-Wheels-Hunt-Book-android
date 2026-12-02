// Overhaul P1-5 (finding 6): the backup now covers the four sections
// v83 missed — collector profile (incl. photo), hunt-checklist state,
// videos, and the points log — on both the export and the restore path.
//
//   - exportBackup selects all four and writes them into the file
//     (profile text, checklist rows, the video inventory, the full
//     points log). The bytes ride the same way photos do: the client
//     embeds them as data URIs — `profile.photo` for the profile
//     photo, `vids` for videos — and the import reads those keys.
//     The harness simulates that client step, exactly like the v83
//     harness simulates gameShots.
//   - Restore stays MERGE-ONLY: rows the backup does not list survive
//     (a pre-existing owned car, checklist row, video, and points-log
//     row are all still there afterwards), re-import adds nothing
//     twice, and the profile photo already on the target book is
//     never overwritten.
//   - The points log restores exactly: lifetime and spendable balance
//     come back to the cent, with shop spends NOT double-counted (the
//     shop section re-records them, as in v83) and the seed row never
//     duplicated.
//   - The GitHub settings key (hw-gh-settings, holds a token) NEVER
//     appears in a backup — even when a row with that key sits in the
//     meta table, the export must not carry it.
//   - Chat Rooms stay untouched: no room / Firestore data in the file.
//
// Boots the real server actions against fresh in-memory SQLite
// databases (bun:sqlite + drizzle, migrations from drizzle/*.sql in
// journal order) with a real in-memory blob store. No phone, no
// network.
//
//   bun scripts/test-overhaul-backup-sections.mjs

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

// --- source wiring: server export + import ---------------------------------
console.log("source wiring: server export + import");
{
  const actions = read(["server", "src", "actions.ts"]);
  check("exportBackup selects profile + checklist + videos + pointsLog",
    has(actions, "db.select().from(schema.profile)") &&
    has(actions, "db.select().from(schema.huntChecklist)") &&
    has(actions, "db.select().from(schema.videos)") &&
    has(actions, "db.select().from(schema.pointsLog)"));
  check("exportBackup writes profile/checklist/videos/pointsLog into the backup",
    has(actions, "profile: {") && has(actions, "checklist: checklistRows.map") &&
    has(actions, "videos: videoRows.map") && has(actions, "pointsLog: pointsLogRows.map"));
  check("exportBackup never mentions the GitHub settings key outside comments",
    !has(actions.split("\n").filter((l) => !l.trim().startsWith("//")).join("\n"), "hw-gh-settings"));
  check("import response carries the new restore counts",
    ["profileRestored", "checklistRestored", "videosRestored", "skippedVideos", "pointsLogRestored"].every((f) => has(actions, f)));
  check("import restores the profile (text + photo data URI)",
    has(actions, 'if (isRecord(data.profile))') && has(actions, "profile/photo-import-"));
  check("import restores checklist rows with the setChecklistItem bounds",
    has(actions, 'if (Array.isArray(data.checklist))') && has(actions, "idx < 0 || idx > 5"));
  check("import restores videos from embedded data URIs (vids), deduped by stored size",
    has(actions, "data.vids") && has(actions, "videos/import-") && has(actions, "videoSizesByCar"));
  check("import restores the points log with whole-row dedup",
    has(actions, 'if (Array.isArray(data.pointsLog))') && has(actions, "seenLog.has(key)"));
  check("import never double-counts shop spends or a second seed row",
    has(actions, 'if (kind === "shop") continue;') && has(actions, 'if (kind === "seed" && hasSeed) continue;'));
  check("points-log restore runs before the shop section (no double seed)",
    actions.indexOf('if (Array.isArray(data.pointsLog))') < actions.indexOf('if (Array.isArray(data.shop))'));
  check("import never deletes: no delete call in runBackupImport",
    !slice(actions, "async function runBackupImport", "ctx.invalidateQueries();").includes(".delete("));
  check("Chat Rooms stay untouched (no room / Firestore data in the backup)",
    !has(slice(actions, "exportBackup: defineAction", "importBackup: defineAction"), "rooms") &&
    !has(slice(actions, "exportBackup: defineAction", "importBackup: defineAction"), "firestore"));
}

// --- live: real actions against fresh in-memory DBs ------------------------
console.log("live: four-section backup round-trip");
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

  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
  const png2 = Buffer.concat([Buffer.from(png, "base64"), Buffer.from([0, 0, 0, 0])]).toString("base64");
  const vidB64 = Buffer.from("fake-video-bytes-one").toString("base64");
  const vidB64b = Buffer.from("a-different-older-video").toString("base64");

  // --- Book 1: a lived-in book with all four new sections. ---
  const db1 = openDb();
  const ctx1 = makeCtx(db1);
  const keys = CATALOG.slice(0, 20).map((c) => c.k);
  for (const k of keys) {
    await call(ctx1, "setCarState", { carKey: k, owned: true });
  }
  const buy = await call(ctx1, "buyRewardItem", { itemId: "title-peg-hunter" });
  check("shop item buys (200 balance covers the 150 cost)", buy.ok === true);
  await call(ctx1, "setProfile", { name: "Anthony", bio: "Collector since day one", favorite: "FusionBusta" });
  await call(ctx1, "setProfilePhoto", { dataBase64: png, mimeType: "image/png" });
  await call(ctx1, "setChecklistItem", { month: "2026-11", day: 14, idx: 0, checked: true });
  await call(ctx1, "setChecklistItem", { month: "2026-11", day: 14, idx: 2, checked: true });
  await call(ctx1, "setChecklistItem", { month: "2026-11", day: 14, idx: 1, checked: false });
  await call(ctx1, "setChecklistItem", { month: "2026-12", day: 5, idx: 1, checked: true });
  const vid = await call(ctx1, "addVideo", { carKey: keys[0], name: "haul video", dataBase64: vidB64, mimeType: "video/mp4" });
  check("video adds", typeof vid.id === "number");
  const s1 = await call(ctx1, "getState", {});
  check("book 1: 20 owned, lifetime 200, balance 50 after the shop buy",
    s1.stats.owned === 20 && s1.points.lifetime === 200 && s1.points.balance === 50,
    `got owned ${s1.stats.owned} lifetime ${s1.points.lifetime} balance ${s1.points.balance}`);

  // A GitHub settings row sitting in meta (as it would on a phone
  // whose owner once saved a token) must never leak into the file.
  await db1.insert(schema.meta).values({ key: "hw-gh-settings", value: JSON.stringify({ repo: "x", token: "ghp_SECRETTOKEN" }) });

  // --- Export: the one-tap file. ---
  const exported = await call(ctx1, "exportBackup", {});
  const file = JSON.parse(exported.json);
  check("export carries the profile text", file.profile?.name === "Anthony" && file.profile?.bio === "Collector since day one" && file.profile?.favorite === "FusionBusta");
  check("export carries the profile photo type (bytes ride via profile.photo)",
    file.profile?.photoContentType === "image/png");
  check("export carries all 4 checklist rows, including the unchecked one",
    Array.isArray(file.checklist) && file.checklist.length === 4 &&
    file.checklist.some((c) => c.month === "2026-11" && c.day === 14 && c.idx === 1 && c.checked === false));
  check("export carries the video inventory (car, name, type)",
    Array.isArray(file.videos) && file.videos.length === 1 &&
    file.videos[0].carKey === keys[0] && file.videos[0].name === "haul video" && file.videos[0].contentType === "video/mp4");
  check("export carries the full points log (20 earns + 1 shop spend)",
    Array.isArray(file.pointsLog) && file.pointsLog.length === 21 &&
    file.pointsLog.filter((r) => r.kind === "car").length === 20 &&
    file.pointsLog.some((r) => r.kind === "shop" && r.points === -150),
    `got ${file.pointsLog?.length} rows`);
  check("export NEVER carries the GitHub settings key or its token",
    !exported.json.includes("hw-gh-settings") && !exported.json.includes("ghp_SECRETTOKEN"));
  check("export carries no Chat Rooms data", !("rooms" in file) && !("firestore" in file));

  // The client embeds the bytes, the same way it embeds photos under
  // `imgs`: the profile photo under `profile.photo`, each video under
  // `vids` as a data URI.
  file.profile.photo = `data:image/png;base64,${png}`;
  file.vids = [{ carKey: keys[0], name: "haul video", img: `data:video/mp4;base64,${vidB64}`, createdAt: "2026-12-02T11:00:00.000Z" }];
  const fileText = JSON.stringify(file);

  // --- Book 2: a different lived-in book, to prove merge-only. ---
  const db2 = openDb();
  const ctx2 = makeCtx(db2);
  const otherKey = CATALOG[100].k;
  await call(ctx2, "setCarState", { carKey: otherKey, owned: true });
  await call(ctx2, "setProfile", { name: "Someone Else", bio: "old bio", favorite: "Bone Shaker" });
  await call(ctx2, "setProfilePhoto", { dataBase64: png2, mimeType: "image/png" });
  await call(ctx2, "setChecklistItem", { month: "2026-10", day: 3, idx: 4, checked: true });
  await call(ctx2, "addVideo", { carKey: null, name: "old video", dataBase64: vidB64b, mimeType: "video/mp4" });
  const pre = await call(ctx2, "getState", {});
  check("book 2 pre-seed: 1 owned car, its own profile photo, its own video",
    pre.stats.owned === 1 && pre.videos.length === 1 && pre.profile.photoUrl?.startsWith("blob://profile/photo-"),
    `photoUrl ${pre.profile.photoUrl}`);
  const prePhotoUrl = pre.profile.photoUrl;
  const preLogCount = (await db2.select().from(schema.pointsLog)).length;
  check("book 2 pre-seed log has exactly its 1 earn row", preLogCount === 1, `got ${preLogCount}`);

  // --- Restore into book 2. ---
  const res = await call(ctx2, "importBackup", { json: fileText });
  check("restore succeeds", res.ok === true, res.error ?? "");
  check("restore reports all four new sections",
    res.profileRestored === true && res.checklistRestored === 4 &&
    res.videosRestored === 1 && res.skippedVideos === 0 && res.pointsLogRestored === 20,
    JSON.stringify({ p: res.profileRestored, c: res.checklistRestored, v: res.videosRestored, sv: res.skippedVideos, pl: res.pointsLogRestored }));
  check("restore reports the shop spend re-recorded (not double-counted)",
    res.shopRestored === 1, `got ${res.shopRestored}`);
  const s2 = await call(ctx2, "getState", {});
  check("restored profile text comes from the backup", s2.profile.name === "Anthony" && s2.profile.bio === "Collector since day one" && s2.profile.favorite === "FusionBusta");
  check("restored profile photo does NOT overwrite the photo already here (merge-only)",
    s2.profile.photoUrl === prePhotoUrl, `got ${s2.profile.photoUrl} expected ${prePhotoUrl}`);
  check("restored checklist has the backup's 4 rows AND the pre-existing Oct row",
    s2.checklist.length === 5 &&
    s2.checklist.some((c) => c.month === "2026-11" && c.day === 14 && c.idx === 0 && c.checked === true) &&
    s2.checklist.some((c) => c.month === "2026-11" && c.day === 14 && c.idx === 1 && c.checked === false) &&
    s2.checklist.some((c) => c.month === "2026-10" && c.day === 3 && c.idx === 4 && c.checked === true),
    `got ${s2.checklist.length} rows`);
  check("restored book has 21 owned cars (20 from backup + 1 pre-existing)",
    s2.stats.owned === 21, `got ${s2.stats.owned}`);
  check("restored book has both videos (1 restored + 1 pre-existing)",
    s2.videos.length === 2 && s2.videos.some((v) => v.name === "haul video" && v.carKey === keys[0]) && s2.videos.some((v) => v.name === "old video"),
    `got ${JSON.stringify(s2.videos.map((v) => v.name))}`);
  check("restored lifetime is exactly 210 (200 imported + 10 pre-existing)",
    s2.points.lifetime === 210, `got ${s2.points.lifetime}`);
  check("restored balance is exactly 60 (210 - 150 shop spend, re-recorded once)",
    s2.points.balance === 60, `got ${s2.points.balance}`);
  check("restored shop shows the item owned", s2.points.shop.find((i) => i.id === "title-peg-hunter")?.owned === true);
  const logAfter = await db2.select().from(schema.pointsLog);
  check("log has 22 rows (1 pre-existing + 20 imported + 1 re-recorded spend)",
    logAfter.length === 22, `got ${logAfter.length}`);

  // --- Re-import: the same file changes nothing. ---
  const res2 = await call(ctx2, "importBackup", { json: fileText });
  check("re-import succeeds", res2.ok === true);
  check("re-import restores no log rows and no videos twice",
    res2.pointsLogRestored === 0 && res2.videosRestored === 0 && res2.skippedVideos === 1 && res2.shopRestored === 0,
    JSON.stringify({ pl: res2.pointsLogRestored, v: res2.videosRestored, sv: res2.skippedVideos, s: res2.shopRestored }));
  const logAfter2 = await db2.select().from(schema.pointsLog);
  check("re-import adds no duplicate log rows", logAfter2.length === 22, `got ${logAfter2.length}`);
  const s2b = await call(ctx2, "getState", {});
  check("balance and lifetime are unchanged after re-import",
    s2b.points.lifetime === 210 && s2b.points.balance === 60);
  check("videos are still 2 after re-import", s2b.videos.length === 2);
  check("checklist is still 5 after re-import", s2b.checklist.length === 5);

  // --- A fresh book restores the photo bytes too. ---
  const db3 = openDb();
  const ctx3 = makeCtx(db3);
  const res3 = await call(ctx3, "importBackup", { json: fileText });
  check("fresh-book restore succeeds", res3.ok === true);
  const s3 = await call(ctx3, "getState", {});
  check("fresh book gets the backup profile photo (it had none)",
    s3.profile.photoUrl?.startsWith("blob://profile/photo-import-"), `got ${s3.profile.photoUrl}`);
  check("fresh book lifetime is 200 and balance is 50 (exact, no seed double-count)",
    s3.points.lifetime === 200 && s3.points.balance === 50,
    `got lifetime ${s3.points.lifetime} balance ${s3.points.balance}`);
  check("fresh book has the video", s3.videos.length === 1 && s3.videos[0].name === "haul video");

  // --- Junk sections: refused or skipped, good part still restores. ---
  const badVid = await call(ctx3, "importBackup", {
    json: JSON.stringify({
      own: { [keys[0]]: true },
      vids: [
        { carKey: keys[0], name: "bad", img: "data:video/mp4;base64,!!!" },
        { carKey: "not-a-car", name: "unknown", img: `data:video/mp4;base64,${vidB64}` },
        { carKey: keys[0], name: "inventory only, no bytes" },
      ],
      checklist: [{ month: "bad", day: 99, idx: 99, checked: true }],
      pointsLog: [{ kind: "car", label: "junk", points: 999999, carKey: null, createdAt: "not a date" }],
    }),
  });
  check("a backup with junk new sections still restores the good part",
    badVid.ok === true && badVid.videosRestored === 0 && badVid.skippedVideos === 2 &&
    badVid.checklistRestored === 0 && badVid.pointsLogRestored === 0,
    JSON.stringify({ v: badVid.videosRestored, sv: badVid.skippedVideos, c: badVid.checklistRestored, pl: badVid.pointsLogRestored }));
  const s3b = await call(ctx3, "getState", {});
  check("junk sections left the totals alone", s3b.points.lifetime === 200 && s3b.points.balance === 50);
  const bad1 = await call(ctx3, "importBackup", { json: "{not json" });
  check("garbage JSON is refused", bad1.ok === false);
  const bad2 = await call(ctx3, "importBackup", { json: JSON.stringify({ hello: "world" }) });
  check("valid JSON with no collection data is refused", bad2.ok === false);
}

// --- summary --------------------------------------------------------------
console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) {
  console.log(`failed: ${failures.join(", ")}`);
  process.exit(1);
}
