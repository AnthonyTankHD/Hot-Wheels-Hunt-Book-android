// Regression test for the collection grid layout in the Cars list
// (v92 workstream).
//
// Anthony screenshotted the dark card-grid layout he wants: a
// 2-column grid of dark cards, each with a photo area, a bold
// uppercase casting name, pill chips (year, series), and a 3-button
// action row (+, star, list), with a gold edge on the selected/open
// card. One deliberate change from the screenshot: the photo area
// is never a white tile — a car with no photo keeps the app's
// existing dark flame/logo placeholder.
//
// Covered here:
//   1. Grid renders 2 columns at 390px and 360px; cards are dark
//      (.tile--grid), names uppercase, year + series pills present.
//   2. No white tile: a photo-less card shows .tile-placeholder
//      and its photo area's computed background is the dark navy,
//      never white.
//   3. The three action buttons map to the existing actions: +
//      opens the PhotoVerifyDialog for a photo-less car (and marks
//      nothing on cancel) and marks owned directly when a photo
//      exists; star toggles Favorite on an owned car; list adds
//      and removes a hunt target. None of the three opens the
//      sheet or toggles the group.
//   4. Variant grouping still works (one card per casting, expand
//      shows every variant with its own action row, counts
//      unchanged); the gold selected edge shows on an expanded
//      group and on the card whose variant has the sheet open.
//   5. Variant prev/next navigation still works in the sheet
//      (buttons step through the group and wrap at both ends).
//   6. No horizontal overflow at 390px and 360px.
//
// Source checks + a live harness (real server actions against a fresh
// file-backed SQLite DB, bun:sqlite + drizzle) + a live headless-
// Chromium check against the real built client. The live Chromium
// section needs a Chromium binary (CHROMIUM_PATH, or the Playwright
// cache) and a built client (client/dist-android); it skips cleanly
// without either. All expected numbers are read from the catalog at
// runtime — the catalog grows as Complete Edition chunks land, so
// nothing here hard-codes a total. The seeded group is the Escalade
// group from the v90 suite, so the test does not depend on chunk
// 5–7 data.
// Exits non-zero if any check fails.
//
//   bun scripts/test-collection-grid-layout.mjs

import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer as netCreateServer } from "node:net";
import { Database } from "bun:sqlite";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { Actions } from "../server/src/actions.ts";
import * as schema from "../server/src/schema.ts";
import { CATALOG } from "../server/src/catalog.ts";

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
    console.log(`  FAIL ${name}${extra ? ` — ${extra}` : ""}`);
  }
}

// --- grouping logic, replicated from App.tsx (v90 suite) -------------------
const castingBase = (n) =>
  n
    .replace(/^(19|20)\d\d\s+/, "")
    .replace(/\s*\([^)]*\)\s*$/, "")
    .replace(/\s+(II|III|IV|V|2|3|4|5)$/, "");
const squashName = (v) => v.toLowerCase().replace(/[^a-z0-9]/g, "");
const castingGroupKey = (n) => squashName(castingBase(n));

const groupMap = new Map();
for (const c of CATALOG) {
  const k = castingGroupKey(c.n);
  groupMap.set(k, [...(groupMap.get(k) ?? []), c]);
}
const groups = [...groupMap.values()].filter((g) => g.length >= 2);
const singletons = [...groupMap.values()].filter((g) => g.length === 1).map((g) => g[0]);

const ESC_KEY = "07cadillacescalade";
const escMembers = groupMap.get(ESC_KEY) ?? [];
const ESC_SIZE = escMembers.length;
const ESC_OLD = escMembers.find((c) => c.k === "07-cadillac-escalade");
const ESC_NEW = escMembers
  .filter((c) => c.k.startsWith("07cadillacescalade-"))
  .sort((a, b) => (a.k < b.k ? -1 : 1))[0];

// Four deterministic singletons with year-led details ("YEAR ·
// Series · …"), so each has a year pill and a series pill to check:
// one owned (star test), one photo'd but unowned (+ marks owned),
// one photo-less and unowned (+ opens the photo guard), one plain
// (hunt-target test).
const yearLed = (c) => /^(19|20)\d\d · /.test(c.x ?? "");
const CANDIDATES = singletons
  .filter((c) => /^[A-Za-z]/.test(c.n) && c.n.length <= 30 && yearLed(c))
  .sort((a, b) => (a.n < b.n ? -1 : a.n > b.n ? 1 : 0));
const [STAR_CAR, PHOTO_CAR, NAKED_CAR, TARGET_CAR] = CANDIDATES.slice(0, 4);
const PNG_1PX = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

// --- source wiring ----------------------------------------------------------
console.log("source wiring");
{
  const app = read(["client", "src", "App.tsx"]);
  const css = read(["client", "src", "theme.css"]);
  const stamp = read(["client", "src", "build-stamp.ts"]);
  check("stamp is v96-2026-12-05-complete-edition-chunks-11-13", has(stamp, "v96-2026-12-05-complete-edition-chunks-11-13"));
  check("year/series pills derive from the details string", has(app, "function yearSeriesPills") && has(app, "split(\" · \")") && has(app, "/^(19|20)\\d\\d$/"));
  check("grid tile renders as tile--grid with a per-car key", has(app, "tile--grid") && has(app, "data-car={car.k}"));
  check("grid tile shows year + series pills and the status row", has(app, "cg-pill--year") && has(app, "cg-pill--series") && has(app, "cg-status"));
  check("action row has the three buttons (+, star, list)", has(app, 'data-cg-action="own"') && has(app, 'data-cg-action="favorite"') && has(app, 'data-cg-action="target"'));
  check("action buttons stop propagation (never toggle the group or open the sheet)", (app.match(/e\.stopPropagation\(\);/g) ?? []).length >= 3);
  check("+ marks owned through the photo-required requestToggle path", has(app, "requestToggle(car, \"own\", !owned, () => props.onToggleOwn(car.k, !owned))"));
  check("photo gate still opens the PhotoVerifyDialog when no usable photo", has(app, "if (!turningOn || hasUsablePhoto(props.photosByCar.get(car.k)))") && has(app, "setVerifyReq({ car, kind, apply })"));
  check("star favorites through the existing toggleFavorite", has(app, "void props.onToggleFavorite(car.k, !fav)"));
  check("list adds/removes a hunt target through the sheet's call path", has(app, "api.addTarget({ month: currentMonth, text: car.n, carKey: car.k })") && has(app, "api.removeTarget({ id: existing.id })"));
  check("selected car is passed into the Cars list for the gold edge", has(app, "selectedKey?: string | null") && has(app, "selectedKey={selectedKey}"));
  check("grid tile and group card get the gold selected edge", has(app, "tile--selected") && has(app, "props.selectedKey === car.k") && has(app, "row.members.some((m) => m.k === props.selectedKey)"));
  check("group card actions act on its representative member", has(app, "{actionRow(rep)}"));
  check("list and compact layouts are untouched (branches still render)", has(app, "tile--list") && has(app, "tile--compact") && has(app, "{toggleRow}"));
  check("grouping still collapses to one card per casting", has(app, "const rows = useMemo<CarRow[]>(() => {") && has(app, "tile--group") && has(app, "data-group={row.key}"));
  check("variant prev/next navigation still wired in the sheet", has(app, "data-variant-nav") && has(app, "data-variant-prev") && has(app, "data-variant-next"));
  const gridCss = css.slice(css.indexOf("Collection grid layout"), css.indexOf("Prev/next variant navigation"));
  check("theme has the grid card, pills, action row, and gold selected edge", has(css, ".tile--grid") && has(css, ".cg-pills") && has(css, ".cg-pill") && has(css, ".cg-actions") && has(css, ".tile--selected") && has(css, "outline: 2px solid var(--yellow)"));
  check("grid photo area is dark navy, never a white tile", has(gridCss, ".tile--grid .tp") && has(gridCss, "background: #0e1738") && !/background[^;]*(#fff|#ffffff|white)/i.test(gridCss));
  check("grid name is bold uppercase", has(gridCss, ".tile--grid .tt") && has(gridCss, "text-transform: uppercase"));
  check("photo-less cards keep the flame placeholder (no white tile anywhere)", has(app, "tile-placeholder") && has(css, ".tile-placeholder"));
  check("four distinct singletons exist for the live action checks", Boolean(STAR_CAR) && Boolean(PHOTO_CAR) && Boolean(NAKED_CAR) && Boolean(TARGET_CAR), CANDIDATES.slice(0, 4).map((c) => c.n).join(" | "));
  console.log(`  (star ${STAR_CAR?.n} · photo ${PHOTO_CAR?.n} · naked ${NAKED_CAR?.n} · target ${TARGET_CAR?.n}; Escalade group ${ESC_SIZE})`);
}

// --- seeded book: live actions ----------------------------------------------
console.log("seeded book (live actions, seeded file DB)");
const seedWork = mkdtempSync(join(tmpdir(), "cg-seed-"));
const seedFile = join(seedWork, "seed.db");
let seedJson = "";
{
  const seedBlobs = new Map();
  function openDbFile(file) {
    const sqlite = new Database(file);
    const journal = JSON.parse(read(["drizzle", "meta", "_journal.json"]));
    for (const e of [...journal.entries].sort((a, b) => a.idx - b.idx)) {
      sqlite.exec(read(["drizzle", `${e.tag}.sql`]));
    }
    return { sqlite, db: drizzle(sqlite, { schema }) };
  }
  function makeCtx(db) {
    return {
      viewer: undefined,
      db: () => db,
      blobs: {
        put: async (key, bytes, opts) => { seedBlobs.set(key, { bytes: Buffer.from(bytes), contentType: opts?.contentType ?? "" }); },
        getUrl: async (key) => `blob://${key}`,
        head: async (key) => { const b = seedBlobs.get(key); return b ? { sizeBytes: b.bytes.byteLength, contentType: b.contentType } : null; },
        delete: async (key) => { seedBlobs.delete(key); },
      },
      inference: { complete: async () => { throw new Error("no inference in harness"); } },
      executePrivileged: async () => { throw new Error("no privileged in harness"); },
      invalidateQueries: () => {},
    };
  }
  async function call(ctx, action, args) {
    const a = Actions[action];
    return a.response.parse(await a.handler(ctx, a.request.parse(args ?? {})));
  }
  const { sqlite, db } = openDbFile(seedFile);
  const ctx = makeCtx(db);
  await call(ctx, "setCarState", { carKey: ESC_OLD.k, owned: true });
  await call(ctx, "setCarState", { carKey: ESC_NEW.k, owned: true });
  await call(ctx, "setCarState", { carKey: STAR_CAR.k, owned: true });
  const photo = await call(ctx, "addPhoto", { carKey: PHOTO_CAR.k, dataBase64: PNG_1PX, mimeType: "image/png" });
  check("seeded photo attaches to the + test car", typeof photo.id === "number");
  const s = await call(ctx, "getState", {});
  check("seeded book: 3 owned cars", s.stats.owned === 3, `got ${s.stats.owned}`);
  check("seeded book: photo car has a usable photo", (s.photos ?? []).some((p) => p.carKey === PHOTO_CAR.k && p.url), JSON.stringify((s.photos ?? []).map((p) => p.carKey)));
  check("seeded book: no favorites or targets yet", s.stats.favorites === 0 && s.targets.length === 0, `favorites ${s.stats.favorites}, targets ${s.targets.length}`);
  // The photo's blob bytes travel with the seed (the harness blob
  // store is in-memory, so the live client would otherwise see a
  // photo row with no bytes behind it and treat it as no photo).
  const blobKey = sqlite.query("SELECT blob_key AS k FROM photos WHERE car_key = ?").get(PHOTO_CAR.k)?.k;
  const blob = blobKey ? seedBlobs.get(blobKey) : null;
  check("seeded photo blob key resolves to stored bytes", Boolean(blobKey) && Boolean(blob), `key ${blobKey}`);
  sqlite.exec("PRAGMA user_version = 15");
  sqlite.close();
  seedJson = JSON.stringify({
    dbBase64: readFileSync(seedFile).toString("base64"),
    blobs: blob ? [{ key: blobKey, dataBase64: blob.bytes.toString("base64"), contentType: blob.contentType }] : [],
  });
}

// --- live: grid layout behavior in the real built client -------------------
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
    for (const b of (seed.blobs || [])) {
      const raw = Uint8Array.from(atob(b.dataBase64), (c) => c.charCodeAt(0));
      tx.objectStore('blobs').put({ blob: new Blob([raw], { type: b.contentType }), contentType: b.contentType, sizeBytes: raw.length }, b.key);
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
    const work = mkdtempSync(join(tmpdir(), "cg-live-"));
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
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
    const profile = mkdtempSync(join(tmpdir(), "cg-live-prof-"));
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
        const click = async (js) => evalJs(js).catch(() => false);
        const waitFor = async (expression, tries = 24, delay = 500) => {
          for (let i = 0; i < tries; i++) {
            if (await evalJs(expression).catch(() => false)) return true;
            await sleep(delay);
          }
          return false;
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
        const setSearch = async (q) =>
          evalJs(`(() => { const input = document.querySelector('input[aria-label="Search cars by name or series"]'); if (!input) return false; const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set; setter.call(input, ${JSON.stringify(q)}); input.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`).catch(() => false);
        const waitToast = async (needle) =>
          waitFor(`(() => (document.querySelector('.hw-toast')?.textContent || '').includes(${JSON.stringify(needle)}))()`);
        const headerOwned = () =>
          evalJs(`(() => { const m = [...document.querySelectorAll('.stats span')].map((s) => s.textContent || '').join(' '); const hit = m.match(/(\\d+) owned/); return hit ? Number(hit[1]) : -1; })()`).catch(() => -1);
        // The grid tile for one exact casting name (search narrows
        // the list; the name match is exact so a substring hit on
        // another casting never picks the wrong card).
        const tileState = (name) =>
          evalJs(`(() => { const t = [...document.querySelectorAll('.tile--grid')].find((el) => (el.querySelector('.tt')?.textContent || '').trim() === ${JSON.stringify(name)}); if (!t) return null; const btn = (a) => t.querySelector('[data-cg-action="' + a + '"]'); return { own: btn('own')?.getAttribute('aria-pressed'), fav: btn('favorite')?.getAttribute('aria-pressed'), tgt: btn('target')?.getAttribute('aria-pressed'), actions: t.querySelectorAll('.cg-action').length, year: (t.querySelector('.cg-pill--year')?.textContent || '').trim(), series: (t.querySelector('.cg-pill--series')?.textContent || '').trim(), placeholder: !!t.querySelector('.tile-placeholder'), photoImg: !!t.querySelector('.tile-photo-img'), favTag: (t.textContent || '').includes('FAVORITE'), selected: t.classList.contains('tile--selected'), nameUpper: getComputedStyle(t.querySelector('.tt')).textTransform }; })()`).catch(() => null);
        const clickTileAction = (name, action) =>
          click(`(() => { const t = [...document.querySelectorAll('.tile--grid')].find((el) => (el.querySelector('.tt')?.textContent || '').trim() === ${JSON.stringify(name)}); const b = t?.querySelector('[data-cg-action="${action}"]'); if (!b) return false; b.click(); return true; })()`);
        const waitTile = (name) =>
          waitFor(`(() => [...document.querySelectorAll('.tile--grid')].some((el) => (el.querySelector('.tt')?.textContent || '').trim() === ${JSON.stringify(name)}))()`);
        const gridColumns = () =>
          evalJs(`(() => { const g = document.querySelector('.gridv'); if (!g) return -1; return getComputedStyle(g).gridTemplateColumns.split(' ').filter(Boolean).length; })()`).catch(() => -1);
        const noOverflow = () =>
          evalJs(`(() => document.documentElement.scrollWidth <= window.innerWidth)()`).catch(() => false);
        const sheetInfo = () =>
          evalJs(`(() => { const sheet = document.querySelector('.hw-sheet'); if (!sheet) return null; return { heading: (sheet.querySelector('h2')?.textContent || '').trim(), position: (sheet.querySelector('[data-variant-position]')?.textContent || '').trim(), hasNav: !!sheet.querySelector('[data-variant-nav]') }; })()`).catch(() => null);

        await click(`document.querySelector('.mb')?.click()`);
        await sleep(800);
        check("navigated to All Cars", (await nav("All Cars")) === true);
        await sleep(1200);

        // Default layout is the grid (no layout switch tap needed).
        check("grid layout is the active layout", await evalJs(`(() => { const g = document.querySelector('[aria-label="Collection layout"]'); const b = g ? [...g.querySelectorAll('button')].find((x) => (x.textContent || '').includes('Grid')) : null; return b?.getAttribute('aria-pressed') === 'true'; })()`));
        check("grid renders 2 columns at 390px", (await gridColumns()) === 2, `columns ${await gridColumns()}`);
        check("grid cards render (.tile--grid)", (await evalJs(`document.querySelectorAll('.tile--grid').length`)) > 0);
        check(
          "header still reads 3 owned of the full catalog (restyle changes nothing)",
          (await headerOwned()) === 3,
          `owned ${await headerOwned()}`,
        );

        // Pills + placeholder on the star car (owned singleton, no
        // photo): year and series pills from its details string, the
        // flame placeholder, and an uppercase name.
        await setSearch(STAR_CAR.n);
        check(`star car tile appears ("${STAR_CAR.n}")`, await waitTile(STAR_CAR.n));
        let ts = await tileState(STAR_CAR.n);
        const starYear = (STAR_CAR.x ?? "").split(" · ")[0];
        const starSeries = (STAR_CAR.x ?? "").split(" · ")[1];
        check("year pill matches the car's details year", ts !== null && ts.year === starYear, ts ? `year ${ts.year}` : "no tile");
        check("series pill matches the car's details series", ts !== null && ts.series === starSeries, ts ? `series ${ts.series}` : "no tile");
        check("photo-less card shows the flame placeholder, not a white tile", ts !== null && ts.placeholder && !ts.photoImg);
        check(
          "photo area background is the dark navy, not white",
          await evalJs(`(() => { const t = [...document.querySelectorAll('.tile--grid')].find((el) => (el.querySelector('.tt')?.textContent || '').trim() === ${JSON.stringify(STAR_CAR.n)}); const bg = t ? getComputedStyle(t.querySelector('.tp')).backgroundColor : ''; return bg === 'rgb(14, 23, 56)'; })()`),
          await evalJs(`(() => { const t = [...document.querySelectorAll('.tile--grid')].find((el) => (el.querySelector('.tt')?.textContent || '').trim() === ${JSON.stringify(STAR_CAR.n)}); return t ? getComputedStyle(t.querySelector('.tp')).backgroundColor : 'no tile'; })()`),
        );
        check("casting name renders uppercase", ts !== null && ts.nameUpper === "uppercase");
        check("every grid card carries the 3-button action row", ts !== null && ts.actions === 3, ts ? `actions ${ts.actions}` : "no tile");

        // + on a photo-less car: the photo guard opens, cancel marks
        // nothing, the sheet never opens.
        await setSearch(NAKED_CAR.n);
        check(`photo-less car tile appears ("${NAKED_CAR.n}")`, await waitTile(NAKED_CAR.n));
        check("+ opens the photo-required dialog for a photo-less car", (await clickTileAction(NAKED_CAR.n, "own")) && (await waitFor(`(() => !!document.querySelector('[role="dialog"][aria-label^="Photo required"]'))()`)));
        check("no detail sheet opens from the + button", (await evalJs(`!!document.querySelector('.hw-sheet')`)) === false);
        check(
          "cancelling the dialog marks nothing",
          (await click(`(() => { const d = document.querySelector('[role="dialog"][aria-label^="Photo required"]'); const b = d ? [...d.querySelectorAll('button')].find((x) => (x.textContent || '').includes("don't mark it")) : null; if (!b) return false; b.click(); return true; })()`)) &&
            (await waitFor(`(() => !document.querySelector('[role="dialog"][aria-label^="Photo required"]'))()`)) &&
            (await tileState(NAKED_CAR.n))?.own === "false" &&
            (await headerOwned()) === 3,
        );

        // + on a car with a photo: marks owned directly, no dialog.
        await setSearch(PHOTO_CAR.n);
        check(`photo car tile appears ("${PHOTO_CAR.n}")`, await waitTile(PHOTO_CAR.n));
        ts = await tileState(PHOTO_CAR.n);
        check("photo car tile shows its photo, not the placeholder", ts !== null && ts.photoImg && !ts.placeholder);
        check(
          "+ marks the photo car owned with no dialog",
          (await clickTileAction(PHOTO_CAR.n, "own")) &&
            (await waitFor(`(() => { const t = [...document.querySelectorAll('.tile--grid')].find((el) => (el.querySelector('.tt')?.textContent || '').trim() === ${JSON.stringify(PHOTO_CAR.n)}); return t?.querySelector('[data-cg-action="own"]')?.getAttribute('aria-pressed') === 'true'; })()`)) &&
            (await evalJs(`!!document.querySelector('[role="dialog"][aria-label^="Photo required"]')`)) === false,
        );
        check("header owned count moves 3 -> 4 after the + mark", (await headerOwned()) === 4, `owned ${await headerOwned()}`);

        // Star on an owned car: toggles Favorite on and back off,
        // without opening the sheet.
        await setSearch(STAR_CAR.n);
        check("star car tile is back for the favorite check", await waitTile(STAR_CAR.n));
        check(
          "star adds the owned car to Favorites",
          (await clickTileAction(STAR_CAR.n, "favorite")) &&
            (await waitToast("Added to Favorites")) &&
            (await waitFor(`(() => { const t = [...document.querySelectorAll('.tile--grid')].find((el) => (el.querySelector('.tt')?.textContent || '').trim() === ${JSON.stringify(STAR_CAR.n)}); return t?.querySelector('[data-cg-action="favorite"]')?.getAttribute('aria-pressed') === 'true'; })()`)),
        );
        ts = await tileState(STAR_CAR.n);
        check("favorited tile shows the FAVORITE tag", ts !== null && ts.favTag);
        check("star never opens the detail sheet", (await evalJs(`!!document.querySelector('.hw-sheet')`)) === false);
        check(
          "star again removes the car from Favorites",
          (await clickTileAction(STAR_CAR.n, "favorite")) &&
            (await waitToast("Removed from Favorites")) &&
            (await waitFor(`(() => { const t = [...document.querySelectorAll('.tile--grid')].find((el) => (el.querySelector('.tt')?.textContent || '').trim() === ${JSON.stringify(STAR_CAR.n)}); return t?.querySelector('[data-cg-action="favorite"]')?.getAttribute('aria-pressed') === 'false'; })()`)),
        );

        // List button: adds a hunt target, then removes it again.
        await setSearch(TARGET_CAR.n);
        check(`target car tile appears ("${TARGET_CAR.n}")`, await waitTile(TARGET_CAR.n));
        const monthLabel = new Date().toLocaleDateString("en-US", { month: "long", year: "numeric" });
        check(
          "list adds the car as a hunt target",
          (await clickTileAction(TARGET_CAR.n, "target")) &&
            (await waitToast(`Added to ${monthLabel} targets`)) &&
            (await waitFor(`(() => { const t = [...document.querySelectorAll('.tile--grid')].find((el) => (el.querySelector('.tt')?.textContent || '').trim() === ${JSON.stringify(TARGET_CAR.n)}); return t?.querySelector('[data-cg-action="target"]')?.getAttribute('aria-pressed') === 'true'; })()`)),
        );
        check("list never opens the detail sheet", (await evalJs(`!!document.querySelector('.hw-sheet')`)) === false);
        check(
          "list again removes the hunt target",
          (await clickTileAction(TARGET_CAR.n, "target")) &&
            (await waitToast("Removed from targets")) &&
            (await waitFor(`(() => { const t = [...document.querySelectorAll('.tile--grid')].find((el) => (el.querySelector('.tt')?.textContent || '').trim() === ${JSON.stringify(TARGET_CAR.n)}); return t?.querySelector('[data-cg-action="target"]')?.getAttribute('aria-pressed') === 'false'; })()`)),
        );

        // Grouping still works: one Escalade card, expand shows every
        // variant with its own action row, collapse hides them.
        await setSearch("cadillac escalade");
        check(
          "Escalade variants still collapse to one group card",
          await waitFor(`(() => { const c = document.querySelector('[data-group=${JSON.stringify(ESC_KEY)}]'); return !!c && !c.parentElement?.querySelector('.variant-members'); })()`),
        );
        check(
          "group card shows the variant + owned counts",
          await evalJs(`(() => { const c = document.querySelector('[data-group=${JSON.stringify(ESC_KEY)}]'); const d = c?.querySelector('.tile-details')?.textContent || ''; return d.includes('${ESC_SIZE} variants') && d.includes('2 of ${ESC_SIZE} owned'); })()`),
        );
        await click(`(() => { const b = document.querySelector('[data-group=${JSON.stringify(ESC_KEY)}] .group-expand'); if (!b) return false; b.click(); return true; })()`);
        check(
          "expanding the group shows every variant tile",
          await waitFor(`(() => { const c = document.querySelector('[data-group=${JSON.stringify(ESC_KEY)}]'); if (!c) return false; const m = c.parentElement?.querySelector('.variant-members'); return !!m && m.querySelectorAll('.tile').length === ${ESC_SIZE}; })()`),
          `expected ${ESC_SIZE} variant tiles`,
        );
        check(
          "every expanded variant has the 3-button action row",
          await evalJs(`(() => { const c = document.querySelector('[data-group=${JSON.stringify(ESC_KEY)}]'); const m = c?.parentElement?.querySelector('.variant-members'); if (!m) return false; return [...m.querySelectorAll('.tile')].every((t) => t.querySelectorAll('.cg-action').length === 3); })()`),
        );
        check(
          "expanded group card carries the gold selected edge",
          await evalJs(`(() => document.querySelector('[data-group=${JSON.stringify(ESC_KEY)}]')?.classList.contains('tile--selected'))()`),
        );

        // Gold edge + variant navigation: open a variant, the sheet
        // shows prev/next, the open variant's card is gold-edged,
        // next/prev step through the group and wrap at both ends.
        await click(`(() => { const t = document.querySelector('[data-group=${JSON.stringify(ESC_KEY)}]')?.parentElement?.querySelector('.variant-members .tile .tt'); if (!t) return false; t.click(); return true; })()`);
        let si = null;
        for (let i = 0; i < 24; i++) {
          si = await sheetInfo();
          if (si && si.hasNav) break;
          await sleep(500);
        }
        check("variant sheet opens with prev/next navigation", si !== null && si.hasNav, si ? JSON.stringify(si) : "no sheet");
        check("sheet starts on Variant 1 of the group", si !== null && si.position === `Variant 1 of ${ESC_SIZE}`, si ? si.position : "no sheet");
        const openName = si ? si.heading : "";
        check(
          "open variant's card carries the gold selected edge",
          await evalJs(`(() => { const t = [...document.querySelectorAll('.tile--grid.tile--selected')].find((el) => (el.querySelector('.tt')?.textContent || '').trim() === ${JSON.stringify(openName)}); if (!t) return false; return getComputedStyle(t).outlineColor === 'rgb(255, 212, 0)'; })()`),
        );
        await click(`(() => { const b = document.querySelector('[data-variant-next]'); if (!b) return false; b.click(); return true; })()`);
        check(
          "next steps to Variant 2",
          await waitFor(`(() => { const s = document.querySelector('.hw-sheet'); return !!s && (s.querySelector('[data-variant-position]')?.textContent || '').trim() === 'Variant 2 of ${ESC_SIZE}'; })()`),
        );
        await click(`(() => { const b = document.querySelector('[data-variant-prev]'); if (!b) return false; b.click(); return true; })()`);
        check(
          "prev steps back to Variant 1",
          await waitFor(`(() => { const s = document.querySelector('.hw-sheet'); return !!s && (s.querySelector('[data-variant-position]')?.textContent || '').trim() === 'Variant 1 of ${ESC_SIZE}'; })()`),
        );
        await click(`(() => { const b = document.querySelector('[data-variant-prev]'); if (!b) return false; b.click(); return true; })()`);
        check(
          "prev on the first variant wraps to the last",
          await waitFor(`(() => { const s = document.querySelector('.hw-sheet'); return !!s && (s.querySelector('[data-variant-position]')?.textContent || '').trim() === 'Variant ${ESC_SIZE} of ${ESC_SIZE}'; })()`),
        );
        check(
          "closing the sheet leaves the counts alone (4 owned)",
          (await click(`(() => { const s = document.querySelector('.hw-sheet'); const b = s ? [...s.querySelectorAll('button')].find((x) => (x.textContent || '').trim() === 'Done') : null; if (!b) return false; b.click(); return true; })()`)) &&
            (await waitFor(`(() => !document.querySelector('.hw-sheet'))()`)) &&
            (await headerOwned()) === 4,
          `owned ${await headerOwned()}`,
        );

        // No horizontal overflow at 390px with a group expanded.
        await setSearch("cadillac escalade");
        await sleep(800);
        await click(`(() => { const b = document.querySelector('[data-group=${JSON.stringify(ESC_KEY)}] .group-expand'); if (!b) return false; b.click(); return true; })()`);
        await waitFor(`(() => { const c = document.querySelector('[data-group=${JSON.stringify(ESC_KEY)}]'); return !!c?.parentElement?.querySelector('.variant-members'); })()`);
        check("no horizontal overflow at 390px with a group expanded", await noOverflow(), `scrollWidth ${await evalJs(`document.documentElement.scrollWidth`)} vs innerWidth ${await evalJs(`window.innerWidth`)}`);

        // Same at 360px: re-emulate a narrower phone and reload the
        // app (the seed stays in IndexedDB across the reload).
        await send("Emulation.setDeviceMetricsOverride", { width: 360, height: 800, deviceScaleFactor: 2.67, mobile: true });
        await send("Page.navigate", { url: `http://127.0.0.1:${httpPort}/` });
        for (let i = 0; i < 60; i++) {
          if (await evalJs(`!!document.querySelector('.hdr')`).catch(() => false)) break;
          await sleep(500);
        }
        await sleep(1500);
        await evalJs(`(() => { const s = document.querySelector('.splash'); if (s) s.remove(); return true; })()`);
        await sleep(500);
        await click(`document.querySelector('.mb')?.click()`);
        await sleep(800);
        await nav("All Cars");
        await sleep(1200);
        check("grid still renders 2 columns at 360px", (await gridColumns()) === 2, `columns ${await gridColumns()}`);
        await setSearch("cadillac escalade");
        await sleep(800);
        await click(`(() => { const b = document.querySelector('[data-group=${JSON.stringify(ESC_KEY)}] .group-expand'); if (!b) return false; b.click(); return true; })()`);
        await waitFor(`(() => { const c = document.querySelector('[data-group=${JSON.stringify(ESC_KEY)}]'); return !!c?.parentElement?.querySelector('.variant-members'); })()`);
        check("no horizontal overflow at 360px with a group expanded", await noOverflow(), `scrollWidth ${await evalJs(`document.documentElement.scrollWidth`)} vs innerWidth ${await evalJs(`window.innerWidth`)}`);
        ws.close();
      }
    } catch (e) {
      check("chromium runs the grid-layout checks", false, String(e).slice(0, 200));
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
  }
}
try {
  rmSync(seedWork, { recursive: true, force: true });
} catch {}

// --- summary --------------------------------------------------------------
console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) {
  for (const f of failures) console.log(`failed: ${f}`);
  process.exit(1);
}
