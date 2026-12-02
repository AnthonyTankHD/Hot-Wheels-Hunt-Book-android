// One shared Web Audio tap for the music players: a single AudioContext
// and one MediaElementSource + AnalyserNode per audio element, shared by
// the classic player's skip-silence monitor (App.tsx) and the logo
// visualizer (LogoVisualizer.tsx, fed by the new player's single element
// in player.ts). Creating a second MediaElementSource for the same
// element throws, so every tap goes through here.
//
// Best-effort by design: any failure returns null and playback is
// untouched — the element keeps playing straight to the speakers.
//
// The mute hazard this guards: routing a cross-origin element through
// Web Audio without CORS outputs SILENCE. canTapAudio() refuses such
// elements, so the tap can never mute a song. Same-origin sources
// (local files, blob: URLs) and CORS-anonymous elements (the new
// player's element sets crossOrigin="anonymous"; Deezer's preview CDN
// serves Access-Control-Allow-Origin: *, verified 2026-12-02) are safe.

let ctx: AudioContext | null = null;
const taps = new WeakMap<HTMLAudioElement, AnalyserNode>();

/** True when this source may be tapped without muting it. Pure, tested. */
export function canTapAudio(src: string, crossOrigin: string | null, pageOrigin: string): boolean {
  if (!src) return false;
  let origin: string;
  try {
    origin = new URL(src, pageOrigin).origin;
  } catch {
    return false;
  }
  if (origin === pageOrigin) return true;
  return crossOrigin === "anonymous" || crossOrigin === "use-credentials";
}

/** Returns the element's analyser, creating the shared tap on first use. */
export function ensureAudioTap(audio: HTMLAudioElement | null): AnalyserNode | null {
  if (!audio) return null;
  const hit = taps.get(audio);
  if (hit) {
    if (ctx && ctx.state === "suspended") void ctx.resume();
    return hit;
  }
  if (!canTapAudio(audio.currentSrc || audio.src, audio.crossOrigin, window.location.origin)) return null;
  try {
    const Ctor =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return null;
    ctx ??= new Ctor();
    if (ctx.state === "suspended") void ctx.resume();
    const source = ctx.createMediaElementSource(audio);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 512;
    source.connect(analyser);
    analyser.connect(ctx.destination);
    taps.set(audio, analyser);
    return analyser;
  } catch {
    return null;
  }
}

/** Suspends the shared context (app going to background). */
export function suspendAudioTap(): void {
  if (ctx && ctx.state === "running") void ctx.suspend();
}

/** Whether the shared context is currently running. */
export function isAudioTapRunning(): boolean {
  return ctx !== null && ctx.state === "running";
}
