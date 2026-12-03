// Harness for the Hot Wheels logo audio visualizer + playback toggle
// (client/src/music/LogoVisualizer.tsx, audioTap.ts, MiniPlayer.tsx).
// Checks the pure tap/bass helpers and the source wiring — no phone,
// no network, no audio. Exits non-zero if any check fails.
//
//   bun scripts/test-visualizer.mjs

import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { canTapAudio } from "../client/src/music/audioTap.ts";
import { bassLevel, flameColorAt, spectrumFlicker, SPECTRUM_BAR_COUNT } from "../client/src/music/LogoVisualizer.tsx";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const at = (...p) => join(root, ...p);
const read = (...p) => readFileSync(at(...p), "utf8");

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

// --- pure helpers: bass level -----------------------------------------
console.log("bassLevel");
check("silence is 0", bassLevel(new Uint8Array(256)) === 0);
check("empty data is 0", bassLevel(new Uint8Array(0)) === 0);
check("full low bins is 1", bassLevel(new Uint8Array([255, 255, 255, 255, 255, 255])) === 1);
check(
  "half low bins is ~0.5",
  Math.abs(bassLevel(new Uint8Array([128, 128, 128, 128, 128, 128])) - 128 / 255) < 0.001,
);
check(
  "only high bins set is ~0 (bass reads the lowest bins)",
  bassLevel(new Uint8Array([0, 0, 0, 0, 0, 0, 255, 255, 255])) < 0.01,
);

// --- pure helpers: flame Spectrum ---------------------------------------
console.log("flame Spectrum");
check("flame base is deep red", flameColorAt(0) === "rgb(168, 0, 0)");
check("flame mid is orange", flameColorAt(0.45) === "rgb(255, 90, 0)");
check("flame upper is yellow", flameColorAt(0.8) === "rgb(255, 212, 0)");
check("flame tip is near-white", flameColorAt(1) === "rgb(255, 246, 200)");
check("flame clamps below 0", flameColorAt(-1) === flameColorAt(0));
check("flame clamps above 1", flameColorAt(2) === flameColorAt(1));
check("flame mid-point is between red and orange", flameColorAt(0.2).startsWith("rgb(2"));
let flickerOk = true;
for (let t = 0; t < 20; t++) {
  for (let i = 0; i < SPECTRUM_BAR_COUNT; i++) {
    const f = spectrumFlicker(t * 0.37, i);
    if (!(f >= 0.76 && f <= 1.0)) flickerOk = false;
  }
}
check("flicker stays in 0.76..1", flickerOk);
check("flicker varies with time", spectrumFlicker(0, 0) !== spectrumFlicker(0.5, 0));
check("Spectrum ring has 72 bars", SPECTRUM_BAR_COUNT === 72);
console.log("canTapAudio");
check("same-origin local file may be tapped", canTapAudio("https://localhost/_capacitor_file_/song.mp3", null, "https://localhost"));
check("blob URL may be tapped", canTapAudio("blob:https://localhost/abc", null, "https://localhost"));
check(
  "cross-origin + anonymous may be tapped (Deezer preview)",
  canTapAudio("https://cdnt-preview.dzcdn.net/api/1/x.mp3", "anonymous", "https://localhost"),
);
check(
  "cross-origin without CORS is refused (would mute)",
  !canTapAudio("https://example.com/song.mp3", null, "https://localhost"),
);
check(
  "cross-origin with empty crossOrigin is refused",
  !canTapAudio("https://example.com/song.mp3", "", "https://localhost"),
);
check("empty src is refused", !canTapAudio("", null, "https://localhost"));
check("garbage src is refused", !canTapAudio("http://[::1", null, "https://localhost"));

// --- source wiring ------------------------------------------------------
console.log("wiring");
const mini = read("client", "src", "music", "MiniPlayer.tsx");
const viz = read("client", "src", "music", "LogoVisualizer.tsx");
const tap = read("client", "src", "music", "audioTap.ts");
const player = read("client", "src", "music", "player.ts");
const appTsx = read("client", "src", "App.tsx");
const css = read("client", "src", "music", "music.css");
const ui = read("client", "src", "music", "ui.tsx");

check("MiniPlayer imports LogoVisualizer", has(mini, 'from "./LogoVisualizer"'));
check("MiniPlayer imports the shared tap", has(mini, 'from "./audioTap"'));
check("MiniPlayer imports getAudioElement", has(mini, "getAudioElement"));
check('toggle offers "Cover Art"', has(mini, "Cover Art"));
check('toggle offers "Show audio visualizer in playback"', has(mini, "Show audio visualizer in playback"));
check('cover stage has no "Tap to switch" hint pill', !has(mini, "Tap to switch to Visualizer") && !has(mini, "np-stage-hint"));
check("stage defaults to Cover Art", has(mini, 'useState<"cover" | "visualizer">("cover")'));
check("stage tap flips to visualizer", has(mini, 'onClick={() => setStage("visualizer")}'));
check("stage tap flips back to cover", has(mini, 'onClick={() => setStage("cover")}'));
check("visualizer gets the live analyser", has(mini, "ensureAudioTap(getAudioElement())"));
check("visualizer gets the playing state", has(mini, "playing={p.playing}"));
check("visualizer mode defaults to Spectrum", has(mini, 'useState<VizMode>("spectrum")'));
check("flame Spectrum ring drawn from frequency data", has(viz, "SPECTRUM_BAR_COUNT") && has(viz, "flameColorAt"));
check("Spectrum ring flickers like flames", has(viz, "spectrumFlicker"));
check("Spectrum ring has ember dots on the biggest peaks", has(viz, "Ember dot"));
check("Spectrum stage is near-black", has(css, ".np-viz-stage-spectrum") && has(css, "background: #050505"));
check("no rainbow strip anywhere in the visualizer", !has(viz, "rainbow") && !has(mini, "rainbow") && !has(css, "rainbow"));
check("flame-logo placeholder on no cover", has(mini, "np-art-logo"));

check("visualizer renders the flame logo", has(viz, "hot-wheels-logo.png"));
check("visualizer has Spectrum / Bars / Wave / Off", has(viz, '"spectrum"') && has(viz, '"bars"') && has(viz, '"wave"') && has(viz, '"off"'));
check("visualizer has no Preview badge (no longer a preview)", !has(viz, "★ Preview") && !has(viz, "np-viz-badge"));
check('visualizer idles with the "Press Play" hint', has(viz, "Press Play — the logo dances to your music"));
check("visualizer reads frequency data for bars", has(viz, "getByteFrequencyData"));
check("visualizer reads time-domain data for wave", has(viz, "getByteTimeDomainData"));
check("visualizer draws the wave yellow", has(viz, '"#ffd400"'));
check("visualizer respects prefers-reduced-motion", has(viz, "prefers-reduced-motion"));
check("visualizer pulses the logo with the bass", has(viz, "bassLevel(freq)"));
check("Off collapses the stage", has(viz, 'mode !== "off"'));

check("tap module exports ensureAudioTap", has(tap, "export function ensureAudioTap"));
check("tap module exports suspendAudioTap", has(tap, "export function suspendAudioTap"));
check("tap module exports isAudioTapRunning", has(tap, "export function isAudioTapRunning"));
check("tap uses one source per element (WeakMap)", has(tap, "WeakMap<HTMLAudioElement, AnalyserNode>"));
check("tap connects analyser to destination (music stays audible)", has(tap, "analyser.connect(ctx.destination)"));

check("player exports getAudioElement", has(player, "export function getAudioElement"));
check("player element is CORS-anonymous for the tap", has(player, 'a.crossOrigin = "anonymous"'));

check("classic player routes silence through the shared tap", has(appTsx, "ensureAudioTap(audio)"));
check("classic player suspends the shared tap on background", has(appTsx, "suspendAudioTap()"));
check("classic player checks the shared tap is running", has(appTsx, "isAudioTapRunning()"));
check("classic MusicView untouched by the visualizer (no LogoVisualizer import)", !has(appTsx, "LogoVisualizer"));

check("ArtImg takes a fallback placeholder", has(ui, "fallback?: ReactNode"));

check("Beat That! badge by the Music title", has(read("client", "src", "music", "MusicHub.tsx"), "Beat That!") && has(css, ".mh-beatthat"));
check("checkered start-line strip over a flame line on the Now Playing sheet", has(mini, "np-checker") && has(css, ".np-checker") && has(css, "repeating-conic-gradient"));
check("seek + transport + volume grouped in one control deck", has(mini, "np-deck") && has(css, ".np-deck"));
check("volume slider in the deck", has(mini, 'aria-label="Volume"') && has(player, "export function setVolume"));
check("player state carries volume", has(player, "volume: number"));
check("playlist is its own headed section with a song count", has(mini, "np-queue-head") && has(mini, "Up Next"));
check("orange track edge marks the playing row", has(css, "border-left: 4px solid #ff7a00"));

check("music.css has the stage toggle", has(css, ".np-stage-toggle"));
check("music.css has the stage", has(css, ".np-stage {"));
check("music.css has the visualizer stage", has(css, ".np-viz-stage"));
check("music.css has the visualizer modes", has(css, ".np-viz-modes"));
check("music.css has no Preview badge rule", !has(css, ".np-viz-badge"));
check("music.css has no stage-hint rule", !has(css, ".np-stage-hint"));
check('no "Logo Visualizer" header row above the stage', !has(mini, "Logo Visualizer") && !has(viz, "Logo Visualizer"));

// --- carry-over --------------------------------------------------------
console.log("carry-over");
const stamp = read("client", "src", "build-stamp.ts");
check('stamp is v91-2026-12-02-complete-edition-chunks-5-7-variant-nav', stamp.includes('"v91-2026-12-02-complete-edition-chunks-5-7-variant-nav"'));
check("shell is 7 (native plugin changed in v78)", /SHELL_VERSION = 7/.test(stamp));
check('"Bruh Nice Try but you need the Real Casting" still present', has(read("client", "src", "recognition", "model.ts"), "Bruh Nice Try but you need the Real Casting") && has(read("client", "src", "recognition", "RecognitionView.tsx"), "RECOGNITION_WARNING_HEADLINE"));
check('"Edit my rankings" still present', has(appTsx, "Edit my rankings"));
check("recognition model files present", existsSync(at("client", "src", "recognition", "model", "model.json")) && existsSync(at("client", "src", "recognition", "model", "group1-shard1of1.bin")));
check("0 TcgView refs in App.tsx", (appTsx.match(/TcgView/g) ?? []).length === 0);
check("no functions/ in the client bundle path", !has(mini, "functions/"));

console.log(`\n${pass} passed, ${fail} failed${fail ? ` — ${failures.join("; ")}` : ""}`);
process.exit(fail ? 1 : 0);
