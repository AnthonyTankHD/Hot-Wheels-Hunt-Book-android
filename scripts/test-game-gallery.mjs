// Harness for the v82 Game gallery (server/src/game-gallery.ts, the
// game_screenshots table + actions, the GalleryView sections in
// client/src/App.tsx).
//
// Anthony's ask, with both answers confirmed by him (Android app;
// both contents): the Photo Gallery gets separate sections, including
// a new "Game gallery" holding (1) game screenshots he adds himself,
// tagged with the game they came from, and (2) his physical cars
// that appear in a game roster, shown with their existing photos.
//
// Hard rules, all checked here:
//  - A screenshot NEVER attaches to a car (no carKey anywhere in the
//    screenshot path), NEVER verifies a mark, NEVER earns points, and
//    NEVER counts toward the photo count or the gallery badge.
//  - The Recognition Bot check runs on collection-photo adds only —
//    the screenshot flow never calls checkPhoto, and the collection
//    flow still does.
//  - Cars in games only surfaces photos that already exist; it
//    creates, copies, or re-tags nothing.
//
// Two parts: pure helpers + source wiring, then a live harness that
// boots the real server actions against a fresh in-memory SQLite
// database (bun:sqlite + drizzle, migrations from drizzle/*.sql in
// journal order) — no phone, no network.
//
//   bun scripts/test-game-gallery.mjs

import { Database } from "bun:sqlite";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Actions } from "../server/src/actions.ts";
import * as schema from "../server/src/schema.ts";
import {
  carsInAnyGame,
  carInGame,
  filterGameScreenshots,
  gameCarsWithPhotos,
  gameScreenshotLabel,
  GAME_GALLERY_GAMES,
  GAME_SCREENSHOT_GAMES,
  isGameScreenshotGame,
} from "../server/src/game-gallery.ts";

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

// --- pure helpers: the game lists ----------------------------------------
console.log("game lists");
{
  check("screenshot games list the six named games + Other", eq(
    GAME_SCREENSHOT_GAMES.map((g) => g.code),
    ["unleashed1", "unleashed2", "infinite-rush", "beat-that", "toy-box", "cars-2006", "other"],
  ));
  check("screenshot labels name the games", GAME_SCREENSHOT_GAMES.find((g) => g.code === "beat-that")?.label === "Hot Wheels Beat That!" &&
    GAME_SCREENSHOT_GAMES.find((g) => g.code === "toy-box")?.label === "Toy Box (N64)" &&
    GAME_SCREENSHOT_GAMES.find((g) => g.code === "cars-2006")?.label === "Cars (2006)");
  check("validator accepts every listed code", GAME_SCREENSHOT_GAMES.every((g) => isGameScreenshotGame(g.code)));
  check("validator rejects empty and unknown codes", !isGameScreenshotGame("") && !isGameScreenshotGame("n64") && !isGameScreenshotGame("Beat That!"));
  check("label lookup returns the label, null when untagged or unknown", gameScreenshotLabel("unleashed1") === "Hot Wheels Unleashed" &&
    gameScreenshotLabel("") === null && gameScreenshotLabel("bogus") === null);
  check("roster games are Unleashed 1 / 2 / Infinite Rush", eq(
    GAME_GALLERY_GAMES.map((g) => g.code),
    ["1", "2", "R"],
  ));
}

// --- pure helpers: roster membership --------------------------------------
console.log("roster membership");
{
  check("base tag puts a car in the game", carInGame("1", "1") && carInGame("2", "2") && carInGame("R", "R"));
  check("DLC tag carries the base tag, so a DLC car is in the game", carInGame("1P", "1") && carInGame("2Q", "2") && carInGame("RT", "R"));
  check("a car is not in a game it has no tag for", !carInGame("1P", "2") && !carInGame("R", "1") && !carInGame("", "1"));
  const groups = [
    { key: "a", car: { t: "1" }, photos: [] },
    { key: "b", car: { t: "2Q" }, photos: [] },
    { key: "c", car: { t: "RT" }, photos: [] },
    { key: "d", car: { t: "F" }, photos: [] },
    { key: "", car: undefined, photos: [] },
  ];
  check("carsInAnyGame keeps only roster cars with photos", eq(carsInAnyGame(groups).map((g) => g.key), ["a", "b", "c"]));
  check("gameCarsWithPhotos filters to one game", eq(gameCarsWithPhotos(groups, "1").map((g) => g.key), ["a"]));
  check("gameCarsWithPhotos includes DLC cars in their base game", eq(gameCarsWithPhotos(groups, "2").map((g) => g.key), ["b"]) &&
    eq(gameCarsWithPhotos(groups, "R").map((g) => g.key), ["c"]));
  check("gameCarsWithPhotos 'all' keeps every group (caller narrows first)", eq(gameCarsWithPhotos(groups, "all").map((g) => g.key), ["a", "b", "c", "d", ""]));
  check("gameCarsWithPhotos drops the unattached group for a game", gameCarsWithPhotos(groups, "1").every((g) => g.car !== undefined));
}

// --- pure helpers: screenshot filters -------------------------------------
console.log("screenshot filters");
{
  const shots = [
    { id: 1, game: "beat-that" },
    { id: 2, game: "" },
    { id: 3, game: "toy-box" },
    { id: 4, game: "beat-that" },
  ];
  check("filter 'all' keeps every screenshot", eq(filterGameScreenshots(shots, "all").map((s) => s.id), [1, 2, 3, 4]));
  check("filter by game keeps only that game", eq(filterGameScreenshots(shots, "beat-that").map((s) => s.id), [1, 4]));
  check("filter 'untagged' keeps only untagged shots", eq(filterGameScreenshots(shots, "untagged").map((s) => s.id), [2]));
  check("filter by a game with no shots is empty", filterGameScreenshots(shots, "unleashed1").length === 0);
}

// --- server wiring: table + migration --------------------------------------
console.log("server wiring: table + migration");
{
  const schemaSrc = read(["server", "src", "schema.ts"]);
  check("gameScreenshots table exists in the schema", has(schemaSrc, 'export const gameScreenshots = sqliteTable("game_screenshots"'));
  check("screenshot table has NO carKey column", !slice(schemaSrc, "gameScreenshots = sqliteTable", "});").includes("carKey"));
  check("screenshot table has game + blob + thumb columns", ["game:", "blobKey:", "thumbBlobKey:"].every((c) => has(slice(schemaSrc, "gameScreenshots = sqliteTable", "});"), c)));
  check("migration 0014 exists", read(["drizzle", "0014_add_game_screenshots.sql"]).includes("CREATE TABLE game_screenshots"));
  const journal = JSON.parse(read(["drizzle", "meta", "_journal.json"]));
  check("journal lists migration 0014", journal.entries.some((e) => e.tag === "0014_add_game_screenshots"));
  const migrations = read(["client", "src", "local", "migrations.ts"]);
  const migrationEntries = migrations.split("\n").filter((l) => l.startsWith('  "')).length;
  check("migrations.ts regenerated with 15 entries incl. game_screenshots", migrationEntries === 15 && has(migrations, "game_screenshots"));
}

// --- server wiring: actions + state ----------------------------------------
console.log("server wiring: actions + state");
{
  const actions = read(["server", "src", "actions.ts"]);
  check("addGameScreenshot action exists", has(actions, "addGameScreenshot: defineAction"));
  check("deleteGameScreenshot action exists", has(actions, "deleteGameScreenshot: defineAction"));
  check("setGameScreenshotGame action exists", has(actions, "setGameScreenshotGame: defineAction"));
  const addShot = slice(actions, "addGameScreenshot: defineAction", "deleteGameScreenshot: defineAction");
  check("addGameScreenshot takes no carKey field", !has(addShot, "carKey:") && !has(addShot, "carKey ?"));
  check("addGameScreenshot awards NO points", !has(addShot, "awardPoints") && !has(addShot, "POINT_VALUES"));
  check("addGameScreenshot validates the game tag", has(addShot, "isGameScreenshotGame"));
  check("addGameScreenshot rejects a bad tag", has(addShot, "Unknown game tag"));
  check("addGameScreenshot stores full + thumb blobs", has(addShot, "game-screenshots/") && has(addShot, "game-screenshots/thumbs/"));
  check("addGameScreenshot response is just the id (no points)", has(addShot, "response: z.object({ id: z.number() })"));
  check("getState exposes gameScreenshots", has(actions, "gameScreenshots: z.array(") && has(actions, "gameScreenshots,"));
  check("getState still counts photos from photoRows only", has(actions, "photoCount: photoRows.length"));
  check("gallery settings carry section + gameView", has(actions, 'section: z.enum(["collection", "game"])') && has(actions, 'gameView: z.enum(["screenshots", "cars"])'));
  check("gallery settings default to Collection / Screenshots", has(actions, 'section: "collection"') && has(actions, 'gameView: "screenshots"'));
  check("updateGallerySettings accepts section + gameView", has(actions, "section: gallerySettingsSchema.shape.section.optional()") && has(actions, "gameView: gallerySettingsSchema.shape.gameView.optional()"));
  check("screenshot actions are exported on the Actions module", ["addGameScreenshot", "deleteGameScreenshot", "setGameScreenshotGame"].every((a) => Actions[a] !== undefined));
}

// --- client wiring: GalleryView sections -----------------------------------
console.log("client wiring: GalleryView sections");
{
  const app = read(["client", "src", "App.tsx"]);
  check("GameGalleryView component exists", has(app, "function GameGalleryView("));
  check("gallery has a Collection / Game gallery section switch", has(app, 'aria-label="Gallery section"') && has(app, "🖼️ Collection") && has(app, "🎮 Game gallery"));
  check("section + sub-view come from persisted gallerySettings", has(app, "gallerySettings.section") && has(app, "gallerySettings.gameView"));
  check("Game gallery has Screenshots / Cars in games sub-views", has(app, "📸 Screenshots") && has(app, "🎮 Cars in games"));
  check("screenshot flow has an Add screenshot button", has(app, "Add screenshot") && has(app, "handleScreenshotFile"));
  check("screenshot add offers the game picker (optional tag)", has(app, "Game for the next screenshot (currently") && has(app, "function GameTagPicker"));
  check("screenshot flow does NOT run the Recognition Bot check", !slice(app, "const handleScreenshotFile", "const deleteScreenshot").includes("checkPhoto"));
  check("collection Add photo flow STILL runs the Recognition Bot check", has(slice(app, "const handlePhotoFile", "const handleVideoFile"), "checkPhoto"));
  check("screenshot delete asks first", has(slice(app, "const deleteScreenshot", "const deletePhoto"), "Delete this screenshot?"));
  check("screenshots can be retagged", has(app, "setGameScreenshotGame") && has(app, "Game for this screenshot (currently"));
  check("Cars in games reuses the collection photo cards", has(app, "renderPhotoGroups(shownGameCarGroups)"));
  check("Cars in games filters by roster game", has(app, "GAME_GALLERY_GAMES.map") && has(app, 'aria-label="Game filter"'));
  check("screenshots say plainly they never count as photos", has(app, "never attach to a car, never count as collection photos"));
  check("gallery badge still counts collection photos only", has(app, 'item("gallery", undefined, "🖼️", "Photo Gallery", String(data.photos.length))'));
  check("game-gallery module is imported", has(app, 'from "./game-gallery"'));
}

// --- client wiring: styles + stamp -----------------------------------------
console.log("client wiring: styles + stamp");
{
  const css = read(["client", "src", "theme.css"]);
  check("screenshot grid styles exist", has(css, ".game-shots") && has(css, ".game-shot {") && has(css, ".game-shot-chip"));
  check("retag select + delete styles exist", has(css, ".game-shot-select") && has(css, ".game-shot-delete"));
  const stamp = read(["client", "src", "build-stamp.ts"]);
  check("stamp is v91-2026-12-02-complete-edition-chunks-5-7-variant-nav", has(stamp, '"v91-2026-12-02-complete-edition-chunks-5-7-variant-nav"'));
  check("shell stays 7 (no native change)", /SHELL_VERSION = 7/.test(stamp));
  const plan = read(["DATA-PLAN.md"]);
  check("DATA-PLAN has a v82 section", has(plan, "## Game gallery") && has(plan, "v82"));
}

// --- live: real actions against a fresh in-memory DB -----------------------
console.log("live: screenshots in a fresh book");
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
    return {
      viewer: undefined,
      db: () => db,
      blobs: {
        put: async () => {},
        getUrl: async () => "",
        head: async () => null,
        delete: async () => {},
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
  // 1x1 transparent PNG.
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

  const db = openDb();
  const ctx = makeCtx(db);
  const fresh = await call(ctx, "getState", {});
  check("fresh book has no screenshots", fresh.gameScreenshots.length === 0);
  check("fresh book has no photos and 0 lifetime points", fresh.photos.length === 0 && fresh.points.lifetime === 0);

  const added = await call(ctx, "addGameScreenshot", { game: "beat-that", dataBase64: png, mimeType: "image/png" });
  check("addGameScreenshot returns an id", typeof added.id === "number" && added.id > 0);
  check("addGameScreenshot response carries no points", !("points" in added));
  let s = await call(ctx, "getState", {});
  check("screenshot shows in getState with its game tag", s.gameScreenshots.length === 1 && s.gameScreenshots[0].game === "beat-that");
  check("screenshot does NOT count as a photo", s.photos.length === 0 && s.stats.photoCount === 0);
  check("screenshot awards NO points", s.points.lifetime === 0 && s.points.balance === 0);

  const untagged = await call(ctx, "addGameScreenshot", { game: "", dataBase64: png, mimeType: "image/png" });
  s = await call(ctx, "getState", {});
  check("untagged screenshot is allowed and stored untagged", s.gameScreenshots.length === 2 && s.gameScreenshots.some((x) => x.game === ""));
  check("two screenshots still award NO points", s.points.lifetime === 0);

  let badGame = false;
  try {
    await call(ctx, "addGameScreenshot", { game: "n64", dataBase64: png, mimeType: "image/png" });
  } catch {
    badGame = true;
  }
  check("addGameScreenshot rejects an unknown game tag", badGame);

  await call(ctx, "setGameScreenshotGame", { id: untagged.id, game: "toy-box" });
  s = await call(ctx, "getState", {});
  check("retagging a screenshot sticks", s.gameScreenshots.find((x) => x.id === untagged.id)?.game === "toy-box");
  await call(ctx, "setGameScreenshotGame", { id: untagged.id, game: "" });
  s = await call(ctx, "getState", {});
  check("clearing a screenshot tag sticks", s.gameScreenshots.find((x) => x.id === untagged.id)?.game === "");
  let badRetag = false;
  try {
    await call(ctx, "setGameScreenshotGame", { id: untagged.id, game: "n64" });
  } catch {
    badRetag = true;
  }
  check("retagging to an unknown game tag is rejected", badRetag);
  let missingRetag = false;
  try {
    await call(ctx, "setGameScreenshotGame", { id: 99999, game: "toy-box" });
  } catch {
    missingRetag = true;
  }
  check("retagging a missing screenshot is rejected", missingRetag);

  await call(ctx, "deleteGameScreenshot", { id: untagged.id });
  s = await call(ctx, "getState", {});
  check("deleting a screenshot removes only that screenshot", s.gameScreenshots.length === 1 && s.gameScreenshots[0].id === added.id);

  // Independence, both ways: a real collection photo does not touch the
  // screenshots, and the screenshots never touched the photo flow.
  const photo = await call(ctx, "addPhoto", { carKey: null, dataBase64: png, mimeType: "image/png" });
  check("addPhoto still returns id + points", typeof photo.id === "number" && photo.points.awarded === 5);
  s = await call(ctx, "getState", {});
  check("collection photo and screenshot live side by side", s.photos.length === 1 && s.gameScreenshots.length === 1);
  check("photo count counts the photo only", s.stats.photoCount === 1);
  check("lifetime points are the photo's +5 only", s.points.lifetime === 5, `got ${s.points.lifetime}`);
  await call(ctx, "deletePhoto", { id: photo.id });
  s = await call(ctx, "getState", {});
  check("deleting the photo leaves the screenshot alone", s.photos.length === 0 && s.gameScreenshots.length === 1);

  // Gallery settings round-trip the new fields.
  const settings = await call(ctx, "updateGallerySettings", { section: "game", gameView: "cars" });
  check("updateGallerySettings saves section + gameView", settings.section === "game" && settings.gameView === "cars" && settings.layout === "grid");
  s = await call(ctx, "getState", {});
  check("getState returns the saved section + gameView", s.gallerySettings.section === "game" && s.gallerySettings.gameView === "cars");
  const settings2 = await call(ctx, "updateGallerySettings", { layout: "list" });
  check("a layout-only save keeps section + gameView", settings2.section === "game" && settings2.gameView === "cars" && settings2.layout === "list");
}

// --- summary --------------------------------------------------------------
console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) {
  console.log(`failed: ${failures.join(", ")}`);
  process.exit(1);
}
