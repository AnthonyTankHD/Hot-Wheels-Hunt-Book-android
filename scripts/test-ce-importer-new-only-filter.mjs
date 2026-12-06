// Regression test for the "New only" filter in the Settings Complete
// Edition importer (v94).
//
// A "New only" toggle sits under the Search | Browse switch and applies
// to BOTH modes: when on, only rows with status New are shown — Already
// in catalog / Already imported rows are hidden — and the counts stay
// honest (Browse pages through the filtered list with a "Showing X of
// N new releases" count; Search counts only New matches). The toggle
// defaults OFF, so the current flow is unchanged; selection + import
// are unchanged (only New rows are selectable, same import flow, and
// importing from the filtered view flips the row to Already imported).
//
// Source checks + a live headless-Chromium check against the real
// built client. The live section needs a Chromium binary
// (CHROMIUM_PATH, or the Playwright cache) and a built client
// (client/dist-android); it skips cleanly without either.
// Exits non-zero if any check fails.
//
//   bun scripts/test-ce-importer-new-only-filter.mjs

import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer as netCreateServer } from "node:net";
import { Database } from "bun:sqlite";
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

const STAMP = "v96-2026-12-05-complete-edition-chunks-11-13";
const squash = (s) => (s || "").toLowerCase().replace(/[^a-z0-9]/g, "");

// Index rows are positional arrays:
//   [name, series, year, color, wheels, origin, rarity, variants, seg]
const index = JSON.parse(read(["client", "src", "complete-edition-index.json"]));
const indexRows = index.rows;

// Deterministic picks from the index + catalog (not hardcoded names):
// FILTER_CAT = first row of page 1 already in the built-in catalog;
// FILTER_NEW = the first New row overall (page 1 has no New row left
// at v96); NEW_TOTAL = how many of the 29,039 rows are New in an
// empty book (customCars empty, so New = name not in the catalog);
// NEW_INDICES = the filtered Browse source list, in index order.
// CAT_QUERY = a query whose matches are ALL catalog rows (0 New) —
// the search-hiding proof. OVER_QUERY = a query with > 50 New
// matches, to prove the search cap still applies under the filter.
const catalogNames = new Set(CATALOG.map((c) => squash(c.n)));
const isNew = (r) => !catalogNames.has(squash(r[0]));
const page1 = indexRows.slice(0, 50);
const FILTER_CAT = page1.find((r) => !isNew(r));
const newIndices = indexRows.map((r, i) => (isNew(r) ? i : -1)).filter((i) => i >= 0);
// Page 1 has no New row left at v96 (chunks 11–13 filled them in), so
// FILTER_NEW is the first New row of the whole index, not of page 1.
const FILTER_NEW = indexRows[newIndices[0]];
const NEW_TOTAL = newIndices.length;
const ceHaystack = (row) => `${row[0]} ${row[1]} ${row[2]} ${row[3]}`.toLowerCase();
const CAT_QUERY = "16 Angels";
const CAT_ALL = indexRows.filter((r) => ceHaystack(r).includes(CAT_QUERY.toLowerCase())).length;
const CAT_NEW = indexRows.filter((r) => ceHaystack(r).includes(CAT_QUERY.toLowerCase()) && isNew(r)).length;
const OVER_QUERY = "20";
const OVER_ALL = indexRows.filter((r) => ceHaystack(r).includes(OVER_QUERY)).length;
const OVER_NEW = indexRows.filter((r) => ceHaystack(r).includes(OVER_QUERY) && isNew(r)).length;
const NEW_2024 = indexRows.find((r) => ceHaystack(r).includes("2024") && isNew(r));
const NEW_2024_COUNT = indexRows.filter((r) => ceHaystack(r).includes("2024") && isNew(r)).length;

// --- source wiring ----------------------------------------------------------
console.log("source wiring");
{
  const panel = read(["client", "src", "CeImportPanel.tsx"]);
  check("CeImportPanel.tsx exists", existsSync(at("client", "src", "CeImportPanel.tsx")));
  check("stamp is v95", has(read(["client", "src", "build-stamp.ts"]), `"${STAMP}"`));
  check("shell stays 7 (no native change)", /SHELL_VERSION = 7/.test(read(["client", "src", "build-stamp.ts"])));
  check("panel has a New only toggle", has(panel, "New only"));
  check("New only is a toggle button with aria-pressed", has(panel, "aria-pressed={newOnly}"));
  check("New only defaults OFF", has(panel, 'const [newOnly, setNewOnly] = useState(false)'));
  check("toggle reuses the app's pill-toggle style (no new CSS)", has(panel, 'className="targets-only-toggle"'));
  check("toggle sits under the Search | Browse switch", panel.indexOf('className="targets-only-toggle"') > panel.indexOf('aria-label="Complete Edition list view"'));
  check("panel precomputes the New indices once per index load", has(panel, "const newIndices = useMemo"));
  check("search results skip non-New rows when the filter is on", has(panel, "if (newOnly && !newSet.has(i)) continue"));
  check("search match count skips non-New rows when the filter is on", has(panel, "newOnly && !newSet.has(i)"));
  check("browse pages through the filtered list when the filter is on", has(panel, "newOnly ? newIndices"));
  check("browse count reads the filtered total", has(panel, "browseTotal.toLocaleString()") && has(panel, '"new releases"'));
  check("browse end-of-list reads the filtered total", has(panel, "browseShown < browseTotal"));
  check("search match line says 'new matches' when the filter is on", has(panel, 'newOnly ? "new " : ""'));
  check("search empty hint shows the New total when the filter is on", has(panel, "newIndices.length.toLocaleString()} new releases in the list"));
  check("filter-off counts are unchanged (full list)", has(panel, '"releases"') && has(panel, "rows.length.toLocaleString()} releases"));
  check("search cap is still 50", has(panel, "RESULT_LIMIT = 50"));
  check("browse page size is still 50", has(panel, "BROWSE_PAGE = 50"));
  check("import still goes in batches of 500", has(panel, "IMPORT_BATCH = 500"));
  check("panel never sets overwrite flags (catalog + hand-added stay put)", !has(panel, "overwriteCatalog: true") && !has(panel, "overwriteHandAdded: true"));
  check("loader still dynamic-imports the index (lazy, not static)", has(read(["client", "src", "completeEditionIndex.ts"]), 'import("./complete-edition-index.json")'));
  check("panel has no static import of the index", !has(panel, "complete-edition-index.json"));
  check("picks: page 1 has a catalog row for the hiding check", FILTER_CAT !== undefined, FILTER_CAT?.[0]);
  check("picks: a first New row exists for the showing/import check", FILTER_NEW !== undefined, FILTER_NEW?.[0]);
  check("picks: the filtered list is a real subset (not everything, not nothing)", NEW_TOTAL > 0 && NEW_TOTAL < indexRows.length, `${NEW_TOTAL} of ${indexRows.length}`);
  check(`picks: "${CAT_QUERY}" matches ${CAT_ALL} rows and 0 of them are New`, CAT_ALL > 0 && CAT_NEW === 0, `${CAT_ALL} all / ${CAT_NEW} new`);
  check(`picks: "${OVER_QUERY}" has ${OVER_NEW} New matches (over the 50 cap)`, OVER_NEW > 50, `${OVER_NEW} new of ${OVER_ALL}`);
  check("picks: a New 2024 row exists for the filtered-search check", NEW_2024 !== undefined, NEW_2024?.[0]);
  console.log(`  info picks: CAT=${JSON.stringify(FILTER_CAT?.[0])} NEW=${JSON.stringify(FILTER_NEW?.[0])} NEW_TOTAL=${NEW_TOTAL} NEW_2024=${JSON.stringify(NEW_2024?.[0])} (${NEW_2024_COUNT}) OVER=${OVER_QUERY} (${OVER_NEW} new of ${OVER_ALL})`);
}

// --- live: New-only filter flow in the real built client --------------------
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

// Empty seeded book (the importer needs no collection data — the catalog
// is bundled). Same seed pattern as
// test-settings-complete-edition-import.
function buildSeedDb(dir) {
  const file = join(dir, "seed.db");
  const sqlite = new Database(file);
  const journal = JSON.parse(read(["drizzle", "meta", "_journal.json"]));
  for (const e of [...journal.entries].sort((a, b) => a.idx - b.idx)) {
    sqlite.exec(read(["drizzle", `${e.tag}.sql`]));
  }
  sqlite.exec("PRAGMA user_version = 15");
  sqlite.close();
  return file;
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
    const work = mkdtempSync(join(tmpdir(), "ce-newonly-"));
    let seedJson = "";
    try {
      const file = buildSeedDb(work);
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
      const profile = mkdtempSync(join(tmpdir(), "ce-newonly-prof-"));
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
          const setSearch = async (ariaLabel, q) =>
            evalJs(`(() => { const input = document.querySelector(${JSON.stringify(`input[aria-label="${ariaLabel}"]`)}); if (!input) return false; const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set; setter.call(input, ${JSON.stringify(q)}); input.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`).catch(() => false);
          const poll = async (fn, tries = 24, delay = 500) => {
            for (let i = 0; i < tries; i++) {
              if (await fn().catch(() => false)) return true;
              await sleep(delay);
            }
            return false;
          };
          // Panel-scoped helpers: the importer panel is the .build-update
          // block whose heading names the Complete Edition list.
          const panelJs = `(() => [...document.querySelectorAll('.build-update')].find((d) => (d.textContent || '').includes('Import castings from the Complete Edition list')))()`;
          const rowNames = async () =>
            evalJs(`(() => { const p = ${panelJs}; if (!p) return []; return [...p.querySelectorAll('ul li label')].map((l) => { const b = l.querySelector('span span'); return (b ? b.textContent : '').replace(/ · \\d+ variants$/, ''); }); })()`).catch(() => []);
          const rowCount = async () =>
            evalJs(`(() => { const p = ${panelJs}; return p ? p.querySelectorAll('ul li label').length : -1; })()`).catch(() => -1);
          const rowWithStatus = async (name, status) =>
            evalJs(`(() => { const p = ${panelJs}; if (!p) return false; return [...p.querySelectorAll('ul li label')].some((l) => (l.textContent || '').includes(${JSON.stringify(name)}) && (l.textContent || '').includes(${JSON.stringify(status)})); })()`).catch(() => false);
          const panelHas = async (text) =>
            evalJs(`(() => { const p = ${panelJs}; return p ? (p.textContent || '').includes(${JSON.stringify(text)}) : false; })()`).catch(() => false);
          const panelLacks = async (text) =>
            evalJs(`(() => { const p = ${panelJs}; return p ? !(p.textContent || '').includes(${JSON.stringify(text)}) : false; })()`).catch(() => false);
          const clickPanelButton = async (text) =>
            evalJs(`(() => { const p = ${panelJs}; if (!p) return false; const b = [...p.querySelectorAll('button')].find((x) => (x.textContent || '').includes(${JSON.stringify(text)})); if (!b || b.disabled) return false; b.click(); return true; })()`).catch(() => false);
          const togglePressed = async () =>
            evalJs(`(() => { const p = ${panelJs}; if (!p) return null; const b = [...p.querySelectorAll('button')].find((x) => (x.textContent || '').includes('New only')); return b ? b.getAttribute('aria-pressed') : null; })()`).catch(() => null);
          const noOverflow = async () =>
            (await evalJs(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`)) === true;

          await click(`document.querySelector('.mb')?.click()`);
          await sleep(800);
          check("navigated to Backup & Settings (Profile)", (await nav("Backup & Settings")) === true);
          await sleep(1200);
          const panelFound = await evalJs(`(() => { const h = [...document.querySelectorAll('p')].find((p) => (p.textContent || '').includes('Import castings from the Complete Edition list')); if (!h) return false; h.scrollIntoView({ block: 'center' }); return true; })()`).catch(() => false);
          check("Complete Edition panel is in the Settings section", panelFound === true);
          await sleep(500);
          const opened = await evalJs(`(() => { const b = [...document.querySelectorAll('button')].find((x) => (x.textContent || '').includes('Open the Complete Edition list')); if (!b) return false; b.click(); return true; })()`).catch(() => false);
          check("importer opens from Settings", opened === true);
          check(
            "search box appears after the index loads (Search is the default mode)",
            await poll(async () => evalJs(`!!document.querySelector('input[aria-label="Search the Complete Edition list"]')`)),
            "search box never appeared",
          );
          check("New only toggle starts OFF", (await togglePressed()) === "false");
          check("empty hint shows the full list when the filter is off", (await panelHas("29,039 releases in the list")) === true);

          // --- Toggle on with an empty query: hint counts New only -------
          check("toggling New only on works", (await clickPanelButton("New only")) === true);
          check("New only toggle reads pressed once on", (await togglePressed()) === "true");
          check(
            `empty hint shows the New total when the filter is on ("${NEW_TOTAL.toLocaleString()} new releases in the list")`,
            (await panelHas(`${NEW_TOTAL.toLocaleString()} new releases in the list`)) === true,
          );
          check("toggling New only off works", (await clickPanelButton("New only")) === true);
          check("New only toggle reads unpressed once off", (await togglePressed()) === "false");

          // --- Search: filter hides catalog rows, keeps New rows ----------
          check("search box accepts input", (await setSearch("Search the Complete Edition list", CAT_QUERY)) === true);
          check(
            `search "${CAT_QUERY}" shows ${CAT_ALL} matches with the filter off`,
            await poll(async () => panelHas(`${CAT_ALL.toLocaleString()} matches`)),
            "match-count line missing",
          );
          check(
            `search "${CAT_QUERY}" shows "${CAT_QUERY}" as "Already in catalog" with the filter off`,
            (await rowWithStatus(CAT_QUERY, "Already in catalog")) === true,
          );
          check("toggling New only on works (search)", (await clickPanelButton("New only")) === true);
          check(
            `search "${CAT_QUERY}" drops to "0 new matches" with the filter on`,
            await poll(async () => panelHas("0 new matches")),
            "match count never dropped to 0",
          );
          check(
            `search "${CAT_QUERY}" shows no rows with the filter on`,
            await poll(async () => (await rowCount()) === 0, 12, 500),
            `got ${await rowCount()}`,
          );
          check("search box accepts a 2024 query", (await setSearch("Search the Complete Edition list", "2024")) === true);
          check(
            `search "2024" counts only New matches with the filter on ("${NEW_2024_COUNT} new matches")`,
            await poll(async () => panelHas(`${NEW_2024_COUNT} new matches`)),
            "filtered match-count line missing",
          );
          check(
            `search "2024" shows ${NEW_2024_COUNT} rows with the filter on`,
            await poll(async () => (await rowCount()) === NEW_2024_COUNT, 12, 500),
            `got ${await rowCount()}`,
          );
          check(
            `search "2024" still finds the New row "${NEW_2024[0]}" with the filter on`,
            (await rowWithStatus(NEW_2024[0], "New — not in the book yet")) === true,
          );
          check("no 'Already in catalog' row survives the filter in Search", (await panelLacks("Already in catalog")) === true);
          check("search box accepts an over-cap query", (await setSearch("Search the Complete Edition list", OVER_QUERY)) === true);
          check(
            `search "${OVER_QUERY}" (${OVER_NEW} New matches) still caps at 50 shown rows with the filter on`,
            await poll(async () => (await rowCount()) === 50, 12, 500),
            `got ${await rowCount()}`,
          );
          check(
            `search still reports the filtered match count with the 50-row note`,
            (await panelHas(`${OVER_NEW.toLocaleString()} new matches — showing the first 50`)) === true,
            "filtered match-count line missing or changed",
          );
          check("toggling New only off restores the full search", (await clickPanelButton("New only")) === true);
          check(
            `search "${OVER_QUERY}" is back to ${OVER_ALL.toLocaleString()} matches with the filter off`,
            await poll(async () => panelHas(`${OVER_ALL.toLocaleString()} matches — showing the first 50`)),
            "full match-count line missing",
          );

          // --- Browse: filter pages through the New list only -------------
          check("switching to Browse works", (await clickPanelButton("Browse")) === true);
          check(
            "browse shows 'Showing 50 of 29,039 releases' with the filter off",
            await poll(async () => panelHas("Showing 50 of 29,039 releases")),
            "browse count line missing",
          );
          check("toggling New only on works (browse)", (await clickPanelButton("New only")) === true);
          check(
            `browse shows 'Showing 50 of ${NEW_TOTAL.toLocaleString()} new releases' with the filter on`,
            await poll(async () => panelHas(`Showing 50 of ${NEW_TOTAL.toLocaleString()} new releases`)),
            "filtered browse count line missing",
          );
          const filtered50 = await rowNames();
          check(`browse first filtered row is the first New row ("${FILTER_NEW[0]}")`, filtered50[0] === FILTER_NEW[0], `got ${JSON.stringify(filtered50[0])}`);
          check("browse filtered rows are the first 50 New rows in index order", eq(filtered50, newIndices.slice(0, 50).map((i) => indexRows[i][0])), "order drifted");
          check(`browse hides the catalog row "${FILTER_CAT[0]}" with the filter on`, (await panelLacks(FILTER_CAT[0])) === true);
          check("no 'Already in catalog' row survives the filter in Browse", (await panelLacks("Already in catalog")) === true);

          // --- Load more pages through the filtered list -------------------
          // (v96: NEW_TOTAL is 80 — chunks 11–13 filled nearly all the
          // remaining castings — so one Load more already shows the
          // whole filtered list. The expectations below are driven by
          // NEW_TOTAL, not a hardcoded 100, so they still hold when
          // chunks 14–15 shrink the list further.)
          check("Load more appends the next 50 filtered rows", (await clickPanelButton("Load more")) === true);
          const afterLoadMore = Math.min(100, NEW_TOTAL);
          check(
            `browse shows ${afterLoadMore} rows after Load more ("Showing ${afterLoadMore} of ${NEW_TOTAL.toLocaleString()} new releases")`,
            await poll(async () => (await rowCount()) === afterLoadMore && (await panelHas(`Showing ${afterLoadMore} of ${NEW_TOTAL.toLocaleString()} new releases`)), 12, 500),
            `got ${await rowCount()}`,
          );
          const filteredAfter = await rowNames();
          if (NEW_TOTAL >= 100) {
            check("browse 100th filtered row is the 100th New row", filteredAfter[99] === indexRows[newIndices[99]][0], `got ${JSON.stringify(filteredAfter[99])}`);
          } else {
            check("browse last filtered row is the last New row", filteredAfter[NEW_TOTAL - 1] === indexRows[newIndices[NEW_TOTAL - 1]][0], `got ${JSON.stringify(filteredAfter[NEW_TOTAL - 1])}`);
          }
          check("browse first 50 filtered rows are unchanged after Load more", eq(filteredAfter.slice(0, 50), filtered50), "first page moved");
          // The filtered list is only NEW_TOTAL rows: after the two
          // pages above (50 + Load more), ceil(NEW_TOTAL / 50) - 2
          // more Load-more taps reach the end — the end-of-list state
          // the full 29,039-row list could never reach live.
          for (let k = 0; k < Math.max(0, Math.ceil(NEW_TOTAL / 50) - 2); k++) {
            await clickPanelButton("Load more");
            await sleep(300);
          }
          check(
            `browse reaches the filtered end of list (${NEW_TOTAL} rows)`,
            await poll(async () => (await rowCount()) === NEW_TOTAL, 12, 500),
            `got ${await rowCount()}`,
          );
          check(
            `browse shows the filtered end-of-list note ("End of list — all ${NEW_TOTAL.toLocaleString()} new releases shown.")`,
            (await panelHas(`End of list — all ${NEW_TOTAL.toLocaleString()} new releases shown.`)) === true,
          );

          // --- Toggle off restores the full list ---------------------------
          check("toggling New only off works (browse, end of list)", (await clickPanelButton("New only")) === true);
          check(
            "browse is back to the full list with the filter off",
            await poll(async () => panelHas(`Showing ${NEW_TOTAL} of 29,039 releases`)),
            "full browse count line missing",
          );
          check(
            `catalog row "${FILTER_CAT[0]}" is back with the filter off`,
            (await rowWithStatus(FILTER_CAT[0], "Already in catalog")) === true,
          );

          // --- Import from the filtered view -------------------------------
          check("toggling New only on works (browse, import round)", (await clickPanelButton("New only")) === true);
          const selectRow = async (name) =>
            evalJs(`(() => { const p = ${panelJs}; const l = [...p.querySelectorAll('ul li label')].find((x) => (x.textContent || '').includes(${JSON.stringify(name)}) && (x.textContent || '').includes('New — not in the book yet')); if (!l) return false; const cb = l.querySelector('input[type="checkbox"]'); if (!cb || cb.disabled) return false; cb.click(); return cb.checked; })()`).catch(() => false);
          check(`selecting "${FILTER_NEW[0]}" in the filtered view works`, (await selectRow(FILTER_NEW[0])) === true);
          check(
            "import button counts the 1 selected casting in the filtered view",
            (await panelHas("Import selected (1)")) === true,
          );
          const importClicked = await clickPanelButton("Import selected (1)");
          check("import button imports the 1 selected casting", importClicked === true);
          check(
            "import reports 'Added 1 new'",
            await poll(async () => panelHas("Added 1 new")),
            "import result line missing",
          );
          check(
            "imported row drops out of the filtered view (no longer New)",
            await poll(async () => (await panelLacks(FILTER_NEW[0])) === true, 12, 500),
            "imported row still shown in the filtered view",
          );
          check(
            `filtered count drops by one ("Showing ${NEW_TOTAL - 1} of ${NEW_TOTAL - 1} new releases")`,
            await poll(async () => panelHas(`Showing ${NEW_TOTAL - 1} of ${NEW_TOTAL - 1} new releases`)),
            "filtered count never dropped",
          );
          check("toggling New only off works (after import)", (await clickPanelButton("New only")) === true);
          check(
            "imported row flips to 'Already imported' with the filter off",
            await poll(() => rowWithStatus(FILTER_NEW[0], "Already imported")),
            "status never flipped",
          );

          // --- Layout: no horizontal overflow at 390px and 360px ------------
          check("toggling New only on works (layout round)", (await clickPanelButton("New only")) === true);
          check("switching to Search works (layout round)", (await clickPanelButton("Search")) === true);
          await setSearch("Search the Complete Edition list", "2024");
          await sleep(800);
          check(
            "filtered search layout is viewport-wide at 390px (no horizontal overflow)",
            (await noOverflow()) === true,
            `scrollWidth ${await evalJs(`document.documentElement.scrollWidth`)} vs clientWidth ${await evalJs(`document.documentElement.clientWidth`)}`,
          );
          check("switching to Browse works (layout round)", (await clickPanelButton("Browse")) === true);
          await sleep(500);
          check(
            "filtered browse layout is viewport-wide at 390px (no horizontal overflow)",
            (await noOverflow()) === true,
            `scrollWidth ${await evalJs(`document.documentElement.scrollWidth`)} vs clientWidth ${await evalJs(`document.documentElement.clientWidth`)}`,
          );
          await send("Emulation.setDeviceMetricsOverride", { width: 360, height: 844, deviceScaleFactor: 2.67, mobile: true });
          await sleep(800);
          check("switching to Search works at 360px", (await clickPanelButton("Search")) === true);
          await sleep(500);
          check(
            "filtered search layout is viewport-wide at 360px (no horizontal overflow)",
            (await noOverflow()) === true,
            `scrollWidth ${await evalJs(`document.documentElement.scrollWidth`)} vs clientWidth ${await evalJs(`document.documentElement.clientWidth`)}`,
          );
          check("switching to Browse works at 360px", (await clickPanelButton("Browse")) === true);
          await sleep(500);
          check(
            "filtered browse layout is viewport-wide at 360px (no horizontal overflow)",
            (await noOverflow()) === true,
            `scrollWidth ${await evalJs(`document.documentElement.scrollWidth`)} vs clientWidth ${await evalJs(`document.documentElement.clientWidth`)}`,
          );
          ws.close();
        }
      } catch (e) {
        check("chromium runs the New-only filter flow", false, String(e).slice(0, 200));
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

// --- summary --------------------------------------------------------------
console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) {
  for (const f of failures) console.log(`failed: ${f}`);
  process.exit(1);
}
