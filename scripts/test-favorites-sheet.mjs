// Regression test for the Favorites car-sheet bug (2026-12-02, v86).
//
// The bug, in Anthony's words (screen recording, 2026-12-02): "When I
// tap on the car it keep sending me back the all collection screen it's
// so annoying." He opens Favorites, taps 16 Angels — the car sheet
// opens fine — then closes it and lands on the All Cars view instead
// of back on Favorites. Same for 24 Ours. Every car tapped from
// Favorites ended on All.
//
// Root cause (client/src/App.tsx): `openCar` — the shared opener every
// tab passes its tiles — unconditionally called `setTab("cars")`. So
// opening a car from Favorites (or Home, Rankings, Planner, Gallery,
// Manager) switched the underlying tab to All Cars underneath the
// sheet, and closing the sheet revealed All instead of where he was.
// The Cars view itself never had this problem: its tiles call
// `setSelectedKey` directly, with no tab switch. The bug predates v85:
// the v84 tree has the identical `openCar`. The sheet never closed on
// its own — Anthony closed it (X), and the wrong tab was already
// waiting underneath.
//
// The fix: `openCar` opens the sheet and nothing else (it still closes
// the sidebar drawer). The sheet is a portaled overlay above whatever
// tab is active, so closing it returns to that tab.
//
// Source checks + a live headless-Chromium check against the real
// built client (seeded book: 16 Angels + 24 Ours owned + favorite).
// The live section needs a Chromium binary (CHROMIUM_PATH, or the
// Playwright cache) and a built client (client/dist-android); it
// skips cleanly without either. Exits non-zero if any check fails.
//
//   bun scripts/test-favorites-sheet.mjs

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
  const openCar = slice(app, "const openCar = (key: string) => {", "};");
  check("openCar exists", openCar.length > 0);
  check("openCar sets the selected key", has(openCar, "setSelectedKey(key)"));
  check("openCar does NOT switch tabs (the bug)", !has(openCar, "setTab("), openCar.replace(/\s+/g, " ").slice(0, 120));
  check("openCar still closes the sidebar drawer", has(openCar, "setSideOpen(false)"));
  check(
    "every tab still opens cars through openCar (fix covers all of them)",
    ["onOpenCar={openCar}"].every((s) => has(app, s)) &&
      (app.match(/onOpenCar=\{openCar\}/g) ?? []).length >= 5,
    `found ${(app.match(/onOpenCar=\{openCar\}/g) ?? []).length} openCar call sites`,
  );
  check("Cars tiles still select without switching tabs", has(app, "onSelect={setSelectedKey}"));
  check("closing the sheet only clears the key (no view reset)", has(app, "onClose={() => setSelectedKey(null)}"));
  check("Favorites tiles open through onOpenCar", has(slice(app, "function FavoritesView", "function "), "props.onOpenCar(car.k)"));
}

// --- live check: Favorites -> tap car -> sheet stays -> close -> Favorites -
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

// Seeded book: 16 Angels + 24 Ours, owned + favorite. Built with the
// real server actions against a file SQLite DB (same shape the app
// reads from IndexedDB), user_version set to the migration count so
// the app does not re-apply migrations on top.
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
  if (!chromium || !existsSync(builtIndex)) {
    console.log(
      `  skip live (${!chromium ? "no Chromium binary found" : "no built client"} — set CHROMIUM_PATH and run bun run build:android for the live check)`,
    );
  } else {
    const work = mkdtempSync(join(tmpdir(), "fav-sheet-"));
    let seedJson = "";
    try {
      const { file, sqlite, call } = buildSeedDb(work);
      for (const key of ["16angels", "24ours"]) {
        await call("setCarState", { carKey: key, owned: true });
        await call("setCarState", { carKey: key, isFavorite: true });
      }
      const s = await call("getState", {});
      check("seed has 2 favorites", s.stats.favorites === 2, `got ${s.stats.favorites}`);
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
      const profile = mkdtempSync(join(tmpdir(), "fav-sheet-prof-"));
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
        const getTarget = async () => {
          for (let i = 0; i < 40; i++) {
            try {
              const list = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
              const page = list.find((t) => t.type === "page");
              if (page) return page;
            } catch {}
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
          // Seed first: same origin, so the app reads the seeded book.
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
          const viewIs = async (which) => {
            try {
              const v = await evalJs(`(() => {
                const h1s = [...document.querySelectorAll('h1')].map(h => h.textContent || '');
                const fav = !!document.querySelector('section[aria-label="Favorites"]');
                return { h1s, fav, all: h1s.some(t => t.trim() === 'All') };
              })()`);
              return which === "favorites" ? v.fav && !v.all : v.all && !v.fav;
            } catch {
              return false;
            }
          };
          const sheetOpen = async (name) =>
            evalJs(`(() => { const d = document.querySelector('div[role="dialog"][aria-label=${JSON.stringify(name)}]'); return !!d && !!document.querySelector('button[aria-label="Close"]'); })()`).catch(() => false);
          const click = async (js) => evalJs(js).catch(() => false);

          await click(`document.querySelector('.mb')?.click()`);
          await sleep(800);
          check("navigated to Favorites", (await nav("Favorites")) === true);
          for (let i = 0; i < 40; i++) {
            if (await evalJs(`!!document.querySelector('section[aria-label="Favorites"]')`).catch(() => false)) break;
            await sleep(500);
          }
          check("Favorites view shows the 2 seeded favorites", await evalJs(`(() => { const b = [...document.querySelectorAll('button.tp[aria-label^="Open "]')]; return b.length; })()`).catch(() => 0) === 2);
          // The repro: tap 16 Angels in Favorites.
          await click(`document.querySelector('button[aria-label="Open 16 Angels"]')?.click()`);
          await sleep(1200);
          check("sheet opens for 16 Angels", await sheetOpen("16 Angels"));
          check(
            "sheet opens WITHOUT leaving Favorites (the bug: it landed on All)",
            await viewIs("favorites"),
            "underlying view switched to All Cars",
          );
          await sleep(1500);
          check("sheet stays open (no auto-close)", await sheetOpen("16 Angels"));
          await click(`document.querySelector('button[aria-label="Close"]')?.click()`);
          await sleep(800);
          check("closing the sheet returns to Favorites, not All", await viewIs("favorites"));
          check("sheet is gone after close", !(await sheetOpen("16 Angels")));
          // Same flow from All Cars still works: open, close, still on All.
          // (The first tile, not a named car: the All list shows 60 at a
          // time and digit-leading names sort first, so a named car may
          // not be on the first page.)
          await click(`document.querySelector('.mb')?.click()`);
          await sleep(800);
          check("navigated to All Cars", (await nav("All Cars")) === true);
          await sleep(1200);
          const firstTile = await evalJs(`(() => { const b = document.querySelector('button.tp[aria-label^="Open "]'); return b ? b.getAttribute('aria-label') : null; })()`).catch(() => null);
          check("All Cars has a first tile to tap", typeof firstTile === "string" && firstTile.startsWith("Open "));
          const allCarName = typeof firstTile === "string" ? firstTile.replace(/^Open /, "") : "";
          await click(`document.querySelector('button.tp[aria-label^="Open "]')?.click()`);
          await sleep(1200);
          check("sheet opens from All Cars too", allCarName ? await sheetOpen(allCarName) : false);
          check("opening from All Cars stays on All", await viewIs("all"));
          await click(`document.querySelector('button[aria-label="Close"]')?.click()`);
          await sleep(800);
          check("closing from All Cars stays on All", await viewIs("all"));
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
