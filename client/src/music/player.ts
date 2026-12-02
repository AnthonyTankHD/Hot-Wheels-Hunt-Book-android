// One audio engine for the whole app (so music keeps playing while you move
// between tabs). Plays songs on the phone in place, and Deezer songs as
// 30-second previews. Sound still stops when the app leaves the screen;
// that is an app-wide rule in App.tsx.
import { useSyncExternalStore } from "react";
import { askNotifications, getCachedArt, onNotificationAction, playableUrl, requestArt, setBackgroundPlaying } from "./native";
import { getTrack } from "./deezer";
import { getMusicSnapshot, setMeta } from "./store";
import { applyNowPlaying, artworkFor, clearNowPlaying, installMediaHandlers, realMediaSession, setMediaPlaybackState } from "./mediaSession";
import { hwLog, installLifecycleLog } from "./debuglog";

export interface QItem {
  key: string;
  title: string;
  artist: string;
  album?: string;
  localId?: string;
  localUri?: string;
  albumId?: string;
  dzId?: number;
  cover?: string;
  link?: string;
  durationSec?: number;
  previewUrl?: string;
  previewAt?: number;
}

export interface PlayerState {
  queue: QItem[];
  index: number; // position in `queue` of the song in front, -1 when none
  playing: boolean;
  loading: boolean;
  position: number;
  duration: number;
  shuffle: boolean;
  repeat: "off" | "all" | "one";
  rate: number;
  volume: number; // 0..1, persisted; the Now Playing control deck's slider
  sleepAt: number | null;
  error: string;
  nowOpen: boolean;
  preview: boolean; // current song is a 30-second Deezer preview
  bgPlay: boolean; // keep playing when the app is minimized
  /** The native keep-alive service is running right now (v85): true only while backgrounded + playing + bg-play on. */
  keepAlive: boolean;
}

function readBgPref(): boolean {
  try {
    return localStorage.getItem("hw-bg-play") !== "0";
  } catch {
    return true;
  }
}

function readVolume(): number {
  try {
    const v = Number(localStorage.getItem("hw-volume"));
    return Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 1;
  } catch {
    return 1;
  }
}

let state: PlayerState = {
  queue: [],
  index: -1,
  playing: false,
  loading: false,
  position: 0,
  duration: 0,
  shuffle: false,
  repeat: "off",
  rate: 1,
  volume: readVolume(),
  sleepAt: null,
  error: "",
  nowOpen: false,
  preview: false,
  bgPlay: readBgPref(),
  keepAlive: false,
};
const listeners = new Set<() => void>();
function set(patch: Partial<PlayerState>) {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
}
export function usePlayer(): PlayerState {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => state,
  );
}
/**
 * The key of the song in front, for highlighting its row (v78). Unlike
 * usePlayer it never changes on playback ticks: the snapshot is a
 * string that only changes when the queue or the position changes, so
 * the Music screen stops re-rendering 4 times a second while a song
 * plays — which used to rebuild the whole playlist row list each time.
 */
export function useCurrentKey(): string {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => state.queue[state.index]?.key ?? "",
  );
}
export function getPlayerState(): PlayerState {
  return state;
}

/** The player's audio element, if created yet — null before first play. The logo visualizer taps it (audioTap.ts). */
export function getAudioElement(): HTMLAudioElement | null {
  return audio;
}

let audio: HTMLAudioElement | null = null;
let order: number[] = [];
let cursor = 0;
let loadToken = 0;
let lastTick = 0;
let sleepTimer: number | null = null;
let expectedPause = false;
// Cancels the pending cover-art fetch for the media notification (v81):
// the art for the song in front is re-applied when it arrives, and a
// track change cancels the old request so stale art never lands.
let artCancel: (() => void) | null = null;

function ensureAudio(): HTMLAudioElement {
  if (audio) return audio;
  const a = document.createElement("audio");
  a.preload = "auto";
  // CORS-anonymous so the logo visualizer's shared Web Audio tap
  // (audioTap.ts) can read the song without muting it. Every source
  // this element loads is safe for it: local songs come through
  // Capacitor's same-origin file URLs, and Deezer's preview CDN serves
  // Access-Control-Allow-Origin: * (verified 2026-12-02).
  a.crossOrigin = "anonymous";
  a.volume = state.volume;
  a.style.display = "none";
  a.setAttribute("data-keep-playing", state.bgPlay ? "true" : "false");
  document.body.appendChild(a); // in the page, so the app-wide "pause everything" rule reaches it
  installLifecycleLog();
  installVisibilitySync();
  // Every pause is logged with who asked for it, so a song that stops by
  // itself can be traced (Full player > Log).
  const rawPause = a.pause.bind(a);
  a.pause = () => {
    expectedPause = true;
    const who = (new Error().stack ?? "").split("\n").slice(2, 4).map((l) => l.trim().replace(/^at /, "").replace(/https?:\/\/[^/]+\//g, "")).join(" < ");
    hwLog(`pause() asked by: ${who || "unknown"}`);
    rawPause();
  };
  const snapA = () => `t=${a.currentTime.toFixed(1)}/${Number.isFinite(a.duration) ? a.duration.toFixed(1) : "?"} ready=${a.readyState} net=${a.networkState}`;
  for (const ev of ["stalled", "waiting", "emptied", "abort", "suspend"] as const) {
    a.addEventListener(ev, () => hwLog(`audio ${ev} (${snapA()})`));
  }
  a.addEventListener("timeupdate", () => {
    const now = Date.now();
    if (now - lastTick < 250) return;
    lastTick = now;
    set({ position: a.currentTime });
  });
  a.addEventListener("durationchange", () => set({ duration: Number.isFinite(a.duration) ? a.duration : 0 }));
  a.addEventListener("play", () => {
    hwLog(`audio play (${snapA()})`);
    set({ playing: true });
    setMediaPlaybackState(realMediaSession(), true);
    syncBackground();
  });
  a.addEventListener("pause", () => {
    const asked = expectedPause;
    expectedPause = false;
    hwLog(`audio pause event (${snapA()}) ${asked ? "asked by the app" : a.ended ? "end of song" : "NOT asked by the app"}`);
    set({ playing: false });
    setMediaPlaybackState(realMediaSession(), false);
    if (!asked && !a.ended) {
      set({ error: "Paused by Android (see Log in the full player)." });
    }
    // Paused means nothing to keep alive — the native service stops
    // with the music (v85: it only ever runs while playing).
    setNativeKeepAlive(false);
  });
  a.addEventListener("playing", () => set({ loading: false, error: "" }));
  a.addEventListener("waiting", () => set({ loading: true }));
  a.addEventListener("ended", () => {
    hwLog(`audio ended (${snapA()})`);
    // A full play (v81): the song reached the end. This is what the
    // Most played smart card counts — never a load, never a skip.
    const done = state.queue[state.index];
    if (done?.localId) {
      const m = getMusicSnapshot().meta[done.localId];
      setMeta(done.localId, { fullPlays: (m?.fullPlays ?? 0) + 1, lastPlayed: Date.now() });
    }
    advance(true);
  });
  a.addEventListener("error", () => {
    if (!a.getAttribute("src")) return;
    hwLog(`audio error code=${a.error?.code ?? "?"} ${a.error?.message ?? ""} (${snapA()})`);
    set({ loading: false, playing: false, error: "That song could not be played." });
    window.setTimeout(() => {
      if (state.error && state.queue.length > 1) advance(true);
    }, 1200);
  });
  audio = a;
  setupMediaSession();
  onNotificationAction((act) => {
    hwLog(`notification button: ${act}`);
    if (act === "prev") prev();
    else if (act === "next") next();
    else if (act === "toggle") toggle();
  });
  return a;
}

function shuffled(n: number, first: number): number[] {
  const rest = Array.from({ length: n }, (_, i) => i).filter((i) => i !== first);
  for (let i = rest.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [rest[i], rest[j]] = [rest[j]!, rest[i]!];
  }
  return first >= 0 ? [first, ...rest] : rest;
}
function buildOrder(startIndex: number) {
  const n = state.queue.length;
  order = state.shuffle ? shuffled(n, startIndex) : Array.from({ length: n }, (_, i) => i);
  cursor = state.shuffle ? 0 : Math.max(0, startIndex);
}

async function load(autoplay = true) {
  const item = state.queue[order[cursor] ?? -1];
  if (!item) return;
  const a = ensureAudio();
  const token = ++loadToken;
  set({ index: order[cursor]!, loading: true, error: "", position: 0, duration: item.durationSec ?? 0 });
  try {
    let src = "";
    let preview = false;
    if (item.localUri) {
      src = playableUrl(item.localUri);
    } else if (item.dzId) {
      preview = true;
      let url = item.previewUrl;
      if (!url || Date.now() - (item.previewAt ?? 0) > 10 * 60 * 1000) {
        const fresh = await getTrack(item.dzId);
        url = fresh.preview;
        item.previewUrl = url;
        item.previewAt = Date.now();
      }
      if (!url) throw new Error("Deezer has no preview for this song. Open it in Deezer instead.");
      src = url;
    } else {
      throw new Error("Nothing to play.");
    }
    if (token !== loadToken) return;
    hwLog(`load: ${item.title} <- ${src.slice(0, 90)}`);
    a.src = src;
    a.playbackRate = state.rate;
    set({ preview });
    // Media notification (v81): the system draws the art + title +
    // artist + transport controls from this metadata. Art is the song's
    // Deezer cover when it has one, else the embedded picture the app
    // already resolved for that phone song; when neither is ready yet,
    // the art is applied when it arrives, if the song is still in front.
    const ms = realMediaSession();
    const cached = item.localId ? getCachedArt({ id: item.localId }) : undefined;
    applyNowPlaying(ms, item, artworkFor(item, cached ?? null));
    if (item.localId && item.localUri && !item.cover && !cached) {
      artCancel?.();
      artCancel = requestArt({ uri: item.localUri, id: item.localId }, (url) => {
        if (!url) return;
        if (state.queue[state.index]?.key !== item.key) return;
        applyNowPlaying(realMediaSession(), item, url);
      });
    }
    if (!a.paused) syncBackground();
    if (item.localId) {
      const m = getMusicSnapshot().meta[item.localId];
      setMeta(item.localId, { plays: (m?.plays ?? 0) + 1, lastPlayed: Date.now() });
    }
    if (autoplay && state.bgPlay && !askedNotif) {
      // Android 13+ asks about notifications once. Ask before the song starts
      // so the question never interrupts it.
      askedNotif = true;
      hwLog("asking for notification permission");
      await askNotifications();
      hwLog("notification question finished");
      if (token !== loadToken) return;
    }
    if (autoplay) await a.play();
  } catch (e) {
    if (token !== loadToken) return;
    set({ loading: false, playing: false, error: e instanceof Error ? e.message : "That song could not be played." });
  }
}

function advance(auto: boolean) {
  if (state.queue.length === 0) return;
  if (auto && state.repeat === "one") {
    const a = ensureAudio();
    a.currentTime = 0;
    void a.play().catch(() => {});
    return;
  }
  if (cursor + 1 < order.length) {
    cursor += 1;
    void load();
    return;
  }
  if (state.repeat === "all") {
    if (state.shuffle) buildOrder(-1);
    else cursor = 0;
    void load();
    return;
  }
  // end of the queue
  const a = ensureAudio();
  a.pause();
  a.currentTime = 0;
  set({ playing: false, position: 0 });
}

// ---- public controls ----
export function playQueue(items: QItem[], startIndex: number) {
  if (items.length === 0) return;
  state = { ...state, queue: items };
  buildOrder(Math.min(Math.max(0, startIndex), items.length - 1));
  void load();
}
export function toggle() {
  const a = ensureAudio();
  if (state.index < 0) return;
  if (a.paused) {
    if (!a.getAttribute("src")) void load();
    else void a.play().catch(() => {});
  } else a.pause();
}
export function next() {
  advance(false);
}
export function prev() {
  const a = ensureAudio();
  if (a.currentTime > 3 || cursor === 0) {
    a.currentTime = 0;
    return;
  }
  cursor -= 1;
  void load();
}
export function seek(sec: number) {
  const a = ensureAudio();
  if (Number.isFinite(sec)) {
    a.currentTime = Math.max(0, sec);
    set({ position: a.currentTime });
  }
}
export function setRate(rate: number) {
  const a = ensureAudio();
  a.playbackRate = rate;
  set({ rate });
}
export function setVolume(v: number) {
  const clamped = Math.min(1, Math.max(0, v));
  if (audio) audio.volume = clamped;
  try {
    localStorage.setItem("hw-volume", String(clamped));
  } catch {
    // not saved
  }
  set({ volume: clamped });
}
export function setShuffle(on: boolean) {
  state = { ...state, shuffle: on };
  if (state.index >= 0) buildOrder(state.index);
  set({ shuffle: on });
}
export function cycleRepeat() {
  set({ repeat: state.repeat === "off" ? "all" : state.repeat === "all" ? "one" : "off" });
}
export function jumpTo(queueIndex: number) {
  const at = order.indexOf(queueIndex);
  if (at < 0) return;
  cursor = at;
  void load();
}
export function enqueue(item: QItem, playNext = false) {
  if (state.queue.length === 0) {
    playQueue([item], 0);
    return;
  }
  const queue = [...state.queue, item];
  const qi = queue.length - 1;
  state = { ...state, queue };
  if (playNext) order.splice(cursor + 1, 0, qi);
  else order.push(qi);
  set({ queue });
}
export function removeAt(queueIndex: number) {
  if (queueIndex === state.index) return;
  const queue = state.queue.filter((_, i) => i !== queueIndex);
  order = order.filter((i) => i !== queueIndex).map((i) => (i > queueIndex ? i - 1 : i));
  const index = state.index > queueIndex ? state.index - 1 : state.index;
  cursor = Math.max(0, order.indexOf(index));
  set({ queue, index });
}
export function stopAll() {
  loadToken += 1;
  artCancel?.();
  artCancel = null;
  if (audio) {
    audio.pause();
    audio.removeAttribute("src");
    audio.load();
  }
  order = [];
  cursor = 0;
  set({ queue: [], index: -1, playing: false, loading: false, position: 0, duration: 0, error: "", nowOpen: false, preview: false });
  // The notification goes away with the music (v81).
  clearNowPlaying(realMediaSession());
  setNativeKeepAlive(false);
}
export function openNow(open: boolean) {
  set({ nowOpen: open });
}
export function setSleep(minutes: number | null) {
  if (sleepTimer) window.clearTimeout(sleepTimer);
  sleepTimer = null;
  if (!minutes) {
    set({ sleepAt: null });
    return;
  }
  const at = Date.now() + minutes * 60_000;
  set({ sleepAt: at });
  sleepTimer = window.setTimeout(() => {
    sleepTimer = null;
    if (audio) audio.pause();
    set({ sleepAt: null });
  }, minutes * 60_000);
}

// ---- lock screen / notification controls where the web view supports them ----
// The Android media notification (v81) comes from the Media Session API:
// the system renders the art + title + artist + transport controls from
// the metadata below, in the notification shade and on the lock screen.
// No native code — the native keep-alive notification (title/artist +
// buttons, no art) is the background-only one: it runs ONLY while the
// app is actually backgrounded (v85), so in the foreground there is
// just the one Media Session notification, and in the background the
// native service is what keeps the audio alive.
function setupMediaSession() {
  installMediaHandlers(realMediaSession(), { toggle, prev, next, seek });
}

/** The play order (indices into the queue). */
export function getOrder(): number[] {
  return order;
}


// ---- keep playing when the app is minimized ----
let askedNotif = false;
// Whether the native keep-alive service was last asked to run, and for
// which song — so a repeated sync for the same song does not re-start
// the service, and a track change while backgrounded updates its
// title/artist instead of leaving the old song on the notification.
let nativeKeepAlive = false;
let keepAliveTitle = "";
let keepAliveArtist = "";

/**
 * The native keep-alive service runs only when ALL four hold (v85):
 * bg-play is on, a song is in front, it is actually playing, and the
 * app is actually backgrounded (document.hidden). In the foreground
 * the Media Session notification (v81, with art) is the only one, so
 * there is no duplicate; in the background the native service is what
 * keeps the audio alive, so it MUST be running there.
 */
export function shouldRunKeepAlive(bgPlay: boolean, hasSong: boolean, playing: boolean, hidden: boolean): boolean {
  return bgPlay && hasSong && playing && hidden;
}

/** Starts/stops the native service, tracking the state in PlayerState.keepAlive so it is observable (Diagnostics, tests). */
function setNativeKeepAlive(on: boolean, title = "", artist = ""): void {
  if (on === nativeKeepAlive && (!on || (title === keepAliveTitle && artist === keepAliveArtist))) return;
  nativeKeepAlive = on;
  keepAliveTitle = on ? title : "";
  keepAliveArtist = on ? artist : "";
  set({ keepAlive: on });
  void setBackgroundPlaying(on, title, artist);
}

function syncBackground() {
  if (!audio) return;
  audio.setAttribute("data-keep-playing", state.bgPlay ? "true" : "false");
  const item = state.queue[state.index];
  const hidden = typeof document !== "undefined" && document.hidden;
  if (shouldRunKeepAlive(state.bgPlay, !!item, !audio.paused, hidden)) {
    if (!askedNotif) {
      askedNotif = true;
      void askNotifications();
    }
    setNativeKeepAlive(true, item!.title, item!.artist);
  } else {
    setNativeKeepAlive(false);
  }
}

// The visibility flip is what starts/stops the native service (v85):
// foreground -> background starts it when a song is playing (that is
// what keeps audio alive out of sight), background -> foreground stops
// it, leaving only the Media Session notification. App.tsx's own
// pauseAllMedia net leaves the music element playing when bg-play is
// on, so by the time this fires the audio is still going and the
// service has something to keep alive. pagehide covers the unload
// case, where the page is going away for good.
let visibilityInstalled = false;
function installVisibilitySync() {
  if (visibilityInstalled || typeof document === "undefined") return;
  visibilityInstalled = true;
  document.addEventListener("visibilitychange", () => syncBackground());
  window.addEventListener("pagehide", () => syncBackground());
}
export function setBackgroundPref(on: boolean) {
  try {
    localStorage.setItem("hw-bg-play", on ? "1" : "0");
  } catch {
    // not saved
  }
  set({ bgPlay: on });
  if (audio) {
    if (!audio.paused) syncBackground();
    else audio.setAttribute("data-keep-playing", on ? "true" : "false");
  }
}
