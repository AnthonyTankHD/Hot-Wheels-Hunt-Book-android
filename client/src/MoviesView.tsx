// Movies — a Movie Section that STREAMS the Hot Wheels films from
// the Internet Archive (Anthony's idea, 2026-12-02; Android app).
//
// The 5 films are the exact list + URLs from the Beat That Hub
// theater (patch-21, 2026-11-25 — see
// ~/workspace/hot-wheels-beat-that/movie-theater/scripts/movie_theater.gd):
// the Archive.org item "4-k-remastered-hot-wheels", 4K remastered.
// The app NEVER downloads or stores the films: playback is a plain
// HTML5 <video> pointed at the archive.org MP4, preload="metadata"
// only, and the native controls carry controlsList="nodownload" so
// the download button is not offered. Watching awards no points and
// changes nothing in the collection — watching is not collecting.
//
// COVERS: Anthony sent all 5 himself (2026-12-02) — the World Race
// DVD cover, and the four AcceleRacers covers cropped from the 4-in-1
// box art. They live in client/src/assets/movie-*.jpg and are wired
// through MOVIE_COVERS below (one slot per film, easy to swap later);
// the title card in the film's theater color is the fallback if a
// cover is ever missing.

import { useEffect, useState } from "react";

import worldRaceCover from "./assets/movie-world-race.jpg";
import ignitionCover from "./assets/movie-ignition.jpg";
import speedOfSilenceCover from "./assets/movie-speed-of-silence.jpg";
import breakingPointCover from "./assets/movie-breaking-point.jpg";
import ultimateRaceCover from "./assets/movie-ultimate-race.jpg";

export const MOVIE_STREAM_BASE = "https://archive.org/download/4-k-remastered-hot-wheels/";

export type MovieFilm = {
  id: string;
  title: string;
  series: string;
  part: string;
  file: string;
  color: string;
};

export const MOVIE_FILMS: MovieFilm[] = [
  {
    id: "world-race",
    title: "Hot Wheels World Race (2003)",
    series: "World Race",
    part: "Film 1 of 5",
    file: "%5B4K%20REMASTERED%5D%20%20HOT%20WHEELS%20WORLD%20RACE%20%20FULL%20MOVIE.mp4",
    color: "#bf1a1a",
  },
  {
    id: "ignition",
    title: "AcceleRacers: Ignition",
    series: "AcceleRacers",
    part: "Film 2 of 5",
    file: "%5B4K%20REMASTERED%5D%20ACCELERACERS%201.0%20-%20IGNITION%20%20FULL%20MOVIE.mp4",
    color: "#1a59bf",
  },
  {
    id: "speed-of-silence",
    title: "AcceleRacers: The Speed of Silence",
    series: "AcceleRacers",
    part: "Film 3 of 5",
    file: "%5B4K%20REMASTERED%5D%20ACCELERACERS%202.0%20-%20THE%20SPEED%20OF%20SILENCE%20%20FULL%20MOVIE.mp4",
    color: "#1a8c8c",
  },
  {
    id: "breaking-point",
    title: "AcceleRacers: Breaking Point",
    series: "AcceleRacers",
    part: "Film 4 of 5",
    file: "%5B4K%20REMASTERED%5D%20ACCELERACERS%203.0%20-%20BREAKING%20POINT%20%20FULL%20MOVIE.mp4",
    color: "#d9730d",
  },
  {
    id: "ultimate-race",
    title: "AcceleRacers: The Ultimate Race",
    series: "AcceleRacers",
    part: "Film 5 of 5",
    file: "%5B4K%20REMASTERED%5D%20ACCELERACERS%204.0%20-%20THE%20ULTIMATE%20RACE%20%20FULL%20MOVIE.mp4",
    color: "#8c26b3",
  },
];

export function movieStreamUrl(film: MovieFilm): string {
  return MOVIE_STREAM_BASE + film.file;
}

// Cover art, one slot per film. Anthony sent all 5 covers himself
// (2026-12-02): the World Race DVD cover, and the four AcceleRacers
// covers cropped from the 4-in-1 box art. To swap one later, drop the
// new file into client/src/assets/ and change that film's import
// below — the card renders the cover when present and the title card
// otherwise, so the mapping is the only thing that changes.
export const MOVIE_COVERS: Record<string, string | null> = {
  "world-race": worldRaceCover,
  ignition: ignitionCover,
  "speed-of-silence": speedOfSilenceCover,
  "breaking-point": breakingPointCover,
  "ultimate-race": ultimateRaceCover,
};

export function MoviesView(props: { onToast: (msg: string) => void }) {
  const [playingId, setPlayingId] = useState<string | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [offline, setOffline] = useState(
    typeof navigator !== "undefined" && navigator.onLine === false,
  );

  useEffect(() => {
    const update = () => setOffline(navigator.onLine === false);
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);

  const playing = playingId ? MOVIE_FILMS.find((f) => f.id === playingId) ?? null : null;

  const playFilm = (film: MovieFilm) => {
    if (offline) {
      props.onToast("You're offline — the movies stream from the internet, so connect and come back.");
      return;
    }
    setLoadError(false);
    setPlayingId(film.id);
  };

  const closePlayer = () => {
    // Unmounting the <video> stops the stream — nothing keeps
    // playing after the player closes.
    setPlayingId(null);
    setLoadError(false);
  };

  return (
    <div>
      <section aria-label="Movies" className="pn">
        <h1 className="hw-h2" style={{ fontSize: 20 }}>🎥 Movies</h1>
        <p className="mut mt-2">
          Hot Wheels World Race and all four AcceleRacers films. They stream from archive.org, so you need
          internet to watch — nothing is downloaded, and watching never changes your collection or points.
        </p>

        {offline && (
          <p className="movie-offline" role="status">
            You&apos;re offline — the movies stream from the internet, so connect and come back to watch.
          </p>
        )}

        {playing ? (
          <div className="movie-player" role="region" aria-label={`Now playing ${playing.title}`}>
            <div className="gallery-head-row">
              <button type="button" className="hw-btn hw-btn-alt px-4 py-2 text-sm font-bold" onClick={closePlayer}>
                ← Back to movies
              </button>
              <h2 className="hw-h2" style={{ fontSize: 17 }}>{playing.title}</h2>
            </div>
            {loadError ? (
              <p className="mut mt-3" role="alert">
                That film wouldn&apos;t load — check your connection and try again.
              </p>
            ) : (
              <video
                key={playing.id}
                className="movie-video"
                controls
                playsInline
                preload="metadata"
                controlsList="nodownload"
                src={movieStreamUrl(playing)}
                onError={() => setLoadError(true)}
                aria-label={playing.title}
              />
            )}
            <p className="mut mt-2">Streaming from archive.org — {playing.part}.</p>
          </div>
        ) : (
          <ul className="movie-list mt-3">
            {MOVIE_FILMS.map((film, i) => {
              const cover = MOVIE_COVERS[film.id] ?? null;
              return (
                <li key={film.id} className="gi movie-card">
                  <button
                    type="button"
                    className="movie-card-btn"
                    onClick={() => playFilm(film)}
                    aria-label={`Play ${film.title}`}
                  >
                    {cover ? (
                      <img src={cover} alt="" className="movie-cover" />
                    ) : (
                      <span className="movie-cover movie-cover--title" style={{ background: film.color }} aria-hidden="true">
                        <b>{i + 1}</b>
                        <small>{film.series}</small>
                      </span>
                    )}
                    <span className="movie-card-text">
                      <b>{film.title}</b>
                      <small>{film.series} · {film.part}</small>
                    </span>
                    <span className="movie-play" aria-hidden="true">▶ Play</span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
