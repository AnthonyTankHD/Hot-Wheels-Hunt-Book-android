// Hot Wheels logo audio visualizer: the flame logo over flame bars that
// move to the song actually playing, read through the shared Web Audio
// tap (audioTap.ts) on the player's audio element. The tap is a shared
// analyser -> destination, so the music stays audible. Local songs and
// Deezer previews alike flow through the same element, so both dance.
//
// Paused (or no tap yet): low resting bars and the logo at rest, with a
// "Press Play" hint. Off collapses the stage (only the style switcher
// stays) while the song keeps playing. prefers-reduced-motion freezes
// the animation to a single still frame.
import { useEffect, useRef, useState } from "react";
import logoImg from "../assets/hot-wheels-logo.png";

export type VizMode = "spectrum" | "bars" | "wave" | "off";

const BAR_COUNT = 48;
export const SPECTRUM_BAR_COUNT = 72;

/**
 * Flame colour stops for the Spectrum ring: deep red at the base of each
 * bar, orange through the middle, yellow, then near-white at the tip of
 * the tallest bars. Pure, tested.
 */
const FLAME_STOPS: [number, [number, number, number]][] = [
  [0, [168, 0, 0]],
  [0.45, [255, 90, 0]],
  [0.8, [255, 212, 0]],
  [1, [255, 246, 200]],
];

export function flameColorAt(t: number): string {
  const x = Math.min(1, Math.max(0, t));
  for (let i = 1; i < FLAME_STOPS.length; i++) {
    const [t1, c1] = FLAME_STOPS[i]!;
    if (x <= t1) {
      const [t0, c0] = FLAME_STOPS[i - 1]!;
      const f = (x - t0) / (t1 - t0);
      const r = Math.round(c0[0] + (c1[0] - c0[0]) * f);
      const g = Math.round(c0[1] + (c1[1] - c0[1]) * f);
      const b = Math.round(c0[2] + (c1[2] - c0[2]) * f);
      return `rgb(${r}, ${g}, ${b})`;
    }
  }
  const [, c] = FLAME_STOPS[FLAME_STOPS.length - 1]!;
  return `rgb(${c[0]}, ${c[1]}, ${c[2]})`;
}

/**
 * Flicker factor 0.76..1 so the Spectrum bar tips waver like real
 * flames. Pure, tested.
 */
export function spectrumFlicker(timeSec: number, i: number): number {
  return 0.88 + 0.12 * Math.sin(timeSec * 9 + i * 2.3);
}

/** Bass level 0..1 from frequency data: mean of the lowest bins. Pure, tested. */
export function bassLevel(freq: Uint8Array): number {
  const n = Math.min(6, freq.length);
  if (n === 0) return 0;
  let sum = 0;
  for (let i = 0; i < n; i++) sum += freq[i] ?? 0;
  return sum / n / 255;
}

function drawIdleSpectrum(canvas: HTMLCanvasElement, logo: HTMLImageElement | null): void {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const { width: w, height: h } = canvas;
  ctx.clearRect(0, 0, w, h);
  const cx = w / 2;
  const cy = h / 2;
  const r0 = w * 0.3;
  const maxLen = w * 0.48 - r0;
  ctx.lineCap = "round";
  for (let i = 0; i < SPECTRUM_BAR_COUNT; i++) {
    const angle = (i / SPECTRUM_BAR_COUNT) * Math.PI * 2 - Math.PI / 2;
    const len = maxLen * (0.05 + 0.05 * Math.sin(i * 0.7));
    const x0 = cx + Math.cos(angle) * r0;
    const y0 = cy + Math.sin(angle) * r0;
    const x1 = cx + Math.cos(angle) * (r0 + len);
    const y1 = cy + Math.sin(angle) * (r0 + len);
    const grad = ctx.createLinearGradient(x0, y0, x1, y1);
    grad.addColorStop(0, flameColorAt(0));
    grad.addColorStop(1, flameColorAt(0.5));
    ctx.strokeStyle = grad;
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    ctx.stroke();
  }
  if (logo) {
    logo.style.transform = "scale(1)";
    logo.style.filter = "drop-shadow(0 0 6px rgba(255,180,0,.45))";
  }
}

function drawIdle(canvas: HTMLCanvasElement, logo: HTMLImageElement | null, mode: VizMode = "bars"): void {
  if (mode === "spectrum") {
    drawIdleSpectrum(canvas, logo);
    return;
  }
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const { width: w, height: h } = canvas;
  ctx.clearRect(0, 0, w, h);
  const bw = w / BAR_COUNT;
  for (let i = 0; i < BAR_COUNT; i++) {
    const bh = h * 0.06 + Math.sin(i * 0.7) * h * 0.02;
    ctx.fillStyle = "#7a2d12";
    ctx.fillRect(i * bw + 1, h - bh, bw - 2, bh);
  }
  if (logo) {
    logo.style.transform = "scale(1)";
    logo.style.filter = "drop-shadow(0 0 6px rgba(255,180,0,.45))";
  }
}

export function LogoVisualizer(props: {
  playing: boolean;
  mode: VizMode;
  onModeChange: (m: VizMode) => void;
  getAnalyser: () => AnalyserNode | null;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const logoRef = useRef<HTMLImageElement | null>(null);
  const [reducedMotion] = useState(
    () =>
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches,
  );
  const { playing, mode } = props;
  const getAnalyserRef = useRef(props.getAnalyser);
  getAnalyserRef.current = props.getAnalyser;

  useEffect(() => {
    if (mode === "off") return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    // Frozen or paused: one still frame, no loop.
    if (reducedMotion || !playing) {
      drawIdle(canvas, logoRef.current, mode);
      return;
    }
    const ctx2d = canvas.getContext("2d");
    if (!ctx2d) return;
    let raf = 0;
    let stopped = false;
    const freq = new Uint8Array(256);
    const wave = new Uint8Array(512);
    const frame = () => {
      if (stopped) return;
      const analyser = getAnalyserRef.current();
      if (!analyser) {
        // Tap not ready yet (or refused) — rest and retry next frame.
        drawIdle(canvas, logoRef.current, mode);
        raf = requestAnimationFrame(frame);
        return;
      }
      analyser.getByteFrequencyData(freq);
      const bass = bassLevel(freq);
      const { width: w, height: h } = canvas;
      ctx2d.clearRect(0, 0, w, h);
      if (mode === "spectrum") {
        // Flame ring: spectrum bars radiate out from the logo, lit deep
        // red at the base through orange and yellow to near-white tips,
        // flickering like real flames, with ember dots on the biggest peaks.
        const cx = w / 2;
        const cy = h / 2;
        const r0 = w * 0.3;
        const maxLen = w * 0.48 - r0;
        const t = performance.now() / 1000;
        ctx2d.lineCap = "round";
        for (let i = 0; i < SPECTRUM_BAR_COUNT; i++) {
          const angle = (i / SPECTRUM_BAR_COUNT) * Math.PI * 2 - Math.PI / 2;
          const v = (freq[Math.floor((i / SPECTRUM_BAR_COUNT) * 160)] ?? 0) / 255;
          const len = Math.max(maxLen * 0.05, v * maxLen) * spectrumFlicker(t, i);
          const x0 = cx + Math.cos(angle) * r0;
          const y0 = cy + Math.sin(angle) * r0;
          const x1 = cx + Math.cos(angle) * (r0 + len);
          const y1 = cy + Math.sin(angle) * (r0 + len);
          const grad = ctx2d.createLinearGradient(x0, y0, x1, y1);
          grad.addColorStop(0, flameColorAt(0));
          grad.addColorStop(0.45, flameColorAt(0.45));
          grad.addColorStop(0.8, flameColorAt(0.8));
          grad.addColorStop(1, flameColorAt(1));
          ctx2d.strokeStyle = grad;
          ctx2d.lineWidth = 5;
          ctx2d.beginPath();
          ctx2d.moveTo(x0, y0);
          ctx2d.lineTo(x1, y1);
          ctx2d.stroke();
          // Ember dot on the biggest peaks.
          if (v >= 0.7) {
            ctx2d.save();
            ctx2d.shadowColor = "#ff7a00";
            ctx2d.shadowBlur = 8;
            ctx2d.fillStyle = "#ffca3a";
            ctx2d.beginPath();
            ctx2d.arc(
              cx + Math.cos(angle) * (r0 + len + 4),
              cy + Math.sin(angle) * (r0 + len + 4),
              2.5 + v * 2,
              0,
              Math.PI * 2,
            );
            ctx2d.fill();
            ctx2d.restore();
          }
        }
      } else if (mode === "wave") {
        analyser.getByteTimeDomainData(wave);
        ctx2d.strokeStyle = "#ffd400";
        ctx2d.lineWidth = 3;
        ctx2d.beginPath();
        for (let i = 0; i < wave.length; i++) {
          const x = (i / (wave.length - 1)) * w;
          const y = ((wave[i] ?? 128) / 255) * h;
          if (i === 0) ctx2d.moveTo(x, y);
          else ctx2d.lineTo(x, y);
        }
        ctx2d.stroke();
      } else {
        const bw = w / BAR_COUNT;
        const grad = ctx2d.createLinearGradient(0, h, 0, 0);
        grad.addColorStop(0, "#e0191f");
        grad.addColorStop(0.55, "#ff7a00");
        grad.addColorStop(1, "#ffd400");
        ctx2d.fillStyle = grad;
        for (let i = 0; i < BAR_COUNT; i++) {
          const v = (freq[Math.floor((i / BAR_COUNT) * 200)] ?? 0) / 255;
          const bh = Math.max(h * 0.04, v * h * 0.92);
          ctx2d.fillRect(i * bw + 1, h - bh, bw - 2, bh);
        }
      }
      const logo = logoRef.current;
      if (logo) {
        logo.style.transform = `scale(${(1 + bass * 0.1).toFixed(3)})`;
        logo.style.filter = `drop-shadow(0 0 ${(6 + bass * 20).toFixed(0)}px rgba(255,180,0,${(0.45 + bass * 0.5).toFixed(2)}))`;
      }
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => {
      stopped = true;
      cancelAnimationFrame(raf);
    };
  }, [mode, playing, reducedMotion]);

  return (
    <div className="np-viz">
      {mode !== "off" && (
        <div className={mode === "spectrum" ? "np-viz-stage np-viz-stage-spectrum" : "np-viz-stage"}>
          <canvas ref={canvasRef} width={340} height={340} aria-hidden="true" />
          <span className="np-viz-logo-wrap" aria-hidden="true">
            <img ref={logoRef} src={logoImg} alt="" className="np-viz-logo" />
          </span>
          {!playing && <span className="np-viz-hint">Press Play — the logo dances to your music</span>}
        </div>
      )}
      <div className="np-viz-modes" role="group" aria-label="Visualizer style">
        {(["spectrum", "bars", "wave", "off"] as VizMode[]).map((m) => (
          <button
            key={m}
            type="button"
            className={mode === m ? "np-viz-on" : ""}
            onClick={(e) => {
              e.stopPropagation();
              props.onModeChange(m);
            }}
            aria-pressed={mode === m}
          >
            {m === "spectrum" ? "Spectrum" : m === "bars" ? "Bars" : m === "wave" ? "Wave" : "Off"}
          </button>
        ))}
      </div>
    </div>
  );
}
