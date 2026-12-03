// Harness for the v83 local-first backup (one-tap full backup the user
// owns, Chat Rooms fenced off as the only cloud feature).
//
// Anthony's pick (2026-12-02): local-first data. The audit found the
// core app already ~90% local-first — collection, photos, points,
// rankings, music, TCG deck, Manager chat, Recognition Bot all live
// on the phone — but the backup missed rankings, Rewards Shop
// purchases, the music store, the TCG deck, settings, Manager chat
// history, and (v82) game screenshots. This build closes those gaps.
//
// Hard rules, all checked here:
//  - The backup covers everything on the phone in ONE file the user
//    owns; restore is safe: the file is checked before anything is
//    written, and restoring never deletes existing data.
//  - Shop purchases restore with their spends re-recorded, so the
//    spendable balance comes back right (never too high).
//  - Game screenshots restore into their own table and never touch
//    car data, points, or photo counts.
//  - A corrupt backup file is refused without touching existing data.
//  - No core feature requires sign-in (the harness runs everything
//    with viewer undefined, and App.tsx has no Firebase import).
//  - The GitHub settings key (hw-gh-settings, holds a token) is NEVER
//    in a backup file.
//
// Three parts: pure helpers, source wiring, then a live harness that
// boots the real server actions against fresh in-memory SQLite
// databases (bun:sqlite + drizzle, migrations from drizzle/*.sql in
// journal order) — with a real in-memory blob store, so screenshot
// dedup by stored size actually works. No phone, no network.
//
//   bun scripts/test-local-first-backup.mjs

import { Database } from "bun:sqlite";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Actions } from "../server/src/actions.ts";
import * as schema from "../server/src/schema.ts";
import { CATALOG } from "../server/src/catalog.ts";
import {
  BACKUP_SETTINGS_KEYS,
  applySettingsSnapshot,
  isBackupImageDataUri,
  normalizeGameShots,
  normalizeMusicDump,
  normalizeSettingsSnapshot,
  normalizeTcgDeck,
  readSettingsSnapshot,
} from "../client/src/local-first-backup.ts";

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

// --- pure: settings --------------------------------------------------------
console.log("pure: settings");
{
  check("settings allowlist holds the 8 safe keys", eq(
    [...BACKUP_SETTINGS_KEYS],
    ["hunt-book-theme", "hw-volume", "hw-bg-play", "hunt-book-crossfade", "hw-ota", "hw-ota-ok", "hw-ota-try", "hw-ota-bad"],
  ));
  check("settings allowlist NEVER includes the GitHub token key", !BACKUP_SETTINGS_KEYS.includes("hw-gh-settings"));
  const cleaned = normalizeSettingsSnapshot({
    "hunt-book-theme": "dark",
    "hw-volume": "0.8",
    "hw-gh-settings": JSON.stringify({ repo: "x", token: "ghp_secret" }),
    "something-else": "nope",
    "hw-ota": 42,
  });
  check("normalize keeps allowlisted string values", eq(cleaned, { "hunt-book-theme": "dark", "hw-volume": "0.8" }));
  check("normalize drops the token key and non-string values", !("hw-gh-settings" in cleaned) && !("hw-ota" in cleaned) && !("something-else" in cleaned));
  check("normalize of garbage is empty", eq(normalizeSettingsSnapshot(null), {}) && eq(normalizeSettingsSnapshot("dark"), {}));
  check("settings read returns an object and never throws here", typeof readSettingsSnapshot() === "object");
  check("settings apply of an empty snapshot writes 0 and never throws", applySettingsSnapshot({}) === 0);
}

// --- pure: music dump ------------------------------------------------------
console.log("pure: music dump");
{
  const dump = {
    tracks: [
      { id: "t1", title: "Red Day", artist: "Bones", album: "X", durationSec: 180 },
      { id: "t2", title: "Dubstep", artist: "Noize", album: "Y", durationSec: 200 },
    ],
    meta: { t1: { fullPlays: 3, plays: 5 }, t2: { fullPlays: 0 } },
    playlists: [
      { id: "p1", name: "Best Synthwave", createdAt: 1, items: [{ kind: "m3u", title: "Red Day", artist: "Bones", path: "/x/Red Day.mp3" }] },
    ],
    wishlist: [{ id: 7, title: "Wish", artist: "A", artistId: 1, album: "B", albumId: 2, cover: "", durationSec: 10, link: "" }],
    settings: { dzUser: "anthony" },
    scannedAt: 1700000000000,
    favorites: { songs: [{ key: "lt1", title: "Red Day", artist: "Bones", localId: "t1" }], playlists: ["p1"] },
    m3uSeeded: "v76",
  };
  const { dump: back, problems } = normalizeMusicDump(dump);
  check("a valid music dump round-trips", back !== null && eq(back.tracks, dump.tracks) && eq(back.meta, dump.meta) && eq(back.playlists, dump.playlists) && eq(back.favorites, dump.favorites) && back.m3uSeeded === "v76" && problems.length === 0);
  check("fullPlays survive the round-trip", back?.meta.t1?.fullPlays === 3);
  const bad = normalizeMusicDump({
    tracks: [{ id: "t1", title: "ok" }, { title: "no id" }, "junk"],
    meta: { t1: { fullPlays: 1 }, bad: "not an object" },
    playlists: [{ id: "p1", name: "ok", createdAt: 1, items: [] }, { name: "no id" }],
    wishlist: "nope",
    settings: {},
    scannedAt: "soon",
    favorites: { songs: [{ key: "k", title: "T", artist: "A" }, { key: 1 }], playlists: ["p1", 9] },
  });
  check("bad entries are dropped, good ones kept", bad.dump !== null && bad.dump.tracks.length === 1 && bad.dump.playlists.length === 1 && bad.dump.favorites.songs.length === 1 && bad.dump.favorites.playlists.length === 1);
  check("bad entries are reported as problems", bad.problems.length > 0);
  check("a non-object music dump is refused", normalizeMusicDump(null).dump === null && normalizeMusicDump("x").dump === null);
}

// --- pure: TCG deck --------------------------------------------------------
console.log("pure: TCG deck");
{
  check("a valid deck round-trips", eq(
    normalizeTcgDeck({ active: "customotto", bench: ["fusionbusta", "24ours"] }),
    { active: "customotto", bench: ["fusionbusta", "24ours"] },
  ));
  check("a deck with dupes dedupes", eq(
    normalizeTcgDeck({ active: "a", bench: ["b", "a", "b", "c"] }),
    { active: "a", bench: ["b", "c"] },
  ));
  check("a deck over 6 cards caps at 6", eq(
    normalizeTcgDeck({ active: "a", bench: ["b", "c", "d", "e", "f", "g", "h"] }),
    { active: "a", bench: ["b", "c", "d", "e", "f"] },
  ));
  check("garbage decks are refused", normalizeTcgDeck(null) === null && normalizeTcgDeck("deck") === null && normalizeTcgDeck({ active: "a" }) === null);
}

// --- pure: game shots ------------------------------------------------------
console.log("pure: game shots");
{
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
  const img = `data:image/png;base64,${png}`;
  const { shots, skipped } = normalizeGameShots([
    { game: "beat-that", img, createdAt: "2026-12-02T00:00:00.000Z" },
    { game: "", img, createdAt: "2026-12-02T00:00:01.000Z" },
    { game: "n64", img },
    { game: "toy-box", img: "data:image/png;base64,!!!" },
    { game: "toy-box", img: `data:image/png;base64,${"A".repeat(14_000_001)}` },
    "junk",
  ]);
  check("valid shots (tagged + untagged) are kept", shots.length === 2 && shots[0].game === "beat-that" && shots[1].game === "");
  check("unknown game, bad image, oversized, and junk are skipped", skipped === 4);
  check("image data URI check accepts png/jpeg/webp/gif and rejects the rest",
    isBackupImageDataUri(img) &&
    isBackupImageDataUri("data:image/jpeg;base64,AAAA") &&
    !isBackupImageDataUri("data:image/svg;base64,AAAA") &&
    !isBackupImageDataUri("not a data uri") &&
    !isBackupImageDataUri(42));
}

// --- source wiring: server export + import ---------------------------------
console.log("source wiring: server export + import");
{
  const actions = read(["server", "src", "actions.ts"]);
  check("exportBackup selects shop purchases + chat history", has(actions, "db.select().from(schema.shopPurchases)") && has(actions, "db.select().from(schema.chatMessages)"));
  check("exportBackup writes rankings/shop/equipped/chat into the backup", has(actions, "rankings: parseRankings(rankingsRow.value)") && has(actions, "shop: shopRows.map") && has(actions, "equipped: { title: equippedTitle, frame: equippedFrame }") && has(actions, "chat: chatRows.map"));
  check("import response carries the new restore counts",
    ["rankingsRestored", "shopRestored", "equippedRestored", "chatRestored", "screenshotsRestored", "skippedScreenshots"].every((f) => has(actions, f)));
  check("import restores rankings from the backup", has(actions, 'if (isRecord(data.rankings))') && has(actions, 'values({ key: "rankings", value: JSON.stringify(normalized) })'));
  check("import re-records each restored shop spend so the balance stays right",
    has(actions, "await ensurePointsSeeded(db);") && has(actions, 'kind: "shop"') && has(actions, "points: -item.cost"));
  check("import restores Manager chat history with dedup", has(actions, 'if (Array.isArray(data.chat))') && has(actions, "seenChat.has(key)"));
  check("import restores game screenshots into their own table", has(actions, 'if (Array.isArray(data.gameShots))') && has(actions, "db.insert(schema.gameScreenshots)") && has(actions, "isGameScreenshotGame(game)"));
  check("import never deletes: no delete call in runBackupImport",
    !slice(actions, "async function runBackupImport", "ctx.invalidateQueries();").includes(".delete("));
  check("points-to-cash is untouched (still dead by design)", !has(slice(actions, "Local-first backup (v83)", "ctx.invalidateQueries();"), "cashable"));
}

// --- source wiring: client backup + restore + fencing -----------------------
console.log("source wiring: client backup + restore + fencing");
{
  const app = read(["client", "src", "App.tsx"]);
  check("download builds gameShots from the gallery screenshots (batched parallel fetch, v85)",
    has(app, "parsed.gameShots = gameShots") && has(app, "fetchInBatches(orderedShots, 8,"));
  check("download gathers the music store, TCG deck, and settings", has(app, "await dumpMusicStore()") && has(app, "parsed.tcg = loadTcgDeck()") && has(app, "parsed.settings = readSettingsSnapshot()"));
  check("download toast reports screenshots too", has(app, "game screenshots") && has(app, "Full backup downloaded"));
  check("restore checks the file before anything is written", has(app, "Check the file first, before anything is restored") && has(app, "JSON.parse(text.trim())"));
  check("restore applies the client-side sections after the server import", has(app, "restoreLocalSections(parsed)") && has(app, "restoreMusicStore(root.music)") && has(app, "restoreTcgDeck(root.tcg)"));
  check("restore result reports the new sections", has(app, "res.rankingsRestored") && has(app, "res.shopRestored") && has(app, "res.chatRestored") && has(app, "res.screenshotsRestored"));
  check("restore result reports the v85 sections (profile, checklist, videos, points log)",
    has(app, "res.profileRestored") && has(app, "res.checklistRestored") && has(app, "res.videosRestored") && has(app, "res.pointsLogRestored") && has(app, "res.skippedVideos"));
  check("backup copy says the full backup covers everything, no account", has(app, "in one file you own, no account needed"));
  check("restore copy says the file is checked and nothing is deleted", has(app, "The file is checked before anything is restored") && has(app, "never deletes anything"));
  check("Home chat blurb fences Chat Rooms as the online part", has(app, "Chat Rooms is the one part of the app that needs the internet and an account"));
  check("App.tsx has no Firebase import (core needs no sign-in)", !has(app, 'from "firebase'));
  const chat = read(["client", "src", "chat", "ChatRooms.tsx"]);
  check("Chat Rooms view fences itself as the only cloud feature", has(chat, "Chat Rooms is the one part of the app that uses the internet"));
  const store = read(["client", "src", "music", "store.ts"]);
  check("music store has dump + restore", has(store, "dumpMusicStore") && has(store, "restoreMusicStore"));
  const tcg = read(["client", "src", "tcg", "tcgStore.ts"]);
  check("TCG store has restore", has(tcg, "restoreTcgDeck"));
  const stamp = read(["client", "src", "build-stamp.ts"]);
  check("stamp is v91-2026-12-02-complete-edition-chunks-5-7-variant-nav", has(stamp, '"v91-2026-12-02-complete-edition-chunks-5-7-variant-nav"'));
  check("shell stays 7 (no native change)", /SHELL_VERSION = 7/.test(stamp));
  const plan = read(["DATA-PLAN.md"]);
  check("DATA-PLAN has a v83 section", has(plan, "## Local-first backup") && has(plan, "v83"));
}

// --- live: real actions against fresh in-memory DBs ------------------------
console.log("live: full backup round-trip");
{
  function openDb() {
    const sqlite = new Database(":memory:");
    const journal = JSON.parse(read(["drizzle", "meta", "_journal.json"]));
    for (const e of [...journal.entries].sort((a, b) => a.idx - b.idx)) {
      sqlite.exec(read(["drizzle", `${e.tag}.sql`]));
    }
    return drizzle(sqlite, { schema });
  }
  // A real in-memory blob store, so screenshot/photo dedup by stored
  // size actually works in the harness (the v82 harness used no-ops).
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
  // 1x1 transparent PNG, plus a second payload 4 bytes longer (same
  // image bytes plus padding — the server stores bytes, it never
  // decodes the image, and the size difference is what dedup keys on).
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
  const png2 = Buffer.concat([Buffer.from(png, "base64"), Buffer.from([0, 0, 0, 0])]).toString("base64");

  // --- Book 1: a lived-in book with everything the backup must cover. ---
  const db1 = openDb();
  const ctx1 = makeCtx(db1);
  const keys = CATALOG.slice(0, 55).map((c) => c.k);
  for (const k of keys) {
    await call(ctx1, "setCarState", { carKey: k, owned: true });
  }
  let s1 = await call(ctx1, "getState", {});
  check("55 owned cars seed 550 points (55 x 10)", s1.points.lifetime === 550 && s1.points.balance === 550, `got lifetime ${s1.points.lifetime} balance ${s1.points.balance}`);

  const customRankings = { top10: ["Twin Mill", "Bone Shaker"], honorable: ["Croc Rod"], favorite: "Bone Shaker" };
  const savedRankings = await call(ctx1, "updateRankings", customRankings);
  check("custom rankings save", savedRankings.top10[0] === "Twin Mill" && savedRankings.favorite === "Bone Shaker");

  const buy1 = await call(ctx1, "buyRewardItem", { itemId: "title-case-breaker" });
  const buy2 = await call(ctx1, "buyRewardItem", { itemId: "badge-super-collector" });
  check("both shop items buy (300 + 250 = 550)", buy1.ok && buy2.ok);
  await call(ctx1, "equipReward", { kind: "title", itemId: "title-case-breaker" });
  s1 = await call(ctx1, "getState", {});
  check("balance is 0 after buying both (550 - 550)", s1.points.balance === 0, `got ${s1.points.balance}`);
  check("lifetime stays 550 (spends never lower it)", s1.points.lifetime === 550);

  await db1.insert(schema.chatMessages).values([
    { role: "user", content: "which car should I hunt next?", carKey: null, bot: "manager", createdAt: new Date("2026-12-02T10:00:00.000Z") },
    { role: "assistant", content: "Chicane — you still need a Treasure Hunt from that case.", carKey: null, bot: "manager", createdAt: new Date("2026-12-02T10:00:01.000Z") },
  ]);
  const shot = await call(ctx1, "addGameScreenshot", { game: "beat-that", dataBase64: png, mimeType: "image/png" });
  check("screenshot adds with no points", typeof shot.id === "number");
  s1 = await call(ctx1, "getState", {});
  check("screenshot is not a photo and earns nothing", s1.gameScreenshots.length === 1 && s1.photos.length === 0 && s1.points.lifetime === 550);

  // --- Export: the one-tap file. ---
  const exported = await call(ctx1, "exportBackup", {});
  const file = JSON.parse(exported.json);
  check("export carries the custom rankings", eq(file.rankings?.top10?.slice(0, 2), ["Twin Mill", "Bone Shaker"]) && file.rankings?.favorite === "Bone Shaker");
  check("export carries both shop purchases", eq([...file.shop].sort(), ["badge-super-collector", "title-case-breaker"]));
  check("export carries the equipped title", file.equipped?.title === "title-case-breaker");
  check("export carries the Manager chat history", Array.isArray(file.chat) && file.chat.length === 2 && file.chat[0].content === "which car should I hunt next?");
  check("export does NOT carry Firebase room messages (there is no such section)", !("rooms" in file) && !("firestore" in file));

  // The client assembles gameShots from the gallery (downloadEverything):
  // two shots, different games, different byte sizes.
  file.gameShots = [
    { game: "beat-that", img: `data:image/png;base64,${png}`, createdAt: "2026-12-02T11:00:00.000Z" },
    { game: "toy-box", img: `data:image/png;base64,${png2}`, createdAt: "2026-12-02T11:00:01.000Z" },
  ];
  const fileText = JSON.stringify(file);

  // --- Book 2: a fresh install restores the file. ---
  const db2 = openDb();
  const ctx2 = makeCtx(db2);
  const res = await call(ctx2, "importBackup", { json: fileText });
  check("restore succeeds", res.ok === true, res.error ?? "");
  check("restore reports rankings + shop + chat + screenshots",
    res.rankingsRestored === true && res.shopRestored === 2 && res.chatRestored === 2 && res.screenshotsRestored === 2 && res.skippedScreenshots === 0,
    JSON.stringify({ r: res.rankingsRestored, s: res.shopRestored, c: res.chatRestored, g: res.screenshotsRestored }));
  check("restore reports the equipped title", res.equippedRestored === true);
  const s2 = await call(ctx2, "getState", {});
  check("restored book has all 55 owned cars", s2.stats.owned === 55, `got ${s2.stats.owned}`);
  check("restored rankings match the custom list", eq(s2.rankings.top10.slice(0, 2), ["Twin Mill", "Bone Shaker"]) && s2.rankings.favorite === "Bone Shaker");
  check("restored shop shows both items owned", s2.points.shop.find((i) => i.id === "title-case-breaker")?.owned === true && s2.points.shop.find((i) => i.id === "badge-super-collector")?.owned === true);
  check("restored equipped title sticks", s2.points.equippedTitle === "Case Breaker" && s2.points.shop.find((i) => i.id === "title-case-breaker")?.equipped === true, `got equippedTitle ${JSON.stringify(s2.points.equippedTitle)}`);
  check("restored lifetime is 550 (re-seeded from the collection)", s2.points.lifetime === 550, `got ${s2.points.lifetime}`);
  check("restored spendable balance is 0 — spends came back too (never too high)", s2.points.balance === 0, `got ${s2.points.balance}`);
  const history = await call(ctx2, "getChatHistory", {});
  check("restored chat history has both messages", history.messages.length === 2 && history.messages[0].content === "which car should I hunt next?");
  check("restored game screenshots are there (2, different games)", s2.gameScreenshots.length === 2 && s2.gameScreenshots.some((x) => x.game === "beat-that") && s2.gameScreenshots.some((x) => x.game === "toy-box"));
  check("screenshots still count as zero photos and zero points", s2.stats.photoCount === 0 && s2.points.lifetime === 550);

  // --- Re-import: the same file changes nothing. ---
  const pointsBefore = await db2.select().from(schema.pointsLog);
  const res2 = await call(ctx2, "importBackup", { json: fileText });
  check("re-import succeeds", res2.ok === true);
  check("re-import restores nothing twice", res2.shopRestored === 0 && res2.chatRestored === 0 && res2.screenshotsRestored === 0 && res2.skippedScreenshots === 2);
  const pointsAfter = await db2.select().from(schema.pointsLog);
  check("re-import adds no duplicate spend rows", pointsAfter.length === pointsBefore.length, `before ${pointsBefore.length} after ${pointsAfter.length}`);
  const s2b = await call(ctx2, "getState", {});
  check("balance is still 0 after re-import", s2b.points.balance === 0);
  check("screenshots are still 2 after re-import", s2b.gameScreenshots.length === 2);

  // --- Corrupt files: refused, existing data untouched. ---
  const bad1 = await call(ctx2, "importBackup", { json: "{not json" });
  check("garbage JSON is refused", bad1.ok === false);
  const bad2 = await call(ctx2, "importBackup", { json: JSON.stringify({ hello: "world" }) });
  check("valid JSON with no collection data is refused", bad2.ok === false);
  const bad3 = await call(ctx2, "importBackup", { json: JSON.stringify({ own: { [keys[0]]: true }, shop: ["not-a-real-item", 42], chat: [{ role: "bot", content: "x" }], gameShots: [{ game: "n64", img: "data:image/png;base64,AAAA" }] }) });
  check("a backup with junk sections still restores the good part", bad3.ok === true && bad3.shopRestored === 0 && bad3.chatRestored === 0 && bad3.screenshotsRestored === 0 && bad3.skippedScreenshots === 1);
  const s2c = await call(ctx2, "getState", {});
  check("corrupt restores left the 55 owned cars alone", s2c.stats.owned === 55);
  check("corrupt restores left the balance at 0", s2c.points.balance === 0);
}

// --- summary --------------------------------------------------------------
console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) {
  console.log(`failed: ${failures.join(", ")}`);
  process.exit(1);
}
