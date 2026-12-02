// The Android media notification (v81): the standard system media
// notification in the notification shade and on the lock screen — cover
// art, title, artist, previous / play-pause / next — driven by the web
// Media Session API, with no new native code. The system draws the
// notification itself (including Samsung's "This phone" output label
// and the collapse chevron); the app only supplies the metadata and
// the transport handlers.
//
// The helpers take a MediaSession-like object instead of touching
// `navigator` directly, so the test harness can drive them with a fake
// and assert the metadata, the handlers, and the clearing on stop.
// player.ts passes the real `navigator.mediaSession` (guarded: the API
// is absent in some web views, and then these are all no-ops).
import type { QItem } from "./player";

export interface MediaSessionLike {
  metadata: MediaMetadata | null;
  playbackState: MediaSessionPlaybackState;
  setActionHandler(type: string, handler: ((details?: unknown) => void) | null): void;
}

export interface MediaControls {
  toggle(): void;
  prev(): void;
  next(): void;
  seek(sec: number): void;
}

/** The artwork URL for the notification: the song's Deezer cover when
 *  it has one, otherwise the embedded picture the app already resolved
 *  for that phone song (the per-song art cache), otherwise none — the
 *  system then shows its own placeholder, never another song's art. */
export function artworkFor(item: Pick<QItem, "cover" | "localId">, cachedArt?: string | null): string | undefined {
  return item.cover ?? cachedArt ?? undefined;
}

/** Metadata for a song. Uses the real MediaMetadata constructor where
 *  the web view has one; where it doesn't (a plain harness), a plain
 *  object with the same fields — the system only reads the fields. */
function makeMetadata(item: QItem, artUrl?: string): MediaMetadata {
  const data = {
    title: item.title,
    artist: item.artist,
    album: item.album ?? "",
    artwork: artUrl ? [{ src: artUrl }] : [],
  };
  try {
    const Ctor = (globalThis as { MediaMetadata?: new (d: typeof data) => MediaMetadata }).MediaMetadata;
    if (typeof Ctor === "function") return new Ctor(data);
  } catch {
    // no constructor here — fall through to the plain object
  }
  return data as unknown as MediaMetadata;
}

/** Metadata + artwork for the song in front, and the state "playing".
 *  Called on every track change (player load). */
export function applyNowPlaying(ms: MediaSessionLike | null | undefined, item: QItem, artUrl?: string): void {
  if (!ms) return;
  try {
    ms.metadata = makeMetadata(item, artUrl);
    ms.playbackState = "playing";
  } catch {
    // A web view without MediaMetadata support just shows no notification.
  }
}

/** Playing/paused state only — the metadata stays for the current song. */
export function setMediaPlaybackState(ms: MediaSessionLike | null | undefined, playing: boolean): void {
  if (!ms) return;
  try {
    ms.playbackState = playing ? "playing" : "paused";
  } catch {
    // ignore
  }
}

/** Clears the notification: called when playback stops for good. */
export function clearNowPlaying(ms: MediaSessionLike | null | undefined): void {
  if (!ms) return;
  try {
    ms.metadata = null;
    ms.playbackState = "none";
  } catch {
    // ignore
  }
}

/** Wires the notification's transport buttons to the real player
 *  controls. Called once when the audio element is created. */
export function installMediaHandlers(ms: MediaSessionLike | null | undefined, controls: MediaControls): void {
  if (!ms) return;
  const safe = (type: string, fn: (d?: unknown) => void) => {
    try {
      ms.setActionHandler(type, fn);
    } catch {
      // That action is not supported here; the button just won't show.
    }
  };
  safe("play", () => controls.toggle());
  safe("pause", () => controls.toggle());
  safe("previoustrack", () => controls.prev());
  safe("nexttrack", () => controls.next());
  safe("seekto", (d) => {
    const sec = (d as { seekTime?: number } | undefined)?.seekTime;
    if (typeof sec === "number") controls.seek(sec);
  });
}

/** The real MediaSession object, or null where the web view has none. */
export function realMediaSession(): MediaSessionLike | null {
  try {
    if (typeof navigator === "undefined") return null;
    return (navigator.mediaSession as unknown as MediaSessionLike) ?? null;
  } catch {
    return null;
  }
}
