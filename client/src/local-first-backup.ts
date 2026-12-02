// Local-first backup (v83): the client-side half of the one-tap full backup.
//
// The server's exportBackup covers everything in SQLite (collection,
// photos, rankings, shop purchases, Manager chat history). What the
// server cannot see lives here, on the phone: the music store
// (IndexedDB hw-music-v1), the TCG deck (localStorage), and the app's
// own settings (localStorage). This module holds the pure
// validate/normalize helpers for those sections, plus the settings
// key list — no React, no storage access at module scope, so the
// harness can import it under bun. The browser-only reads/writes are
// guarded and live in the small functions at the bottom.
//
// Safety rules, all checked in scripts/test-local-first-backup.mjs:
//  - A section that fails validation is skipped, never half-applied.
//  - The GitHub settings key (hw-gh-settings) is NEVER in a backup:
//    it holds a GitHub token, and a backup file is easily shared.
//  - The play queue is session-only (in-memory player state, gone on
//    reload), so there is nothing to back up for it.

import { isGameScreenshotGame } from "./game-gallery";
import { TCG_DECK_SIZE } from "./tcg/tcgStats";
import type { DzTrack, Favorites, MusicSettings, Playlist, TrackMeta } from "./music/store";
import type { LibTrack } from "./music/native";

// One embedded image at a time, same cap as the server's photo import
// (14,000,000 base64 characters): a screenshot bigger than that is
// skipped, never allowed to blow up the backup file.
export const BACKUP_IMAGE_MAX_CHARS = 14_000_000;

// The localStorage keys that are safe to put in a backup file. The
// GitHub settings key is deliberately NOT here: it holds a GitHub
// token, and a backup file is a file the user can forward to anyone.
export const BACKUP_SETTINGS_KEYS = [
  "hunt-book-theme",
  "hw-volume",
  "hw-bg-play",
  "hunt-book-crossfade",
  "hw-ota",
  "hw-ota-ok",
  "hw-ota-try",
  "hw-ota-bad",
] as const;

export type SettingsSnapshot = Record<string, string>;

export function isBrowserStorageAvailable(): boolean {
  try {
    return typeof window !== "undefined" && typeof window.localStorage !== "undefined";
  } catch {
    return false;
  }
}

/** Reads the safe settings keys from localStorage. Empty when storage is unavailable. */
export function readSettingsSnapshot(): SettingsSnapshot {
  const out: SettingsSnapshot = {};
  if (!isBrowserStorageAvailable()) return out;
  try {
    for (const key of BACKUP_SETTINGS_KEYS) {
      const value = window.localStorage.getItem(key);
      if (value !== null) out[key] = value;
    }
  } catch {
    return out;
  }
  return out;
}

/** Keeps only allowlisted keys with string values. Anything else (a token key, a bogus value) is dropped. */
export function normalizeSettingsSnapshot(value: unknown): SettingsSnapshot {
  const out: SettingsSnapshot = {};
  if (typeof value !== "object" || value === null || Array.isArray(value)) return out;
  const allowed = new Set<string>(BACKUP_SETTINGS_KEYS);
  for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
    if (allowed.has(key) && typeof v === "string") out[key] = v;
  }
  return out;
}

/** Writes a normalized settings snapshot to localStorage. Returns how many keys were written. */
export function applySettingsSnapshot(settings: SettingsSnapshot): number {
  if (!isBrowserStorageAvailable()) return 0;
  let written = 0;
  try {
    for (const [key, value] of Object.entries(settings)) {
      window.localStorage.setItem(key, value);
      written += 1;
    }
  } catch {
    // Storage full or unavailable: what got written stays written,
    // the rest is reported by the count.
  }
  return written;
}

// ---- music store dump -----------------------------------------------------

export interface MusicDump {
  tracks: LibTrack[];
  meta: Record<string, TrackMeta>;
  playlists: Playlist[];
  wishlist: DzTrack[];
  settings: MusicSettings;
  scannedAt: number;
  favorites: Favorites;
  /** The m3u seed flag ("v76" once seeded). Absent on a dump from before v83. */
  m3uSeeded?: string;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function cleanTrackArray(value: unknown): { tracks: LibTrack[]; dropped: number } {
  if (!Array.isArray(value)) return { tracks: [], dropped: 0 };
  const tracks: LibTrack[] = [];
  let dropped = 0;
  for (const t of value) {
    if (isRecord(t) && typeof t.id === "string" && t.id !== "") tracks.push(t as unknown as LibTrack);
    else dropped += 1;
  }
  return { tracks, dropped };
}

function cleanMeta(value: unknown): { meta: Record<string, TrackMeta>; dropped: number } {
  if (!isRecord(value)) return { meta: {}, dropped: 0 };
  const meta: Record<string, TrackMeta> = {};
  let dropped = 0;
  for (const [id, m] of Object.entries(value)) {
    if (isRecord(m)) meta[id] = m as TrackMeta;
    else dropped += 1;
  }
  return { meta, dropped };
}

function cleanPlaylistArray(value: unknown): { playlists: Playlist[]; dropped: number } {
  if (!Array.isArray(value)) return { playlists: [], dropped: 0 };
  const playlists: Playlist[] = [];
  let dropped = 0;
  for (const p of value) {
    if (isRecord(p) && typeof p.id === "string" && typeof p.name === "string" && Array.isArray(p.items)) {
      playlists.push(p as unknown as Playlist);
    } else dropped += 1;
  }
  return { playlists, dropped };
}

function cleanDzArray(value: unknown): { items: DzTrack[]; dropped: number } {
  if (!Array.isArray(value)) return { items: [], dropped: 0 };
  const items: DzTrack[] = [];
  let dropped = 0;
  for (const t of value) {
    if (isRecord(t) && typeof t.id === "number" && typeof t.title === "string") items.push(t as unknown as DzTrack);
    else dropped += 1;
  }
  return { items, dropped };
}

function cleanFavorites(value: unknown): { favorites: Favorites; dropped: number } {
  const empty: Favorites = { songs: [], playlists: [] };
  if (!isRecord(value)) return { favorites: empty, dropped: 0 };
  const songs = Array.isArray(value.songs)
    ? (value.songs as unknown[]).filter(
        (s): s is Favorites["songs"][number] =>
          isRecord(s) && typeof s.key === "string" && typeof s.title === "string" && typeof s.artist === "string",
      )
    : [];
  const playlists = Array.isArray(value.playlists)
    ? (value.playlists as unknown[]).filter((p): p is string => typeof p === "string")
    : [];
  const dropped =
    (Array.isArray(value.songs) ? value.songs.length - songs.length : 0) +
    (Array.isArray(value.playlists) ? value.playlists.length - playlists.length : 0);
  return { favorites: { songs, playlists }, dropped };
}

/**
 * Validates a music-store dump (the shape dumpMusicStore writes).
 * Returns null when the value is not a usable dump at all; otherwise a
 * cleaned dump plus a list of what was dropped, so a restore can say
 * plainly when part of the music backup did not survive.
 */
export function normalizeMusicDump(value: unknown): { dump: MusicDump | null; problems: string[] } {
  const problems: string[] = [];
  if (!isRecord(value)) return { dump: null, problems: ["music backup is not a backup object"] };
  const tracks = cleanTrackArray(value.tracks);
  const meta = cleanMeta(value.meta);
  const playlists = cleanPlaylistArray(value.playlists);
  const wishlist = cleanDzArray(value.wishlist);
  const favorites = cleanFavorites(value.favorites);
  if (tracks.dropped > 0) problems.push(`${tracks.dropped} scanned songs dropped (bad shape)`);
  if (meta.dropped > 0) problems.push(`${meta.dropped} song details dropped (bad shape)`);
  if (playlists.dropped > 0) problems.push(`${playlists.dropped} playlists dropped (bad shape)`);
  if (wishlist.dropped > 0) problems.push(`${wishlist.dropped} wishlist songs dropped (bad shape)`);
  if (favorites.dropped > 0) problems.push(`${favorites.dropped} favorites dropped (bad shape)`);
  const settings: MusicSettings = {
    dzUser: isRecord(value.settings) && typeof value.settings.dzUser === "string" ? value.settings.dzUser : "",
  };
  const scannedAt = typeof value.scannedAt === "number" && Number.isFinite(value.scannedAt) ? value.scannedAt : 0;
  const dump: MusicDump = {
    tracks: tracks.tracks,
    meta: meta.meta,
    playlists: playlists.playlists,
    wishlist: wishlist.items,
    settings,
    scannedAt,
    favorites: favorites.favorites,
  };
  if (typeof value.m3uSeeded === "string") dump.m3uSeeded = value.m3uSeeded;
  return { dump, problems };
}

// ---- TCG deck -------------------------------------------------------------

/**
 * Validates a TCG deck (the shape loadTcgDeck reads). Returns null when
 * the value is not a usable deck at all. Normalization mirrors
 * loadTcgDeck: deduped, capped at the deck size, active first.
 */
export function normalizeTcgDeck(value: unknown): { active: string | null; bench: string[] } | null {
  if (!isRecord(value)) return null;
  const active = typeof value.active === "string" ? value.active : null;
  const bench = Array.isArray(value.bench)
    ? (value.bench as unknown[]).filter((k): k is string => typeof k === "string")
    : null;
  if (bench === null) return null;
  const keys = [...new Set([active, ...bench].filter((k): k is string => k !== null))].slice(0, TCG_DECK_SIZE);
  return { active: keys[0] ?? null, bench: keys.slice(1) };
}

// ---- game screenshots -----------------------------------------------------

/** True when the value is an embedded image data URI the backup can hold. */
export function isBackupImageDataUri(value: unknown): boolean {
  if (typeof value !== "string") return false;
  const m = value.match(/^data:(image\/(?:jpeg|png|webp|gif));base64,([A-Za-z0-9+/=]+)$/);
  return Boolean(m) && (m?.[2] ?? "").length <= BACKUP_IMAGE_MAX_CHARS;
}

export interface BackupGameShot {
  game: string;
  img: string;
  createdAt: string;
}

/**
 * Validates the `gameShots` section of a backup file: each entry needs
 * a known game tag ("" = untagged) and a usable embedded image. Bad
 * entries are counted as skipped, never allowed to stop the restore.
 */
export function normalizeGameShots(value: unknown): { shots: BackupGameShot[]; skipped: number } {
  if (!Array.isArray(value)) return { shots: [], skipped: 0 };
  const shots: BackupGameShot[] = [];
  let skipped = 0;
  for (const entry of value) {
    if (!isRecord(entry)) {
      skipped += 1;
      continue;
    }
    const game = typeof entry.game === "string" ? entry.game : "";
    if (game !== "" && !isGameScreenshotGame(game)) {
      skipped += 1;
      continue;
    }
    if (!isBackupImageDataUri(entry.img)) {
      skipped += 1;
      continue;
    }
    shots.push({
      game,
      img: entry.img as string,
      createdAt: typeof entry.createdAt === "string" ? entry.createdAt : "",
    });
  }
  return { shots, skipped };
}
