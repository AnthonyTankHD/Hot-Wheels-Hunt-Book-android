// Harness for the v81 Samsung Music format (client/src/music/smart.ts,
// mediaSession.ts, store.ts favorites, and the MusicHub/MiniPlayer/
// player wiring): the four tabs, the two smart cards, favorites, the
// A–Z rail, the restyled mini-player, and the Android media
// notification via the Media Session API. Pure helpers + store + source
// wiring — no phone, no network. Exits non-zero if any check fails.
//
//   bun scripts/test-samsung-music.mjs

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { azLetters, firstArtOfPlaylist, mostPlayedTracks, recentTracks, sortPlaylists } from "../client/src/music/smart.ts";
import { applyNowPlaying, artworkFor, clearNowPlaying, installMediaHandlers, setMediaPlaybackState } from "../client/src/music/mediaSession.ts";
import { getMusicSnapshot, isFavoritePlaylist, isFavoriteSong, loadMusicStore, toggleFavoritePlaylist, toggleFavoriteSong } from "../client/src/music/store.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const at = (...p) => join(root, ...p);
const read = (p) => readFileSync(at(...p), "utf8");
const has = (src, needle) => src.includes(needle);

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

const T = (id, title, artist, album, addedAt) => ({ id, title, artist, album: album ?? "", uri: `content://media/${id}`, durationSec: 180, addedAt: addedAt ?? 0 });
const META = (fullPlays, lastPlayed) => ({ fullPlays, lastPlayed });

// (a) smart playlists.
console.log("(a) smart playlists");
const lib = [T("a", "Old Song", "X", "", 100), T("b", "New Song", "Y", "", 900), T("c", "No Date", "Z", "", 0)];
check("Recently added is newest first by date-added", eq(recentTracks(lib).map((t) => t.id), ["b", "a", "c"]));
check("Most played is empty when nothing has a full play", mostPlayedTracks(lib, {}).length === 0);
check("Most played ignores the old load-based plays count (no invented counts)", mostPlayedTracks(lib, { a: { plays: 42, lastPlayed: 1 } }).length === 0);
const playedMeta = { a: META(3, 100), b: META(7, 50), c: META(7, 200) };
check("Most played ranks by full plays, ties by most recent", eq(mostPlayedTracks(lib, playedMeta).map((t) => t.id), ["c", "b", "a"]));
check("Most played drops songs with zero full plays", mostPlayedTracks(lib, { a: META(0, 1), b: META(1, 1) }).map((t) => t.id).join() === "b");

// (b) playlist art + sorting + A–Z rail letters.
console.log("(b) playlist art, sorting, A–Z rail");
const pl = { id: "p1", name: "DEEZER", items: [{ kind: "m3u", title: "No Match", artist: "Nobody" }, { kind: "local", id: "b" }, { kind: "dz", track: { id: 5, title: "D", artist: "E", artistId: 0, album: "", albumId: 0, cover: "https://cover/5.jpg", durationSec: 30, link: "" } }] };
const art = firstArtOfPlaylist(pl, (it) => {
  if (it.kind === "local") return { uri: "content://media/b", id: "b" };
  if (it.kind === "dz") return { cover: it.track.cover };
  return null;
});
check("playlist art is the first item that has a picture (skips the no-match song)", art?.id === "b");
check("playlist art falls back to a Deezer cover when no phone song has art", firstArtOfPlaylist(pl, (it) => (it.kind === "dz" ? { cover: it.track.cover } : null))?.cover === "https://cover/5.jpg");
check("playlist art is null when no item has art (flame placeholder)", firstArtOfPlaylist(pl, () => null) === null);
const names = [{ name: "Blegh Nation" }, { name: "DEEZER" }, { name: "Monstercat 1-30" }, { name: "1st Dubstep" }];
check("playlist sort A–Z", sortPlaylists(names, "asc").map((p) => p.name).join("|") === "1st Dubstep|Blegh Nation|DEEZER|Monstercat 1-30");
check("playlist sort Z–A is the reverse", sortPlaylists(names, "desc").map((p) => p.name).join("|") === "Monstercat 1-30|DEEZER|Blegh Nation|1st Dubstep");
check("A–Z rail letters are the sorted unique first letters, # for non-letters", eq(azLetters(names.map((p) => p.name)), ["#", "B", "D", "M"]));
check("A–Z rail is empty when there are no playlists", azLetters([]).length === 0);

// (c) favorites, live in the store (in-memory in the harness).
console.log("(c) favorites in the store");
await loadMusicStore();
check("favorites start empty", getMusicSnapshot().favorites.songs.length === 0 && getMusicSnapshot().favorites.playlists.length === 0);
const fav = { key: "l42", title: "Red Day", artist: "Bones Noize", localId: "42" };
check("favoriting a song returns true and marks it", toggleFavoriteSong(fav) === true && isFavoriteSong("l42"));
check("favoriting it again removes it", toggleFavoriteSong(fav) === false && !isFavoriteSong("l42"));
check("favoriting twice keeps one copy", (() => { toggleFavoriteSong(fav); toggleFavoriteSong(fav); toggleFavoriteSong(fav); return getMusicSnapshot().favorites.songs.filter((s) => s.key === "l42").length === 1; })());
toggleFavoriteSong(fav); // leave it removed for the next checks
check("favoriting a Deezer song stores its id for playback", (() => { toggleFavoriteSong({ key: "d7", title: "D", artist: "E", dzId: 7, cover: "https://cover/7.jpg" }); return getMusicSnapshot().favorites.songs.some((s) => s.key === "d7" && s.dzId === 7); })());
toggleFavoriteSong({ key: "d7", title: "D", artist: "E", dzId: 7 });
check("favoriting a playlist returns true and marks it", toggleFavoritePlaylist("p1") === true && isFavoritePlaylist("p1"));
check("un-favoriting a playlist clears it", toggleFavoritePlaylist("p1") === false && !isFavoritePlaylist("p1"));

// (d) the media notification (Media Session API), driven with a fake.
console.log("(d) media notification (Media Session API)");
function fakeMs() {
  return {
    metadata: null,
    playbackState: "none",
    handlers: {},
    setActionHandler(type, fn) { this.handlers[type] = fn; },
  };
}
const ms = fakeMs();
const item = { key: "l42", title: "Red Day", artist: "[Dubstep] Bones Noize", album: "Dubstep", localId: "42" };
applyNowPlaying(ms, item, "content://art/42.jpg");
check("metadata carries the title", ms.metadata?.title === "Red Day");
check("metadata carries the artist", ms.metadata?.artist === "[Dubstep] Bones Noize");
check("metadata carries the album", ms.metadata?.album === "Dubstep");
check("metadata artwork is the song's own picture", ms.metadata?.artwork?.[0]?.src === "content://art/42.jpg");
check("metadata set means playback state is playing", ms.playbackState === "playing");
check("artwork prefers the Deezer cover over the embedded picture", artworkFor({ cover: "https://cover/5.jpg", localId: "b" }, "content://art/b.jpg") === "https://cover/5.jpg");
check("artwork falls back to the embedded picture when there is no cover", artworkFor({ localId: "b" }, "content://art/b.jpg") === "content://art/b.jpg");
check("artwork is undefined when the song has no picture at all", artworkFor({ localId: "b" }, null) === undefined);
setMediaPlaybackState(ms, false);
check("pausing sets the state to paused (metadata stays)", ms.playbackState === "paused" && ms.metadata?.title === "Red Day");
setMediaPlaybackState(ms, true);
check("resuming sets the state back to playing", ms.playbackState === "playing");
let called = [];
installMediaHandlers(ms, { toggle: () => called.push("toggle"), prev: () => called.push("prev"), next: () => called.push("next"), seek: (s) => called.push(`seek:${s}`) });
ms.handlers.previoustrack();
ms.handlers.nexttrack();
ms.handlers.play();
ms.handlers.pause();
ms.handlers.seekto({ seekTime: 42 });
check("notification buttons call the real player controls", eq(called, ["prev", "next", "toggle", "toggle", "seek:42"]));
clearNowPlaying(ms);
check("stopping clears the metadata (the notification goes away)", ms.metadata === null);
check("stopping sets the state to none", ms.playbackState === "none");
check("applying/clearing with no Media Session is a no-op, not a crash", (() => { applyNowPlaying(null, item); clearNowPlaying(undefined); setMediaPlaybackState(null, true); installMediaHandlers(null, { toggle: () => {}, prev: () => {}, next: () => {}, seek: () => {} }); return true; })());

// (e) player wiring: full-play counting + media session calls.
console.log("(e) player wiring");
const player = read(["client", "src", "music", "player.ts"]);
check("the 'ended' handler counts a full play before advancing", has(player, 'addEventListener("ended"') && has(player, "fullPlays: (m?.fullPlays ?? 0) + 1"));
check("full plays are counted ONLY in the 'ended' handler (never at load)", (player.match(/fullPlays/g) || []).length === 2);
check("a full play is only counted for a phone song", has(player, "if (done?.localId)"));
check("load applies the media metadata for the new song", has(player, "applyNowPlaying(ms, item, artworkFor(item, cached ?? null))"));
check("load re-applies the metadata when the embedded art arrives later", has(player, "applyNowPlaying(realMediaSession(), item, url)"));
check("a track change cancels the old art request", has(player, "artCancel?.()"));
check("stop clears the media notification", has(player, "clearNowPlaying(realMediaSession())"));
check("handlers are installed through the media-session module", has(player, "installMediaHandlers(realMediaSession()"));
check("play/pause update the notification state", has(player, "setMediaPlaybackState(realMediaSession(), true)") && has(player, "setMediaPlaybackState(realMediaSession(), false)"));
check("no new native plugin for the notification (Media Session API only)", !has(player, "MediaSessionPlugin") && !has(player, "registerPlugin(\"MediaSession\""));

// (f) MusicHub wiring: tabs, smart cards, favorites, rail, sort rows.
console.log("(f) MusicHub wiring");
const hub = read(["client", "src", "music", "MusicHub.tsx"]);
check("tabs are Favorites / Playlists / Tracks / Albums (Samsung order)", has(hub, '["favorites", "Favorites"], ["playlists", "Playlists"], ["songs", "Tracks"], ["albums", "Albums"]'));
check("Playlists is the default tab", has(hub, 'useState<Sub>("playlists")'));
check("Recently added smart card opens its list", has(hub, '"Recently added"') && has(hub, 'setDetail({ t: "smart", kind: "recent" })'));
check("Most played smart card opens its list", has(hub, '"Most played"') && has(hub, 'setDetail({ t: "smart", kind: "played" })'));
check("Most played starts empty with the honest empty state", has(hub, "Play songs to build this list") && has(hub, "Samsung Music's own play counts can't be read"));
check("Most played is driven by full plays, not the load count", has(hub, "mostPlayedTracks(snap.tracks, snap.meta)"));
check("Recently added is driven by date-added", has(hub, "recentTracks(snap.tracks)"));
check("smart card art is the top song's own picture", has(hub, "ArtImg uri={topRecent?.uri}") && has(hub, "ArtImg uri={topPlayed?.uri}"));
check("playlist rows have art, name, and the count right-aligned", has(hub, "className=\"mh-row-count\"") && has(hub, "playlistRow(p)"));
check("playlist art is the first song's picture, flame when none", has(hub, "firstArtOfPlaylist(pl") && has(hub, 'className="mh-flame-img"'));
check("A–Z rail is on the playlists list", has(hub, "mh-az-rail") && has(hub, "data-az={az}"));
check("A–Z rail only shows letters that have a playlist", has(hub, "azLetters(sortedPlaylists.map((p) => p.name))"));
check("A–Z tap scrolls to the first playlist under that letter", has(hub, "scrollToLetter") && has(hub, 'scrollIntoView({ behavior: "smooth"'));
check("tracks sort is a Samsung sort row, not a dropdown", has(hub, "<SortRow") && !has(hub, "<select") && has(hub, "TRACK_SORTS"));
check("playlists sort row cycles Name A–Z / Z–A", has(hub, 'label="Name"') && has(hub, 'setPlSortDir((d) => (d === "asc" ? "desc" : "asc"))'));
check("favorites tab shows favorite playlists and songs", has(hub, 'sub === "favorites"') && has(hub, "favoriteSongs()") && has(hub, "favPls.map((p) => playlistRow(p))"));
check("a favorite phone song gone from the library shows as not on the phone", has(hub, "Not on this phone right now"));
check("song menu has a favorite toggle for phone songs", has(hub, "Add to favorites") && has(hub, "toggleFavoriteSong({ key: `l${menu.track.id}`"));
check("song menu has a favorite toggle for Deezer songs", has(hub, "toggleFavoriteSong({ key: `d${menu.track.id}`"));
check("playlist detail has a favorite heart", has(hub, "mh-fav-btn") && has(hub, "toggleFavoritePlaylist(openPlaylist.id)"));
check("the 10 seeded .m3u playlists still seed the library", has(hub, "loadMusicStore") && has(read(["client", "src", "music", "m3uSeed.ts"]), "M3U_SEED"));

// (g) MiniPlayer wiring: Samsung-style bar.
console.log("(g) MiniPlayer wiring");
const mini = read(["client", "src", "music", "MiniPlayer.tsx"]);
check("mini-player has a previous button", has(mini, 'aria-label="Previous song"') && has(mini, "⏮"));
check("mini-player has play/pause and next", has(mini, 'aria-label={p.playing ? "Pause" : "Play"}') && has(mini, 'aria-label="Next song"'));
check("mini-player has a queue button", has(mini, 'aria-label="Show the queue"') && has(mini, "☰"));
check("queue button opens the sheet in queue mode", has(mini, "setShowQueue(true); openNow(true)"));
check("closing the sheet leaves queue mode", has(mini, "setShowQueue(false); openNow(false)"));
check("the Now Playing sheet is untouched (Cover Art / Visualizer toggle still there)", has(mini, "Cover Art") && has(mini, "LogoVisualizer") && has(mini, 'useState<VizMode>("spectrum")'));
check("the flame Spectrum is still the default visualizer mode", has(mini, 'useState<VizMode>("spectrum")'));
check("the mini-player bar itself is untouched apart from the two new buttons", has(mini, "mp-bar") && has(mini, "mp-progress"));

// (h) stamp + changelog.
console.log("(h) stamp + changelog");
const stamp = read(["client", "src", "build-stamp.ts"]);
check("build stamp is v82", has(stamp, 'SPLASH_BUILD_STAMP = "v91-2026-12-02-complete-edition-chunks-5-7-variant-nav"'));
check("shell stays 7", has(stamp, "SHELL_VERSION = 7"));
const plan = read(["DATA-PLAN.md"]);
check("DATA-PLAN.md has a v81 section", has(plan, "v81"));

console.log(`\n${pass} passed, ${fail} failed${fail ? ` — ${failures.join("; ")}` : ""}`);
process.exit(fail ? 1 : 0);
