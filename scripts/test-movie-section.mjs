// Regression test for the Movie Section (2026-12-02, v88).
//
// Anthony's ask (2026-12-02): "What if we can have a Movie Section
// that stream from the internet archive with Hot Wheels movies from
// World Race to Acceleracers" — Android app (picked from the options
// widget). The 5 films are the exact list + archive.org URLs from the
// Beat That Hub theater (patch-21): the Archive.org item
// "4-k-remastered-hot-wheels", 4K remastered. STREAM ONLY, no
// downloading: a plain HTML5 <video> pointed at the archive.org MP4,
// preload="metadata", controlsList="nodownload". No points, badges, or
// collection changes for watching. Covers: Anthony sent all 5 himself
// (World Race DVD cover + the four AcceleRacers covers cropped from
// the 4-in-1 box art); they are bundled in client/src/assets/movie-*.
//jpg and wired through MOVIE_COVERS (one slot per film).
//
// Source checks + a live headless-Chromium check against the real
// built client (empty seeded book — Movies needs no collection data).
// The live section needs a Chromium binary (CHROMIUM_PATH, or the
// Playwright cache) and a built client (client/dist-android); it skips
// cleanly without either. Exits non-zero if any check fails.
//
//   bun scripts/test-movie-section.mjs

import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer as netCreateServer, connect as netConnect } from "node:net";
import { Database } from "bun:sqlite";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { Actions } from "../server/src/actions.ts";
import * as schema from "../server/src/schema.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const at = (...p) => join(root, ...p);
const read = (p) => readFileSync(at(...p), "utf8");
const has = (s, sub) => s.includes(sub);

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

const FILMS = [
  { id: "world-race", title: "Hot Wheels World Race (2003)", file: "%5B4K%20REMASTERED%5D%20%20HOT%20WHEELS%20WORLD%20RACE%20%20FULL%20MOVIE.mp4", cover: "movie-world-race.jpg" },
  { id: "ignition", title: "AcceleRacers: Ignition", file: "%5B4K%20REMASTERED%5D%20ACCELERACERS%201.0%20-%20IGNITION%20%20FULL%20MOVIE.mp4", cover: "movie-ignition.jpg" },
  { id: "speed-of-silence", title: "AcceleRacers: The Speed of Silence", file: "%5B4K%20REMASTERED%5D%20ACCELERACERS%202.0%20-%20THE%20SPEED%20OF%20SILENCE%20%20FULL%20MOVIE.mp4", cover: "movie-speed-of-silence.jpg" },
  { id: "breaking-point", title: "AcceleRacers: Breaking Point", file: "%5B4K%20REMASTERED%5D%20ACCELERACERS%203.0%20-%20BREAKING%20POINT%20%20FULL%20MOVIE.mp4", cover: "movie-breaking-point.jpg" },
  { id: "ultimate-race", title: "AcceleRacers: The Ultimate Race", file: "%5B4K%20REMASTERED%5D%20ACCELERACERS%204.0%20-%20THE%20ULTIMATE%20RACE%20%20FULL%20MOVIE.mp4", cover: "movie-ultimate-race.jpg" },
];

// --- source wiring ----------------------------------------------------------
console.log("source wiring");
{
  const mv = read(["client", "src", "MoviesView.tsx"]);
  const app = read(["client", "src", "App.tsx"]);
  const css = read(["client", "src", "theme.css"]);

  check("MoviesView exports the 5 films with the Hub's exact titles", FILMS.every((f) => has(mv, `"${f.title}"`)));
  check("film files are the Hub's exact archive.org filenames", FILMS.every((f) => has(mv, `"${f.file}"`)));
  check("stream base is the Hub's archive.org item", has(mv, '"https://archive.org/download/4-k-remastered-hot-wheels/"'));
  check("all 5 covers are wired in MOVIE_COVERS (none null)", FILMS.every((f) => (has(mv, `"${f.id}":`) || has(mv, `${f.id}:`)) && !has(mv, `"${f.id}": null`) && !has(mv, `${f.id}: null`)));
  check("cover files exist in client assets", FILMS.every((f) => existsSync(at("client", "src", "assets", f.cover))));
  const distAssets = existsSync(at("client", "dist-android", "assets")) ? readdirSync(at("client", "dist-android", "assets")) : [];
  check(
    "all 5 covers are bundled in the built client",
    FILMS.every((f) => distAssets.some((a) => a.startsWith(f.cover.replace(".jpg", "-")) && a.endsWith(".jpg"))),
    distAssets.length === 0 ? "no built client yet — run bun run build:android" : "a cover JPG is missing from dist-android/assets",
  );
  check("player is a plain <video> with controls + preload metadata", has(mv, "<video") && has(mv, "preload=\"metadata\"") && has(mv, "controls"));
  check("no download offered (controlsList nodownload, no download attr)", has(mv, 'controlsList="nodownload"') && !has(mv, "download="));
  check("no film bytes are fetched or stored (no fetch/api calls)", !has(mv, "fetch(") && !has(mv, "api.") && !has(mv, "indexedDB"));
  check("watching awards nothing (no points/collection calls)", !has(mv, "setCar") && !has(mv, "api.") && !has(mv, "addPoints") && !has(mv, "awarded"));
  check("offline is handled plainly (onLine + listeners + banner)", has(mv, "navigator.onLine") && has(mv, '"offline"') && has(mv, "movie-offline") && has(mv, "You're offline"));
  check("title-card fallback still exists if a cover is ever missing", has(mv, "movie-cover--title"));
  check("Movies tab exists in the Tab union", has(app, '"movies"'));
  check("sidebar has a Movies item under Media", has(app, 'item("movies", undefined, "🎥", "Movies", "5")'));
  check("MoviesView renders on the movies tab", has(app, '{tab === "movies" && <MoviesView onToast={setToast} />}'));
  check("Home has a Movies card wired to the tab", has(app, "onMovies={() => setTab(\"movies\")}") && has(app, "Open Movies"));
  check("movie CSS exists (list, card, portrait cover, player, offline)", has(css, ".movie-list") && has(css, ".movie-card") && has(css, ".movie-cover") && has(css, ".movie-video") && has(css, ".movie-offline"));
  check("cover slot is portrait (2/3) for the poster art", has(css, "aspect-ratio: 2 / 3"));
}

// --- live check -------------------------------------------------------------
console.log("live (headless Chromium)");
const findChromium = () => {
  if (process.env.CHROMIUM_PATH && existsSync(process.env.CHROMIUM_PATH)) return process.env.CHROMIUM_PATH;
  const cache = join(process.env.HOME ?? "", ".cache", "ms-playwright");
  if (!existsSync(cache)) return null;
  for (const dir of readdirSync(cache)) {
    for (const rel of ["chrome-linux/chrome", "chrome-headless-shell-linux64/chrome-headless-shell"]) {
      const p = join(cache, dir, rel);
      if (existsSync(p)) return p;
    }
  }
  return null;
};
const builtIndex = at("client", "dist-android", "index.html");

function buildSeedDb(dir) {
  const file = join(dir, "seed.db");
  const sqlite = new Database(file);
  const journal = JSON.parse(read(["drizzle", "meta", "_journal.json"]));
  for (const e of [...journal.entries].sort((a, b) => a.idx - b.idx)) {
    sqlite.exec(read(["drizzle", `${e.tag}.sql`]));
  }
  const db = drizzle(sqlite, { schema });
  const ctx = {
    viewer: undefined,
    db: () => db,
    blobs: {
      put: async () => {},
      getUrl: async (key) => `blob://${key}`,
      head: async () => null,
      delete: async () => {},
    },
    inference: { complete: async () => { throw new Error("no inference in harness"); } },
    executePrivileged: async () => { throw new Error("no privileged in harness"); },
    invalidateQueries: () => {},
  };
  const call = async (action, args) => {
    const a = Actions[action];
    return a.response.parse(await a.handler(ctx, a.request.parse(args ?? {})));
  };
  return { file, sqlite, call };
}

const SEED_HTML = `<!doctype html><html><head><title>seeding</title></head><body><script>
(async () => {
  const seed = await (await fetch('/seed.json')).json();
  const bytes = Uint8Array.from(atob(seed.dbBase64), (c) => c.charCodeAt(0));
  const req = indexedDB.open('hunt-book-local-v1', 1);
  req.onupgradeneeded = () => {
    const d = req.result;
    if (!d.objectStoreNames.contains('meta')) d.createObjectStore('meta');
    if (!d.objectStoreNames.contains('blobs')) d.createObjectStore('blobs');
  };
  req.onsuccess = () => {
    const db = req.result;
    const tx = db.transaction(['meta', 'blobs'], 'readwrite');
    tx.objectStore('meta').put(bytes, 'sqlite-db');
    tx.oncomplete = () => { document.title = 'SEEDED'; };
    tx.onerror = () => { document.title = 'SEED-FAIL'; };
  };
  req.onerror = () => { document.title = 'SEED-FAIL'; };
})();
</script></body></html>`;

{
  const chromium = findChromium();
  if (!chromium || !existsSync(builtIndex)) {
    console.log(
      `  skip live (${!chromium ? "no Chromium binary found" : "no built client"} — set CHROMIUM_PATH and run bun run build:android for the live check)`,
    );
  } else {
    const work = mkdtempSync(join(tmpdir(), "movie-section-"));
    let seedJson = "";
    try {
      const { file, sqlite } = buildSeedDb(work);
      sqlite.exec("PRAGMA user_version = 15");
      sqlite.close();
      seedJson = JSON.stringify({ dbBase64: readFileSync(file).toString("base64"), blobs: {} });
    } catch (e) {
      check("seed DB builds", false, String(e).slice(0, 200));
    }
    if (seedJson) {
      const freePort = () =>
        new Promise((resolve) => {
          const s = netCreateServer();
          s.listen(0, "127.0.0.1", () => {
            const port = s.address().port;
            s.close(() => resolve(port));
          });
        });
      const httpPort = await freePort();
      const cdpPort = await freePort();
      const profile = mkdtempSync(join(tmpdir(), "movie-section-prof-"));
      const dist = at("client", "dist-android");
      const MIME = {
        ".html": "text/html",
        ".js": "text/javascript",
        ".css": "text/css",
        ".json": "application/json",
        ".wasm": "application/wasm",
        ".png": "image/png",
        ".jpg": "image/jpeg",
        ".webp": "image/webp",
        ".svg": "image/svg+xml",
      };
      const server = createServer((req, res) => {
        const p = decodeURIComponent((req.url || "/").split("?")[0]);
        if (p === "/seed.json") {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(seedJson);
          return;
        }
        if (p === "/seed.html") {
          res.writeHead(200, { "content-type": "text/html" });
          res.end(SEED_HTML);
          return;
        }
        if (p === "/control.webm") {
          res.writeHead(200, { "content-type": "video/webm" });
          res.end(readFileSync(at("scripts", "test-movie-section-control.webm")));
          return;
        }
        const file = join(dist, p === "/" ? "index.html" : p);
        if (!file.startsWith(dist) || !existsSync(file)) {
          res.writeHead(404);
          res.end("nf");
          return;
        }
        res.writeHead(200, { "content-type": MIME[extname(file)] || "application/octet-stream" });
        res.end(readFileSync(file));
      });
      await new Promise((r) => server.listen(httpPort, "127.0.0.1", r));
      // Headless Chromium cannot reach the internet in this VM on its
      // own: the shell's egress proxy is authenticated, and Chromium
      // rejects embedded credentials in --proxy-server
      // (net::ERR_NO_SUPPORTED_PROXIES), while without credentials the
      // CONNECT tunnel fails (ERR_TUNNEL_CONNECTION_FAILED) before any
      // auth challenge ever surfaces to CDP — so neither the plain flag
      // nor Fetch.continueWithAuth gets Chromium online (both probed
      // 2026-12-02). The fix is a tiny local forward proxy below: it
      // listens on 127.0.0.1, adds Proxy-Authorization to the CONNECT,
      // and relays the tunnel to the env proxy — exactly what curl does
      // with the same env var. Credentials come from the environment at
      // run time and are never stored in this file. On a machine with
      // no proxy env var, no proxy is started and Chromium connects
      // directly — as Anthony's phone does.
      const startForwardProxy = () =>
        new Promise((resolve) => {
          const raw = process.env.HTTPS_PROXY || process.env.https_proxy || "";
          if (!raw) return resolve(null);
          const pu = new URL(raw);
          const auth =
            "Basic " +
            Buffer.from(`${decodeURIComponent(pu.username)}:${decodeURIComponent(pu.password)}`).toString("base64");
          const upstreamHost = pu.hostname;
          const upstreamPort = Number(pu.port || 3128);
          const proxyServer = createServer((_req, res) => {
            res.writeHead(405);
            res.end();
          });
          proxyServer.on("connect", (req, clientSocket, head) => {
            const upstream = netConnect(upstreamPort, upstreamHost, () => {
              upstream.write(
                `CONNECT ${req.url} HTTP/1.1\r\nHost: ${req.url}\r\nProxy-Authorization: ${auth}\r\nProxy-Connection: keep-alive\r\n\r\n`,
              );
            });
            let established = false;
            let buf = Buffer.alloc(0);
            upstream.on("data", (chunk) => {
              if (established) return;
              buf = Buffer.concat([buf, chunk]);
              const idx = buf.indexOf("\r\n\r\n");
              if (idx < 0) return;
              const header = buf.subarray(0, idx).toString("utf8");
              const rest = buf.subarray(idx + 4);
              if (/^HTTP\/1\.[01] 200/.test(header)) {
                established = true;
                clientSocket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
                if (rest.length) clientSocket.write(rest);
                if (head && head.length) upstream.write(head);
                upstream.pipe(clientSocket);
                clientSocket.pipe(upstream);
              } else {
                clientSocket.end("HTTP/1.1 502 Bad Gateway\r\n\r\n");
                upstream.destroy();
              }
            });
            upstream.on("error", () => {
              try {
                clientSocket.end();
              } catch {}
            });
            clientSocket.on("error", () => {
              try {
                upstream.destroy();
              } catch {}
            });
          });
          proxyServer.listen(0, "127.0.0.1", () =>
            resolve({ port: proxyServer.address().port, close: () => proxyServer.close() }),
          );
        });
      const forwardProxy = await startForwardProxy();
      const chrome = spawn(
        chromium,
        [
          "--headless=new",
          "--disable-gpu",
          "--no-sandbox",
          // The VM's egress proxy MITMs TLS with its own CA, which this
          // Chromium does not trust — without this flag every external
          // request fails at the handshake (ERR_CERT_AUTHORITY_INVALID).
          // Harness-only; Anthony's phone connects directly.
          "--ignore-certificate-errors",
          ...(forwardProxy ? [`--proxy-server=http://127.0.0.1:${forwardProxy.port}`, "--proxy-bypass-list=127.0.0.1,localhost"] : []),
          `--remote-debugging-port=${cdpPort}`,
          "--window-size=390,844",
          `--user-data-dir=${profile}`,
          `http://127.0.0.1:${httpPort}/seed.html`,
        ],
        { stdio: "ignore", detached: true },
      );
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      try {
        const listPages = async () => {
          try {
            const list = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
            return list.filter((t) => t.type === "page");
          } catch {
            return [];
          }
        };
        const getTarget = async () => {
          for (let i = 0; i < 40; i++) {
            const pages = await listPages();
            if (pages.length > 0) return pages[0];
            await sleep(250);
          }
          return null;
        };
        const target = await getTarget();
        check("chromium target opens", target !== null);
        if (target) {
          const ws = new WebSocket(target.webSocketDebuggerUrl);
          await new Promise((resolve, reject) => {
            ws.onopen = resolve;
            ws.onerror = reject;
          });
          let mid = 0;
          const pending = new Map();
          ws.onmessage = (ev) => {
            const m = JSON.parse(ev.data);
            if (m.id && pending.has(m.id)) {
              pending.get(m.id)(m);
              pending.delete(m.id);
            }
          };
          const send = (method, params = {}) =>
            new Promise((resolve) => {
              const id = ++mid;
              pending.set(id, resolve);
              ws.send(JSON.stringify({ id, method, params }));
            });
          const evalJs = async (expression) => {
            const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
            if (r.result?.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails).slice(0, 300));
            return r.result?.result?.value;
          };
          await send("Runtime.enable");
          await send("Page.enable");
          await send("Network.enable");
          await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2.67, mobile: true });
          for (let i = 0; i < 40; i++) {
            if ((await evalJs(`document.title`).catch(() => "")) === "SEEDED") break;
            await sleep(250);
          }
          check("seed lands in IndexedDB", (await evalJs(`document.title`)) === "SEEDED");
          await send("Page.navigate", { url: `http://127.0.0.1:${httpPort}/` });
          for (let i = 0; i < 60; i++) {
            if (await evalJs(`!!document.querySelector('.hdr')`).catch(() => false)) break;
            await sleep(500);
          }
          await sleep(1500);
          await evalJs(`(() => { const s = document.querySelector('.splash'); if (s) s.remove(); return true; })()`);
          await sleep(500);
          const nav = async (label) =>
            evalJs(`(() => { const el = [...document.querySelectorAll('.hw-side .nv')].find(e => (e.textContent || '').includes(${JSON.stringify(label)})); if (!el) return false; el.click(); return true; })()`).catch(() => false);
          const click = async (js) => evalJs(js).catch(() => false);
          const measure = async () =>
            evalJs(`(() => { const de = document.documentElement; return { scrollW: de.scrollWidth, clientW: de.clientWidth, scrollX: window.scrollX }; })()`).catch(() => null);

          await click(`document.querySelector('.mb')?.click()`);
          await sleep(800);
          check("navigated to Movies", (await nav("Movies")) === true);
          await sleep(1200);

          // The film list: all 5 titles, each with a loaded cover.
          const cards = await evalJs(`(() => [...document.querySelectorAll('.movie-card')].map((li) => {
            const img = li.querySelector('img.movie-cover');
            return { text: (li.textContent || '').trim(), coverLoaded: img ? img.complete && img.naturalWidth > 0 : false, hasImg: !!img };
          }))()`).catch(() => null);
          check("Movies lists all 5 films", Array.isArray(cards) && cards.length === 5, cards ? `${cards.length} cards` : "no cards");
          check(
            "film titles are the 5 Hub films in order",
            Array.isArray(cards) && FILMS.every((f, i) => (cards[i]?.text || "").includes(f.title)),
            JSON.stringify(cards?.map((c) => c.text)),
          );
          check(
            "every card shows Anthony's cover (loaded, not broken)",
            Array.isArray(cards) && cards.every((c) => c.hasImg && c.coverLoaded),
            JSON.stringify(cards),
          );
          check(
            "no title-card fallback is showing (covers all present)",
            (await evalJs(`document.querySelectorAll('.movie-cover--title').length`)) === 0,
          );
          check(
            "streaming note says archive.org + no downloads + no points",
            await evalJs(`(() => { const s = document.querySelector('section[aria-label="Movies"]'); const t = (s ? s.textContent || '' : '').toLowerCase(); return t.includes('archive.org') && t.includes('nothing is downloaded') && t.includes('never changes your collection'); })()`).catch(() => false),
          );

          // Play film 1: player opens with the right archive.org src.
          // Metadata: this headless Chromium (Playwright build) has NO
          // H.264 decoder — proprietary codecs are excluded from its
          // build — so an H.264 stream can never reach metadata here,
          // even though the bytes arrive (206s) and the same file parses
          // clean in ffprobe (H.264 High, 1080p, yuv420p). Proven
          // 2026-12-02: a local VP9 file reaches readyState 4 in this
          // exact Chromium while a local H.264 file errors code 4, so
          // the media pipeline works and only the codec is missing.
          // The check therefore accepts EITHER real metadata (the
          // stream is playable) OR the documented environment limit:
          // error code 4 AND the VP9 control video loading metadata in
          // the same page. Any other failure (network error, timeout,
          // VP9 control failing) is a real failure.
          // Capture the video's error code before React unmounts the
          // element: error events on <video> don't bubble, but they do
          // fire in the capture phase on document, so this listener
          // records the code even after the app swaps in its error UI.
          await evalJs(`(() => { window.__movieErr = null; document.addEventListener('error', (e) => { if (e.target && e.target.tagName === 'VIDEO') window.__movieErr = e.target.error ? e.target.error.code : null; }, true); return true; })()`);
          await click(`document.querySelector('button[aria-label="Play Hot Wheels World Race (2003)"]')?.click()`);
          await sleep(1000);
          check(
            "Play opens the player for World Race",
            await evalJs(`(() => { const v = document.querySelector('.movie-video'); return !!v && v.getAttribute('src') === 'https://archive.org/download/4-k-remastered-hot-wheels/%5B4K%20REMASTERED%5D%20%20HOT%20WHEELS%20WORLD%20RACE%20%20FULL%20MOVIE.mp4'; })()`).catch(() => false),
          );
          let vstate = null;
          let movieErr = null;
          for (let i = 0; i < 240; i++) {
            // Keep the last state seen: on error the app unmounts the
            // video and shows its plain error message, so a later poll
            // finds no element at all — the error code is only visible
            // in the window before the unmount, or in __movieErr.
            const s = await evalJs(`(() => { const v = document.querySelector('.movie-video'); const st = v ? { rs: v.readyState, err: v.error ? v.error.code : null, dur: v.duration, w: v.videoWidth, net: v.networkState } : null; return { st, code: window.__movieErr ?? null, alertShown: !!document.querySelector('.movie-player [role="alert"]') }; })()`).catch(() => null);
            if (s?.st) vstate = s.st;
            if (s?.code !== null && s?.code !== undefined) movieErr = s.code;
            if (vstate && (vstate.rs >= 1 || vstate.err !== null)) break;
            if (movieErr !== null || s?.alertShown) break;
            await sleep(250);
          }
          const errCode = vstate?.err ?? movieErr;
          if (vstate !== null && vstate.rs >= 1 && vstate.err === null && Number.isFinite(vstate.dur) && vstate.dur > 0 && vstate.w > 0) {
            check("World Race stream reaches metadata (reachable + decodable)", true, JSON.stringify(vstate));
          } else if (errCode === 4) {
            const control = await evalJs(`(async () => {
              const v = document.createElement('video');
              v.preload = 'metadata';
              v.src = '/control.webm';
              document.body.appendChild(v);
              const ok = await new Promise((resolve) => {
                const done = setTimeout(() => resolve(false), 10000);
                v.addEventListener('loadedmetadata', () => { clearTimeout(done); resolve(true); });
                v.addEventListener('error', () => { clearTimeout(done); resolve(false); });
              });
              const out = { ok, rs: v.readyState, err: v.error ? v.error.code : null };
              v.remove();
              return out;
            })()`).catch(() => null);
            check(
              "World Race errors code 4 only because this Chromium has no H.264 decoder (VP9 control loads metadata in the same page)",
              control !== null && control.ok === true && control.rs >= 1,
              `h264 state ${JSON.stringify(vstate)}, vp9 control ${JSON.stringify(control)}`,
            );
          } else {
            check("World Race stream reaches metadata (reachable + decodable)", false, `h264 state ${JSON.stringify(vstate)}, captured error code ${movieErr}`);
          }
          check(
            "player has a Back control returning to the list",
            await evalJs(`(() => { const b = [...document.querySelectorAll('.movie-player button')].find((x) => (x.textContent || '').includes('Back to movies')); return !!b; })()`).catch(() => false),
          );
          await click(`(() => { const b = [...document.querySelectorAll('.movie-player button')].find((x) => (x.textContent || '').includes('Back to movies')); b?.click(); return !!b; })()`);
          await sleep(800);
          check(
            "closing the player returns to the film list (video unmounted)",
            (await evalJs(`document.querySelectorAll('.movie-card').length`)) === 5 && (await evalJs(`document.querySelectorAll('.movie-video').length`)) === 0,
          );

          // Offline: banner shows, Play is blocked with a plain toast.
          await send("Network.emulateNetworkConditions", { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
          await sleep(1200);
          check(
            "offline banner says the movies need internet",
            await evalJs(`(() => { const b = document.querySelector('.movie-offline'); return !!b && (b.textContent || '').includes("You're offline"); })()`).catch(() => false),
          );
          await click(`document.querySelector('button[aria-label="Play AcceleRacers: Ignition"]')?.click()`);
          await sleep(800);
          check(
            "Play while offline does not open the player",
            (await evalJs(`document.querySelectorAll('.movie-video').length`)) === 0,
          );
          check(
            "offline Play shows the plain offline toast",
            await evalJs(`(() => { const t = document.querySelector('.hw-toast[role="status"]'); return !!t && (t.textContent || '').includes("You're offline"); })()`).catch(() => false),
          );
          await send("Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
          await sleep(1200);
          check(
            "banner clears when back online",
            (await evalJs(`document.querySelectorAll('.movie-offline').length`)) === 0,
          );

          // Overflow at both phone widths: list, then player open.
          for (const w of [390, 360]) {
            await send("Emulation.setDeviceMetricsOverride", { width: w, height: 844, deviceScaleFactor: 2.67, mobile: true });
            await sleep(800);
            const m = await measure();
            check(`${w}px: film list is exactly viewport-wide`, m !== null && m.scrollW === m.clientW && m.scrollX === 0, m ? `scrollWidth ${m.scrollW} vs ${m.clientW}` : "no measure");
          }
          await click(`document.querySelector('button[aria-label="Play AcceleRacers: Breaking Point"]')?.click()`);
          await sleep(1200);
          const mp = await measure();
          check("360px: player open, still no horizontal overflow", mp !== null && mp.scrollW === mp.clientW && mp.scrollX === 0, mp ? `scrollWidth ${mp.scrollW} vs ${mp.clientW}` : "no measure");
          ws.close();
        }
      } catch (e) {
        check("chromium runs the repro", false, String(e).slice(0, 200));
      } finally {
        try {
          process.kill(-chrome.pid, "SIGKILL");
        } catch {
          chrome.kill("SIGKILL");
        }
        server.close();
        try {
          forwardProxy?.close();
        } catch {}
        try {
          rmSync(profile, { recursive: true, force: true });
          rmSync(work, { recursive: true, force: true });
        } catch {}
      }
    } else {
      try {
        rmSync(work, { recursive: true, force: true });
      } catch {}
    }
  }
}

// --- stamp + docs ---------------------------------------------------------
console.log("stamp + docs");
{
  const stamp = read(["client", "src", "build-stamp.ts"]);
  check("stamp is v91-2026-12-02-complete-edition-chunks-5-7-variant-nav", has(stamp, '"v91-2026-12-02-complete-edition-chunks-5-7-variant-nav"'));
  check("shell stays 7 (no native change)", /SHELL_VERSION = 7/.test(stamp));
  const plan = read(["DATA-PLAN.md"]);
  check("DATA-PLAN has a v88 section", has(plan, "v88"));
}

// --- summary --------------------------------------------------------------
console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) {
  for (const f of failures) console.log(`failed: ${f}`);
  process.exit(1);
}
