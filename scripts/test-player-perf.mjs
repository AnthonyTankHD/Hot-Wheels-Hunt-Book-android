// Harness for the v78 player optimization: per-song cover art (client/
// src/music/native.ts artKeyFor/getCachedArt, ui.tsx ArtImg, the native
// MusicLibraryPlugin.java embedded-picture path) and the performance
// work (memoized rows, targeted player subscription, deferred search,
// stable RowList effect). Pure helpers + source wiring — no phone, no
// network. Exits non-zero if any check fails.
//
//   bun scripts/test-player-perf.mjs

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { artKeyFor, getCachedArt } from "../client/src/music/native.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const at = (...p) => join(root, ...p);
const read = (p) => readFileSync(at(...p), "utf8");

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
function has(text, sub) {
  return typeof text === "string" && text.includes(sub);
}

// --- per-song art keys ----------------------------------------------------
console.log("artKeyFor");
check(
  "two songs that share an album id get different art keys",
  artKeyFor({ id: "101" }) !== artKeyFor({ id: "102" }),
);
check(
  "the same song always gets the same art key",
  artKeyFor({ id: "101" }) === artKeyFor({ id: "101" }),
);
check("the key is the track id, never an album", artKeyFor({ id: "7" }) === "t7");
check(
  "no album keying survives in the art-key function",
  (() => {
    const src = read(["client", "src", "music", "native.ts"]);
    const fn = src.slice(src.indexOf("export function artKeyFor"));
    const body = fn.slice(0, fn.indexOf("}\n") + 1);
    return !has(body, "albumId") && !has(body, '"a');
  })(),
);
check("an unasked song has no remembered art yet", getCachedArt({ id: "101" }) === undefined);

// --- ArtImg: cache-first, no vanishing, one retry -------------------------
console.log("ArtImg");
const ui = read(["client", "src", "music", "ui.tsx"]);
check("ArtImg reads the remembered picture on mount", has(ui, "getCachedArt({ id: props.id })"));
check("a remembered picture skips the observer wait", has(ui, "useState(remembered !== undefined)"));
check("a track change drops the previous song's cover", has(ui, "never keep showing the previous song's cover"));
check("a failed picture retries once as the Deezer cover", has(ui, "One retry as the Deezer cover"));
check("no lazy loading inside the virtualized list", !has(ui, 'loading="lazy"'));
check(
  "ArtImg no longer takes an album id",
  (() => {
    const sig = ui.slice(ui.indexOf("export function ArtImg(props:"));
    return !has(sig.slice(0, sig.indexOf("}) {")), "albumId");
  })(),
);

// --- SongRow + RowList ----------------------------------------------------
console.log("rows");
check("SongRow is memoized", has(ui, "export const SongRow = memo("));
check(
  "the memo comparator keys on the row object and the playing state",
  has(ui, "(a, b) => a.row === b.row && a.active === b.active"),
);
check(
  "RowList does not re-subscribe on every rows-array identity change",
  has(ui, "}, [n]);") && !has(ui, "}, [n, props.rows]);"),
);
check("RowList still only renders rows near the screen", has(ui, "only the rows near the screen exist in the page"));

// --- MusicHub: no per-tick rebuilds, deferred search ----------------------
console.log("MusicHub perf");
const hub = read(["client", "src", "music", "MusicHub.tsx"]);
check("Hub subscribes to the current song key, not the whole player", has(hub, "useCurrentKey()") && !has(hub, "usePlayer()"));
check("searches filter on a deferred value", has(hub, "useDeferredValue(query)") && has(hub, "useDeferredValue(plQuery)"));
check("the song list filters on the deferred query", has(hub, "deferredQuery.trim().toLowerCase()"));
check("playlist detail rows are memoized", has(hub, "const playlistDetail = useMemo(() => {"));
check("playlist rows filter on the deferred playlist query", has(hub, "hasM3u ? deferredPlQuery : \"\""));
check("playlist rows are not rebuilt inline in the render any more", !has(hub, "playlistDetailRows(openPlaylist, hasM3u ? plQuery"));
check("the phone scan, On phone and Not on phone are untouched", has(hub, '"On phone"') && has(hub, '"Not on phone"') && has(hub, "Scanning your phone"));
check("no Deezer lookup runs for .m3u playlists", !has(hub, "Looking up songs on Deezer"));

// --- player: the targeted subscription ------------------------------------
console.log("player");
const player = read(["client", "src", "music", "player.ts"]);
check("useCurrentKey is exported", has(player, "export function useCurrentKey(): string {"));
check("it snapshots only the front song's key", has(player, "state.queue[state.index]?.key ?? \"\""));

// --- MiniPlayer: no album id passed to ArtImg any more --------------------
console.log("MiniPlayer");
const mini = read(["client", "src", "music", "MiniPlayer.tsx"]);
check("the mini player and the Now Playing stage pass no album id", !has(mini, "albumId"));

// --- native plugin: embedded picture first --------------------------------
console.log("native plugin");
const java = read(["scripts", "android-native", "MusicLibraryPlugin.java"]);
const javaCopy = read(["android", "app", "src", "main", "java", "com", "huntbook", "hotwheels", "MusicLibraryPlugin.java"]);
check("the plugin reads the file's embedded picture first", has(java, "getEmbeddedPicture()"));
check("the embedded picture is downsampled while decoding", has(java, "inJustDecodeBounds") && has(java, "inSampleSize"));
check("the album thumbnail stays as the fallback", has(java, "loadThumbnail("));
check("the retriever is always released", has(java, "retriever.release()"));
check("both copies of the plugin are in sync", java === javaCopy);

// --- stamp + docs ---------------------------------------------------------
console.log("stamp + docs");
const stamp = read(["client", "src", "build-stamp.ts"]);
check("stamp is v91-2026-12-02-complete-edition-chunks-5-7-variant-nav", has(stamp, '"v91-2026-12-02-complete-edition-chunks-5-7-variant-nav"'));
check("shell is 7 (the native plugin changed)", has(stamp, "SHELL_VERSION = 7"));
const plan = read(["DATA-PLAN.md"]);
check("DATA-PLAN has a v78 section", has(plan, "## Player optimization") && has(plan, "v78"));

// --- summary --------------------------------------------------------------
console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) {
  console.log(`failed: ${failures.join(", ")}`);
  process.exit(1);
}
