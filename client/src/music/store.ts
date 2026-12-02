// The Music library lives in the web view's IndexedDB (not the Hunt Book
// database), so a 5,000-song library never slows the collection down.
import { useSyncExternalStore } from "react";
import type { LibTrack } from "./native";
// No static import of ./m3uSeed here (v85): the seed is 455 KB / 2,524
// songs and is only needed once, the first time the store seeds, so it
// is loaded with a dynamic import inside seedM3uPlaylists() below and
// ships as its own chunk instead of in the main bundle.
import { normalizeMusicDump, type MusicDump } from "../local-first-backup";

export interface DzInfo {
  id: number;
  title: string;
  artist: string;
  artistId: number;
  album: string;
  albumId: number;
  cover: string;
  at: number;
}
export interface TrackMeta {
  dz?: DzInfo;
  dzMissAt?: number; // searched on Deezer and nothing matched (retry after 30 days)
  plays?: number;
  lastPlayed?: number;
  /** Full plays in the Hunt Book player (v81): counted when a song plays to the end, never at load. Drives the Most played smart card. */
  fullPlays?: number;
}
export interface DzTrack {
  id: number;
  title: string;
  artist: string;
  artistId: number;
  album: string;
  albumId: number;
  cover: string;
  durationSec: number;
  link: string;
  preview?: string;
}
export type PlaylistItem =
  | { kind: "local"; id: string }
  | { kind: "dz"; track: DzTrack }
  // An .m3u song (v76): title/artist split from the file name, the
  // exact .m3u line kept as `path` so export round-trips. The .m3u
  // file is a list, not the music. Since v77 the song is matched
  // against the phone's own library when the playlist is opened
  // (phoneMatch.ts) — `dz`/`dzMiss` are leftovers from the v76 Deezer
  // lookup and are ignored for .m3u rows now.
  | { kind: "m3u"; title: string; artist: string; path: string; dz?: DzTrack; dzMiss?: boolean };
export interface Playlist {
  id: string;
  name: string;
  createdAt: number;
  items: PlaylistItem[];
  fromDeezer?: number; // Deezer playlist id it was imported from
}
export interface MusicSettings {
  dzUser: string;
}

// ---- favorites (v81, Samsung-style Favorites tab) ----
// A favorite song is a small snapshot, so the Favorites tab can show it
// even before the phone library is scanned: local songs resolve to the
// full file when the library has them, Deezer songs play as previews.
export interface FavoriteSong {
  key: string; // "l<LibTrack id>" for a phone song, "d<Deezer id>" for a Deezer one
  title: string;
  artist: string;
  cover?: string;
  localId?: string;
  dzId?: number;
}
export interface Favorites {
  songs: FavoriteSong[];
  playlists: string[]; // playlist ids
}

interface Snapshot {
  ready: boolean;
  tracks: LibTrack[];
  meta: Record<string, TrackMeta>;
  playlists: Playlist[];
  wishlist: DzTrack[];
  settings: MusicSettings;
  scannedAt: number;
  favorites: Favorites;
}

let snap: Snapshot = { ready: false, tracks: [], meta: {}, playlists: [], wishlist: [], settings: { dzUser: "" }, scannedAt: 0, favorites: { songs: [], playlists: [] } };
const listeners = new Set<() => void>();
function emit(patch: Partial<Snapshot>) {
  snap = { ...snap, ...patch };
  listeners.forEach((l) => l());
}

// ---- tiny IndexedDB key/value ----
const DB = "hw-music-v1";
function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore("kv");
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
async function kvGet<T>(key: string): Promise<T | undefined> {
  const db = await open();
  return new Promise((resolve, reject) => {
    const r = db.transaction("kv").objectStore("kv").get(key);
    r.onsuccess = () => resolve(r.result as T | undefined);
    r.onerror = () => reject(r.error);
  });
}
async function kvSet(key: string, value: unknown): Promise<void> {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction("kv", "readwrite");
    tx.objectStore("kv").put(value, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

let loading: Promise<void> | null = null;
export function loadMusicStore(): Promise<void> {
  if (!loading) {
    loading = (async () => {
      try {
        const [tracks, meta, playlists, wishlist, settings, scannedAt, favorites] = await Promise.all([
          kvGet<LibTrack[]>("tracks"),
          kvGet<Record<string, TrackMeta>>("meta"),
          kvGet<Playlist[]>("playlists"),
          kvGet<DzTrack[]>("wishlist"),
          kvGet<MusicSettings>("settings"),
          kvGet<number>("scannedAt"),
          kvGet<Favorites>("favorites"),
        ]);
        emit({
          ready: true,
          tracks: tracks ?? [],
          meta: meta ?? {},
          playlists: playlists ?? [],
          wishlist: wishlist ?? [],
          settings: { dzUser: settings?.dzUser ?? "" },
          scannedAt: scannedAt ?? 0,
          favorites: favorites ?? { songs: [], playlists: [] },
        });
        await seedM3uPlaylists();
      } catch {
        emit({ ready: true });
      }
    })();
  }
  return loading;
}

// First run after the v76 update: Anthony's 10 .m3u playlists arrive in
// the Playlists tab with no manual step. They are seeded INTO this
// IndexedDB store — the same store every playlist he makes lives in —
// so they survive restarts and OTA updates exactly like his own
// playlists do (the seed file is only the source, never the live copy).
// A playlist whose name already exists is left alone, and a seeded
// playlist he deletes stays deleted: the "m3uSeeded" flag is set once
// and the seed never runs again.
const M3U_SEED_VERSION = "v76";
async function seedM3uPlaylists(): Promise<void> {
  try {
    const done = await kvGet<string>("m3uSeeded");
    if (done === M3U_SEED_VERSION) return;
    // Dynamic import (v85): the seed chunk loads only when seeding is
    // actually due — on every later load the flag above returns first
    // and this line never runs, so the 455 KB never downloads again.
    const { M3U_SEED } = await import("./m3uSeed");
    const have = new Set(snap.playlists.map((p) => p.name.trim().toLowerCase()));
    const fresh: Playlist[] = [];
    for (const seed of M3U_SEED) {
      if (have.has(seed.name.trim().toLowerCase())) continue;
      fresh.push({
        id: newId(),
        name: seed.name,
        createdAt: Date.now(),
        items: seed.songs.map((s) => ({ kind: "m3u" as const, title: s.title, artist: s.artist, path: s.path })),
      });
    }
    if (fresh.length > 0) {
      const next = [...snap.playlists, ...fresh];
      emit({ playlists: next });
      await kvSet("playlists", next);
    }
    await kvSet("m3uSeeded", M3U_SEED_VERSION);
  } catch {
    // Seeding must never break the music store loading.
  }
}

export function useMusicStore(): Snapshot {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => snap,
  );
}
export function getMusicSnapshot(): Snapshot {
  return snap;
}

/**
 * One-tap full backup (v83): the whole music store as one plain object,
 * or null when the store has not loaded yet — an unloaded snapshot
 * would lie about having no playlists. The in-memory snapshot is the
 * fresh copy (the debounced kv writes can lag it); the m3u seed flag
 * comes from the kv store.
 */
export async function dumpMusicStore(): Promise<MusicDump | null> {
  if (!snap.ready) return null;
  let m3uSeeded: string | undefined;
  try {
    m3uSeeded = await kvGet<string>("m3uSeeded");
  } catch {
    m3uSeeded = undefined;
  }
  const dump: MusicDump = {
    tracks: snap.tracks,
    meta: snap.meta,
    playlists: snap.playlists,
    wishlist: snap.wishlist,
    settings: snap.settings,
    scannedAt: snap.scannedAt,
    favorites: snap.favorites,
  };
  if (typeof m3uSeeded === "string") dump.m3uSeeded = m3uSeeded;
  return dump;
}

/**
 * Restores a music-store dump (v83): validates first and writes nothing
 * when the dump is unusable. Returns ok:false with the problems when it
 * refuses, so the restore can say so instead of failing silently.
 */
export async function restoreMusicStore(value: unknown): Promise<{ ok: boolean; problems: string[] }> {
  const { dump, problems } = normalizeMusicDump(value);
  if (!dump) return { ok: false, problems: problems.length > 0 ? problems : ["music backup is not usable"] };
  try {
    await Promise.all([
      kvSet("tracks", dump.tracks),
      kvSet("meta", dump.meta),
      kvSet("playlists", dump.playlists),
      kvSet("wishlist", dump.wishlist),
      kvSet("settings", dump.settings),
      kvSet("scannedAt", dump.scannedAt),
      kvSet("favorites", dump.favorites),
      ...(typeof dump.m3uSeeded === "string" ? [kvSet("m3uSeeded", dump.m3uSeeded)] : []),
    ]);
  } catch {
    return { ok: false, problems: ["music backup could not be written to this phone"] };
  }
  emit({
    tracks: dump.tracks,
    meta: dump.meta,
    playlists: dump.playlists,
    wishlist: dump.wishlist,
    settings: dump.settings,
    scannedAt: dump.scannedAt,
    favorites: dump.favorites,
    ready: true,
  });
  return { ok: true, problems };
}

const timers = new Map<string, ReturnType<typeof setTimeout>>();
function saveSoon(key: string, get: () => unknown, delay = 800) {
  const t = timers.get(key);
  if (t) clearTimeout(t);
  timers.set(
    key,
    setTimeout(() => {
      timers.delete(key);
      void kvSet(key, get()).catch(() => {});
    }, delay),
  );
}

/** Replaces the song list with a fresh scan; extra info for songs still there is kept. */
export function setScan(tracks: LibTrack[]) {
  const keep: Record<string, TrackMeta> = {};
  for (const t of tracks) {
    const m = snap.meta[t.id];
    if (m) keep[t.id] = m;
  }
  emit({ tracks, meta: keep, scannedAt: Date.now() });
  void kvSet("tracks", tracks).catch(() => {});
  void kvSet("scannedAt", snap.scannedAt).catch(() => {});
  saveSoon("meta", () => snap.meta, 100);
}

export function setMeta(id: string, patch: Partial<TrackMeta>, delay = 3000) {
  emit({ meta: { ...snap.meta, [id]: { ...snap.meta[id], ...patch } } });
  saveSoon("meta", () => snap.meta, delay);
}
export function setMetaBulk(patches: Record<string, Partial<TrackMeta>>) {
  const next = { ...snap.meta };
  for (const [id, p] of Object.entries(patches)) next[id] = { ...next[id], ...p };
  emit({ meta: next });
  saveSoon("meta", () => snap.meta, 1500);
}

export function setPlaylists(playlists: Playlist[]) {
  emit({ playlists });
  saveSoon("playlists", () => snap.playlists, 200);
}
export function setWishlist(wishlist: DzTrack[]) {
  emit({ wishlist });
  saveSoon("wishlist", () => snap.wishlist, 200);
}
export function setFavorites(favorites: Favorites) {
  emit({ favorites });
  saveSoon("favorites", () => snap.favorites, 200);
}
/** Toggles a song favorite. Returns true when the song is favorited now. */
export function toggleFavoriteSong(entry: FavoriteSong): boolean {
  const has = snap.favorites.songs.some((s) => s.key === entry.key);
  setFavorites({
    ...snap.favorites,
    songs: has ? snap.favorites.songs.filter((s) => s.key !== entry.key) : [...snap.favorites.songs, entry],
  });
  return !has;
}
/** Toggles a playlist favorite. Returns true when the playlist is favorited now. */
export function toggleFavoritePlaylist(id: string): boolean {
  const has = snap.favorites.playlists.includes(id);
  setFavorites({
    ...snap.favorites,
    playlists: has ? snap.favorites.playlists.filter((p) => p !== id) : [...snap.favorites.playlists, id],
  });
  return !has;
}
export function isFavoriteSong(key: string): boolean {
  return snap.favorites.songs.some((s) => s.key === key);
}
export function isFavoritePlaylist(id: string): boolean {
  return snap.favorites.playlists.includes(id);
}
export function setMusicSettings(settings: MusicSettings) {
  emit({ settings });
  saveSoon("settings", () => snap.settings, 200);
}
export function newId(): string {
  return `${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`;
}

export function clearDeezerMeta() {
  const next: Record<string, TrackMeta> = {};
  for (const [id, m] of Object.entries(snap.meta)) {
    const { dz: _dz, dzMissAt: _miss, ...rest } = m;
    next[id] = rest;
  }
  emit({ meta: next });
  saveSoon("meta", () => snap.meta, 200);
}
