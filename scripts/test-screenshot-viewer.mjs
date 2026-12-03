// Regression test for the game-screenshot viewer bug (2026-12-02, v86).
//
// The bug, from Anthony's screen recording (2026-12-02): he taps a
// game screenshot in the Game gallery — it enlarges fine — then
// dismisses it and the screen goes BLACK and stays black instead of
// coming back to the gallery. (His words: "I tap the game screen shot
// and it was enlarge for me" — the enlarge worked; the black screen
// on dismiss is the defect.)
//
// Root cause: game screenshots had NO in-app viewer. The tile was a
// plain `<a href={blobUrl} target="_blank">`. On Android the app
// WebView (Capacitor, androidScheme https) has no `onCreateWindow`
// override and its URL handler lets `blob:` URLs load in place, so
// the tap navigated the SAME WebView to the blob: the app document
// was destroyed and the built-in image viewer took over (black
// background, no app chrome — exactly what the video shows). Back
// had to reload the app, and instead the screen stayed black.
//
// The fix: the tile opens a real in-app viewer (a SheetPortal overlay
// with `<img src={s.url}>`, Close button, backdrop tap, Escape) — no
// navigation, no blob: URL ever leaving the app, so closing returns
// deterministically to the gallery. The viewer renders the image with
// the browser's normal EXIF handling, so it matches the thumbnail
// (which is canvas-baked and orientation-corrected); the raw-blob
// viewer could show a rotated image when the photo carried EXIF
// orientation.
//
// Source checks + a live headless-Chromium check against the real
// built client (seeded book: one game screenshot with EXIF
// Orientation=6, portrait pixels 450x800, display-corrected to
// landscape). On desktop Chromium `target="_blank"` opens a new tab
// rather than navigating in place, so the live check proves the
// pre-fix link leaves the app (new tab, no in-app viewer) and the
// post-fix viewer stays in the app (no new tab, image renders,
// close returns to the gallery). The live section needs a Chromium
// binary (CHROMIUM_PATH, or the Playwright cache) and a built client
// (client/dist-android); it skips cleanly without either. Exits
// non-zero if any check fails.
//
//   bun scripts/test-screenshot-viewer.mjs

import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer as netCreateServer } from "node:net";
import { Database } from "bun:sqlite";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { Actions } from "../server/src/actions.ts";
import * as schema from "../server/src/schema.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const at = (...p) => join(root, ...p);
const read = (p) => readFileSync(at(...p), "utf8");
const has = (s, sub) => s.includes(sub);
const slice = (s, a, b) => {
  const i = s.indexOf(a);
  if (i < 0) return "";
  const j = b === undefined ? s.length : s.indexOf(b, i + a.length);
  return s.slice(i, j < 0 ? s.length : j);
};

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

// --- source wiring ----------------------------------------------------------
console.log("source wiring");
{
  const app = read(["client", "src", "App.tsx"]);
  const gallery = slice(app, "function GameGalleryView", "function GalleryView");
  check("GameGalleryView exists", gallery.length > 0);
  check(
    "screenshot tile is NOT a target=_blank link to the blob (the bug)",
    !has(gallery, 'target="_blank"') && !has(gallery, "<a href={s.url}"),
    "tile still navigates away to the blob URL",
  );
  check("screenshot tile opens the in-app viewer", has(gallery, "setViewShot") || has(gallery, "setShotView"));
  check(
    "in-app viewer exists (dialog with a Close control)",
    has(app, 'aria-label="Close screenshot"') && has(app, 'aria-label="Game screenshot"'),
  );
  check("viewer renders the image from the blob URL in-app", has(gallery, "src={viewShot.url}") || has(gallery, "src={s.url}"));
  check("viewer closes on backdrop tap", has(gallery, "onClick={() => setViewShot(null)") || has(gallery, "onClick={() => setShotView(null)"));
  check("viewer closes on Escape", has(gallery, 'e.key === "Escape"'));
  check("viewer is portaled to <body> (above the gallery)", has(gallery, "<SheetPortal>"));
  check("retag + delete stay on the tile (unchanged)", has(gallery, "onRetagScreenshot") && has(gallery, "onDeleteScreenshot"));
}

// --- live check: tap screenshot -> viewer in-app -> close -> gallery -------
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
const SEED_JPG = existsSync("/home/hatch/workspace/android-chat-build/seed-shot.jpg")
  ? "/home/hatch/workspace/android-chat-build/seed-shot.jpg"
  : "/tmp/shotbug/seed-shot.jpg";

// Seeded book: one game screenshot (the EXIF-Orientation=6 seed JPEG).
// Built with the real server action against a file SQLite DB; the
// screenshot blob bytes go into the IndexedDB blobs store keyed by
// the blobKey from the inserted game_screenshots row (the DB file
// alone is NOT enough — blob bytes live only in IndexedDB).
function buildSeedDb(dir) {
  const file = join(dir, "seed.db");
  const sqlite = new Database(file);
  const journal = JSON.parse(read(["drizzle", "meta", "_journal.json"]));
  for (const e of [...journal.entries].sort((a, b) => a.idx - b.idx)) {
    sqlite.exec(read(["drizzle", `${e.tag}.sql`]));
  }
  const db = drizzle(sqlite, { schema });
  // Record every blob the actions store, so the seed can carry the
  // bytes into IndexedDB under the same key the DB row references.
  const putBlobs = new Map();
  const ctx = {
    viewer: undefined,
    db: () => db,
    blobs: {
      put: async (key, buf, opts) => {
        putBlobs.set(key, { dataBase64: Buffer.from(buf).toString("base64"), contentType: opts?.contentType ?? "application/octet-stream" });
      },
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
  return { file, sqlite, call, putBlobs };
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
    for (const [k, b] of Object.entries(seed.blobs || {})) {
      const bin = Uint8Array.from(atob(b.dataBase64), (c) => c.charCodeAt(0));
      tx.objectStore('blobs').put({ blob: new Blob([bin], { type: b.contentType }), contentType: b.contentType, sizeBytes: bin.byteLength }, k);
    }
    tx.oncomplete = () => { document.title = 'SEEDED'; };
    tx.onerror = () => { document.title = 'SEED-FAIL'; };
  };
  req.onerror = () => { document.title = 'SEED-FAIL'; };
})();
</script></body></html>`;

{
  const chromium = findChromium();
  if (!chromium || !existsSync(builtIndex) || !existsSync(SEED_JPG)) {
    console.log(
      `  skip live (${!chromium ? "no Chromium binary found" : !existsSync(builtIndex) ? "no built client" : "no seed JPEG at /tmp/shotbug/seed-shot.jpg"} — set CHROMIUM_PATH and run bun run build:android for the live check)`,
    );
  } else {
    const work = mkdtempSync(join(tmpdir(), "shot-viewer-"));
    let seedJson = "";
    try {
      const { file, sqlite, call, putBlobs } = buildSeedDb(work);
      const jpgB64 = readFileSync(SEED_JPG).toString("base64");
      await call("addGameScreenshot", { game: "", dataBase64: jpgB64, mimeType: "image/jpeg" });
      const s = await call("getState", {});
      check("seed has 1 game screenshot", s.gameScreenshots.length === 1, `got ${s.gameScreenshots.length}`);
      // getState exposes the screenshot as a blob: URL, not the key —
      // the key is what the action stored via blobs.put.
      const blobKey = [...putBlobs.keys()].find((k) => k.startsWith("game-screenshots/")) ?? "";
      check("seed screenshot has a blob key", typeof blobKey === "string" && blobKey.length > 0);
      sqlite.exec("PRAGMA user_version = 15");
      sqlite.close();
      seedJson = JSON.stringify({
        dbBase64: readFileSync(file).toString("base64"),
        blobs: blobKey ? { [blobKey]: putBlobs.get(blobKey) } : {},
      });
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
      const profile = mkdtempSync(join(tmpdir(), "shot-viewer-prof-"));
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
      const chrome = spawn(
        chromium,
        [
          "--headless=new",
          "--disable-gpu",
          "--no-sandbox",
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
          const galleryVisible = async () => {
            try {
              return await evalJs(`(() => {
                // In the Game gallery section the heading is an h2
                // ("Game gallery"); the tile is the screenshot itself.
                const h2s = [...document.querySelectorAll('h2')].map(h => (h.textContent || '').trim());
                const tile = !!document.querySelector('[aria-label^="Open screenshot"]');
                return h2s.includes('Game gallery') && tile;
              })()`);
            } catch {
              return false;
            }
          };

          await click(`document.querySelector('.mb')?.click()`);
          await sleep(800);
          check("navigated to Photo Gallery", (await nav("Photo Gallery")) === true);
          await sleep(1200);
          // Switch to the Game gallery section (button text carries a
          // count when screenshots exist: "🎮 Game gallery (1)").
          await click(`[...document.querySelectorAll('button')].find(b => (b.textContent || '').includes('Game gallery'))?.click()`);
          await sleep(1200);
          check("Game gallery shows the seeded screenshot tile", await evalJs(`!!document.querySelector('[aria-label^="Open screenshot"]')`).catch(() => false));
          const pagesBefore = (await listPages()).length;
          const urlBefore = await evalJs(`location.href`).catch(() => "");
          // The repro: tap the screenshot.
          await click(`document.querySelector('[aria-label^="Open screenshot"]')?.click()`);
          await sleep(1500);
          const viewerOpen = async () => {
            try {
              return await evalJs(`(() => {
                const d = document.querySelector('div[role="dialog"][aria-label="Game screenshot"]');
                if (!d) return null;
                const img = d.querySelector('img');
                if (!img) return { open: true, loaded: false };
                const r = img.getBoundingClientRect();
                return { open: true, loaded: img.complete && img.naturalWidth > 0, naturalW: img.naturalWidth, naturalH: img.naturalHeight, rectW: r.width, rectH: r.height };
              })()`);
            } catch {
              return null;
            }
          };
          const v = await viewerOpen();
          check("tap opens the in-app screenshot viewer (no navigation away)", v !== null && v.open === true, v === null ? "no viewer dialog — the tap left the app" : "");
          check("no new tab/window opened", (await listPages()).length === pagesBefore, `pages ${pagesBefore} -> ${(await listPages()).length}`);
          check("app URL unchanged (still the gallery)", (await evalJs(`location.href`).catch(() => "")) === urlBefore);
          check("viewer image actually renders (not black)", v !== null && v.loaded === true, v ? `loaded=${v.loaded} natural=${v.naturalW}x${v.naturalH}` : "");
          check(
            "viewer orientation matches the thumbnail (EXIF-6 portrait pixels display landscape)",
            v !== null && v.naturalW > v.naturalH && v.rectW > v.rectH,
            v ? `natural=${v.naturalW}x${v.naturalH} rect=${Math.round(v.rectW)}x${Math.round(v.rectH)}` : "",
          );
          // Close it — the bug: the screen stayed black instead of
          // coming back to the gallery.
          await click(`document.querySelector('button[aria-label="Close screenshot"]')?.click()`);
          await sleep(1000);
          check("viewer is gone after close", (await viewerOpen()) === null);
          check("closing returns to the gallery (not a black screen)", await galleryVisible());
          check(
            "app is alive after close (body has content, no black document)",
            await evalJs(`document.body.innerText.trim().length > 100`).catch(() => false),
          );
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
  check("DATA-PLAN has a v86 section", has(plan, "v86"));
}

// --- summary --------------------------------------------------------------
console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) {
  console.log(`failed: ${failures.join(", ")}`);
  process.exit(1);
}
