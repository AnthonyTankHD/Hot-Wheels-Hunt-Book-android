// Regression test for variant grouping in the Cars list (v90 workstream).
//
// Anthony phone-tested v89 and asked for the wall of identical cards to
// be grouped: one card per casting, expandable to its variants. The
// grouping already existed as a label (castingBase / castingGroupKey /
// groupInfo in client/src/App.tsx); this test covers the collapse to
// one card per group.
//
// Covered here:
//   1. Group key: squashed castingBase, so "'07 Cadillac Escalade" and
//      "07 Cadillac Escalade" share a group (the v89 screenshot case),
//      while the bare "Cadillac Escalade" stays its own entry.
//   2. Groups of 1 stay single cards; grouping never changes how many
//      cars there are (rows reconcile against the catalog).
//   3. Owned/total counts are unchanged with grouping on (display-only).
//   4. Live headless-Chromium check against the real built client:
//      one group card per casting (Escalade group), owned indicator
//      counts owned variants, expand/collapse, search by casting name
//      (group stays collapsed) and by a variant's series/year/color
//      (group auto-expands so the hit is visible; a search matching a
//      single variant dissolves the group to that one tile, which is
//      the same visible hit), A-Z jump still lands on a group,
//      grouping holds under a non-A-Z sort, and no horizontal
//      overflow at 390px and 360px.
//
// Source checks + a live harness (real server actions against a fresh
// file-backed SQLite DB, bun:sqlite + drizzle) + a live headless-
// Chromium check against the real built client. The live Chromium
// section needs a Chromium binary (CHROMIUM_PATH, or the Playwright
// cache) and a built client (client/dist-android); it skips cleanly
// without either. All expected numbers are read from the catalog at
// runtime — the catalog grows as Complete Edition chunks land, so
// nothing here hard-codes a total.
// Exits non-zero if any check fails.
//
//   bun scripts/test-variant-grouping.mjs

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

// --- grouping logic, replicated from App.tsx -------------------------------
// App.tsx: castingBase strips a leading 19xx/20xx year, a trailing
// bracketed note, and a trailing sequel numeral; castingGroupKey is
// squashName(castingBase(name)) — lowercase, every non-alphanumeric
// dropped (squashName itself lives with the Rankings code and is
// reused here). The source checks below pin that wiring; this copy
// lets the catalog-level checks run without a browser.
const castingBase = (n) =>
  n
    .replace(/^(19|20)\d\d\s+/, "")
    .replace(/\s*\([^)]*\)\s*$/, "")
    .replace(/\s+(II|III|IV|V|2|3|4|5)$/, "");
const squashName = (v) => v.toLowerCase().replace(/[^a-z0-9]/g, "");
const castingGroupKey = (n) => squashName(castingBase(n));

// Group the whole catalog the way the Cars list does: a group counts
// only at >= 2 members; everything else is a singleton row.
const groupMap = new Map();
for (const c of CATALOG) {
  const k = castingGroupKey(c.n);
  groupMap.set(k, [...(groupMap.get(k) ?? []), c]);
}
const groups = [...groupMap.values()].filter((g) => g.length >= 2);
const singletons = [...groupMap.values()].filter((g) => g.length === 1).map((g) => g[0]);
const groupedCars = groups.reduce((a, g) => a + g.length, 0);

// The v89 screenshot case: the "'07 Cadillac Escalade" wall.
const ESC_KEY = "07cadillacescalade";
const escMembers = groupMap.get(ESC_KEY) ?? [];
const ESC_SIZE = escMembers.length;
const ESC_BASE = "07 Cadillac Escalade";
// Two members to mark owned in the seeded book: the pre-chunk-1 entry
// plus one chunk-1 variant.
const ESC_OLD = escMembers.find((c) => c.k === "07-cadillac-escalade");
const ESC_NEW = escMembers
  .filter((c) => c.k.startsWith("07cadillacescalade-"))
  .sort((a, b) => (a.k < b.k ? -1 : 1))[0];
// A deterministic singleton for the live "groups of 1 stay single"
// check: first singleton (plain < sort) whose name starts with a
// letter and is short enough to search cleanly.
const SINGLETON = singletons
  .filter((c) => /^[A-Za-z]/.test(c.n) && c.n.length <= 30)
  .sort((a, b) => (a.n < b.n ? -1 : a.n > b.n ? 1 : 0))[0];

// --- source wiring ----------------------------------------------------------
console.log("source wiring");
{
  const app = read(["client", "src", "App.tsx"]);
  const css = read(["client", "src", "theme.css"]);
  check("castingGroupKey is the squashed castingBase", has(app, "return squashName(castingBase(name));"));
  check("apostrophe case is the documented reason for squashing", has(app, "\"'07 Cadillac Escalade\""));
  check("rows collapse groups to one row per casting", has(app, "const rows = useMemo<CarRow[]>(() => {") && has(app, "out.push({ kind: \"group\", key: gk,"));
  check("pagination counts rows, not cars", has(app, "const shownRows = rows.slice(0, limit);"));
  check("group card renders with tile--group + data-group", has(app, "tile--group") && has(app, "data-group={row.key}"));
  check("group card shows variant count and owned count", has(app, "· ${ownedCount} of ${size} owned") && has(app, "🔗 {size} variants"));
  check("group card has expand/collapse with aria-expanded", has(app, "Show ${size} variants") && has(app, "Hide variants") && has(app, "aria-expanded={expanded}"));
  check("search auto-expands groups hit only on variant details", has(app, "searchExpandedGroups") && has(app, "carSearchHaystackCached(car).includes(q)"));
  check("user tap overrides search auto-expand", has(app, "groupToggles") && has(app, "const toggleGroup = (key: string)"));
  check("status line counts entries when groups exist", has(app, "of ${rows.length} entries"));
  check("Show more pages rows", has(app, "rows.length > limit"));
  check("expanded members render through the same car tile", has(app, "variant-members") && has(app, "{carTile(m)}"));
  check("theme has group-card and variant-members styles", has(css, ".tile--group") && has(css, ".variant-members") && has(css, ".group-expand"));
}

// --- grouping logic over the real catalog ----------------------------------
console.log("grouping logic (real catalog)");
{
  check("squashed key merges \"'07\" and \"07\" forms", castingGroupKey("'07 Cadillac Escalade") === castingGroupKey("07 Cadillac Escalade"));
  check("Escalade group base is the main casting's name", ESC_SIZE >= 2 && castingBase(escMembers.map((c) => c.n).sort((a, b) => a.length - b.length)[0]) === ESC_BASE, `base ${ESC_BASE}, size ${ESC_SIZE}`);
  check("Escalade group holds the old entry plus chunk-1 variants", Boolean(ESC_OLD) && Boolean(ESC_NEW) && escMembers.every((c) => c.n === "'07 Cadillac Escalade" || c.n === "07 Cadillac Escalade"), `members ${ESC_SIZE}`);
  check("bare \"Cadillac Escalade\" group has the old entry + 5 chunk-5 variants (6 members)", (groupMap.get("cadillacescalade") ?? []).length === 6 && (groupMap.get("cadillacescalade") ?? []).some((c) => c.k === "cadillac-escalade") && (groupMap.get("cadillacescalade") ?? []).every((c) => c.n === "Cadillac Escalade"), JSON.stringify((groupMap.get("cadillacescalade") ?? []).map((c) => c.k)));
  check("sequel numerals still group (Twin Mill / Twin Mill II)", castingGroupKey("Twin Mill II") === castingGroupKey("Twin Mill"));
  check("year-prefixed names still group (2012 vs 2018 Custom Volkswagen Bug)", castingGroupKey("2012 Custom Volkswagen Bug (1968)") === castingGroupKey("2018 Custom Volkswagen Bug (1968)"));
  check("groups + singletons reconcile to the catalog (display-only)", groups.length + singletons.length === groupMap.size && groupedCars + singletons.length === CATALOG.length, `groups ${groups.length}, singletons ${singletons.length}, catalog ${CATALOG.length}`);
  check("every group has >= 2 members; no group of 1", groups.every((g) => g.length >= 2));
  check("a singleton exists for the live check", Boolean(SINGLETON), SINGLETON ? `${SINGLETON.n} (${SINGLETON.k})` : "none found");
  console.log(`  (catalog ${CATALOG.length} entries -> ${groups.length} groups covering ${groupedCars} cars + ${singletons.length} singletons = ${groupMap.size} rows; largest group ${Math.max(...groups.map((g) => g.length))})`);
}

// --- owned-state: grouping changes nothing (live actions) ------------------
console.log("owned-state (live actions, seeded file DB)");
const seedWork = mkdtempSync(join(tmpdir(), "vg-seed-"));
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
  // Seeded book: 2 of the Escalade variants owned (the owned indicator
  // must read "2 of N owned"), plus 16 Angels owned so the header
  // total is 3 owned — grouping must not move any of these numbers.
  const { sqlite, db } = openDbFile(seedFile);
  const ctx = makeCtx(db);
  await call(ctx, "setCarState", { carKey: ESC_OLD.k, owned: true });
  await call(ctx, "setCarState", { carKey: ESC_NEW.k, owned: true });
  await call(ctx, "setCarState", { carKey: "16angels", owned: true });
  const s = await call(ctx, "getState", {});
  check("seeded book: 3 owned cars", s.stats.owned === 3, `got ${s.stats.owned}`);
  check("seeded book: catalog total is the live catalog size", s.stats.total === CATALOG.length, `got ${s.stats.total}`);
  check("seeded book: both Escalade variants owned, the rest not", s.carStates.filter((r) => escMembers.some((m) => m.k === r.carKey) && r.owned).length === 2, JSON.stringify(s.carStates.filter((r) => escMembers.some((m) => m.k === r.carKey)).map((r) => r.carKey)));
  check("seeded book: exactly 3 car-state rows", s.carStates.length === 3, `got ${s.carStates.length}`);
  sqlite.exec("PRAGMA user_version = 15");
  sqlite.close();
  seedJson = JSON.stringify({ dbBase64: readFileSync(seedFile).toString("base64"), blobs: {} });
}

// --- live: group card behavior in the real built client --------------------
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
    const work = mkdtempSync(join(tmpdir(), "vg-live-"));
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
    const profile = mkdtempSync(join(tmpdir(), "vg-live-prof-"));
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
        // React-controlled search input: set via the native setter so
        // React picks the change up, then fire a bubbling input event.
        const setSearch = async (q) =>
          evalJs(`(() => { const input = document.querySelector('input[aria-label="Search cars by name or series"]'); if (!input) return false; const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set; setter.call(input, ${JSON.stringify(q)}); input.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`).catch(() => false);
        const setSort = async (value) =>
          evalJs(`(() => { const sel = document.querySelector('#car-sort'); if (!sel) return false; const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value').set; setter.call(sel, ${JSON.stringify(value)}); sel.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`).catch(() => false);
        // Escalade group card state, read from the live DOM.
        const escGroup = () => evalJs(`(() => {
          const card = document.querySelector('[data-group=${JSON.stringify(ESC_KEY)}]');
          if (!card) return null;
          const wrap = card.parentElement;
          const members = wrap ? wrap.querySelector('.variant-members') : null;
          return {
            name: (card.querySelector('.tt')?.textContent || '').trim(),
            details: (card.querySelector('.tile-details')?.textContent || '').trim(),
            expanded: card.querySelector('.group-expand')?.getAttribute('aria-expanded'),
            variantTiles: members ? members.querySelectorAll('.tile').length : 0,
            ownButtons: members ? members.querySelectorAll('.tb .tg.o').length : 0,
          };
        })()`).catch(() => null);
        // Same, but inside the Escalade group's own expanded variants —
        // a series/color hit must surface in THIS group, not just
        // somewhere else on the page. Polled (not read once): the
        // search runs on a deferred value, so the first render after
        // typing can still show the previous query's members.
        const escVariantDetails = (needle) =>
          evalJs(`(() => { const c = document.querySelector('[data-group=${JSON.stringify(ESC_KEY)}]'); const m = c?.parentElement?.querySelector('.variant-members'); return !!m && [...m.querySelectorAll('.tile-details')].some((p) => (p.textContent || '').includes(${JSON.stringify(needle)})); })()`).catch(() => false);
        const escAutoExpandedWith = (needle) => waitFor(`(() => { const c = document.querySelector('[data-group=${JSON.stringify(ESC_KEY)}]'); const m = c?.parentElement?.querySelector('.variant-members'); return !!m && [...m.querySelectorAll('.tile-details')].some((p) => (p.textContent || '').includes(${JSON.stringify(needle)})); })()`);
        const singleTilesNamed = (name) =>
          evalJs(`(() => [...document.querySelectorAll('.tile:not(.tile--group) .tt')].filter((e) => (e.textContent || '').trim() === ${JSON.stringify(name)}).length)()`).catch(() => -1);

        await click(`document.querySelector('.mb')?.click()`);
        await sleep(800);
        check("navigated to All Cars", (await nav("All Cars")) === true);
        await sleep(1200);
        await click(`(() => { const g = document.querySelector('[aria-label="Collection layout"]'); const b = g ? [...g.querySelectorAll('button')].find((x) => (x.textContent || '').includes('List')) : null; b?.click(); return !!b; })()`);
        await sleep(1000);
        check("list layout shows tile details lines", (await evalJs(`document.querySelectorAll('.tile-details').length`)) > 0);

        // Header owned/total is the seeded book's, grouping or not.
        const statsText = await evalJs(`(() => [...document.querySelectorAll('.stats span')].map((s) => s.textContent || '').join(' | '))()`).catch(() => "");
        check(
          "header still reads 3 owned of the full catalog (grouping changes nothing)",
          statsText.includes(`3 owned of ${CATALOG.length}`),
          statsText.slice(0, 160) + (statsText.includes(`3 owned of ${CATALOG.length}`) ? "" : ` (catalog at test time: ${CATALOG.length} — if the built client predates a chunk landing, rebuild and re-run)`),
        );
        const statusText = await evalJs(`(() => (document.querySelector('[role="status"]')?.textContent || '').trim())()`).catch(() => "");
        check("status line counts entries and variant groups", /entries/.test(statusText) && /variant groups/.test(statusText), statusText.slice(0, 160));

        // Collapsed by default: ONE Escalade card, no variant tiles.
        let g = await escGroup();
        check("Escalade variants collapse to one group card", g !== null && (g.name || "").includes(ESC_BASE), g ? JSON.stringify(g).slice(0, 200) : "no group card");
        check(
          `group card shows "${ESC_SIZE} variants · 2 of ${ESC_SIZE} owned"`,
          g !== null && g.details.includes(`${ESC_SIZE} variants`) && g.details.includes(`2 of ${ESC_SIZE} owned`),
          g ? g.details : "no group card",
        );
        check("group starts collapsed (no variant tiles on the page)", g !== null && g.variantTiles === 0 && (await evalJs(`document.querySelectorAll('.variant-members').length`)) === 0);
        check(
          "no individual Escalade tile while collapsed",
          (await singleTilesNamed("'07 Cadillac Escalade")) === 0 && (await singleTilesNamed("07 Cadillac Escalade")) === 0,
        );

        // Expand: every variant appears with its own OWN button; collapse hides them again.
        await click(`(() => { const b = document.querySelector('[data-group=${JSON.stringify(ESC_KEY)}] .group-expand'); if (!b) return false; b.click(); return true; })()`);
        check(
          "expanding the group shows every variant tile",
          await waitFor(`(() => { const c = document.querySelector('[data-group=${JSON.stringify(ESC_KEY)}]'); if (!c) return false; const m = c.parentElement?.querySelector('.variant-members'); return !!m && m.querySelectorAll('.tile').length === ${ESC_SIZE}; })()`),
          `expected ${ESC_SIZE} variant tiles`,
        );
        g = await escGroup();
        check("each expanded variant keeps its own OWN button", g !== null && g.ownButtons === ESC_SIZE, g ? `own buttons ${g.ownButtons}` : "no group card");
        check(
          "expanded variants keep their details (2006 First Editions present)",
          await escVariantDetails("2006 First Editions"),
        );
        await click(`(() => { const b = document.querySelector('[data-group=${JSON.stringify(ESC_KEY)}] .group-expand'); if (!b) return false; b.click(); return true; })()`);
        check(
          "collapsing the group hides the variants again",
          await waitFor(`(() => !document.querySelector('[data-group=${JSON.stringify(ESC_KEY)}]')?.parentElement?.querySelector('.variant-members'))()`),
        );

        // Search by casting name: the group card itself is the hit, so it stays collapsed.
        await setSearch("cadillac escalade");
        check(
          "search by casting name finds the group card, still collapsed",
          await waitFor(`(() => { const c = document.querySelector('[data-group=${JSON.stringify(ESC_KEY)}]'); return !!c && !c.parentElement?.querySelector('.variant-members'); })()`),
        );
        check("search by name hides the individual variants", (await singleTilesNamed("'07 Cadillac Escalade")) === 0);

        // Search by a variant's details: the group auto-expands so the hit is visible.
        await setSearch("2006 first editions");
        check(
          "search by series auto-expands the group",
          await escAutoExpandedWith("2006 First Editions"),
        );
        check("series hit variant is visible (2006 First Editions)", await escVariantDetails("2006 First Editions"));
        await setSearch("zamac");
        check(
          "search by color auto-expands the group",
          await escAutoExpandedWith("ZAMAC"),
        );
        check("color hit variant is visible (ZAMAC)", await escVariantDetails("ZAMAC"));
        // "clover cars" matches only ONE Escalade variant, so the group
        // dissolves — a group needs >= 2 members in the current
        // filter/search — and the hit surfaces as its own single tile,
        // still visible rather than hidden inside a collapsed card.
        await setSearch("clover cars");
        check(
          "search matching one variant surfaces it as a single tile (Clover Cars)",
          await waitFor(`(() => { const tiles = [...document.querySelectorAll('.tile:not(.tile--group)')].filter((t) => (t.querySelector('.tt')?.textContent || '').trim() === "'07 Cadillac Escalade"); return tiles.length === 1 && (tiles[0].querySelector('.tile-details')?.textContent || '').includes('Clover Cars'); })()`),
        );
        check(
          "one-variant hit has no group card (group needs >= 2 in the filter)",
          (await evalJs(`document.querySelectorAll('[data-group=${JSON.stringify(ESC_KEY)}]').length`)) === 0,
        );

        // A-Z jump still lands on a group: the "#" header scrolls into
        // view and the Escalade group card sits in that section, after
        // the header. (The card itself need not be in the viewport —
        // the "#" section holds many digit-leading rows before it.)
        await setSearch("");
        await sleep(800);
        await click(`(() => { const b = document.querySelector('button[aria-label="Jump to cars starting with a number"]'); if (!b) return false; b.click(); return true; })()`);
        await sleep(1200);
        check(
          "A-Z jump to # lands on the Escalade group",
          await evalJs(`(() => { const h = document.getElementById('car-letter-num'); const c = document.querySelector('[data-group=${JSON.stringify(ESC_KEY)}]'); if (!h || !c) return false; const hr = h.getBoundingClientRect(); const cr = c.getBoundingClientRect(); return hr.top >= 0 && hr.top < window.innerHeight && cr.top > hr.top; })()`),
        );

        // Grouping holds under a non-A-Z sort (series), via search.
        await setSort("series");
        await sleep(800);
        await setSearch("cadillac escalade");
        check(
          "series sort still collapses the group to one card",
          await waitFor(`(() => { const cards = document.querySelectorAll('[data-group=${JSON.stringify(ESC_KEY)}]'); return cards.length === 1 && !cards[0].parentElement?.querySelector('.variant-members'); })()`),
        );
        await setSort("az");
        await sleep(800);

        // Groups of 1 stay single cards.
        await setSearch(SINGLETON.n);
        check(
          `singleton "${SINGLETON.n}" stays one plain tile, not a group card`,
          await waitFor(`(() => [...document.querySelectorAll('.tile:not(.tile--group) .tt')].some((e) => (e.textContent || '').trim() === ${JSON.stringify(SINGLETON.n)}))()`) &&
            (await evalJs(`document.querySelectorAll('.tile--group').length`)) === 0,
          SINGLETON.k,
        );
        await setSearch("");
        await sleep(800);

        // No horizontal overflow at 390px with a group expanded.
        await setSearch("cadillac escalade");
        await sleep(800);
        await click(`(() => { const b = document.querySelector('[data-group=${JSON.stringify(ESC_KEY)}] .group-expand'); if (!b) return false; b.click(); return true; })()`);
        await waitFor(`(() => { const c = document.querySelector('[data-group=${JSON.stringify(ESC_KEY)}]'); return !!c?.parentElement?.querySelector('.variant-members'); })()`);
        check(
          "no horizontal overflow at 390px with a group expanded",
          await evalJs(`(() => document.documentElement.scrollWidth <= window.innerWidth && (document.querySelector('[data-group=${JSON.stringify(ESC_KEY)}]')?.getBoundingClientRect().right ?? 0) <= window.innerWidth + 1)()`),
          `scrollWidth ${await evalJs(`document.documentElement.scrollWidth`)} vs innerWidth ${await evalJs(`window.innerWidth`)}`,
        );

        // Same at 360px: re-emulate a narrower phone and reload the app
        // (the seed stays in IndexedDB across the reload).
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
        await setSearch("cadillac escalade");
        await sleep(800);
        await click(`(() => { const b = document.querySelector('[data-group=${JSON.stringify(ESC_KEY)}] .group-expand'); if (!b) return false; b.click(); return true; })()`);
        await waitFor(`(() => { const c = document.querySelector('[data-group=${JSON.stringify(ESC_KEY)}]'); return !!c?.parentElement?.querySelector('.variant-members'); })()`);
        check(
          "no horizontal overflow at 360px with a group expanded",
          await evalJs(`(() => document.documentElement.scrollWidth <= window.innerWidth && (document.querySelector('[data-group=${JSON.stringify(ESC_KEY)}]')?.getBoundingClientRect().right ?? 0) <= window.innerWidth + 1)()`),
          `scrollWidth ${await evalJs(`document.documentElement.scrollWidth`)} vs innerWidth ${await evalJs(`window.innerWidth`)}`,
        );
        ws.close();
      }
    } catch (e) {
      check("chromium runs the grouping checks", false, String(e).slice(0, 200));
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
