// The new Music screen: songs found on the phone, albums, artists, your own
// playlists, and Deezer (search, charts, public playlists, covers, previews).
import { Component, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { createPortal } from "react-dom";
import { ensureMusicAccess, musicNativeAvailable, scanPhone, type LibTrack } from "./native";
import {
  clearDeezerMeta, getMusicSnapshot, isFavoritePlaylist, isFavoriteSong, loadMusicStore, newId, setMeta, setMusicSettings, setPlaylists, setScan, setWishlist, toggleFavoritePlaylist, toggleFavoriteSong, useMusicStore,
  type DzTrack, type FavoriteSong, type Playlist, type PlaylistItem,
} from "./store";
import { azLetters, firstArtOfPlaylist, mostPlayedTracks, recentTracks, sortPlaylists } from "./smart";
import logoImg from "../assets/hot-wheels-logo.png";
import {
  albumTracks, artistTop, chartTracks, findOnDeezer, getPlaylist, getTrack, matchKey, norm, parseDeezerInput, searchTracks, userPlaylists,
  type DzPlaylist, type DzPlaylistInfo,
} from "./deezer";
import { parseM3u, playlistNameFromFilename, toM3u, uniquePlaylistName } from "./m3u";
import { buildPhoneIndex, findPhoneMatch } from "./phoneMatch";
import { enqueue, playQueue, setShuffle, useCurrentKey, type QItem } from "./player";
import { startMatching, stopMatching, useMatchJob } from "./match";
import { clearHwLog, installLifecycleLog, useHwLog } from "./debuglog";
import { ArtImg, RowList, dzToQ, localToQ, type Row } from "./ui";
import "./music.css";

class Boundary extends Component<{ fallback: ReactNode; children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override componentDidCatch(e: unknown) {
    console.error("Music screen crashed", e);
  }
  override render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

/** Falls back to the saved-songs player if the new screen ever crashes. */
export function MusicHub(props: {
  renderClassic: () => ReactNode;
  onToast: (m: string) => void;
  /** Confirm dialog (v85, same shape as everywhere in App.tsx). Optional only so a render site that does not pass one still works — then the delete runs at once, as before. */
  onConfirm?: (c: { title: string; body: string; label: string; run: () => Promise<unknown> | void }) => void;
}) {
  return (
    <Boundary fallback={props.renderClassic()}>
      <Hub {...props} />
    </Boundary>
  );
}

type Sub = "favorites" | "playlists" | "songs" | "albums" | "artists" | "deezer" | "saved";
type Detail = { t: "album" | "artist"; key: string } | { t: "playlist"; id: string } | { t: "wishlist" } | { t: "smart"; kind: "recent" | "played" } | null;
type MenuTarget = { kind: "local"; track: LibTrack } | { kind: "dz"; track: DzTrack; fromPlaylist?: string; fromWishlist?: boolean } | { kind: "m3u"; playlistId: string; index: number; title: string; artist: string };

// Samsung Music tabs first (Favorites / Playlists / Tracks / Albums —
// Playlists is the default view), then the app's own Artists, Deezer
// and Saved tabs, which Samsung doesn't have but the app keeps.
const SUBS: [Sub, string][] = [
  ["favorites", "Favorites"], ["playlists", "Playlists"], ["songs", "Tracks"], ["albums", "Albums"], ["artists", "Artists"], ["deezer", "Deezer"], ["saved", "Saved"],
];

// Samsung-style sort row (the "⇅ Name" row above a list). Tapping it
// cycles the sort; the label always shows the current one.
function SortRow(props: { label: string; hint?: string; onCycle: () => void }) {
  return (
    <button type="button" className="mh-sortrow" onClick={props.onCycle} aria-label={`Sort by ${props.label}. Tap to change.`}>
      <span aria-hidden="true">⇅</span> {props.label}
      {props.hint ? <span className="mh-sort-hint">{props.hint}</span> : null}
    </button>
  );
}

const TRACK_SORTS: { id: "title" | "artist" | "recent" | "plays"; label: string }[] = [
  { id: "title", label: "Name" }, { id: "artist", label: "Artist" }, { id: "recent", label: "Newest" }, { id: "plays", label: "Most played" },
];

function ago(ms: number): string {
  if (!ms) return "never";
  const m = Math.round((Date.now() - ms) / 60000);
  if (m < 1) return "just now";
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  return h < 48 ? `${h} h ago` : `${Math.round(h / 24)} days ago`;
}
const stripPreview = (t: DzTrack): DzTrack => ({ ...t, preview: undefined });

function Hub(props: {
  renderClassic: () => ReactNode;
  onToast: (m: string) => void;
  /** Confirm dialog (v85, same shape as everywhere in App.tsx). Optional only so a render site that does not pass one still works — then the delete runs at once, as before. */
  onConfirm?: (c: { title: string; body: string; label: string; run: () => Promise<unknown> | void }) => void;
}) {
  const snap = useMusicStore();
  // v78: only the key of the song in front — the full player state
  // ticks 4 times a second while a song plays, and subscribing to it
  // rebuilt this whole screen (including every playlist row) each time.
  const currentKey = useCurrentKey();
  const toast = props.onToast;
  const nativeOk = musicNativeAvailable();
  const [sub, setSub] = useState<Sub>("playlists");
  const [detail, setDetail] = useState<Detail>(null);
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<"title" | "artist" | "recent" | "plays">("title");
  // Playlists sort direction for the Samsung sort row (Name A–Z / Z–A).
  const [plSortDir, setPlSortDir] = useState<"asc" | "desc">("asc");
  const [menu, setMenu] = useState<MenuTarget | null>(null);
  const [pick, setPick] = useState(false);
  const [newName, setNewName] = useState("");
  const [scanBusy, setScanBusy] = useState(false);
  const [scanMsg, setScanMsg] = useState("");

  const [showLog, setShowLog] = useState(false);
  const hwlog = useHwLog();
  // .m3u playlists (v76): search inside an open playlist, the phone
  // scan's progress while it runs, and the hidden file picker for import.
  const [plQuery, setPlQuery] = useState("");
  const [lookup, setLookup] = useState<{ done: number; total: number } | null>(null);
  const importInputRef = useRef<HTMLInputElement | null>(null);

  // While an .m3u playlist is open, make sure the phone's music library
  // is scanned (v77: playlists resolve against the phone, not Deezer).
  // Matching itself is live — playlistDetailRows looks each song up in
  // the current library — so this effect only guarantees the library is
  // there to match against. A scan runs once per playlist open when the
  // library is still empty; leaving the playlist stops it.
  const openDetailId = detail && detail.t === "playlist" ? detail.id : null;
  useEffect(() => {
    setPlQuery("");
  }, [openDetailId]);
  useEffect(() => {
    if (!openDetailId) return;
    const pl = snap.playlists.find((p) => p.id === openDetailId);
    if (!pl || !pl.items.some((i) => i.kind === "m3u")) return;
    if (snap.tracks.length > 0 || !nativeOk) return;
    let stopped = false;
    setLookup({ done: 0, total: 0 });
    void (async () => {
      try {
        const ok = await ensureMusicAccess();
        if (stopped) return;
        if (!ok) {
          setScanMsg("Music access was not allowed. In Android Settings > Apps > Hot Wheels Hunt Book Complete Edition > Permissions, allow Music and audio, then open the playlist again.");
          setLookup(null);
          return;
        }
        const list = await scanPhone((d, t) => {
          if (!stopped) setLookup({ done: d, total: t });
        });
        if (stopped) return;
        setScan(list);
        setLookup(null);
        if (list.length > 0) toast(`Found ${list.length} songs on your phone`);
      } catch (e) {
        if (!stopped) {
          setScanMsg(e instanceof Error ? e.message : "The scan failed.");
          setLookup(null);
        }
      }
    })();
    return () => {
      stopped = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openDetailId]);
  useEffect(() => {
    void loadMusicStore();
    installLifecycleLog();
  }, []);

  const runScan = async (silent = false) => {
    if (!nativeOk) {
      setScanMsg("This version of the app cannot read the phone's music. Install the newest APK from your GitHub release.");
      return;
    }
    setScanBusy(true);
    setScanMsg(silent ? "" : "Looking for music…");
    try {
      const ok = await ensureMusicAccess();
      if (!ok) {
        setScanMsg("Music access was not allowed. In Android Settings > Apps > Hot Wheels Hunt Book Complete Edition > Permissions, allow Music and audio, then scan again.");
        return;
      }
      const list = await scanPhone((d, t) => !silent && setScanMsg(`Reading ${d} of ${t}…`));
      setScan(list);
      setScanMsg("");
      if (!silent) toast(`Found ${list.length} songs on your phone`);
    } catch (e) {
      setScanMsg(e instanceof Error ? e.message : "The scan failed.");
    } finally {
      setScanBusy(false);
    }
  };

  // Quietly refresh the list when it is more than 6 hours old.
  useEffect(() => {
    if (snap.ready && nativeOk && snap.tracks.length > 0 && Date.now() - snap.scannedAt > 6 * 3600 * 1000) void runScan(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [snap.ready]);

  const index = useMemo(() => {
    const byId = new Map<string, LibTrack>();
    const byDz = new Map<number, LibTrack>();
    const byKey = new Map<string, LibTrack>();
    for (const t of snap.tracks) {
      byId.set(t.id, t);
      const dz = snap.meta[t.id]?.dz;
      if (dz) byDz.set(dz.id, t);
      byKey.set(matchKey(t.title, t.artist), t);
    }
    return { byId, byDz, byKey };
  }, [snap.tracks, snap.meta]);

  // .m3u matching (v77): one index over the phone library, rebuilt
  // whenever the library changes; .m3u rows resolve live against it.
  const phoneIndex = useMemo(() => buildPhoneIndex(snap.tracks), [snap.tracks]);
  const matchPhone = (title: string, artist: string) => findPhoneMatch(title, artist, phoneIndex);

  const localRow = (t: LibTrack): Row => {
    const m = snap.meta[t.id];
    const q = localToQ(t, m);
    return {
      key: q.key, title: t.title, sub: [q.artist, t.album].filter(Boolean).join(" \u00b7 "), cover: m?.dz?.cover,
      uri: t.uri, albumId: t.albumId, id: t.id, durationSec: t.durationMs / 1000, q,
      onMenu: () => { setPick(false); setMenu({ kind: "local", track: t }); },
    };
  };
  const dzRow = (d: DzTrack, extra: { fromPlaylist?: string; fromWishlist?: boolean } = {}): Row => {
    const onMenu = () => { setPick(false); setMenu({ kind: "dz", track: d, ...extra }); };
    const local = index.byDz.get(d.id) ?? index.byKey.get(matchKey(d.title, d.artist));
    if (local) return { ...localRow(local), badge: "On phone", onMenu };
    const q = dzToQ(d);
    return { key: q.key, title: d.title, sub: [d.artist, d.album].filter(Boolean).join(" \u00b7 "), cover: d.cover, durationSec: d.durationSec, badge: "Preview", q, onMenu };
  };
  const playRows = (rows: Row[], i: number) => playQueue(rows.map((r) => r.q), i);
  const shuffleRows = (rows: Row[]) => {
    if (rows.length === 0) return;
    setShuffle(true);
    playQueue(rows.map((r) => r.q), Math.floor(Math.random() * rows.length));
  };

  // v78: searches filter on a deferred value, so typing stays instant
  // while the (up to 815-row) filter runs a beat behind the keystroke.
  const deferredQuery = useDeferredValue(query);
  const deferredPlQuery = useDeferredValue(plQuery);

  // ---- songs ----
  const songRows = useMemo(() => {
    const q = deferredQuery.trim().toLowerCase();
    let list = snap.tracks;
    if (q) list = list.filter((t) => `${t.title} ${t.artist} ${t.album}`.toLowerCase().includes(q));
    const sorted = [...list];
    if (sort === "title") sorted.sort((a, b) => a.title.localeCompare(b.title));
    else if (sort === "artist") sorted.sort((a, b) => a.artist.localeCompare(b.artist) || a.album.localeCompare(b.album) || a.trackNo - b.trackNo);
    else if (sort === "recent") sorted.sort((a, b) => b.addedAt - a.addedAt);
    else sorted.sort((a, b) => (snap.meta[b.id]?.plays ?? 0) - (snap.meta[a.id]?.plays ?? 0));
    return sorted.map(localRow);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [snap.tracks, snap.meta, deferredQuery, sort]);

  // ---- albums / artists ----
  const albums = useMemo(() => {
    const m = new Map<string, { key: string; album: string; artist: string; tracks: LibTrack[] }>();
    for (const t of snap.tracks) {
      const key = t.albumId && t.albumId !== "0" ? t.albumId : `x${norm(t.album)}`;
      const g = m.get(key) ?? { key, album: t.album || "Unknown album", artist: t.artist, tracks: [] };
      g.tracks.push(t);
      m.set(key, g);
    }
    return [...m.values()].sort((a, b) => a.album.localeCompare(b.album));
  }, [snap.tracks]);
  const artists = useMemo(() => {
    const m = new Map<string, { key: string; name: string; tracks: LibTrack[] }>();
    for (const t of snap.tracks) {
      const name = t.artist && t.artist !== "<unknown>" ? t.artist : "Unknown artist";
      const key = norm(name) || "unknown";
      const g = m.get(key) ?? { key, name, tracks: [] };
      g.tracks.push(t);
      m.set(key, g);
    }
    return [...m.values()].sort((a, b) => a.name.localeCompare(b.name));
  }, [snap.tracks]);

  // ---- smart playlists (v81, Samsung-style) ----
  // Recently added: the whole library newest first by MediaStore
  // date-added. Most played: only songs with a full play counted since
  // v81 — Samsung's own play counts can't be read, so it starts empty.
  const recent = useMemo(() => recentTracks(snap.tracks), [snap.tracks]);
  const played = useMemo(() => mostPlayedTracks(snap.tracks, snap.meta), [snap.tracks, snap.meta]);
  const sortedPlaylists = useMemo(() => sortPlaylists(snap.playlists, plSortDir), [snap.playlists, plSortDir]);
  const railLetters = useMemo(() => azLetters(sortedPlaylists.map((p) => p.name)), [sortedPlaylists]);

  // A playlist's art: its first item that has a picture — a phone
  // song's own embedded picture, a Deezer cover, or the first .m3u
  // song's matched phone copy. Null means the flame placeholder.
  const playlistArt = (pl: Playlist) =>
    firstArtOfPlaylist(pl, (it) => {
      if (it.kind === "local") {
        const t = index.byId.get(it.id);
        return t ? { uri: t.uri, id: t.id } : null;
      }
      if (it.kind === "dz") return it.track.cover ? { cover: it.track.cover } : null;
      const t = matchPhone(it.title, it.artist);
      return t ? { uri: t.uri, id: t.id } : null;
    });

  const scrollToLetter = (letter: string) => {
    document.querySelector(`[data-az="${letter}"]`)?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  // One Samsung-style playlist row: square art, name, track count
  // right-aligned. Used by the Playlists tab and the Favorites tab.
  const playlistRow = (p: Playlist) => {
    const art = playlistArt(p);
    const first = p.name.trim().charAt(0).toUpperCase();
    const az = first >= "A" && first <= "Z" ? first : "#";
    const tag = p.items.some((i) => i.kind === "m3u") ? "· .m3u" : p.fromDeezer ? "· Deezer" : "";
    return (
      <li key={p.id} className="mh-row" data-az={az}>
        <button type="button" className="mh-row-main" onClick={() => setDetail({ t: "playlist", id: p.id })}>
          <ArtImg uri={art?.uri} id={art?.id} cover={art?.cover} fallback={<img src={logoImg} alt="" className="mh-flame-img" />} />
          <span className="mh-row-text">
            <span className="mh-row-title">{p.name}</span>
            <span className="mh-row-sub">{tag ? `Playlist ${tag}` : "Playlist"}</span>
          </span>
          <span className="mh-row-count">{p.items.length} {p.items.length === 1 ? "track" : "tracks"}</span>
        </button>
      </li>
    );
  };

  // Favorite songs, resolved for the Favorites tab: a phone song plays
  // its full file when the library has it; a Deezer favorite plays its
  // 30-second preview; a phone song whose file is gone right now is
  // listed separately as "not on this phone" instead of failing to play.
  const favoriteSongs = (): { rows: Row[]; missing: FavoriteSong[] } => {
    const rows: Row[] = [];
    const missing: FavoriteSong[] = [];
    for (const f of snap.favorites.songs) {
      if (f.localId) {
        const t = index.byId.get(f.localId);
        if (!t) {
          missing.push(f);
          continue;
        }
        rows.push(localRow(t));
      } else if (f.dzId) {
        const track: DzTrack = { id: f.dzId, title: f.title, artist: f.artist, artistId: 0, album: "", albumId: 0, cover: f.cover ?? "", durationSec: 30, link: `https://www.deezer.com/track/${f.dzId}` };
        rows.push(dzRow(track));
      }
    }
    return { rows, missing };
  };

  // ---- playlists ----
  const addToPlaylist = (pl: Playlist, item: PlaylistItem) => {
    const same = (x: PlaylistItem) => (x.kind === "local" && item.kind === "local" ? x.id === item.id : x.kind === "dz" && item.kind === "dz" ? x.track.id === item.track.id : false);
    if (pl.items.some(same)) {
      toast(`Already in ${pl.name}`);
      return;
    }
    setPlaylists(snap.playlists.map((p) => (p.id === pl.id ? { ...p, items: [...p.items, item] } : p)));
    toast(`Added to ${pl.name}`);
  };
  const createPlaylist = (name: string): Playlist | null => {
    const n = name.trim();
    if (!n) return null;
    const pl: Playlist = { id: newId(), name: n, createdAt: Date.now(), items: [] };
    setPlaylists([...snap.playlists, pl]);
    return pl;
  };
  // Deleting a playlist (v85): one mis-tap used to wipe it at once, so
  // it now asks first through the app's onConfirm dialog, exactly like
  // deleting a photo/video. The deletion itself runs ONLY inside the
  // confirm's run() — cancelling keeps the playlist. Without an
  // onConfirm prop (no render site does that today) it deletes at once,
  // as before.
  const deletePlaylist = (pl: Playlist) => {
    const runDelete = () => {
      setPlaylists(snap.playlists.filter((p) => p.id !== pl.id));
      setDetail(null);
      toast("Playlist deleted");
    };
    if (props.onConfirm) {
      props.onConfirm({
        title: "Delete this playlist?",
        body: `Delete "${pl.name}" (${pl.items.length} ${pl.items.length === 1 ? "song" : "songs"})? This can't be undone.`,
        label: "Delete playlist",
        run: runDelete,
      });
    } else {
      runDelete();
    }
  };
  // Rows for an open playlist, with each row's playlist item index
  // alongside it (the Play button and the row taps need the real index,
  // and a search filter means row i is not item i). .m3u songs resolve
  // against the phone's own music library (v77): a match plays the full
  // file from the phone ("On phone"); no match shows "Not on phone".
  // Deezer is never consulted for .m3u songs.
  const playlistDetailRows = (pl: Playlist, q: string): { rows: Row[]; itemIdx: number[] } => {
    const rows: Row[] = [];
    const itemIdx: number[] = [];
    const needle = q.trim().toLowerCase();
    pl.items.forEach((it, idx) => {
      if (it.kind === "local") {
        const t = index.byId.get(it.id);
        if (!t) return;
        if (needle && !`${t.title} ${t.artist} ${t.album}`.toLowerCase().includes(needle)) return;
        rows.push({ ...localRow(t), onMenu: () => { setPick(false); setMenu({ kind: "local", track: t }); } });
        itemIdx.push(idx);
      } else if (it.kind === "dz") {
        if (needle && !`${it.track.title} ${it.track.artist} ${it.track.album}`.toLowerCase().includes(needle)) return;
        rows.push(dzRow(it.track, { fromPlaylist: pl.id }));
        itemIdx.push(idx);
      } else {
        if (needle && !`${it.title} ${it.artist}`.toLowerCase().includes(needle)) return;
        const m3uMenu = () => { setPick(false); setMenu({ kind: "m3u", playlistId: pl.id, index: idx, title: it.title, artist: it.artist }); };
        const local = matchPhone(it.title, it.artist);
        if (local) {
          rows.push({ ...localRow(local), badge: "On phone", onMenu: m3uMenu });
        } else {
          rows.push({
            key: `m${pl.id}:${idx}`,
            title: it.title,
            sub: it.artist || "Unknown artist",
            badge: "Not on phone",
            q: { key: `m${pl.id}:${idx}`, title: it.title, artist: it.artist || "Unknown artist" },
            onMenu: m3uMenu,
          });
        }
        itemIdx.push(idx);
      }
    });
    return { rows, itemIdx };
  };

  // Plays from a playlist that has .m3u songs: the queue is every song
  // in playlist order that has a copy on the phone (v77 — full files
  // from the phone, never Deezer previews), starting at the tapped one.
  // A song with no phone copy is skipped; tapping one on its own just
  // says so. If the phone library has not been scanned yet, scan it
  // first so the tap does not miss songs that are there.
  const playM3uAt = async (pl: Playlist, itemIdx: number, playFirstAvailable = false): Promise<void> => {
    let cur = getMusicSnapshot().playlists.find((p) => p.id === pl.id) ?? pl;
    if (nativeOk && getMusicSnapshot().tracks.length === 0) {
      await runScan(true);
      cur = getMusicSnapshot().playlists.find((p) => p.id === pl.id) ?? pl;
    }
    const snapNow = getMusicSnapshot();
    const phoneIdx = buildPhoneIndex(snapNow.tracks);
    const byIdNow = new Map(snapNow.tracks.map((t) => [t.id, t]));
    const qs: QItem[] = [];
    let start = 0;
    let tappedHasQ = false;
    for (const [j, x] of cur.items.entries()) {
      let q: QItem | null = null;
      if (x.kind === "local") {
        const t = byIdNow.get(x.id);
        if (t) q = localToQ(t, snapNow.meta[t.id]);
      } else if (x.kind === "dz") q = dzToQ(x.track);
      else if (x.kind === "m3u") {
        const t = findPhoneMatch(x.title, x.artist, phoneIdx);
        if (t) q = localToQ(t, snapNow.meta[t.id]);
      }
      if (q) {
        if (j === itemIdx) {
          start = qs.length;
          tappedHasQ = true;
        }
        qs.push(q);
      }
    }
    if (qs.length === 0) {
      toast("Nothing in this playlist is on your phone.");
      return;
    }
    if (!tappedHasQ && !playFirstAvailable) {
      toast("Not on phone — that file isn't in the phone's music library.");
      return;
    }
    playQueue(qs, start);
  };

  // ---- .m3u import / export ----
  const downloadM3u = (name: string, text: string) => {
    const blob = new Blob([text], { type: "audio/x-mpegurl;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${name}.m3u`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 5000);
  };
  const playlistM3uSongs = (pl: Playlist): { title: string; artist: string; path?: string }[] => {
    const songs: { title: string; artist: string; path?: string }[] = [];
    for (const it of pl.items) {
      if (it.kind === "m3u") songs.push({ title: it.title, artist: it.artist, path: it.path });
      else if (it.kind === "dz") songs.push({ title: it.track.title, artist: it.track.artist });
      else {
        const t = index.byId.get(it.id);
        if (t) songs.push({ title: t.title, artist: t.artist });
      }
    }
    return songs;
  };
  const exportPlaylist = (pl: Playlist) => {
    downloadM3u(pl.name, toM3u(playlistM3uSongs(pl)));
    toast(`Exported ${pl.name}.m3u`);
  };
  const exportAllPlaylists = async () => {
    // One download per tap is the reliable path — a web view may only
    // allow the first of several programmatic downloads — so the rest
    // go one at a time; per-playlist Export is the sure thing.
    for (const pl of snap.playlists) {
      downloadM3u(pl.name, toM3u(playlistM3uSongs(pl)));
      await new Promise((r) => setTimeout(r, 400));
    }
    toast(`Exported ${snap.playlists.length} playlists — check your downloads`);
  };
  const importM3uFile = async (file: File | null) => {
    if (!file) return;
    try {
      const songs = parseM3u(await file.text());
      if (songs.length === 0) {
        toast("That file has no songs in it.");
        return;
      }
      const name = uniquePlaylistName(playlistNameFromFilename(file.name), snap.playlists.map((p) => p.name));
      const pl: Playlist = {
        id: newId(),
        name,
        createdAt: Date.now(),
        items: songs.map((s) => ({ kind: "m3u" as const, title: s.title, artist: s.artist, path: s.path })),
      };
      setPlaylists([...snap.playlists, pl]);
      toast(`Imported ${name} — ${songs.length} songs`);
      setDetail({ t: "playlist", id: pl.id });
    } catch (e) {
      toast(e instanceof Error ? e.message : "Could not read that file.");
    } finally {
      if (importInputRef.current) importInputRef.current.value = "";
    }
  };

  // ---- one song's action sheet ----
  const menuQ = menu
    ? menu.kind === "local"
      ? localToQ(menu.track, snap.meta[menu.track.id])
      : menu.kind === "dz"
        ? dzRow(menu.track).q
        : { key: `m${menu.playlistId}:${menu.index}`, title: menu.title, artist: menu.artist || "Unknown artist" }
    : null;
  const menuItem: PlaylistItem | null = menu
    ? menu.kind === "local"
      ? { kind: "local", id: menu.track.id }
      : menu.kind === "dz"
        ? { kind: "dz", track: stripPreview(menu.track) }
        : null
    : null;
  const menuDz = menu && menu.kind === "local" ? snap.meta[menu.track.id]?.dz : undefined;
  const menuLink = menu ? (menu.kind === "dz" ? menu.track.link : menuDz ? `https://www.deezer.com/track/${menuDz.id}` : "") : "";

  const findOne = async (t: LibTrack) => {
    setMenu(null);
    toast("Searching Deezer…");
    try {
      const r = await findOnDeezer(t);
      if (r) {
        setMeta(t.id, { dz: { id: r.id, title: r.title, artist: r.artist, artistId: r.artistId, album: r.album, albumId: r.albumId, cover: r.cover, at: Date.now() }, dzMissAt: undefined }, 500);
        toast(`Linked to ${r.title} by ${r.artist}`);
      } else {
        setMeta(t.id, { dzMissAt: Date.now() }, 500);
        toast("No match found on Deezer");
      }
    } catch (e) {
      toast(e instanceof Error ? e.message : "Deezer could not be reached");
    }
  };

  const openPlaylist = snap.playlists.find((p) => detail?.t === "playlist" && p.id === detail.id);

  // Playlist detail rows, memoized (v78): an 815-song list used to
  // rebuild every row — including a phone-library lookup per song — on
  // every render of the Music screen. Rows are only rebuilt when the
  // playlist, the library, the search, or a song's saved info changes,
  // and the memoized rows are what let the memoized SongRow skip
  // re-rendering.
  const playlistDetail = useMemo(() => {
    if (!openPlaylist) return null;
    const hasM3u = openPlaylist.items.some((i) => i.kind === "m3u");
    return { hasM3u, ...playlistDetailRows(openPlaylist, hasM3u ? deferredPlQuery : "") };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openPlaylist, deferredPlQuery, phoneIndex, index, snap.meta]);

  // ---------- render ----------
  const nav = (
    <div className="mh-stabs" role="tablist" aria-label="Music sections">
      {SUBS.map(([id, label]) => (
        <button key={id} type="button" role="tab" aria-selected={sub === id} className={sub === id ? "mh-stab mh-stab-on" : "mh-stab"} onClick={() => { setSub(id); setDetail(null); }}>
          {label}
        </button>
      ))}
    </div>
  );

  if (sub === "saved") {
    return (
      <>
        <section className="pn mh-panel" aria-label="Music">
          <h2 className="hw-h2">🎵 Music <span className="mh-beatthat">Beat That!</span></h2>
          {nav}
          <p className="mut mt-2">Songs you added to the app earlier (copied into it). They play with the original player below.</p>
        </section>
        {props.renderClassic()}
      </>
    );
  }

  const back = (label = "Back") => (
    <button type="button" className="mh-back" onClick={() => setDetail(null)}>← {label}</button>
  );
  const playBar = (rows: Row[]) => (
    <div className="mh-actions">
      <button type="button" className="hw-btn px-4 py-2 text-sm font-bold" onClick={() => playRows(rows, 0)} disabled={rows.length === 0}>▶ Play</button>
      <button type="button" className="hw-btn hw-btn-alt px-4 py-2 text-sm font-bold" onClick={() => shuffleRows(rows)} disabled={rows.length === 0}>🔀 Shuffle</button>
    </div>
  );

  let body: ReactNode = null;
  if (!snap.ready) {
    body = <p className="mut mt-3">Loading your music…</p>;
  } else if (detail?.t === "smart") {
    // The two smart cards on the Playlists tab, opened as lists.
    const isRecent = detail.kind === "recent";
    const tracks = isRecent ? recent : played;
    const rows = tracks.map(localRow);
    body = (
      <>
        {back("Playlists")}
        <h3 className="mh-h3">{isRecent ? "Recently added" : "Most played"}</h3>
        <p className="mut">
          {rows.length} {rows.length === 1 ? "track" : "tracks"}
          {isRecent ? " · newest first" : " · full plays in the Hunt Book"}
        </p>
        {!isRecent && rows.length === 0 && (
          <p className="mut">Play songs to build this list — every song you play all the way through counts toward it. Samsung Music's own play counts can't be read by the app, so this starts fresh here.</p>
        )}
        {playBar(rows)}
        <RowList rows={rows} currentKey={currentKey} onPlayAt={(i) => playRows(rows, i)} empty={<p className="mut mt-3">{isRecent ? "No songs on this phone yet." : "Nothing here yet."}</p>} />
      </>
    );
  } else if (detail && (detail.t === "album" || detail.t === "artist")) {
    const g = detail.t === "album" ? albums.find((a) => a.key === detail.key) : artists.find((a) => a.key === detail.key);
    const tracks = [...(g?.tracks ?? [])].sort((a, b) => (detail.t === "album" ? a.trackNo - b.trackNo : a.album.localeCompare(b.album) || a.trackNo - b.trackNo) || a.title.localeCompare(b.title));
    const rows = tracks.map(localRow);
    const title = detail.t === "album" ? (g as { album: string } | undefined)?.album : (g as { name: string } | undefined)?.name;
    body = (
      <>
        {back(detail.t === "album" ? "Albums" : "Artists")}
        <h3 className="mh-h3">{title ?? "Not found"}</h3>
        <p className="mut">{rows.length} songs</p>
        {playBar(rows)}
        <RowList rows={rows} currentKey={currentKey} onPlayAt={(i) => playRows(rows, i)} />
      </>
    );
  } else if (detail?.t === "wishlist") {
    const rows = snap.wishlist.map((d) => dzRow(d, { fromWishlist: true }));
    body = (
      <>
        {back("Playlists")}
        <h3 className="mh-h3">♡ Deezer wishlist</h3>
        <p className="mut">Songs you want to get. Tap one to hear a 30-second preview; the menu opens it in Deezer.</p>
        {playBar(rows)}
        <RowList rows={rows} currentKey={currentKey} onPlayAt={(i) => playRows(rows, i)} empty={<p className="mut mt-3">Empty. Use a song's menu in the Deezer tab to add one.</p>} />
      </>
    );
  } else if (detail?.t === "playlist" && openPlaylist) {
    const hasM3u = playlistDetail?.hasM3u ?? false;
    const rows = playlistDetail?.rows ?? [];
    const itemIdx = playlistDetail?.itemIdx ?? [];
    const playDetailAt = (i: number) => {
      if (hasM3u) void playM3uAt(openPlaylist, itemIdx[i] ?? 0);
      else playRows(rows, i);
    };
    const playAll = () => {
      if (hasM3u) {
        setShuffle(false);
        void playM3uAt(openPlaylist, 0, true);
      } else playRows(rows, 0);
    };
    const shuffleAll = () => {
      if (hasM3u) {
        setShuffle(true);
        void playM3uAt(openPlaylist, Math.floor(Math.random() * Math.max(1, openPlaylist.items.length)), true);
      } else shuffleRows(rows);
    };
    body = (
      <>
        {back("Playlists")}
        <div className="mh-detail-head">
          <h3 className="mh-h3">{openPlaylist.name}</h3>
          <button
            type="button"
            className="mh-fav-btn"
            aria-pressed={isFavoritePlaylist(openPlaylist.id)}
            aria-label={isFavoritePlaylist(openPlaylist.id) ? "Remove this playlist from favorites" : "Add this playlist to favorites"}
            onClick={() => {
              const on = toggleFavoritePlaylist(openPlaylist.id);
              toast(on ? "Added to favorites" : "Removed from favorites");
            }}
          >
            {isFavoritePlaylist(openPlaylist.id) ? "♥" : "♡"}
          </button>
        </div>
        <p className="mut">
          {plQuery.trim() && hasM3u ? `${rows.length} of ${openPlaylist.items.length} songs` : `${rows.length} songs`}
          {openPlaylist.fromDeezer ? " · from Deezer (plays your copy when you have one, a 30-second preview otherwise)" : ""}
          {hasM3u ? " · from an .m3u file" : ""}
        </p>
        {hasM3u && <p className="mut">Songs from your .m3u file — matched against the music on your phone. Tap one to play the full song.</p>}
        {hasM3u && lookup && lookup.total > 0 && <p className="mut">Scanning your phone… {lookup.done} of {lookup.total}</p>}
        {hasM3u && (
          <div className="mh-tools">
            <input className="mh-input" type="search" placeholder="Search this playlist…" value={plQuery} onChange={(e) => setPlQuery(e.target.value)} aria-label="Search playlist" />
          </div>
        )}
        <div className="mh-actions">
          <button type="button" className="hw-btn px-4 py-2 text-sm font-bold" onClick={playAll} disabled={rows.length === 0}>▶ Play</button>
          <button type="button" className="hw-btn hw-btn-alt px-4 py-2 text-sm font-bold" onClick={shuffleAll} disabled={rows.length === 0}>🔀 Shuffle</button>
          <button type="button" className="hw-btn hw-btn-alt px-4 py-2 text-sm font-bold" onClick={() => exportPlaylist(openPlaylist)} disabled={openPlaylist.items.length === 0}>Export .m3u</button>
        </div>
        <RowList rows={rows} currentKey={currentKey} onPlayAt={playDetailAt} empty={<p className="mut mt-3">{plQuery.trim() && hasM3u ? "No songs match that search." : "No songs yet. Use a song's menu to add it here."}</p>} />
        <button type="button" className="hw-btn hw-btn-alt mt-4 px-4 py-2 text-sm font-bold" onClick={() => deletePlaylist(openPlaylist)}>
          Delete this playlist
        </button>
      </>
    );
  } else if (sub === "favorites") {
    const favs = favoriteSongs();
    const favPls = snap.favorites.playlists
      .map((id) => snap.playlists.find((p) => p.id === id))
      .filter((p): p is Playlist => !!p);
    const empty = favs.rows.length === 0 && favs.missing.length === 0 && favPls.length === 0;
    body = (
      <>
        {favPls.length > 0 && (
          <>
            <h3 className="mh-h3">Playlists</h3>
            <ul className="mh-list">{favPls.map((p) => playlistRow(p))}</ul>
          </>
        )}
        <h3 className="mh-h3">Songs</h3>
        {favs.rows.length > 0 ? (
          <RowList rows={favs.rows} currentKey={currentKey} onPlayAt={(i) => playRows(favs.rows, i)} />
        ) : (
          !empty && <p className="mut mt-3">No favorite songs yet.</p>
        )}
        {favs.missing.length > 0 && (
          <p className="mut mt-3">Not on this phone right now: {favs.missing.map((f) => f.title).join(", ")} — scan again after the file is back.</p>
        )}
        {empty && (
          <p className="mut mt-3">Nothing favorited yet. Tap a song's ⋮ menu and choose "Add to favorites", or tap the ♡ on a playlist.</p>
        )}
      </>
    );
  } else if (sub === "songs") {
    body =
      snap.tracks.length === 0 ? (
        <div className="mh-empty">
          <p>No songs yet. Scan your phone and they all show up here; nothing is copied, songs play right where they are.</p>
          <button type="button" className="hw-btn px-5 py-3 text-base font-bold" disabled={scanBusy} onClick={() => void runScan()}>
            {scanBusy ? "Scanning…" : "🔍 Scan my phone for music"}
          </button>
        </div>
      ) : (
        <>
          <div className="mh-tools">
            <input className="mh-input" type="search" placeholder="Search songs, artists, albums…" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search songs" />
          </div>
          <SortRow
            label={TRACK_SORTS.find((s) => s.id === sort)?.label ?? "Name"}
            onCycle={() => {
              const i = TRACK_SORTS.findIndex((s) => s.id === sort);
              setSort(TRACK_SORTS[(i + 1) % TRACK_SORTS.length]!.id);
            }}
          />
          {playBar(songRows)}
          <RowList rows={songRows} currentKey={currentKey} onPlayAt={(i) => playRows(songRows, i)} empty={<p className="mut mt-3">No songs match that search.</p>} />
        </>
      );
  } else if (sub === "albums") {
    body = (
      <div className="mh-grid">
        {albums.map((a) => (
          <button key={a.key} type="button" className="mh-card" onClick={() => setDetail({ t: "album", key: a.key })}>
            <ArtImg uri={a.tracks[0]?.uri} id={a.tracks[0]?.id} cover={snap.meta[a.tracks[0]?.id ?? ""]?.dz?.cover} className="mh-card-art" />
            <span className="mh-row-title">{a.album}</span>
            <span className="mh-row-sub">{a.artist || "Unknown artist"} · {a.tracks.length}</span>
          </button>
        ))}
        {albums.length === 0 && <p className="mut">Scan your phone first (Tracks tab).</p>}
      </div>
    );
  } else if (sub === "artists") {
    body = (
      <ul className="mh-list">
        {artists.map((a) => (
          <li key={a.key} className="mh-row">
            <button type="button" className="mh-row-main" onClick={() => setDetail({ t: "artist", key: a.key })}>
              <ArtImg uri={a.tracks[0]?.uri} id={a.tracks[0]?.id} cover={snap.meta[a.tracks[0]?.id ?? ""]?.dz?.cover} />
              <span className="mh-row-text"><span className="mh-row-title">{a.name}</span><span className="mh-row-sub">{a.tracks.length} songs</span></span>
            </button>
          </li>
        ))}
        {artists.length === 0 && <p className="mut">Scan your phone first (Tracks tab).</p>}
      </ul>
    );
  } else if (sub === "playlists") {
    const topRecent = recent[0];
    const topPlayed = played[0];
    body = (
      <>
        <div className="mh-tools">
          <input className="mh-input" placeholder="New playlist name" value={newName} onChange={(e) => setNewName(e.target.value)} aria-label="New playlist name" />
          <button type="button" className="hw-btn px-4 py-2 text-sm font-bold" onClick={() => { const pl = createPlaylist(newName); if (pl) { setNewName(""); setDetail({ t: "playlist", id: pl.id }); } }}>Create</button>
        </div>
        <div className="mh-actions">
          <button type="button" className="hw-btn hw-btn-alt px-4 py-2 text-sm font-bold" onClick={() => importInputRef.current?.click()}>Import .m3u</button>
          <button type="button" className="hw-btn hw-btn-alt px-4 py-2 text-sm font-bold" onClick={() => void exportAllPlaylists()} disabled={snap.playlists.length === 0}>Export all</button>
        </div>
        <input ref={importInputRef} type="file" accept=".m3u,.m3u8" hidden onChange={(e) => void importM3uFile(e.target.files?.[0] ?? null)} aria-label="Import an .m3u playlist file" />
        <SortRow label="Name" hint={plSortDir === "asc" ? "↑" : "↓"} onCycle={() => setPlSortDir((d) => (d === "asc" ? "desc" : "asc"))} />
        <div className="mh-smart-row">
          <button type="button" className="mh-smart-card" onClick={() => setDetail({ t: "smart", kind: "recent" })}>
            <ArtImg uri={topRecent?.uri} id={topRecent?.id} cover={topRecent ? snap.meta[topRecent.id]?.dz?.cover : undefined} className="mh-smart-art" fallback={<img src={logoImg} alt="" className="mh-flame-img" />} />
            <span className="mh-smart-name">Recently added</span>
            <span className="mh-smart-count">{recent.length} {recent.length === 1 ? "track" : "tracks"}</span>
          </button>
          <button type="button" className="mh-smart-card" onClick={() => setDetail({ t: "smart", kind: "played" })}>
            <ArtImg uri={topPlayed?.uri} id={topPlayed?.id} cover={topPlayed ? snap.meta[topPlayed.id]?.dz?.cover : undefined} className="mh-smart-art" fallback={<img src={logoImg} alt="" className="mh-flame-img" />} />
            <span className="mh-smart-name">Most played</span>
            <span className="mh-smart-count">{played.length} {played.length === 1 ? "track" : "tracks"}</span>
          </button>
        </div>
        <div className="mh-pl-wrap">
          <ul className="mh-list mh-pl-list">
            <li className="mh-row"><button type="button" className="mh-row-main" onClick={() => setDetail({ t: "wishlist" })}><span className="mh-art"><span>♡</span></span><span className="mh-row-text"><span className="mh-row-title">Deezer wishlist</span><span className="mh-row-sub">{snap.wishlist.length} songs to get</span></span></button></li>
            {sortedPlaylists.map((p) => playlistRow(p))}
          </ul>
          {railLetters.length > 0 && (
            <div className="mh-az-rail" aria-label="Jump to a letter">
              {railLetters.map((L) => (
                <button key={L} type="button" className="mh-az-btn" onClick={() => scrollToLetter(L)} aria-label={`Playlists starting with ${L}`}>{L}</button>
              ))}
            </div>
          )}
        </div>
      </>
    );
  } else if (sub === "deezer") {
    body = <DeezerPanel dzRow={dzRow} playRows={playRows} currentKey={currentKey} toast={toast} snapTracks={snap.tracks.length} matched={Object.values(snap.meta).filter((m) => m.dz).length} />;
  }

  return (
    <>
      <section className="pn mh-panel" aria-label="Music">
        <div className="mh-head">
          <h2 className="hw-h2">🎵 Music <span className="mh-beatthat">Beat That!</span></h2>
          <button type="button" className="mh-pill" onClick={() => setShowLog(true)} aria-label="Open the playback log">🐞 Log</button>
          {nativeOk && (
            <button type="button" className="hw-btn hw-btn-alt px-3 py-2 text-sm font-bold" disabled={scanBusy} onClick={() => void runScan()}>
              {scanBusy ? "Scanning…" : snap.tracks.length ? "Rescan" : "Scan"}
            </button>
          )}
        </div>
        <p className="mut">{snap.tracks.length ? `${snap.tracks.length} songs on this phone · scanned ${ago(snap.scannedAt)}` : "Your phone's music, plus Deezer."}</p>
        {scanMsg && <p role="status" className="mh-note">{scanMsg}</p>}
        {nav}
        {body}
      </section>

      {showLog && createPortal(
        <div className="mh-sheet-back" onClick={() => setShowLog(false)}>
          <div className="mh-sheet" role="dialog" aria-label="Playback log" onClick={(e) => e.stopPropagation()}>
            <p className="mh-sheet-title">Playback log</p>
            <textarea className="np-log" readOnly value={hwlog || "Nothing logged yet."} aria-label="Playback log" />
            <button type="button" onClick={clearHwLog}>Clear log</button>
            <button type="button" className="mh-sheet-cancel" onClick={() => setShowLog(false)}>Close</button>
          </div>
        </div>,
        document.body,
      )}

      {menu && menu.kind === "m3u" && menuQ && createPortal(
        <div className="mh-sheet-back" onClick={() => setMenu(null)}>
          <div className="mh-sheet" role="dialog" aria-label="Song options" onClick={(e) => e.stopPropagation()}>
            <p className="mh-sheet-title">{menuQ.title}<br /><span className="mh-row-sub">{menuQ.artist}</span></p>
            <button type="button" onClick={() => { setPlaylists(snap.playlists.map((p) => (p.id === menu.playlistId ? { ...p, items: p.items.filter((_, j) => j !== menu.index) } : p))); setMenu(null); toast("Removed from this playlist"); }}>Remove from this playlist</button>
            <button type="button" className="mh-sheet-cancel" onClick={() => setMenu(null)}>Close</button>
          </div>
        </div>,
        document.body,
      )}

      {menu && menuQ && menuItem && createPortal(
        <div className="mh-sheet-back" onClick={() => setMenu(null)}>
          <div className="mh-sheet" role="dialog" aria-label="Song options" onClick={(e) => e.stopPropagation()}>
            <p className="mh-sheet-title">{menuQ.title}<br /><span className="mh-row-sub">{menuQ.artist}</span></p>
            {!pick ? (
              <>
                <button type="button" onClick={() => { enqueue(menuQ, true); toast("Playing next"); setMenu(null); }}>Play next</button>
                <button type="button" onClick={() => { enqueue(menuQ); toast("Added to the queue"); setMenu(null); }}>Add to queue</button>
                {menu.kind === "local" && (
                  <button type="button" onClick={() => { const on = toggleFavoriteSong({ key: `l${menu.track.id}`, title: menu.track.title, artist: menu.track.artist, cover: snap.meta[menu.track.id]?.dz?.cover, localId: menu.track.id }); toast(on ? "Added to favorites" : "Removed from favorites"); setMenu(null); }}>
                    {isFavoriteSong(`l${menu.track.id}`) ? "♥ Remove from favorites" : "♡ Add to favorites"}
                  </button>
                )}
                {menu.kind === "dz" && (
                  <button type="button" onClick={() => { const on = toggleFavoriteSong({ key: `d${menu.track.id}`, title: menu.track.title, artist: menu.track.artist, cover: menu.track.cover, dzId: menu.track.id }); toast(on ? "Added to favorites" : "Removed from favorites"); setMenu(null); }}>
                    {isFavoriteSong(`d${menu.track.id}`) ? "♥ Remove from favorites" : "♡ Add to favorites"}
                  </button>
                )}
                <button type="button" onClick={() => setPick(true)}>Add to playlist…</button>
                {menu.kind === "local" && !menuDz && <button type="button" onClick={() => void findOne(menu.track)}>Find on Deezer</button>}
                {menu.kind === "dz" && !menu.fromWishlist && !snap.wishlist.some((w) => w.id === menu.track.id) && (
                  <button type="button" onClick={() => { setWishlist([...snap.wishlist, stripPreview(menu.track)]); toast("Added to your Deezer wishlist"); setMenu(null); }}>♡ Add to wishlist</button>
                )}
                {menu.kind === "dz" && menu.fromWishlist && (
                  <button type="button" onClick={() => { setWishlist(snap.wishlist.filter((w) => w.id !== menu.track.id)); setMenu(null); }}>Remove from wishlist</button>
                )}
                {menu.kind === "dz" && menu.fromPlaylist && (
                  <button type="button" onClick={() => { const pid = menu.fromPlaylist; setPlaylists(snap.playlists.map((p) => (p.id === pid ? { ...p, items: p.items.filter((x) => !(x.kind === "dz" && x.track.id === menu.track.id)) } : p))); setMenu(null); }}>Remove from this playlist</button>
                )}
                {detail?.t === "playlist" && menu.kind === "local" && (
                  <button type="button" onClick={() => { const pid = detail.id; const tid = menu.track.id; setPlaylists(snap.playlists.map((p) => (p.id === pid ? { ...p, items: p.items.filter((x) => !(x.kind === "local" && x.id === tid)) } : p))); setMenu(null); }}>Remove from this playlist</button>
                )}
                {menuLink && <a href={menuLink} target="_blank" rel="noreferrer" onClick={() => setMenu(null)}>Open in Deezer</a>}
                <button type="button" className="mh-sheet-cancel" onClick={() => setMenu(null)}>Close</button>
              </>
            ) : (
              <>
                {snap.playlists.map((p) => (
                  <button key={p.id} type="button" onClick={() => { addToPlaylist(p, menuItem); setMenu(null); }}>{p.name}</button>
                ))}
                <div className="mh-tools">
                  <input className="mh-input" placeholder="New playlist name" value={newName} onChange={(e) => setNewName(e.target.value)} aria-label="New playlist name" />
                  <button type="button" className="hw-btn px-3 py-2 text-sm font-bold" onClick={() => { const pl = createPlaylist(newName); if (pl) { setNewName(""); addToPlaylist({ ...pl, items: [] }, menuItem); setMenu(null); } }}>Create + add</button>
                </div>
                <button type="button" className="mh-sheet-cancel" onClick={() => setPick(false)}>Back</button>
              </>
            )}
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}

// ---------------- Deezer tab ----------------
let chartCache: DzTrack[] | null = null;

function DeezerPanel(props: {
  dzRow: (d: DzTrack) => Row;
  playRows: (rows: Row[], i: number) => void;
  currentKey: string;
  toast: (m: string) => void;
  snapTracks: number;
  matched: number;
}) {
  const snap = useMusicStore();
  const job = useMatchJob();
  const [q, setQ] = useState("");
  const [results, setResults] = useState<DzTrack[] | null>(null);
  const [resultsTitle, setResultsTitle] = useState("");
  const [chart, setChart] = useState<DzTrack[] | null>(chartCache);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [link, setLink] = useState(snap.settings.dzUser);
  const [pl, setPl] = useState<DzPlaylist | null>(null);
  const [userView, setUserView] = useState<{ name: string; playlists: DzPlaylistInfo[] } | null>(null);

  useEffect(() => {
    if (chartCache) return;
    let alive = true;
    chartTracks(40).then((c) => { chartCache = c; if (alive) setChart(c); }).catch(() => {});
    return () => { alive = false; };
  }, []);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setErr("");
    try { await fn(); } catch (e) { setErr(e instanceof Error ? e.message : "Something went wrong."); } finally { setBusy(false); }
  };
  const search = () => {
    const text = q.trim();
    if (!text) return;
    void run(async () => { setPl(null); setUserView(null); setResults(await searchTracks(text, 30)); setResultsTitle(`Results for "${text}"`); });
  };
  const openPlaylist = (id: number) =>
    run(async () => { setUserView(null); setResults(null); setPl(await getPlaylist(id)); });
  const doImport = () =>
    run(async () => {
      const found = await parseDeezerInput(link);
      if (!found) throw new Error("That doesn't look like a Deezer link. Paste a playlist or profile link, or a profile number.");
      setPl(null); setUserView(null); setResults(null);
      if (found.kind === "playlist") setPl(await getPlaylist(found.id));
      else if (found.kind === "user") {
        setUserView(await userPlaylists(found.id));
        setMusicSettings({ dzUser: String(found.id) });
      } else if (found.kind === "track") { setResults([await getTrack(found.id)]); setResultsTitle("Song"); }
      else if (found.kind === "artist") { setResults(await artistTop(found.id)); setResultsTitle("Artist's top songs"); }
      else { setResults(await albumTracks(found.id)); setResultsTitle("Album"); }
    });

  const plRows = pl ? pl.tracks.map(props.dzRow) : [];
  const onPhone = plRows.filter((r) => r.badge === "On phone").length;
  const listRows = (results ?? chart ?? []).map(props.dzRow);

  return (
    <>
      <div className="mh-card-wide">
        <h3 className="mh-h3">Link your library with Deezer</h3>
        <p className="mut">{props.snapTracks === 0 ? "Scan your phone first." : `${props.matched} of ${props.snapTracks} songs linked. Linking adds covers and a Deezer link to your songs.`}</p>
        {job.busy ? (
          <>
            <progress className="mh-progress" value={job.done} max={Math.max(1, job.total)} />
            <p className="mut">Checking {job.done} of {job.total} · {job.found} found. Keep the app open.</p>
            <button type="button" className="hw-btn hw-btn-alt px-4 py-2 text-sm font-bold" onClick={stopMatching}>Pause</button>
          </>
        ) : (
          <button type="button" className="hw-btn px-4 py-2 text-sm font-bold" disabled={props.snapTracks === 0} onClick={() => void startMatching()}>
            {props.matched > 0 ? "Continue linking" : "Start linking"}
          </button>
        )}
        {job.error && <p className="mh-note">{job.error}</p>}
      </div>

      <div className="mh-tools">
        <input className="mh-input" type="search" placeholder="Search Deezer…" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === "Enter" && search()} aria-label="Search Deezer" />
        <button type="button" className="hw-btn px-4 py-2 text-sm font-bold" disabled={busy} onClick={search}>Go</button>
      </div>
      <div className="mh-tools">
        <input className="mh-input" placeholder="Deezer playlist link or profile number" value={link} onChange={(e) => setLink(e.target.value)} aria-label="Deezer link" autoCapitalize="none" autoCorrect="off" />
        <button type="button" className="hw-btn hw-btn-alt px-4 py-2 text-sm font-bold" disabled={busy || !link.trim()} onClick={doImport}>Open</button>
      </div>
      <p className="mut">Sign-in is not possible (Deezer is not accepting new apps), but any public playlist or profile works.</p>
      {err && <p role="alert" className="mh-note">{err}</p>}
      {busy && <p className="mut">Loading…</p>}

      {userView && (
        <>
          <h3 className="mh-h3">{userView.name}'s playlists</h3>
          <ul className="mh-list">
            {userView.playlists.map((p) => (
              <li key={p.id} className="mh-row">
                <button type="button" className="mh-row-main" onClick={() => void openPlaylist(p.id)}>
                  <ArtImg cover={p.cover} />
                  <span className="mh-row-text"><span className="mh-row-title">{p.title}</span><span className="mh-row-sub">{p.count} songs</span></span>
                </button>
              </li>
            ))}
            {userView.playlists.length === 0 && <p className="mut">No public playlists.</p>}
          </ul>
        </>
      )}

      {pl && (
        <>
          <h3 className="mh-h3">{pl.title}</h3>
          <p className="mut">{pl.creator ? `by ${pl.creator} · ` : ""}{pl.tracks.length} songs · {onPhone} already on your phone</p>
          <div className="mh-actions">
            <button type="button" className="hw-btn px-4 py-2 text-sm font-bold" onClick={() => props.playRows(plRows, 0)}>▶ Play</button>
            <button
              type="button"
              className="hw-btn hw-btn-alt px-4 py-2 text-sm font-bold"
              onClick={() => {
                setPlaylists([...snap.playlists, { id: newId(), name: pl.title, createdAt: Date.now(), items: pl.tracks.map((t) => ({ kind: "dz" as const, track: stripPreview(t) })), fromDeezer: pl.id }]);
                props.toast("Saved to your playlists");
              }}
            >
              Save to my playlists
            </button>
          </div>
          <RowList rows={plRows} currentKey={props.currentKey} onPlayAt={(i) => props.playRows(plRows, i)} />
        </>
      )}

      {!pl && !userView && (
        <>
          <h3 className="mh-h3">{results ? resultsTitle : "Top songs on Deezer"}</h3>
          <RowList rows={listRows} currentKey={props.currentKey} onPlayAt={(i) => props.playRows(listRows, i)} empty={<p className="mut mt-3">{results ? "Nothing found." : "Loading the charts…"}</p>} />
        </>
      )}

      <p className="mut mt-4">Songs that are not on your phone play as 30-second previews; use a song's menu to open the full song in Deezer.</p>
      {props.matched > 0 && (
        <button type="button" className="hw-btn hw-btn-alt mt-2 px-4 py-2 text-sm font-bold" onClick={() => { clearDeezerMeta(); props.toast("Deezer links cleared"); }}>
          Clear Deezer links
        </button>
      )}
    </>
  );
}
