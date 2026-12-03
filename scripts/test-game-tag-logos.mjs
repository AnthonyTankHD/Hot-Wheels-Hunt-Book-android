// Regression test for game-tag logos (2026-12-02, v87).
//
// Anthony's ask (2026-12-02, with two screenshots): "With the tag can
// it be game logos instead". The tag picker bottom sheet and the gold
// "No game tag" chips showed plain text; the three games with logo
// files (Unleashed, Unleashed 2, Infinite Rush) now show their logo
// instead of the tag text — in the picker rows, the gold chip on each
// screenshot card, the retag control, the filter chips, and the viewer
// caption. Beat That!, Toy Box, Cars (2006), Other game, and "No game
// tag" have no logo file and stay plain text, same wording as today.
// Tag values/keys and the filtering logic are unchanged — display only.
//
// Why a custom picker: the old tag controls were native <select>
// elements. On Android a <select> opens the OS picker, which is
// text-only — no images can render in it. Both controls are now
// buttons opening an in-app GameTagPicker sheet (SheetPortal), with
// the same option values the old <option>s carried, so the saved tag
// value is identical.
//
// Source checks + a live headless-Chromium check against the real
// built client (seeded book: four game screenshots — unleashed1,
// infinite-rush, beat-that, untagged). The live section needs a
// Chromium binary (CHROMIUM_PATH, or the Playwright cache) and a built
// client (client/dist-android); it skips cleanly without either.
// Exits non-zero if any check fails.
//
//   bun scripts/test-game-tag-logos.mjs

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
  const css = read(["client", "src", "theme.css"]);

  check("logo map covers the three screenshot games", has(app, "unleashed1: { src:") && has(app, "unleashed2: { src:") && has(app, "\"infinite-rush\": { src:"));
  check("logo map covers the roster codes too (Cars in games filters)", ["\"1\": { src:", "\"2\": { src:", "R: { src:"].every((s) => has(app, s)));
  check("logo map uses the existing bundled logo files (no new art)", has(app, "unleashed1Img") && has(app, "unleashed2Img") && has(app, "infiniteRushImg"));
  check("GameTagPicker component exists (SheetPortal dialog)", has(app, "function GameTagPicker") && has(app, "aria-label={props.label}"));
  check("picker lists every tag option (untagged + all 7 games)", has(app, "row(\"\", \"No game tag\")") && has(app, "GAME_SCREENSHOT_GAMES.map((g) => row(g.code, g.label))"));
  check("picker rows show the logo where one exists", has(app, "game-tag-picker-logo-wrap") && has(app, "{logo ? <img src={logo.src}"));
  check("picker selects with the same code values as the old options", has(app, "props.onSelect(code)") && !has(gallery, "<option value=\"\">No game tag</option>"));
  check(
    "no native <select> left for game tags in the gallery (old option values gone)",
    !has(gallery, "<option") && !has(gallery, "setPendingGame(e.target.value)") && !has(gallery, "onRetagScreenshot(s.id, e.target.value)"),
    "a tag <select>/<option> is still wired in the gallery",
  );
  check("gold chip shows the logo when tagged, text when not", has(gallery, "game-shot-chip--logo") && has(gallery, "{logo ? <img src={logo.src} alt={label"));
  check("retag control is a picker button showing the current tag logo", has(gallery, "game-tag-picker-btn") && has(gallery, "setRetagPickerShot(s.id)"));
  check("screenshot filter chips show logo + count", has(gallery, "aria-label={`${g.label} (${n})`}") && has(gallery, "{logo ? <img src={logo.src} alt={logo.alt} className=\"game-tag-logo\" /> : g.label} ({n})"));
  check("Cars in games filter chips show the logo too", has(gallery, "aria-label={`${g.label} (${gameCarCounts.get(g.code) ?? 0})`}"));
  check("viewer caption shows the logo next to the name", has(gallery, "game-tag-viewer-label"));
  check("game-tag CSS exists (logo sizing, chip, picker rows)", has(css, ".game-tag-logo") && has(css, ".game-shot-chip--logo") && has(css, ".game-tag-picker-row") && has(css, ".game-tag-picker-btn"));
  check("logo inside a shot card is pinned back from the full-width img rule", has(css, ".game-shot .game-shot-chip--logo img") && has(css, ".game-shot-actions .game-tag-logo"));
  check("logo files exist in the client assets", ["game-unleashed-1.png", "game-unleashed-2.png", "game-infinite-rush.png"].every((f) => existsSync(at("client", "src", "assets", f))));
  const distAssets = existsSync(at("client", "dist-android", "assets")) ? readdirSync(at("client", "dist-android", "assets")) : [];
  check(
    "the three logos are bundled in the built client",
    ["game-unleashed-1-", "game-unleashed-2-", "game-infinite-rush-"].every((prefix) => distAssets.some((f) => f.startsWith(prefix) && f.endsWith(".png"))),
    distAssets.length === 0 ? "no built client yet — run bun run build:android" : "a logo PNG is missing from dist-android/assets",
  );
  check("tag values and filtering logic untouched", has(read(["server", "src", "game-gallery.ts"]), "export const GAME_SCREENSHOT_GAMES") && !has(app, "setGameScreenshotGame({ id, game: "));
}

// --- live check: logos render, picker saves the same tag --------------------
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

// Seeded book: four game screenshots with different tags (two with
// logos, one text-only game, one untagged). Built with the real server
// action against a file SQLite DB; the screenshot blob bytes go into
// the IndexedDB blobs store keyed by the blobKey from the inserted
// game_screenshots rows (the DB file alone is NOT enough — blob bytes
// live only in IndexedDB).
function buildSeedDb(dir) {
  const file = join(dir, "seed.db");
  const sqlite = new Database(file);
  const journal = JSON.parse(read(["drizzle", "meta", "_journal.json"]));
  for (const e of [...journal.entries].sort((a, b) => a.idx - b.idx)) {
    sqlite.exec(read(["drizzle", `${e.tag}.sql`]));
  }
  const db = drizzle(sqlite, { schema });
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
    const work = mkdtempSync(join(tmpdir(), "tag-logos-"));
    let seedJson = "";
    try {
      const { file, sqlite, call, putBlobs } = buildSeedDb(work);
      const jpgB64 = readFileSync(SEED_JPG).toString("base64");
      for (const game of ["unleashed1", "infinite-rush", "beat-that", ""]) {
        await call("addGameScreenshot", { game, dataBase64: jpgB64, mimeType: "image/jpeg" });
      }
      const s = await call("getState", {});
      check("seed has 4 game screenshots", s.gameScreenshots.length === 4, `got ${s.gameScreenshots.length}`);
      sqlite.exec("PRAGMA user_version = 15");
      sqlite.close();
      const blobs = {};
      for (const [k, v] of putBlobs) if (k.startsWith("game-screenshots/")) blobs[k] = v;
      seedJson = JSON.stringify({ dbBase64: readFileSync(file).toString("base64"), blobs });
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
      const profile = mkdtempSync(join(tmpdir(), "tag-logos-prof-"));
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
          const imgState = async (sel) =>
            evalJs(`(() => { const els = [...document.querySelectorAll(${JSON.stringify(sel)})]; return els.map((el) => { const img = el.tagName === 'IMG' ? el : el.querySelector('img'); return img ? { loaded: img.complete && img.naturalWidth > 0, alt: img.alt || '', h: Math.round(img.getBoundingClientRect().height) } : null; }); })()`).catch(() => null);
          const measure = async () =>
            evalJs(`(() => { const de = document.documentElement; return { scrollW: de.scrollWidth, clientW: de.clientWidth, scrollX: window.scrollX }; })()`).catch(() => null);

          await click(`document.querySelector('.mb')?.click()`);
          await sleep(800);
          check("navigated to Photo Gallery", (await nav("Photo Gallery")) === true);
          await sleep(1200);
          await click(`[...document.querySelectorAll('button')].find(b => (b.textContent || '').includes('Game gallery'))?.click()`);
          await sleep(1200);
          check("Game gallery shows 4 seeded screenshot tiles", (await evalJs(`document.querySelectorAll('[aria-label^="Open screenshot"]').length`)) === 4);

          // Filter chips: logos for the two logo games, text for the rest.
          const chipImgs = await imgState(`[aria-label="Screenshot game filter"] button`);
          check(
            "filter chips show logos for Unleashed + Infinite Rush (loaded, not broken)",
            Array.isArray(chipImgs) && chipImgs.some((c) => c && c.loaded && c.alt === "Hot Wheels Unleashed") && chipImgs.some((c) => c && c.loaded && c.alt === "Hot Wheels Infinite Rush"),
            JSON.stringify(chipImgs),
          );
          check(
            "Beat That filter chip stays text (no logo file for it)",
            await evalJs(`(() => { const b = [...document.querySelectorAll('[aria-label="Screenshot game filter"] button')].find((x) => (x.getAttribute('aria-label') || '').startsWith('Hot Wheels Beat That!')); return !!b && !b.querySelector('img') && (b.textContent || '').includes('Hot Wheels Beat That!'); })()`).catch(() => false),
          );
          check(
            "untagged filter chip stays text",
            await evalJs(`(() => { const b = [...document.querySelectorAll('[aria-label="Screenshot game filter"] button')].find((x) => (x.getAttribute('aria-label') || '').startsWith('No game tag')); return !!b && !b.querySelector('img'); })()`).catch(() => false),
          );

          // Gold chips on the cards: logo for tagged, text for untagged.
          const cardChips = await imgState(`.game-shot-chip`);
          check(
            "gold chips show the logo for tagged screenshots (loaded)",
            Array.isArray(cardChips) && cardChips.filter((c) => c && c.loaded).length === 2,
            JSON.stringify(cardChips),
          );
          check(
            "gold chip for the untagged shot stays text",
            await evalJs(`(() => { const chips = [...document.querySelectorAll('.game-shot-chip')]; const t = chips.find((c) => (c.textContent || '').trim() === 'No game tag'); return !!t && !t.querySelector('img'); })()`).catch(() => false),
          );
          check(
            "gold chip logo is readable size (not a dot)",
            Array.isArray(cardChips) && cardChips.filter((c) => c && c.loaded).every((c) => c.h >= 16),
            JSON.stringify(cardChips),
          );

          // Retag buttons: logo for tagged, text for untagged.
          const retagImgs = await imgState(`button[aria-label^="Game for this screenshot"]`);
          check(
            "retag buttons show the logo for tagged shots",
            Array.isArray(retagImgs) && retagImgs.filter((c) => c && c.loaded).length === 2,
            JSON.stringify(retagImgs),
          );

          // Header picker: opens the sheet, logos for the three games,
          // text for the rest; picking saves the pending tag.
          await click(`document.querySelector('button[aria-label^="Game for the next screenshot"]')?.click()`);
          await sleep(800);
          const pickerRows = await evalJs(`(() => { const d = document.querySelector('div[role="dialog"][aria-label^="Pick a game"]'); if (!d) return null; return [...d.querySelectorAll('.game-tag-picker-row')].map((r) => ({ text: (r.textContent || '').trim(), hasImg: !!r.querySelector('img'), loaded: (() => { const i = r.querySelector('img'); return i ? i.complete && i.naturalWidth > 0 : null; })() })); })()`).catch(() => null);
          check("header picker opens as a sheet", Array.isArray(pickerRows) && pickerRows.length === 8, pickerRows ? `${pickerRows.length} rows` : "no dialog");
          check(
            "picker rows show logos for Unleashed, Unleashed 2, Infinite Rush",
            Array.isArray(pickerRows) &&
              ["Hot Wheels Unleashed", "Hot Wheels Unleashed 2: Turbocharged", "Hot Wheels Infinite Rush"].every((t) => pickerRows.some((r) => r.text.includes(t) && r.hasImg && r.loaded === true)),
            JSON.stringify(pickerRows),
          );
          check(
            "picker rows stay text for Beat That!, Toy Box, Cars, Other game",
            Array.isArray(pickerRows) &&
              ["Hot Wheels Beat That!", "Toy Box (N64)", "Cars (2006)", "Other game"].every((t) => pickerRows.some((r) => r.text.includes(t) && !r.hasImg)),
            JSON.stringify(pickerRows),
          );
          await click(`(() => { const r = [...document.querySelectorAll('.game-tag-picker-row')].find((x) => (x.textContent || '').includes('Hot Wheels Infinite Rush')); r?.click(); return !!r; })()`);
          await sleep(800);
          check("picker closes after picking", (await evalJs(`!!document.querySelector('div[role="dialog"][aria-label^="Pick a game"]')`)) === false);
          check(
            "header button now shows the Infinite Rush logo (pending tag saved in state)",
            await evalJs(`(() => { const b = document.querySelector('button[aria-label^="Game for the next screenshot"]'); if (!b) return false; const img = b.querySelector('img'); return !!img && img.complete && img.naturalWidth > 0 && (b.getAttribute('aria-label') || '').includes('Infinite Rush'); })()`).catch(() => false),
          );

          // Retag flow: the untagged card gets Unleashed — the chip AND
          // the retag button must both show the logo afterwards, which
          // proves the save went through with the same tag code.
          await click(`(() => { const li = [...document.querySelectorAll('.game-shot')].find((x) => { const c = x.querySelector('.game-shot-chip'); return c && (c.textContent || '').trim() === 'No game tag'; }); const b = li?.querySelector('button[aria-label^="Game for this screenshot"]'); b?.click(); return !!b; })()`);
          await sleep(800);
          check("retag picker opens for the card", (await evalJs(`!!document.querySelector('div[role="dialog"][aria-label="Pick a game for this screenshot"]')`)) === true);
          await click(`(() => { const r = [...document.querySelectorAll('.game-tag-picker-row')].find((x) => (x.textContent || '').includes('Hot Wheels Unleashed') && !(x.textContent || '').includes('2:')); r?.click(); return !!r; })()`);
          await sleep(1800);
          check(
            "retagged card chip is now the Unleashed logo (save landed)",
            await evalJs(`(() => { const chips = [...document.querySelectorAll('.game-shot-chip')]; const logos = chips.filter((c) => { const i = c.querySelector('img'); return i && i.complete && i.naturalWidth > 0 && (i.alt || '') === 'Hot Wheels Unleashed'; }); return logos.length === 2; })()`).catch(() => false),
          );

          // Viewer caption: open a tagged shot, the caption shows logo.
          await click(`document.querySelector('[aria-label^="Open screenshot from Hot Wheels Unleashed"]')?.click()`);
          await sleep(1200);
          check(
            "viewer caption shows the logo next to the name",
            await evalJs(`(() => { const d = document.querySelector('div[role="dialog"][aria-label="Game screenshot"]'); if (!d) return false; const img = d.querySelector('.game-tag-viewer-label img'); return !!img && img.complete && img.naturalWidth > 0 && img.alt === 'Hot Wheels Unleashed'; })()`).catch(() => false),
          );
          await click(`document.querySelector('button[aria-label="Close screenshot"]')?.click()`);
          await sleep(800);

          // Overflow at both phone widths, gallery + picker open.
          for (const w of [390, 360]) {
            await send("Emulation.setDeviceMetricsOverride", { width: w, height: 844, deviceScaleFactor: 2.67, mobile: true });
            await sleep(800);
            const m = await measure();
            check(`${w}px: gallery is exactly viewport-wide with logos`, m !== null && m.scrollW === m.clientW && m.scrollX === 0, m ? `scrollWidth ${m.scrollW} vs ${m.clientW}` : "no measure");
          }
          await click(`document.querySelector('button[aria-label^="Game for the next screenshot"]')?.click()`);
          await sleep(800);
          const mp = await measure();
          check("360px: picker sheet open, still no horizontal overflow", mp !== null && mp.scrollW === mp.clientW && mp.scrollX === 0, mp ? `scrollWidth ${mp.scrollW} vs ${mp.clientW}` : "no measure");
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
  check("DATA-PLAN has a v87 section", has(plan, "v87"));
}

// --- summary --------------------------------------------------------------
console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) {
  for (const f of failures) console.log(`failed: ${f}`);
  process.exit(1);
}
