// Regression test for prev/next variant navigation in the car detail
// sheet (v91 workstream).
//
// Anthony phone-tested v90 (variant grouping works) and asked to
// scroll next/previous variants from inside a variant's detail sheet
// instead of closing it, going back to the group, and tapping another
// variant. The sheet now gets ‹ › buttons and a horizontal swipe
// that move through the open car's variant group in place.
//
// Covered here:
//   1. Group membership comes from the catalog grouping (same
//      squashed castingBase key as the v90 grouping), not from which
//      list opened the sheet — the sheet navigates the full group
//      even when opened from a search.
//   2. Prev/next buttons step through the group in the same order
//      as the expanded group list (A–Z / compareCars order) and
//      wrap at both ends (first ←→ last).
//   3. Swipe left goes to the next variant, swipe right to the
//      previous one; a swipe starting on the notes textarea is
//      ignored, and vertical scrolling is untouched (no
//      preventDefault, horizontal-only threshold).
//   4. The sheet updates in place without closing: name, details,
//      OWN/TH state, copy count, and notes all re-derive per
//      variant, and the photo-required OWN guard fires for the newly
//      shown variant (not the previous one's state).
//   5. Singletons show no prev/next controls.
//   6. Owned/total counts never change (display only).
//   7. No horizontal overflow at 390px and 360px with the sheet open.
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
//   bun scripts/test-variant-navigation.mjs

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
function eq(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

// --- grouping / nav order, replicated from App.tsx --------------------------
// castingBase / castingGroupKey as in the v90 suite; compareCars is the
// A–Z order the expanded group list shows its members in, and
// variantGroupMembers is the sheet's group: same squashed key over
// the whole catalog, sorted by compareCars, empty for singletons.
const castingBase = (n) =>
  n
    .replace(/^(19|20)\d\d\s+/, "")
    .replace(/\s*\([^)]*\)\s*$/, "")
    .replace(/\s+(II|III|IV|V|2|3|4|5)$/, "");
const squashName = (v) => v.toLowerCase().replace(/[^a-z0-9]/g, "");
const castingGroupKey = (n) => squashName(castingBase(n));
const sortKey = (n) => n.replace(/^[^A-Za-z0-9]+/, "").toLowerCase();
const compareCars = (a, b) => {
  const x = sortKey(a.n);
  const y = sortKey(b.n);
  const dx = /^\d/.test(x);
  const dy = /^\d/.test(y);
  if (dx !== dy) return dx ? -1 : 1;
  return x < y ? -1 : x > y ? 1 : 0;
};
const variantGroupMembers = (all, car) => {
  const gk = castingGroupKey(car.n);
  const members = all.filter((c) => castingGroupKey(c.n) === gk).sort(compareCars);
  return members.length >= 2 ? members : [];
};

const groupMap = new Map();
for (const c of CATALOG) {
  const k = castingGroupKey(c.n);
  groupMap.set(k, [...(groupMap.get(k) ?? []), c]);
}
const singletons = [...groupMap.values()].filter((g) => g.length === 1).map((g) => g[0]);

// The v90 Escalade group, in sheet-navigation order.
const ESC_KEY = "07cadillacescalade";
const escMembers = variantGroupMembers(CATALOG, { n: "'07 Cadillac Escalade" });
const ESC_SIZE = escMembers.length;
// Three seeded variants with deliberately different per-variant
// state, so the sheet must re-derive on every move: the first is
// owned with 2 copies and a note, the second is owned and a
// Treasure Hunt with no note, the third is unowned with nothing.
const [M0, M1, M2] = escMembers;
const SINGLETON = singletons
  .filter((c) => /^[A-Za-z]/.test(c.n) && c.n.length <= 30)
  .sort((a, b) => (a.n < b.n ? -1 : a.n > b.n ? 1 : 0))[0];

// --- source wiring ----------------------------------------------------------
console.log("source wiring");
{
  const app = read(["client", "src", "App.tsx"]);
  const css = read(["client", "src", "theme.css"]);
  check("variantGroupMembers groups by the squashed casting key over the whole catalog", has(app, "function variantGroupMembers(all: DisplayCar[], car: DisplayCar): DisplayCar[]") && has(app, "all.filter((c) => castingGroupKeyCached(c.n) === gk).sort(compareCars)"));
  check("singletons get no group (fewer than 2 members)", has(app, "return members.length >= 2 ? members : [];"));
  check("App passes the open car's group + a navigate callback into CarSheet", has(app, "const selectedVariants = useMemo(") && has(app, "variants={selectedVariants}") && has(app, "onNavigateVariant={setSelectedKey}"));
  check("sheet nav wraps at both ends", has(app, "(variantIndex + delta + props.variants.length) % props.variants.length"));
  check("sheet shows ‹ › buttons with a Variant N of M label, only for groups", has(app, "data-variant-nav") && has(app, "data-variant-prev") && has(app, "data-variant-next") && has(app, "Variant {variantIndex + 1} of {props.variants.length}"));
  check("swipe is horizontal-only with a 48px threshold and never preventDefaults vertical scroll", has(app, "Math.abs(dx) < 48") && has(app, "Math.abs(dx) <= Math.abs(dy) * 1.5"));
  check("swipe ignores starts on textarea / input / button / link / label", has(app, 'target?.closest("textarea, input, button, a, select, label")'));
  check("sheet re-derives per-variant state on navigation (note, link, warning reset; scrolls to top)", has(app, "useEffect(() => {") && has(app, "setPhotoWarn(null);") && has(app, "sheetRef.current?.scrollTo({ top: 0 });"));
  check("theme has variant-nav styles", has(css, ".variant-nav") && has(css, ".variant-nav-btn") && has(css, ".variant-nav-label"));
}

// --- nav order over the real catalog ----------------------------------------
console.log("nav order (real catalog)");
{
  check("Escalade group has at least 3 members to seed", ESC_SIZE >= 3, `size ${ESC_SIZE}`);
  check("nav order is the expanded-group-list order (compareCars)", eq(escMembers.map((c) => c.k), [...escMembers].sort(compareCars).map((c) => c.k)));
  check("wrap arithmetic: prev from first lands on last, next from last lands on first", (0 - 1 + ESC_SIZE) % ESC_SIZE === ESC_SIZE - 1 && (ESC_SIZE - 1 + 1) % ESC_SIZE === 0);
  check("a singleton has no nav group", variantGroupMembers(CATALOG, SINGLETON).length === 0, SINGLETON ? `${SINGLETON.n} (${SINGLETON.k})` : "none found");
  check("every Escalade member shares the group key", escMembers.every((c) => castingGroupKey(c.n) === ESC_KEY));
  console.log(`  (Escalade group ${ESC_SIZE} members; seeded ${M0?.k}, ${M1?.k}, ${M2?.k}; singleton ${SINGLETON?.n})`);
}

// --- owned-state: navigation changes nothing (live actions) -----------------
console.log("owned-state (live actions, seeded file DB)");
const seedWork = mkdtempSync(join(tmpdir(), "vn-seed-"));
const seedFile = join(seedWork, "seed.db");
let seedJson = "";
{
  function openDbFile(file) {
    const sqlite = new Database(file);
    const journal = JSON.parse(read(["drizzle", "meta", "_journal.json"]));
    for (const e of [...journal.entries].sort((a, b) => a.idx - b.idx)) {
      sqlite.exec(read(["drizzle", `${e.tag}.sql`]));
    }
    return { sqlite, db: drizzle(sqlite, { schema }) };
  }
  function makeCtx(db) {
    const blobs = new Map();
    return {
      viewer: undefined,
      db: () => db,
      blobs: {
        put: async (key, bytes, opts) => { blobs.set(key, { bytes: Buffer.from(bytes), contentType: opts?.contentType ?? "" }); },
        getUrl: async (key) => `blob://${key}`,
        head: async (key) => { const b = blobs.get(key); return b ? { sizeBytes: b.bytes.byteLength, contentType: b.contentType } : null; },
        delete: async (key) => { blobs.delete(key); },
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
  await call(ctx, "setCarState", { carKey: M0.k, owned: true, count: 2, note: "Found at Target" });
  await call(ctx, "setCarState", { carKey: M1.k, owned: true, isTh: true });
  const s = await call(ctx, "getState", {});
  check("seeded book: 2 owned cars", s.stats.owned === 2, `got ${s.stats.owned}`);
  check("seeded book: catalog total is the live catalog size", s.stats.total === CATALOG.length, `got ${s.stats.total}`);
  check("seeded book: first variant owned x2 with its note", s.carStates.some((r) => r.carKey === M0.k && r.owned && r.count === 2 && r.note === "Found at Target"));
  check("seeded book: second variant owned + TH, no note", s.carStates.some((r) => r.carKey === M1.k && r.owned && r.isTh && !r.note));
  check("seeded book: third variant has no state row (unowned)", !s.carStates.some((r) => r.carKey === M2.k));
  check("seeded book: exactly 2 car-state rows", s.carStates.length === 2, `got ${s.carStates.length}`);
  sqlite.exec("PRAGMA user_version = 15");
  sqlite.close();
  seedJson = JSON.stringify({ dbBase64: readFileSync(seedFile).toString("base64"), blobs: {} });
}

// --- live: sheet navigation in the real built client ------------------------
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
    const work = mkdtempSync(join(tmpdir(), "vn-live-"));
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
    const profile = mkdtempSync(join(tmpdir(), "vn-live-prof-"));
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
        const loadApp = async () => {
          await send("Page.navigate", { url: `http://127.0.0.1:${httpPort}/` });
          for (let i = 0; i < 60; i++) {
            if (await evalJs(`!!document.querySelector('.hdr')`).catch(() => false)) break;
            await sleep(500);
          }
          await sleep(1500);
          await evalJs(`(() => { const s = document.querySelector('.splash'); if (s) s.remove(); return true; })()`);
          await sleep(500);
        };
        await loadApp();
        const nav = async (label) =>
          evalJs(`(() => { const el = [...document.querySelectorAll('.hw-side .nv')].find(e => (e.textContent || '').includes(${JSON.stringify(label)})); if (!el) return false; el.click(); return true; })()`).catch(() => false);
        // React-controlled search input: set via the native setter so
        // React picks the change up, then fire a bubbling input event.
        const setSearch = async (q) =>
          evalJs(`(() => { const input = document.querySelector('input[aria-label="Search cars by name or series"]'); if (!input) return false; const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set; setter.call(input, ${JSON.stringify(q)}); input.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`).catch(() => false);
        // The open sheet's state, read from the live DOM.
        const sheetInfo = () =>
          evalJs(`(() => {
            const sheet = document.querySelector('.hw-sheet');
            if (!sheet) return null;
            const btn = (label) => [...sheet.querySelectorAll('button')].find((b) => (b.textContent || '').trim() === label);
            const own = btn('OWN') || btn('✓ OWN');
            const th = btn('TH') || btn('★ TH');
            return {
              heading: (sheet.querySelector('h2')?.textContent || '').trim(),
              position: (sheet.querySelector('[data-variant-position]')?.textContent || '').trim(),
              hasNav: !!sheet.querySelector('[data-variant-nav]'),
              details: (sheet.querySelector('p.mt-2.text-sm')?.textContent || '').trim(),
              note: sheet.querySelector('textarea')?.value ?? null,
              count: (sheet.querySelector('.font-display')?.textContent || '').trim(),
              ownPressed: own?.getAttribute('aria-pressed') ?? null,
              thPressed: th?.getAttribute('aria-pressed') ?? null,
            };
          })()`).catch(() => null);
        const sheetAt = async (name, position) =>
          waitFor(`(() => { const s = document.querySelector('.hw-sheet'); return !!s && (s.querySelector('h2')?.textContent || '').trim() === ${JSON.stringify(name)} && (s.querySelector('[data-variant-position]')?.textContent || '').trim() === ${JSON.stringify(position)}; })()`);
        const clickSheetBtn = async (label) =>
          click(`(() => { const s = document.querySelector('.hw-sheet'); if (!s) return false; const b = [...s.querySelectorAll('button')].find((x) => (x.textContent || '').trim() === ${JSON.stringify(label)}); if (!b) return false; b.click(); return true; })()`);
        const clickNav = async (which) =>
          click(`(() => { const b = document.querySelector(${JSON.stringify(`[data-variant-${which}]`)}); if (!b) return false; b.click(); return true; })()`);
        // Real touch swipe through CDP: touchstart/touchend at the
        // sheet heading (plain text, not a button or textarea), so
        // the sheet's own touch handlers see a genuine gesture.
        const swipeOn = async (selector, dx) => {
          const rect = await evalJs(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`).catch(() => null);
          if (!rect) return false;
          await send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: rect.x, y: rect.y, id: 1 }] });
          await send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: rect.x + dx / 2, y: rect.y, id: 1 }] });
          await send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
          await sleep(600);
          return true;
        };
        const openEscaladeVariant = async () => {
          await setSearch("cadillac escalade");
          // Wait for the deferred search to actually apply before
          // touching the group: the Escalade card is on the first
          // page even unfiltered, so an expand tap made while the
          // previous query is still showing lands under the wrong
          // query and the group collapses again once the search
          // lands (group toggles are scoped to their query).
          await waitFor(`(() => { const names = [...document.querySelectorAll('.tile .tt')].map((e) => (e.textContent || '').trim().toLowerCase()); return names.length > 0 && names.every((n) => n.includes('cadillac escalade')); })()`);
          await waitFor(`(() => { const c = document.querySelector('[data-group=${JSON.stringify(ESC_KEY)}]'); return !!c; })()`);
          await click(`(() => { const b = document.querySelector('[data-group=${JSON.stringify(ESC_KEY)}] .group-expand'); if (!b) return false; b.click(); return true; })()`);
          await waitFor(`(() => { const c = document.querySelector('[data-group=${JSON.stringify(ESC_KEY)}]'); return !!c?.parentElement?.querySelector('.variant-members'); })()`);
          return click(`(() => { const t = document.querySelector('[data-group=${JSON.stringify(ESC_KEY)}]')?.parentElement?.querySelector('.variant-members .tile .tt'); if (!t) return false; t.click(); return true; })()`);
        };

        await click(`document.querySelector('.mb')?.click()`);
        await sleep(800);
        check("navigated to All Cars", (await nav("All Cars")) === true);
        await sleep(1200);
        await click(`(() => { const g = document.querySelector('[aria-label="Collection layout"]'); const b = g ? [...g.querySelectorAll('button')].find((x) => (x.textContent || '').includes('List')) : null; b?.click(); return !!b; })()`);
        await sleep(1000);

        const statsText = await evalJs(`(() => [...document.querySelectorAll('.stats span')].map((s) => s.textContent || '').join(' | '))()`).catch(() => "");
        check(
          "header still reads 2 owned of the full catalog (navigation changes nothing)",
          statsText.includes(`2 owned of ${CATALOG.length}`),
          statsText.slice(0, 160),
        );

        // Open the first Escalade variant from the searched group.
        check("opened the first Escalade variant from search", (await openEscaladeVariant()) === true);
        let info = null;
        check(
          "sheet opens on variant 1 of the full group",
          await sheetAt(M0.n, `Variant 1 of ${ESC_SIZE}`),
        );
        info = await sheetInfo();
        check("variant 1 shows its own note, count, and owned state", info !== null && info.note === "Found at Target" && info.count === "2" && info.ownPressed === "true" && info.thPressed === "false", info ? JSON.stringify(info) : "no sheet");
        check("variant 1 shows its own details line", info !== null && M0.x ? info.details === M0.x : info !== null, info ? info.details.slice(0, 120) : "no sheet");

        // Next → variant 2: TH appears, the note and the extra copy go away.
        await clickNav("next");
        check("next button moves to variant 2, sheet stays open", await sheetAt(M1.n, `Variant 2 of ${ESC_SIZE}`));
        info = await sheetInfo();
        check("variant 2 shows its own state (owned + TH, no note, 1 copy)", info !== null && info.note === "" && info.count === "1" && info.ownPressed === "true" && info.thPressed === "true", info ? JSON.stringify(info) : "no sheet");

        // Next → variant 3: unowned, nothing carried over.
        await clickNav("next");
        check("next button moves to variant 3, sheet stays open", await sheetAt(M2.n, `Variant 3 of ${ESC_SIZE}`));
        info = await sheetInfo();
        check("variant 3 shows its own state (not owned, no TH, 0 copies, no note)", info !== null && info.note === "" && info.count === "0" && info.ownPressed === "false" && info.thPressed === "false", info ? JSON.stringify(info) : "no sheet");

        // The photo-required OWN guard re-derives for the newly shown
        // variant: tapping OWN on the unowned, photo-less variant 3
        // asks for a photo instead of marking it owned.
        await clickSheetBtn("OWN");
        check(
          "OWN on the photo-less variant asks for a photo (guard re-derived, not carried over)",
          // Matched by getAttribute, not an [aria-label="…"]
          // selector: the variant's name holds an apostrophe
          // ("'07 Cadillac Escalade"), which would end the
          // single-quoted JS string the selector lives in.
          await waitFor(`(() => [...document.querySelectorAll('[role="dialog"]')].some((d) => d.getAttribute('aria-label') === ${JSON.stringify(`Photo required to verify ${M2.n}`)}))()`),
        );
        await click(`(() => { const d = [...document.querySelectorAll('[role="dialog"]')].find((x) => x.getAttribute('aria-label') === ${JSON.stringify(`Photo required to verify ${M2.n}`)}); const b = d ? [...d.querySelectorAll('button')].find((x) => (x.textContent || '').includes("Cancel")) : null; if (!b) return false; b.click(); return true; })()`);
        await sleep(600);
        info = await sheetInfo();
        check("closing the guard leaves the sheet on variant 3, still unowned", info !== null && info.heading === M2.n && info.ownPressed === "false", info ? JSON.stringify(info) : "no sheet");

        // Prev walks back; prev from the first wraps to the last.
        await clickNav("prev");
        check("prev button walks back to variant 2", await sheetAt(M1.n, `Variant 2 of ${ESC_SIZE}`));
        await clickNav("prev");
        check("prev button walks back to variant 1", await sheetAt(M0.n, `Variant 1 of ${ESC_SIZE}`));
        await clickNav("prev");
        const last = escMembers[ESC_SIZE - 1];
        check("prev from the first wraps to the last variant", await sheetAt(last.n, `Variant ${ESC_SIZE} of ${ESC_SIZE}`));
        await clickNav("next");
        check("next from the last wraps to the first variant", await sheetAt(M0.n, `Variant 1 of ${ESC_SIZE}`));

        // Swipe: left goes next, right goes back; a swipe starting
        // on the notes textarea is ignored.
        check("swipe dispatched on the sheet heading", await swipeOn(".hw-sheet h2", -120));
        check("swipe left moves to the next variant", await sheetAt(M1.n, `Variant 2 of ${ESC_SIZE}`));
        check("swipe dispatched on the sheet heading (right)", await swipeOn(".hw-sheet h2", 120));
        check("swipe right moves to the previous variant", await sheetAt(M0.n, `Variant 1 of ${ESC_SIZE}`));
        check("swipe dispatched on the notes textarea", await swipeOn(".hw-sheet textarea", -120));
        info = await sheetInfo();
        check("swipe starting on the notes textarea is ignored", info !== null && info.heading === M0.n && info.position === `Variant 1 of ${ESC_SIZE}`, info ? JSON.stringify(info) : "no sheet");

        // Counts never moved while navigating.
        const statsAfter = await evalJs(`(() => [...document.querySelectorAll('.stats span')].map((s) => s.textContent || '').join(' | '))()`).catch(() => "");
        check("header still reads 2 owned after all that navigation", statsAfter.includes(`2 owned of ${CATALOG.length}`), statsAfter.slice(0, 160));

        // No horizontal overflow at 390px with the sheet open.
        check(
          "no horizontal overflow at 390px with the sheet open",
          await evalJs(`(() => document.documentElement.scrollWidth <= window.innerWidth && (document.querySelector('[data-variant-nav]')?.getBoundingClientRect().right ?? 0) <= window.innerWidth + 1)()`),
          `scrollWidth ${await evalJs(`document.documentElement.scrollWidth`)} vs innerWidth ${await evalJs(`window.innerWidth`)}`,
        );

        // Close the sheet; a singleton shows no nav controls.
        await clickSheetBtn("Done");
        check(
          "sheet closes from the Done button",
          await waitFor(`(() => !document.querySelector('.hw-sheet'))()`),
        );
        await setSearch(SINGLETON.n);
        check(
          `singleton "${SINGLETON.n}" opens a sheet with no variant nav`,
          await waitFor(`(() => [...document.querySelectorAll('.tile:not(.tile--group) .tt')].some((e) => (e.textContent || '').trim() === ${JSON.stringify(SINGLETON.n)}))()`) &&
            (await click(`(() => { const t = [...document.querySelectorAll('.tile:not(.tile--group) .tt')].find((e) => (e.textContent || '').trim() === ${JSON.stringify(SINGLETON.n)}); if (!t) return false; t.click(); return true; })()`)) &&
            (await waitFor(`(() => { const s = document.querySelector('.hw-sheet'); return !!s && (s.querySelector('h2')?.textContent || '').trim() === ${JSON.stringify(SINGLETON.n)}; })()`)) &&
            (await sheetInfo())?.hasNav === false,
          SINGLETON.k,
        );
        await clickSheetBtn("Done");
        await waitFor(`(() => !document.querySelector('.hw-sheet'))()`);
        await setSearch("");
        await sleep(800);

        // Same at 360px: re-emulate a narrower phone and reload the
        // app (the seed stays in IndexedDB across the reload). This
        // time the sheet opens from the group without a search.
        await send("Emulation.setDeviceMetricsOverride", { width: 360, height: 800, deviceScaleFactor: 2.67, mobile: true });
        await loadApp();
        await click(`document.querySelector('.mb')?.click()`);
        await sleep(800);
        await nav("All Cars");
        await sleep(1200);
        check("360px: opened the first Escalade variant from the group", (await openEscaladeVariant()) === true);
        check(
          "360px: sheet opens on variant 1 of the full group",
          await sheetAt(M0.n, `Variant 1 of ${ESC_SIZE}`),
        );
        check(
          "no horizontal overflow at 360px with the sheet open",
          await evalJs(`(() => document.documentElement.scrollWidth <= window.innerWidth && (document.querySelector('[data-variant-nav]')?.getBoundingClientRect().right ?? 0) <= window.innerWidth + 1)()`),
          `scrollWidth ${await evalJs(`document.documentElement.scrollWidth`)} vs innerWidth ${await evalJs(`window.innerWidth`)}`,
        );
        ws.close();
      }
    } catch (e) {
      check("chromium runs the navigation checks", false, String(e).slice(0, 200));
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
