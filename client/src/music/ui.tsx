// Small shared pieces for the Music screens.
import { memo, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { getCachedArt, requestArt, type LibTrack } from "./native";
import type { DzTrack, TrackMeta } from "./store";
import type { QItem } from "./player";

export function fmtTime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return "0:00";
  const s = Math.floor(sec);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

export function localToQ(t: LibTrack, meta?: TrackMeta): QItem {
  return {
    key: `l${t.id}`,
    title: t.title,
    artist: t.artist && t.artist !== "<unknown>" ? t.artist : "Unknown artist",
    album: t.album,
    localId: t.id,
    localUri: t.uri,
    albumId: t.albumId,
    cover: meta?.dz?.cover,
    dzId: meta?.dz?.id,
    link: meta?.dz ? `https://www.deezer.com/track/${meta.dz.id}` : undefined,
    durationSec: t.durationMs / 1000,
  };
}
export function dzToQ(d: DzTrack): QItem {
  return {
    key: `d${d.id}`,
    title: d.title,
    artist: d.artist,
    album: d.album,
    dzId: d.id,
    cover: d.cover,
    link: d.link,
    durationSec: d.durationSec,
    previewUrl: d.preview,
    previewAt: d.preview ? Date.now() : undefined,
  };
}

export interface Row {
  key: string;
  title: string;
  sub: string;
  cover?: string;
  uri?: string;
  albumId?: string;
  id?: string;
  durationSec?: number;
  badge?: string;
  q: QItem;
  onMenu?: () => void;
}

/**
 * Cover picture that loads only when it scrolls into view. `fallback`
 * replaces the 🎵 placeholder (the Now Playing stage passes the flame
 * logo).
 *
 * v78 — two bugs fixed here:
 * 1. Same art on every row: art used to be keyed per album, so a folder
 *    of singles sharing one MediaStore album all showed the first song's
 *    picture. The cache is per song now (native.ts artKeyFor), and this
 *    component reads it synchronously on mount.
 * 2. Art vanishing on scroll: rows unmount off-screen, and a remounted
 *    row used to start blank and wait for an async observer round-trip
 *    before it even asked for art it already had. A remembered picture
 *    now shows at once — the observer only gates a fetch that has not
 *    happened yet. A picture that fails to load gets one retry as the
 *    Deezer cover instead of blanking the row for good.
 */
export function ArtImg(props: { cover?: string; uri?: string; id?: string; className?: string; fallback?: ReactNode }) {
  const ref = useRef<HTMLDivElement | null>(null);
  // A remembered picture shows at once; undefined means "not asked yet".
  const remembered = props.uri && props.id ? getCachedArt({ id: props.id }) : undefined;
  const [src, setSrc] = useState<string | null>(() => remembered ?? null);
  const [seen, setSeen] = useState(remembered !== undefined);
  const [coverTried, setCoverTried] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || seen) return;
    if (typeof IntersectionObserver === "undefined") {
      setSeen(true);
      return;
    }
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) {
        setSeen(true);
        io.disconnect();
      }
    });
    io.observe(el);
    return () => io.disconnect();
  }, [seen]);
  useEffect(() => {
    if (!seen) return;
    if (props.uri && props.id) {
      // A new song in the same slot (the mini player changing tracks)
      // must never keep showing the previous song's cover.
      const hit = getCachedArt({ id: props.id });
      setSrc(hit ?? null);
      setCoverTried(false);
      return requestArt({ uri: props.uri, id: props.id }, (p) => setSrc(p ?? props.cover ?? null));
    }
    setSrc(props.cover ?? null);
  }, [seen, props.uri, props.id, props.cover]);
  return (
    <div ref={ref} className={`mh-art ${props.className ?? ""}`}>
      {src ? (
        <img
          src={src}
          alt=""
          onError={() => {
            // One retry as the Deezer cover, then the placeholder. Never
            // loops: once the cover is showing, a second failure just
            // leaves the placeholder.
            if (!coverTried && props.cover && src !== props.cover) {
              setCoverTried(true);
              setSrc(props.cover);
            } else {
              setSrc(null);
            }
          }}
        />
      ) : (
        props.fallback ?? <span aria-hidden="true">🎵</span>
      )}
    </div>
  );
}

/**
 * One song row. Memoized (v78): the Music screen re-renders while a song
 * plays, and without this every visible row re-rendered on every
 * playback tick. The comparator ignores the onPlay closure (a fresh
 * function each render) and only re-renders when the row itself or its
 * playing state changes — which is safe because the parent memoizes the
 * row objects, so a changed row is a new object.
 */
export const SongRow = memo(
  function SongRow(props: { row: Row; active: boolean; onPlay: () => void }) {
    const { row } = props;
    return (
      <li className={`mh-row${props.active ? " mh-row-on" : ""}`}>
        <button type="button" className="mh-row-main" onClick={props.onPlay}>
          <ArtImg cover={row.cover} uri={row.uri} id={row.id} />
          <span className="mh-row-text">
            <span className="mh-row-title">{row.title}</span>
            <span className="mh-row-sub">
              {row.badge ? <b className="mh-badge">{row.badge}</b> : null}
              {row.sub}
            </span>
          </span>
          <span className="mh-row-time">{row.durationSec ? fmtTime(row.durationSec) : ""}</span>
        </button>
        {row.onMenu && (
          <button type="button" className="mh-row-more" aria-label={`More for ${row.title}`} onClick={row.onMenu}>
            ⋮
          </button>
        )}
      </li>
    );
  },
  (a, b) => a.row === b.row && a.active === b.active,
);

export const ROW_H = 62; // fixed row height (px), see .mh-row in music.css

/**
 * Long song lists: only the rows near the screen exist in the page (a
 * 10,000-song library would otherwise put thousands of rows and pictures
 * into it). Works with the page's own scrolling.
 */
export function RowList(props: { rows: Row[]; currentKey: string; onPlayAt: (index: number) => void; empty?: ReactNode }) {
  const ref = useRef<HTMLUListElement | null>(null);
  const n = props.rows.length;
  const [range, setRange] = useState<[number, number]>([0, Math.min(n, 30)]);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let raf = 0;
    const calc = () => {
      raf = 0;
      const top = el.getBoundingClientRect().top;
      const vh = window.innerHeight || 800;
      const s = Math.max(0, Math.floor(-top / ROW_H) - 10);
      const e = Math.min(n, Math.max(s + 1, Math.ceil((vh - top) / ROW_H) + 10));
      setRange((r) => (r[0] === s && r[1] === e ? r : [s, e]));
    };
    const on = () => {
      if (!raf) raf = requestAnimationFrame(calc);
    };
    calc();
    document.addEventListener("scroll", on, { capture: true, passive: true });
    window.addEventListener("resize", on);
    return () => {
      document.removeEventListener("scroll", on, { capture: true } as EventListenerOptions);
      window.removeEventListener("resize", on);
      if (raf) cancelAnimationFrame(raf);
    };
    // v78: only the list LENGTH re-subscribes. The old [n, props.rows]
    // deps re-subscribed on every parent render (the rows array was a
    // fresh object each time), which is part of why big lists felt
    // sluggish while scrolling.
  }, [n]);
  if (n === 0) return <>{props.empty ?? <p className="mut mt-3">Nothing here yet.</p>}</>;
  const [from, to] = [Math.min(range[0], n), Math.min(range[1], n)];
  return (
    <ul ref={ref} className="mh-list" style={{ paddingTop: from * ROW_H, paddingBottom: (n - to) * ROW_H }}>
      {props.rows.slice(from, to).map((r, i) => (
        <SongRow key={r.key} row={r} active={r.q.key === props.currentKey} onPlay={() => props.onPlayAt(from + i)} />
      ))}
    </ul>
  );
}
