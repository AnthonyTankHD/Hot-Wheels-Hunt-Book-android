// Always-visible mini player (bottom of the app) and the full Now Playing
// sheet. Lives in App so music keeps playing while you browse cars.
import { useState } from "react";
import { createPortal } from "react-dom";
import { ArtImg, fmtTime } from "./ui";
import { clearHwLog, useHwLog } from "./debuglog";
import { ensureAudioTap } from "./audioTap";
import { LogoVisualizer, type VizMode } from "./LogoVisualizer";
import logoImg from "../assets/hot-wheels-logo.png";
import {
  cycleRepeat, getAudioElement, getOrder, jumpTo, next, openNow, prev, removeAt, seek, setBackgroundPref, setRate, setShuffle, setSleep, setVolume, stopAll, toggle, usePlayer,
} from "./player";

const RATES = [0.75, 1, 1.25, 1.5, 2];
const SLEEPS: (number | null)[] = [null, 15, 30, 60];

export function MiniPlayer(props: { onOpenMusic: () => void }) {
  const p = usePlayer();
  const item = p.queue[p.index];
  const [showQueue, setShowQueue] = useState(false);
  const [showLog, setShowLog] = useState(false);
  // Playback stage: Cover Art is the default; Visualizer swaps the same
  // square for the Hot Wheels logo visualizer. Session-scoped.
  const [stage, setStage] = useState<"cover" | "visualizer">("cover");
  const [vizMode, setVizMode] = useState<VizMode>("spectrum");
  const log = useHwLog();
  const [sleepChoice, setSleepChoice] = useState<number | null>(null);
  if (!item) return null;

  const sleepMin = p.sleepAt ? Math.max(1, Math.round((p.sleepAt - Date.now()) / 60000)) : null;
  const upNext = getOrder().slice(0).map((qi) => ({ qi, it: p.queue[qi] })).filter((x) => x.it);
  const here = upNext.findIndex((x) => x.qi === p.index);

  return (
    <>
      <div className="mp-spacer" aria-hidden="true" />
      {createPortal(
      <div className="mp-bar" role="region" aria-label="Now playing">
        <button type="button" className="mp-open" onClick={() => openNow(true)} aria-label="Open the player">
          <ArtImg cover={item.cover} uri={item.localUri} id={item.localId} className="mp-art" />
          <span className="mh-row-text">
            <span className="mh-row-title">{item.title}</span>
            <span className="mh-row-sub">{p.error || (p.loading ? "Loading…" : item.artist)}</span>
          </span>
        </button>
        <button type="button" className="mp-btn" onClick={prev} aria-label="Previous song">⏮</button>
        <button type="button" className="mp-btn" onClick={toggle} aria-label={p.playing ? "Pause" : "Play"}>
          {p.playing ? "⏸" : "▶"}
        </button>
        <button type="button" className="mp-btn" onClick={next} aria-label="Next song">⏭</button>
        <button
          type="button"
          className="mp-btn"
          onClick={() => { setShowQueue(true); openNow(true); }}
          aria-label="Show the queue"
        >
          ☰
        </button>
        <div className="mp-progress" style={{ width: `${p.duration ? Math.min(100, (p.position / p.duration) * 100) : 0}%` }} />
      </div>,
      document.body,
      )}

      {p.nowOpen && createPortal(
        <div className="np" role="dialog" aria-label="Now playing">
          <div className="np-checker" aria-hidden="true" />
          <div className="np-top">
            <button type="button" className="np-close" onClick={() => { setShowQueue(false); openNow(false); }} aria-label="Close the player">⌄</button>
            <span className="np-label">{p.preview ? "30-second preview" : "Now playing"}</span>
            <button type="button" className="np-close" onClick={() => { setShowQueue(false); openNow(false); props.onOpenMusic(); }} aria-label="Open Music">♫</button>
          </div>

          {showLog ? (
            <div className="np-logbox">
              <textarea className="np-log" readOnly value={log || "Nothing logged yet."} aria-label="Playback log" />
              <button type="button" onClick={clearHwLog}>Clear log</button>
            </div>
          ) : !showQueue ? (
            <>
              <div className="np-stage-toggle" role="group" aria-label="Playback stage">
                <button
                  type="button"
                  className={stage === "cover" ? "np-stage-on" : ""}
                  onClick={() => setStage("cover")}
                  aria-pressed={stage === "cover"}
                >
                  🖼 Cover Art
                </button>
                <button
                  type="button"
                  className={stage === "visualizer" ? "np-stage-on" : ""}
                  onClick={() => setStage("visualizer")}
                  aria-pressed={stage === "visualizer"}
                  aria-label="Show audio visualizer in playback"
                >
                  📊 Visualizer
                </button>
              </div>
              {stage === "cover" ? (
                <div
                  className="np-stage"
                  role="button"
                  tabIndex={0}
                  onClick={() => setStage("visualizer")}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      setStage("visualizer");
                    }
                  }}
                  aria-label="Show audio visualizer in playback"
                >
                  <ArtImg
                    cover={item.cover}
                    uri={item.localUri}
                    id={item.localId}
                    className="np-art"
                    fallback={<img src={logoImg} alt="" className="np-art-logo" />}
                  />
                </div>
              ) : (
                <div
                  className="np-stage"
                  role="button"
                  tabIndex={0}
                  onClick={() => setStage("cover")}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      setStage("cover");
                    }
                  }}
                  aria-label="Show cover art"
                >
                  <LogoVisualizer
                    playing={p.playing}
                    mode={vizMode}
                    onModeChange={setVizMode}
                    getAnalyser={() => ensureAudioTap(getAudioElement())}
                  />
                </div>
              )}
              <h2 className="np-title">{item.title}</h2>
              <p className="np-artist">{item.artist}{item.album ? ` · ${item.album}` : ""}</p>
              {p.error && <p className="np-error">{p.error}</p>}
            </>
          ) : (
            <>
              <div className="np-queue-head">
                <h3>Up Next</h3>
                <span>{upNext.length} {upNext.length === 1 ? "song" : "songs"}</span>
              </div>
              <ul className="np-queue">
              {upNext.slice(Math.max(0, here), Math.max(0, here) + 60).map((x, i) => (
                <li key={`${x.qi}-${i}`} className={x.qi === p.index ? "np-queue-on" : ""}>
                  <button type="button" onClick={() => jumpTo(x.qi)}>
                    <span className="mh-row-title">{x.it!.title}</span>
                    <span className="mh-row-sub">{x.it!.artist}</span>
                  </button>
                  {x.qi !== p.index && (
                    <button type="button" className="mh-row-more" aria-label={`Remove ${x.it!.title}`} onClick={() => removeAt(x.qi)}>✕</button>
                  )}
                </li>
              ))}
              </ul>
            </>
          )}

          <div className="np-deck">
            <div className="np-seek">
              <span>{fmtTime(p.position)}</span>
              <input
                type="range"
                min={0}
                max={Math.max(1, Math.floor(p.duration || item.durationSec || 1))}
                value={Math.floor(p.position)}
                onChange={(e) => seek(Number(e.target.value))}
                aria-label="Seek"
              />
              <span>{fmtTime(p.duration || item.durationSec || 0)}</span>
            </div>

            <div className="np-controls">
              <button type="button" className={p.shuffle ? "np-on" : ""} onClick={() => setShuffle(!p.shuffle)} aria-label="Shuffle">🔀</button>
              <button type="button" onClick={prev} aria-label="Previous">⏮</button>
              <button type="button" className="np-play" onClick={toggle} aria-label={p.playing ? "Pause" : "Play"}>{p.playing ? "⏸" : "▶"}</button>
              <button type="button" onClick={next} aria-label="Next">⏭</button>
              <button type="button" className={p.repeat !== "off" ? "np-on" : ""} onClick={cycleRepeat} aria-label="Repeat">
                {p.repeat === "one" ? "🔂" : "🔁"}
              </button>
            </div>

            <div className="np-volume">
              <span aria-hidden="true">🔊</span>
              <input
                type="range"
                min={0}
                max={100}
                value={Math.round(p.volume * 100)}
                onChange={(e) => setVolume(Number(e.target.value) / 100)}
                aria-label="Volume"
              />
            </div>
          </div>

          <div className="np-extras">
            <button type="button" onClick={() => setRate(RATES[(RATES.indexOf(p.rate) + 1) % RATES.length] ?? 1)}>{p.rate}x</button>
            <button
              type="button"
              onClick={() => {
                const nextChoice = SLEEPS[(SLEEPS.indexOf(p.sleepAt ? sleepChoice : null) + 1) % SLEEPS.length] ?? null;
                setSleepChoice(nextChoice);
                setSleep(nextChoice);
              }}
            >
              😴 {sleepMin ? `${sleepMin} min` : "Sleep"}
            </button>
            <button type="button" className={p.bgPlay ? "np-on-pill" : ""} onClick={() => setBackgroundPref(!p.bgPlay)}>
              🔒 Background {p.bgPlay ? "on" : "off"}
            </button>
            <button type="button" onClick={() => { setShowLog(false); setShowQueue((v) => !v); }}>{showQueue ? "Cover" : "Queue"}</button>
            <button type="button" onClick={() => { setShowQueue(false); setShowLog((v) => !v); }}>🐞 Log</button>
            {item.link ? (
              <a href={item.link} target="_blank" rel="noreferrer">Open in Deezer</a>
            ) : (
              <button type="button" onClick={() => { stopAll(); }}>Stop</button>
            )}
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}
