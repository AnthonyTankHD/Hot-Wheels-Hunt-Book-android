// Phone scan matching for .m3u playlists (v77): an .m3u song is just a
// title/artist split from a file name, so it is matched against the
// phone's own music library (MediaStore, via native.ts scanPhone) by
// normalized title/artist — never against Deezer. Pure functions only,
// so the harness (scripts/test-playlists.mjs) can exercise them
// directly. MusicHub builds one index per render and resolves rows
// live, so new downloads show up (and deletions disappear) without
// any re-seed.
import { matchKey, norm } from "./deezer";
import type { LibTrack } from "./native";

export interface PhoneIndex {
  byKey: Map<string, LibTrack>;
  byTitle: Map<string, LibTrack>;
}

/** One index over the phone library: exact title+artist keys, plus title-only keys for songs whose .m3u entry has no artist. */
export function buildPhoneIndex(tracks: LibTrack[]): PhoneIndex {
  const byKey = new Map<string, LibTrack>();
  const byTitle = new Map<string, LibTrack>();
  for (const t of tracks) {
    const key = matchKey(t.title, t.artist);
    if (!byKey.has(key)) byKey.set(key, t);
    const title = norm(t.title);
    if (title !== "" && !byTitle.has(title)) byTitle.set(title, t);
  }
  return { byKey, byTitle };
}

const UNKNOWN_ARTIST = /^(unknown artist|unknown)$/i;

function firstArtistPart(artist: string): string {
  return artist.split(/[,;&]/)[0]?.split(/\s+and\s+/i)[0]?.trim() ?? "";
}

/**
 * Finds the phone copy of an .m3u song, or null. Tries, in order:
 * 1. exact normalized title+artist; 2. title + first artist when the
 *    file names several artists ("Excision, Downlink", "A & B");
 * 3. title alone, only when the .m3u entry has no usable artist
 *    (filenames like "Horsepower.mp3" or "22 - Beginning.flac").
 * A title alone is never used to override a named artist — "Alive" by
 * Krewella must not match "Alive" by someone else.
 */
export function findPhoneMatch(title: string, artist: string, index: PhoneIndex): LibTrack | null {
  const t = title.trim();
  if (t === "") return null;
  const a = artist.trim();
  const direct = index.byKey.get(matchKey(t, a));
  if (direct) return direct;
  if (a !== "" && !UNKNOWN_ARTIST.test(a)) {
    const first = firstArtistPart(a);
    if (first !== "" && norm(first) !== norm(a)) {
      const byFirst = index.byKey.get(matchKey(t, first));
      if (byFirst) return byFirst;
    }
    return null;
  }
  const titleOnly = index.byTitle.get(norm(t));
  return titleOnly ?? null;
}
