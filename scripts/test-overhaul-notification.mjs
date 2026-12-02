// Harness for the v85 duplicate-notification fix (client/src/music/
// player.ts): the native MusicKeepAliveService runs ONLY while the app
// is actually backgrounded with music playing, so in the foreground
// the Media Session notification (v81, with art) is the only one, and
// in the background the native service is what keeps audio alive.
// The native plugin cannot run in this VM, so the harness stubs the
// DOM + a fake <audio> element and drives the real player module; the
// service state is read back through PlayerState.keepAlive, which the
// player updates whenever it starts/stops the service. The fake
// document stands in for the real page (App.tsx's pauseAllMedia net
// leaves the music element playing when bg-play is on, so hiding here
// does not pause the fake audio, exactly like the app). Pure gate
// function + source wiring — no phone, no network. Exits non-zero if
// any check fails.
//
//   bun scripts/test-overhaul-notification.mjs

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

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
const tick = (ms = 10) => new Promise((r) => setTimeout(r, ms));

// --- stubbed DOM ------------------------------------------------------
const lsStore = new Map();
globalThis.localStorage = {
  getItem: (k) => (lsStore.has(k) ? lsStore.get(k) : null),
  setItem: (k, v) => lsStore.set(k, String(v)),
  removeItem: (k) => lsStore.delete(k),
};

class FakeAudio {
  constructor() {
    this._listeners = new Map();
    this.paused = true;
    this.currentTime = 0;
    this.duration = NaN;
    this.readyState = 0;
    this.networkState = 0;
    this.volume = 1;
    this.playbackRate = 1;
    this._src = "";
    this._attrs = new Map();
    this.style = {};
    this.error = null;
    this.ended = false;
  }
  addEventListener(t, cb) {
    if (!this._listeners.has(t)) this._listeners.set(t, []);
    this._listeners.get(t).push(cb);
  }
  removeEventListener() {}
  dispatch(t) {
    for (const cb of this._listeners.get(t) ?? []) cb();
  }
  setAttribute(k, v) { this._attrs.set(k, String(v)); }
  getAttribute(k) { return this._attrs.get(k) ?? null; }
  removeAttribute(k) { this._attrs.delete(k); }
  set src(v) { this._src = v; }
  get src() { return this._src; }
  play() {
    this.paused = false;
    this.dispatch("play");
    this.dispatch("playing");
    return Promise.resolve();
  }
  pause() {
    this.paused = true;
    this.dispatch("pause");
  }
  load() {}
}

let hidden = false;
const docListeners = new Map();
const winListeners = new Map();
globalThis.document = {
  get hidden() { return hidden; },
  visibilityState: "visible",
  createElement: (tag) => (tag === "audio" ? new FakeAudio() : { style: {}, setAttribute() {} }),
  body: { appendChild() {} },
  documentElement: { hasAttribute: () => false, setAttribute() {}, removeAttribute() {} },
  addEventListener: (t, cb) => {
    if (!docListeners.has(t)) docListeners.set(t, []);
    docListeners.get(t).push(cb);
  },
  removeEventListener() {},
  hasFocus: () => true,
};
globalThis.window = {
  addEventListener: (t, cb) => {
    if (!winListeners.has(t)) winListeners.set(t, []);
    winListeners.get(t).push(cb);
  },
  removeEventListener() {},
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (id) => clearTimeout(id),
};
const mediaSession = { metadata: null, playbackState: "none", handlers: {}, setActionHandler(t, fn) { this.handlers[t] = fn; } };
globalThis.navigator = { mediaSession };

const fireDoc = (t) => { for (const cb of docListeners.get(t) ?? []) cb(); };
const fireWin = (t) => { for (const cb of winListeners.get(t) ?? []) cb(); };
const setHidden = (v) => {
  hidden = v;
  globalThis.document.visibilityState = v ? "hidden" : "visible";
};

const player = await import("../client/src/music/player.ts?harness=overhaul-notif");
const SONG = { key: "k1", title: "Test Song", artist: "Tester", localUri: "content://x/1" };

// --- 1. the gate: all four conditions must hold -----------------------
console.log("shouldRunKeepAlive gate");
const gate = player.shouldRunKeepAlive;
check("backgrounded + playing + bg-play + song -> run", gate(true, true, true, true) === true);
check("foreground -> no run", gate(true, true, true, false) === false);
check("bg-play off -> no run", gate(false, true, true, true) === false);
check("paused -> no run", gate(true, true, false, true) === false);
check("no song in front -> no run", gate(true, false, true, true) === false);
check("everything off -> no run", gate(false, false, false, false) === false);

// --- 2. foreground play: Media Session only, no native service --------
console.log("foreground play");
player.playQueue([SONG], 0);
await tick();
await tick();
check("song is playing", player.getPlayerState().playing === true);
check("native service does NOT start in the foreground", player.getPlayerState().keepAlive === false);
check(
  "Media Session metadata is set (title/artist)",
  mediaSession.metadata?.title === "Test Song" && mediaSession.metadata?.artist === "Tester",
  JSON.stringify(mediaSession.metadata),
);
check("Media Session playback state is playing", mediaSession.playbackState === "playing");
check(
  "Media Session transport handlers are installed",
  ["play", "pause", "previoustrack", "nexttrack", "seekto"].every((t) => typeof mediaSession.handlers[t] === "function"),
);

// --- 3. transitions: foreground -> background -> foreground ------------
console.log("visibility transitions");
setHidden(true);
fireDoc("visibilitychange");
await tick();
check("backgrounded + playing -> native service starts", player.getPlayerState().keepAlive === true);
check("Media Session metadata survives backgrounding", mediaSession.metadata?.title === "Test Song");
setHidden(false);
fireDoc("visibilitychange");
await tick();
check("foregrounded -> native service stops", player.getPlayerState().keepAlive === false);
check("Media Session metadata survives the return to foreground", mediaSession.metadata?.title === "Test Song");
check("Media Session still says playing after the return", mediaSession.playbackState === "playing");
// Once more, to show the flip is repeatable and not a one-shot.
setHidden(true);
fireDoc("visibilitychange");
await tick();
check("backgrounded again -> native service starts again", player.getPlayerState().keepAlive === true);
setHidden(false);
fireDoc("visibilitychange");
await tick();
check("foregrounded again -> native service stops again", player.getPlayerState().keepAlive === false);
// pagehide while backgrounded keeps it running (unload path still syncs).
setHidden(true);
fireDoc("visibilitychange");
await tick();
fireWin("pagehide");
await tick();
check("pagehide while backgrounded leaves the service running", player.getPlayerState().keepAlive === true);
setHidden(false);
fireDoc("visibilitychange");
await tick();

// --- 4. bg-play off: the service never starts -------------------------
console.log("bg-play off");
player.setBackgroundPref(false);
await tick();
check("turning bg-play off while backgrounded stops the service", player.getPlayerState().keepAlive === false);
setHidden(true);
fireDoc("visibilitychange");
await tick();
check("bg-play off + backgrounded + playing -> service stays stopped", player.getPlayerState().keepAlive === false);
check("song keeps playing with bg-play off (pref only gates the service)", player.getPlayerState().playing === true);
// Turning it back on while still backgrounded restarts the service.
player.setBackgroundPref(true);
await tick();
check("turning bg-play back on while backgrounded restarts the service", player.getPlayerState().keepAlive === true);
setHidden(false);
fireDoc("visibilitychange");
await tick();
check("foregrounded -> service stops again", player.getPlayerState().keepAlive === false);

// --- 5. pause / stop: the service stops with the music -----------------
console.log("pause and stop");
setHidden(true);
fireDoc("visibilitychange");
await tick();
check("backgrounded for the pause check", player.getPlayerState().keepAlive === true);
player.toggle(); // pauses the fake audio
await tick();
check("pausing while backgrounded stops the service", player.getPlayerState().keepAlive === false);
check("song is paused", player.getPlayerState().playing === false);
player.toggle(); // plays again
await tick();
await tick();
check("playing again in the background restarts the service", player.getPlayerState().keepAlive === true);
player.stopAll();
await tick();
check("stopAll stops the service", player.getPlayerState().keepAlive === false);
check("stopAll clears the Media Session metadata", mediaSession.metadata === null && mediaSession.playbackState === "none");

// --- 6. source wiring ---------------------------------------------------
console.log("source wiring");
const src = read(["client", "src", "music", "player.ts"]);
check("syncBackground gates on document.hidden", has(src, "document.hidden"));
check("syncBackground uses the shouldRunKeepAlive gate", has(src, "shouldRunKeepAlive(state.bgPlay"));
check("a visibilitychange listener re-syncs the service", has(src, 'document.addEventListener("visibilitychange", () => syncBackground())'));
check("the pause path stops the native service", has(src, "setNativeKeepAlive(false)") && has(src, "Paused means nothing to keep alive"));
check("stopAll stops the native service", (() => {
  const fn = src.slice(src.indexOf("export function stopAll()"));
  return has(fn.slice(0, fn.indexOf("\n}\n")), "setNativeKeepAlive(false)");
})());
check(
  "setBackgroundPlaying(true) is only reached through the gated helper",
  !has(src, "setBackgroundPlaying(true") && has(src, "void setBackgroundPlaying(on, title, artist)"),
);
check("the player does not touch the scan keep-alive service", !has(src, "scan-keep-alive") && !has(src, "ScanKeepAlive"));
check("Media Session calls are untouched (apply / state / clear)", has(src, "applyNowPlaying(") && has(src, "setMediaPlaybackState(") && has(src, "clearNowPlaying("));
const ms = read(["client", "src", "music", "mediaSession.ts"]);
check("mediaSession.ts still drives the notification from metadata", has(ms, "applyNowPlaying") && has(ms, "ms.metadata = makeMetadata(item, artUrl)"));
check("the old 'runs alongside it' comment is gone", !has(src, "still runs alongside it for background playback"));

// --- summary --------------------------------------------------------------
console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) {
  console.log(`failed: ${failures.join(", ")}`);
  process.exit(1);
}
