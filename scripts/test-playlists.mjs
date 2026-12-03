// Harness for .m3u playlists (client/src/music/m3u.ts, the generated
// seed client/src/music/m3uSeed.ts, and the MusicHub/store wiring).
// Pure helpers + seed data + source wiring — no phone, no network.
// Exits non-zero if any check fails.
//
//   bun scripts/test-playlists.mjs

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseM3u, playlistNameFromFilename, songFromPath, toM3u, uniquePlaylistName } from "../client/src/music/m3u.ts";
import { M3U_SEED } from "../client/src/music/m3uSeed.ts";
import { buildPhoneIndex, findPhoneMatch } from "../client/src/music/phoneMatch.ts";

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
function eq(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}
function has(text, sub) {
  return typeof text === "string" && text.includes(sub);
}

// --- parser: filename -> title / artist -------------------------------
console.log("songFromPath");
check(
  "artist - title splits on the first dash",
  eq(songFromPath("Deezer/Excision - Fall.mp3"), { title: "Fall", artist: "Excision", path: "Deezer/Excision - Fall.mp3" }),
);
check(
  "a dash inside the title stays in the title",
  eq(songFromPath("Deezer/A - B - C.mp3"), { title: "B - C", artist: "A", path: "Deezer/A - B - C.mp3" }),
);
check(
  "leading track number (005.) is stripped",
  eq(songFromPath("Deezer/Playlists/GREATEST OF EDM/005. Flux Pavilion - Bass Cannon.mp3"), {
    title: "Bass Cannon",
    artist: "Flux Pavilion",
    path: "Deezer/Playlists/GREATEST OF EDM/005. Flux Pavilion - Bass Cannon.mp3",
  }),
);
check(
  "leading [genre] tag is stripped",
  eq(songFromPath("SoundCloud/[Dubstep] Blaqout - Destroy.mp3"), {
    title: "Destroy",
    artist: "Blaqout",
    path: "SoundCloud/[Dubstep] Blaqout - Destroy.mp3",
  }),
);
check(
  "bare track number is not an artist",
  eq(songFromPath("Soulseek Complete/C418 - Minecraft - Volume Alpha/22 - Beginning.flac"), {
    title: "Beginning",
    artist: "",
    path: "Soulseek Complete/C418 - Minecraft - Volume Alpha/22 - Beginning.flac",
  }),
);
check(
  "no dash means title only, empty artist",
  eq(songFromPath("SpotiFlyer/Playlists/MONSTERCAT_Hard_Ass_Bangers/Horsepower.mp3"), {
    title: "Horsepower",
    artist: "",
    path: "SpotiFlyer/Playlists/MONSTERCAT_Hard_Ass_Bangers/Horsepower.mp3",
  }),
);
check("blank line gives null", songFromPath("   ") === null);
check("relative ../ path parses from the basename", songFromPath("../Download/Krewella - Party Monster.mp3").title === "Party Monster");

// --- parser: whole files ----------------------------------------------
console.log("parseM3u");
const fixture = `#EXTM3U
Deezer/Excision - Fall.mp3
# a comment line

Deezer/Krewella - Alive.mp3
SpotiFlyer/Horsepower.mp3
`;
check("header, comments and blank lines are skipped", parseM3u(fixture).length === 3);
check("order is the file order", eq(parseM3u(fixture).map((s) => s.title), ["Fall", "Alive", "Horsepower"]));
check("duplicate lines are kept, not deduped", parseM3u("Deezer/A - B.mp3\nDeezer/A - B.mp3\n").length === 2);
check("empty file parses to nothing", parseM3u("#EXTM3U\n").length === 0);

// --- export round-trip -------------------------------------------------
console.log("toM3u");
const songs = parseM3u(fixture);
check(
  "export keeps the .m3u lines in order (comments and blanks dropped)",
  toM3u(songs) === "#EXTM3U\nDeezer/Excision - Fall.mp3\nDeezer/Krewella - Alive.mp3\nSpotiFlyer/Horsepower.mp3\n",
);
check(
  "a song with no path exports as Artist - Title.mp3",
  toM3u([{ title: "Fall", artist: "Excision" }]) === "#EXTM3U\nExcision - Fall.mp3\n",
);
check(
  "a song with no artist and no path exports as Title.mp3",
  toM3u([{ title: "Horsepower", artist: "" }]) === "#EXTM3U\nHorsepower.mp3\n",
);
check("blank titles are dropped on export", toM3u([{ title: "  ", artist: "X", path: "x.mp3" }]) === "#EXTM3U\n");

// --- names --------------------------------------------------------------
console.log("names");
check("filename -> playlist name strips .m3u and prettifies", playlistNameFromFilename("Monstercat_1-30__1__20_2x0i.m3u") === "Monstercat 1-30 1 20 2x0i");
check("filename -> playlist name strips .m3u8 too", playlistNameFromFilename("My Mix.m3u8") === "My Mix");
check("no collision keeps the name", uniquePlaylistName("DEEZER", ["Minecraft", "Excision"]) === "DEEZER");
check("collision suffixes (2)", uniquePlaylistName("DEEZER", ["DEEZER", "Minecraft"]) === "DEEZER (2)");
check("collision suffixes climb", uniquePlaylistName("DEEZER", ["DEEZER", "DEEZER (2)", "DEEZER (3)"]) === "DEEZER (4)");
check("collision is case-insensitive", uniquePlaylistName("deezer", ["DEEZER"]) === "deezer (2)");
check("blank name falls back to Playlist", uniquePlaylistName("   ", []) === "Playlist");

// --- the generated seed -------------------------------------------------
console.log("seed");
const EXPECTED = [
  ["It's Fucking Dubstep", 28],
  ["Minecraft", 202],
  ["DEEZER", 815],
  ["Best Synthwave", 15],
  ["Blegh Nation", 471],
  ["Monstercat 1-30", 795],
  ["Excision", 56],
  ["Krewella", 25],
  ["Heavy Ass Dubstep", 113],
  ["Mistress Stella", 4],
];
check("seed has 10 playlists", M3U_SEED.length === 10);
check(
  "seed playlist names match the Muse preview",
  eq(M3U_SEED.map((p) => p.name), EXPECTED.map(([n]) => n)),
);
check(
  "seed counts match the .m3u files exactly",
  eq(M3U_SEED.map((p) => p.songs.length), EXPECTED.map(([, n]) => n)),
);
check(
  "seed total is 2,524 songs",
  M3U_SEED.reduce((n, p) => n + p.songs.length, 0) === 2524,
);
check(
  "every seed song has a title and its exact .m3u path",
  M3U_SEED.every((p) => p.songs.every((s) => s.title.trim() !== "" && s.path.trim() !== "")),
);
check(
  "no seed artist is a bare track number or a [tag]",
  M3U_SEED.every((p) => p.songs.every((s) => !/^\d+$/.test(s.artist) && !s.artist.startsWith("["))),
);
const findSong = (list, title) => M3U_SEED.find((p) => p.name === list)?.songs.find((s) => s.title === title);
check("DEEZER has Across the Nation", findSong("DEEZER", "Across the Nation")?.artist === "The Union Underground");
check("Monstercat 1-30 has Feint - Atlas", findSong("Monstercat 1-30", "Atlas")?.artist === "Feint");
check("Minecraft has C418 - Alpha", findSong("Minecraft", "Alpha")?.artist === "C418");
check("Excision has Deviance", findSong("Excision", "Deviance")?.artist === "Excision");
check("Krewella has Alive", findSong("Krewella", "Alive")?.artist === "Krewella");
check("Mistress Stella has 4 songs", M3U_SEED.find((p) => p.name === "Mistress Stella")?.songs.length === 4);
check(
  "seed export round-trips: every song's path survives toM3u",
  M3U_SEED.every((p) => {
    const text = toM3u(p.songs);
    return p.songs.every((s) => text.includes(s.path));
  }),
);

// --- wiring: store (IndexedDB seed, not a static-only bundle) ----------
console.log("store wiring");
const store = read(["client", "src", "music", "store.ts"]);
check("store has the m3u playlist item kind", has(store, 'kind: "m3u"'));
check("store seeds from M3U_SEED", has(store, "M3U_SEED"));
check("store seeds once, behind an m3uSeeded flag", has(store, '"m3uSeeded"') && has(store, 'M3U_SEED_VERSION = "v76"'));
check("store skips a seeded name that already exists", has(store, "have.has(seed.name"));
check("store never lets a seed failure break loading", has(store, "Seeding must never break the music store loading"));

// --- phone matching (v77): .m3u songs resolve against the phone ------
// A fake phone library: a few of Anthony's real files, as MediaStore
// would report them (title/artist from the tags, not the file names).
console.log("phoneMatch");
const LIBRARY = [
  { id: "1", title: "Red Day", artist: "Bones Noize" },
  { id: "2", title: "Crowd Control", artist: "Excision" },
  { id: "3", title: "Beginning", artist: "C418" },
  { id: "4", title: "Alive", artist: "P.O.D" },
  { id: "5", title: "Horsepower", artist: "Bossfight" },
  { id: "6", title: "Équinoxe", artist: "C418" },
];
const phoneIdx = buildPhoneIndex(LIBRARY);
const match = (title, artist) => findPhoneMatch(title, artist, phoneIdx)?.id ?? null;
check("exact title+artist matches", match("Red Day", "Bones Noize") === "1");
check("matching is case- and accent-insensitive", match("red day", "bones noize") === "1" && match("Equinoxe", "C418") === "6");
check(
  "several artists: the first named artist matches",
  match("Crowd Control", "Excision, Downlink") === "2" && match("Crowd Control", "Excision & Downlink") === "2",
);
check("no artist: title alone matches", match("Beginning", "") === "3" && match("Horsepower", "") === "5");
check("a named artist never falls back to title alone", match("Alive", "Krewella") === null);
check("a missing title never matches", match("No Such Song", "Excision") === null);
check("an empty title never matches", match("   ", "") === null);
check("Various Artists does not title-match", match("Alive", "Various Artists") === null);

// --- wiring: MusicHub (playlists tab, import, export, phone scan) ------
console.log("MusicHub wiring");
const hub = read(["client", "src", "music", "MusicHub.tsx"]);
check("Playlists tab has an Import .m3u button", has(hub, "Import .m3u"));
check("import reads the picked file and parses it", has(hub, "parseM3u(await file.text())"));
check("import names the playlist from the file and suffixes collisions", has(hub, "uniquePlaylistName(playlistNameFromFilename(file.name)"));
check("playlist detail has an Export .m3u button", has(hub, "Export .m3u"));
check("Playlists tab has Export all", has(hub, "Export all"));
check("export writes a plain .m3u download", has(hub, 'new Blob([text], { type: "audio/x-mpegurl'));
check("rows show Not on phone for unmatched .m3u songs", has(hub, '"Not on phone"'));
check("rows show On phone for matched .m3u songs", has(hub, '"On phone"'));
check("no Deezer lookup runs for .m3u playlists", !has(hub, "Looking up songs on Deezer") && !has(hub, "findM3uOnDeezer") && !has(hub, "resolveM3uSong"));
check("no row says Not on Deezer any more", !has(hub, '"Not on Deezer"'));
check("the phone scan runs while an .m3u playlist is open", has(hub, "Scanning your phone"));
check("tapping an .m3u song plays its phone copy", has(hub, "findPhoneMatch(x.title, x.artist, phoneIdx)"));
check("the playlist text says phone, not Deezer", has(hub, "matched against the music on your phone"));
check("an empty playlist says nothing is on the phone", has(hub, "Nothing in this playlist is on your phone."));
check("playlist detail has a search box for .m3u playlists", has(hub, "Search this playlist"));
check("seeded playlists are tagged .m3u in the list", has(hub, '"· .m3u"'));
check("an .m3u song can be removed from its playlist", has(hub, "Remove from this playlist"));
check("the player is reused — no second audio engine", !has(hub, "new Audio(") && has(hub, "playQueue(qs, start)"));

// --- stamp + docs -------------------------------------------------------
console.log("stamp + docs");
const stamp = read(["client", "src", "build-stamp.ts"]);
check("stamp is v91-2026-12-02-complete-edition-chunks-5-7-variant-nav", has(stamp, '"v91-2026-12-02-complete-edition-chunks-5-7-variant-nav"'));
const plan = read(["DATA-PLAN.md"]);
check("DATA-PLAN has a v77 section", has(plan, "## Phone scan for .m3u playlists") && has(plan, "v77"));

// --- summary ------------------------------------------------------------
console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) {
  console.log(`failed: ${failures.join(", ")}`);
  process.exit(1);
}
