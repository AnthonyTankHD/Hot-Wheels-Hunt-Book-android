// Pure helpers for the Samsung-style Music tabs (v81): the two smart
// playlists, playlist art, playlist sorting, and the A–Z rail letters.
// No React, no browser APIs, no store access — everything is passed in,
// so the test harness can run these in plain Bun.
import type { LibTrack } from "./native";
import type { Playlist, PlaylistItem, TrackMeta } from "./store";

/** Library songs newest first by MediaStore date-added. Songs with no
 *  date (addedAt 0) sort last, keeping their library order. */
export function recentTracks(tracks: LibTrack[]): LibTrack[] {
  return [...tracks].sort((a, b) => {
    const da = a.addedAt || 0;
    const db = b.addedAt || 0;
    if (db !== da) return db - da;
    return 0;
  });
}

/**
 * Library songs with at least one FULL play (v81: counted when a song
 * plays to the end, never at load), most full plays first, then most
 * recently played. Empty until the app has counted its first full play
 * — Samsung Music's own play counts are not accessible, so nothing is
 * ever imported or invented here.
 */
export function mostPlayedTracks(tracks: LibTrack[], meta: Record<string, TrackMeta>): LibTrack[] {
  return tracks
    .filter((t) => (meta[t.id]?.fullPlays ?? 0) > 0)
    .sort((a, b) => {
      const pa = meta[a.id]?.fullPlays ?? 0;
      const pb = meta[b.id]?.fullPlays ?? 0;
      if (pb !== pa) return pb - pa;
      return (meta[b.id]?.lastPlayed ?? 0) - (meta[a.id]?.lastPlayed ?? 0);
    });
}

export interface ArtSource {
  uri?: string; // a phone song's content:// address — ArtImg fetches its embedded picture
  id?: string; // that song's MediaStore id (ArtImg cache key)
  cover?: string; // a Deezer cover URL
}

/**
 * The art for a playlist: the first item that has a picture — a phone
 * song's own embedded picture (via its uri/id), a Deezer cover, or the
 * first .m3u song's matched phone copy. `resolve` turns one playlist
 * item into its art source (or null when that item has no art); the
 * caller owns the phone-library lookup. Returns null when no item has
 * art, and the row shows the flame placeholder instead.
 */
export function firstArtOfPlaylist(pl: Playlist, resolve: (item: PlaylistItem) => ArtSource | null): ArtSource | null {
  for (const item of pl.items) {
    const art = resolve(item);
    if (art && (art.uri || art.cover)) return art;
  }
  return null;
}

/** Playlists by name, A–Z or Z–A (the Samsung sort row on the Playlists tab). */
export function sortPlaylists(playlists: Playlist[], dir: "asc" | "desc"): Playlist[] {
  const sorted = [...playlists].sort((a, b) => a.name.localeCompare(b.name));
  return dir === "asc" ? sorted : sorted.reverse();
}

/**
 * The A–Z fast-scroll rail letters for a list of names: the sorted
 * unique first letters (A–Z), plus "#" when a name starts with anything
 * else. A letter with no playlist never appears — like Samsung Music,
 * which only shows the letters that have something under them.
 */
export function azLetters(names: string[]): string[] {
  const letters = new Set<string>();
  for (const n of names) {
    const first = n.trim().charAt(0).toUpperCase();
    if (!first) continue;
    letters.add(first >= "A" && first <= "Z" ? first : "#");
  }
  return [...letters].sort();
}
