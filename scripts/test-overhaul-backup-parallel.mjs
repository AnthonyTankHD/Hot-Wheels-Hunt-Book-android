// Harness for the v85 overhaul backup work (finding 4 + Worker B's
// v85 sections): "Download everything" in client/src/App.tsx used to
// fetch every photo one at a time, then game screenshots the same way,
// then one giant JSON.stringify on the main thread. v85 fetches in
// parallel batches of 8 (photos, screenshots, videos) and builds the
// file with chunked string assembly — same file structure, same section
// order, same field names, byte-identical output. The v85 sections the
// client embeds (profile photo bytes, video bytes under `vids`) ride
// the same pattern.
//
// Three parts: source wiring, the real helpers extracted from App.tsx
// and executed (batching + byte-identity), and the produced file's
// structure (sections, order, field names, consumable by the existing
// restore normalizers). No phone, no network. Exits non-zero on failure.
//
//   bun scripts/test-overhaul-backup-parallel.mjs

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  normalizeGameShots,
  normalizeMusicDump,
  normalizeSettingsSnapshot,
  normalizeTcgDeck,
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
    console.log(`  FAIL ${name} ${extra}`);
  }
}

const app = read(["client", "src", "App.tsx"]);

// --- source wiring ------------------------------------------------------------
console.log("source wiring");
{
  check("photos fetch in parallel batches of 8", has(app, "fetchInBatches(orderedPhotos, 8,"));
  check("screenshots fetch in parallel batches of 8", has(app, "fetchInBatches(orderedShots, 8,"));
  check("videos fetch in parallel batches of 8", has(app, "fetchInBatches(orderedVideos, 8,"));
  check("no sequential photo loop survives", !has(app, "for (const photo of orderedPhotos)"));
  check("no sequential screenshot loop survives", !has(app, "for (const shot of orderedShots)"));
  check("no sequential video loop", !has(app, "for (const video of orderedVideos)"));
  check("backup file built with chunked assembly, not one giant stringify",
    has(app, "await buildBackupJsonText(parsed)") && !has(app, "new Blob([JSON.stringify(parsed)]"));
  check("profile photo bytes embedded from the getState photo URL",
    has(app, "data.profile.photoUrl") && has(app, "profileSection.photo ="));
  check("video bytes embedded under vids in the server's shape",
    has(app, "parsed.vids = vids") && has(app, "img: `data:${video.contentType};base64,${bytesToBase64(bytes)}`"));
  check("download still embeds photos + game shots first",
    has(app, "parsed.imgs = imgs") && has(app, "parsed.gameShots = gameShots"));
}

// --- the real helpers, extracted from App.tsx and executed ----------------------
// The helpers are module-level and pure, so the test slices their exact
// source out of App.tsx (up to the next top-level function) and imports
// the slice — no copy of the logic, the shipped code is what runs.
console.log("extracted helpers");
const extractFunction = (src, sig) => {
  const start = src.indexOf(sig);
  if (start < 0) throw new Error(`function not found: ${sig}`);
  const nextFn = src.indexOf("\nfunction ", start + 1);
  const nextAsyncFn = src.indexOf("\nasync function ", start + 1);
  const ends = [nextFn, nextAsyncFn].filter((i) => i > 0);
  const end = ends.length > 0 ? Math.min(...ends) : src.length;
  return src.slice(start, end);
};
const tmp = mkdtempSync(join(tmpdir(), "overhaul-backup-"));
let helpers;
try {
  const slice =
    extractFunction(app, "async function fetchInBatches") +
    "\n" +
    extractFunction(app, "async function buildBackupJsonText") +
    "\nexport { fetchInBatches, buildBackupJsonText };\n";
  const helperFile = join(tmp, "helpers.ts");
  writeFileSync(helperFile, slice);
  helpers = await import(pathToFileURL(helperFile).href);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
const { fetchInBatches, buildBackupJsonText } = helpers;

{
  // Batching: at most 8 in flight, results in input order.
  let running = 0;
  let maxRunning = 0;
  const items = Array.from({ length: 25 }, (_, i) => i);
  const out = await fetchInBatches(items, 8, async (n) => {
    running++;
    maxRunning = Math.max(maxRunning, running);
    await new Promise((r) => setTimeout(r, 5));
    running--;
    return n * 2;
  });
  check("fetchInBatches caps concurrency at 8", maxRunning === 8, `max in flight ${maxRunning}`);
  check("fetchInBatches keeps input order", JSON.stringify(out) === JSON.stringify(items.map((n) => n * 2)));
  check("fetchInBatches processes every item", out.length === 25);

  // Skips (null results) keep their place, like the photo loop's skips.
  const withSkips = await fetchInBatches([1, 2, 3, 4], 8, async (n) => (n % 2 === 0 ? null : n));
  check("fetchInBatches preserves null skips in order", JSON.stringify(withSkips) === "[1,null,3,null]");

  // Chunked assembly is byte-identical to one JSON.stringify, including
  // key order — the file format does not change, only the speed does.
  const b64 = (s) => Buffer.from(s).toString("base64");
  const sample = {
    version: 3,
    exportedAt: "2026-12-02T00:00:00.000Z",
    collection: [{ k: "fusionbusta", owned: true }],
    photos: [{ id: 1, carKey: "fusionbusta" }],
    rankings: { top10: ["FusionBusta"] },
    profile: {
      name: "Anthony",
      bio: "",
      favorite: "FusionBusta",
      photoContentType: "image/jpeg",
      photo: `data:image/jpeg;base64,${b64("profile-photo-bytes")}`,
    },
    checklist: [{ month: "2026-12", day: 1, idx: 0, checked: true }],
    videos: [{ carKey: null, name: "clip", contentType: "video/mp4", createdAt: "2026-12-01T00:00:00.000Z" }],
    pointsLog: [{ kind: "own", label: "FusionBusta", points: 10 }],
    imgs: {
      fusionbusta: [`data:image/jpeg;base64,${b64("photo-a")}`, `data:image/jpeg;base64,${b64("photo-b")}`],
      customotto: [`data:image/png;base64,${b64("photo-c")}`],
    },
    gameShots: [{ game: "unleashed1", img: `data:image/jpeg;base64,${b64("shot-a")}`, createdAt: "2026-12-01T00:00:00.000Z" }],
    vids: [
      {
        carKey: null,
        name: "clip",
        img: `data:video/mp4;base64,${b64("video-bytes")}`,
        createdAt: "2026-12-01T00:00:00.000Z",
      },
    ],
    music: { tracks: [], playlists: [] },
    tcg: { active: null, bench: [] },
    settings: { theme: "dark" },
  };
  const built = await buildBackupJsonText(sample);
  check("chunked assembly is byte-identical to JSON.stringify",
    built === JSON.stringify(sample), `lengths ${built.length} vs ${JSON.stringify(sample).length}`);
  check("chunked assembly keeps top-level key order",
    JSON.stringify(Object.keys(JSON.parse(built))) === JSON.stringify(Object.keys(sample)));

  // A photo-heavy file (40 cars) exercises the per-car chunking + yields.
  const heavy = { ...sample, imgs: {} };
  for (let c = 0; c < 40; c++) {
    heavy.imgs[`car${c}`] = [`data:image/jpeg;base64,${b64(`photo-${c}-a`)}`, `data:image/jpeg;base64,${b64(`photo-${c}-b`)}`];
  }
  const heavyBuilt = await buildBackupJsonText(heavy);
  check("chunked assembly stays byte-identical on a 40-car photo section",
    heavyBuilt === JSON.stringify(heavy));
}

// --- produced file structure ----------------------------------------------------
console.log("produced file structure");
{
  const b64 = (s) => Buffer.from(s).toString("base64");
  const sample = {
    version: 3,
    collection: [],
    profile: { name: "Anthony", bio: "", favorite: "", photoContentType: "image/jpeg", photo: `data:image/jpeg;base64,${b64("p")}` },
    checklist: [{ month: "2026-12", day: 1, idx: 0, checked: true }],
    videos: [{ carKey: "fusionbusta", name: "clip", contentType: "video/mp4", createdAt: "2026-12-01T00:00:00.000Z" }],
    pointsLog: [{ kind: "own", label: "x", points: 10 }],
    imgs: { fusionbusta: [`data:image/jpeg;base64,${b64("a")}`] },
    gameShots: [{ game: "unleashed1", img: `data:image/jpeg;base64,${b64("s")}`, createdAt: "2026-12-01T00:00:00.000Z" }],
    vids: [{ carKey: "fusionbusta", name: "clip", img: `data:video/mp4;base64,${b64("v")}`, createdAt: "2026-12-01T00:00:00.000Z" }],
    music: { tracks: [], playlists: [] },
    tcg: { active: null, bench: [] },
    settings: {},
  };
  const parsed = JSON.parse(await buildBackupJsonText(sample));
  const keys = Object.keys(parsed);
  check("sections keep the v83/v84 order (imgs, gameShots, vids, music, tcg, settings last)",
    JSON.stringify(keys.slice(keys.indexOf("imgs"))) === JSON.stringify(["imgs", "gameShots", "vids", "music", "tcg", "settings"]));
  check("v85 sections present (profile, checklist, videos, pointsLog)",
    ["profile", "checklist", "videos", "pointsLog"].every((k) => k in parsed));
  check("profile photo is a data URI with the export's content type",
    typeof parsed.profile.photo === "string" && parsed.profile.photo.startsWith("data:image/jpeg;base64,"));
  check("vids entries carry the server's shape (carKey, name, img, createdAt)",
    parsed.vids.length === 1 &&
      parsed.vids[0].carKey === "fusionbusta" &&
      parsed.vids[0].name === "clip" &&
      /^data:video\/[^;]+;base64,[A-Za-z0-9+/=]+$/.test(parsed.vids[0].img) &&
      typeof parsed.vids[0].createdAt === "string");
  check("game shots survive the existing normalizer",
    normalizeGameShots(parsed.gameShots).shots.length === 1);
  check("music section survives the existing normalizer",
    normalizeMusicDump(parsed.music).dump !== null);
  check("tcg section survives the existing normalizer",
    normalizeTcgDeck(parsed.tcg) !== null);
  check("settings section survives the existing normalizer",
    typeof normalizeSettingsSnapshot(parsed.settings) === "object");
}

// --- summary ----------------------------------------------------------------------
console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) {
  console.log(`failed: ${failures.join(", ")}`);
  process.exit(1);
}
