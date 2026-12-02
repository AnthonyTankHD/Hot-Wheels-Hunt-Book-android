// M3U playlists (v76): Anthony's own playlists, sent as plain .m3u
// files. A .m3u file is just a list — one relative local file path per
// line, no URLs, no #EXTINF — so the song itself is NOT in the file.
// Since v77 the app matches each song against the music on the phone
// (see phoneMatch.ts / MusicHub): a match plays the full local file,
// no match shows "Not on phone". Deezer is never consulted for .m3u
// songs. Pure functions only — no React, no storage, no network — so
// the harness (scripts/test-playlists.mjs) can exercise them directly.
// The seed data lives in m3uSeed.ts, generated from the 10 files by
// scripts/gen-m3u-seed.mjs; do not hand-edit the seed.

export interface M3uSong {
  /** "Artist - Title" split from the file name; artist may be "". */
  title: string;
  artist: string;
  /** The exact line from the .m3u file — kept so export round-trips. */
  path: string;
}

export interface M3uPlaylist {
  name: string;
  songs: M3uSong[];
}

const AUDIO_EXT = /\.(mp3|flac|m4a|ogg|opus|wav|aac|wma)$/i;
// Leading track numbers some files carry ("005. Flux Pavilion - …").
const LEADING_NUMBER = /^\d{1,3}[.)]\s*/;
// A genre tag some files carry ("[Dubstep] Blaqout - …").
const LEADING_TAG = /^\[[^\]]*\]\s*/;
// A bare track number as the "artist" ("22 - Beginning.flac" — the 22
// is the track number, not the artist; the real artist lives in the
// folder name, which a file list cannot see).
const NUMBERED_FILE = /^(\d{1,3})\s+-\s+(.*)$/;

/** Splits one .m3u line into title/artist from its file name. */
export function songFromPath(rawPath: string): M3uSong | null {
  const path = rawPath.trim();
  if (path === "") return null;
  const base = path.split(/[\\/]/).pop() ?? path;
  const name = base.replace(AUDIO_EXT, "").replace(LEADING_NUMBER, "").replace(LEADING_TAG, "").trim();
  if (name === "") return null;
  const numbered = NUMBERED_FILE.exec(name);
  if (numbered) {
    const rest = (numbered[2] ?? "").trim();
    if (rest === "") return null;
    const dash = rest.indexOf(" - ");
    if (dash < 0) return { title: rest, artist: "", path };
    return { title: rest.slice(dash + 3).trim(), artist: rest.slice(0, dash).trim(), path };
  }
  const dash = name.indexOf(" - ");
  if (dash < 0) return { title: name, artist: "", path };
  return { title: name.slice(dash + 3).trim(), artist: name.slice(0, dash).trim(), path };
}

/** Parses a plain #EXTM3U file: one path per line, in file order. */
export function parseM3u(text: string): M3uSong[] {
  const songs: M3uSong[] = [];
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed === "" || trimmed.startsWith("#")) continue;
    const song = songFromPath(trimmed);
    if (song) songs.push(song);
  }
  return songs;
}

/** Renders a playlist back to a plain .m3u file, in playlist order. */
export function toM3u(songs: { title: string; artist: string; path?: string }[]): string {
  const lines = ["#EXTM3U"];
  for (const s of songs) {
    const title = s.title.trim();
    if (title === "") continue;
    const line = s.path && s.path.trim() !== "" ? s.path : `${s.artist.trim() ? `${s.artist.trim()} - ` : ""}${title}.mp3`;
    lines.push(line);
  }
  return `${lines.join("\n")}\n`;
}

/** "Monstercat_1-30__1__20_2x0i.m3u" -> "Monstercat 1-30 1 20 2x0i". */
export function playlistNameFromFilename(filename: string): string {
  return filename
    .replace(/\.m3u8?$/i, "")
    .replace(/[_+]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** A name that does not collide with any existing playlist (case-insensitive): "Name", "Name (2)", "Name (3)", … */
export function uniquePlaylistName(name: string, existing: string[]): string {
  const taken = new Set(existing.map((n) => n.trim().toLowerCase()));
  const base = name.trim() === "" ? "Playlist" : name.trim();
  if (!taken.has(base.toLowerCase())) return base;
  let n = 2;
  while (taken.has(`${base} (${n})`.toLowerCase())) n++;
  return `${base} (${n})`;
}
