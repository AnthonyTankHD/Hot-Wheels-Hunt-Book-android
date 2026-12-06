// Regression test for Browse mode in the Settings Complete Edition
// importer (v93).
//
// Browse sits next to Search as a toggle at the top of the open
// importer: the full 29,039-row list in index order (alphabetical by
// casting), 50 rows per page with a "Load more" control — never all
// 29,039 rows in the DOM at once. Browse rows use the exact same row
// rendering, status badges, and checkbox behavior as search rows;
// selection is shared across modes; import uses the same
// importSelected flow. Search stays the DEFAULT view and its behavior
// must not change (same deferred search, same 50-row cap, same match
// count, same select-all-on-screen, same import flow).
//
// Source checks + a live headless-Chromium check against the real
// built client. The live section needs a Chromium binary
// (CHROMIUM_PATH, or the Playwright cache) and a built client
// (client/dist-android); it skips cleanly without either.
// Exits non-zero if any check fails.
//
//   bun scripts/test-ce-importer-browse.mjs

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
// BROWSE_CAT = first row of page 1 already in the built-in catalog;
// BROWSE_NEW / BROWSE_NEW2 = the first two rows NOT in the catalog on
// the first browse page that has at least two of them (the select +
// import target and the mode-switch persistence target).
// Page 1 has no New rows left at v96 — chunks 11–13 filled in the last
// ones — so the New picks come from a later page (page 420 at v96) and
// the live flow pages Browse forward to it with Load more.
const catalogNames = new Set(CATALOG.map((c) => squash(c.n)));
const page1 = indexRows.slice(0, 50);
const BROWSE_CAT = page1.find((r) => catalogNames.has(squash(r[0])));
let BROWSE_PAGE = 1;
let BROWSE_NEW;
let BROWSE_NEW2;
for (let p = 1; p * 50 < indexRows.length; p++) {
  const page = indexRows.slice(p * 50, p * 50 + 50);
  const news = page.filter((r) => !catalogNames.has(squash(r[0])));
  if (news.length >= 2) {
    BROWSE_PAGE = p + 1;
    [BROWSE_NEW, BROWSE_NEW2] = news;
    break;
  }
}
const ceHaystack = (row) => `${row[0]} ${row[1]} ${row[2]} ${row[3]}`.toLowerCase();
const OVER_QUERY = ["2024", "2023", "2022", "2020", "2019"].find(
  (q) => indexRows.filter((r) => ceHaystack(r).includes(q)).length > 50,
);
const OVER_COUNT = OVER_QUERY ? indexRows.filter((r) => ceHaystack(r).includes(OVER_QUERY)).length : 0;

// --- source wiring ----------------------------------------------------------
console.log("source wiring");
{
  const panel = read(["client", "src", "CeImportPanel.tsx"]);
  check("CeImportPanel.tsx exists", existsSync(at("client", "src", "CeImportPanel.tsx")));
  check("stamp is v95 (bumped for the chunks 8–10 ship)", has(read(["client", "src", "build-stamp.ts"]), `"${STAMP}"`));
  check("shell stays 7 (no native change)", /SHELL_VERSION = 7/.test(read(["client", "src", "build-stamp.ts"])));
  check("panel has a Search | Browse toggle group", has(panel, 'aria-label="Complete Edition list view"'));
  check("toggle uses the app's segmented switch style", has(panel, 'className="gallery-switch"'));
  check("Search is the default mode", has(panel, 'useState<Mode>("search")'));
  check("browse page size is 50", has(panel, "BROWSE_PAGE = 50"));
  check("browse shows rows from the index in order (slice, not the whole list)", has(panel, "Math.min(browseShown, rows.length)"));
  check("browse never renders the whole list at once (no unbounded rows.map)", !has(panel, "rows.map(renderRow)"));
  check("browse and search share one row renderer", has(panel, "browseIndices.map(renderRow)") && has(panel, "results.map(renderRow)"));
  check("browse has a Load more control", has(panel, "Load more"));
  check("browse shows a 'Showing X of 29,039' count (filtered total when New only is on)", has(panel, "Showing {browseIndices.length.toLocaleString()} of {browseTotal.toLocaleString()}") && has(panel, '{newOnly ? "new releases" : "releases"}'));
  check("browse ends with an end-of-list note when the last page lands", has(panel, "End of list — all"));
  check("selection is one shared set across modes", has(panel, "const [selected, setSelected] = useState<ReadonlySet<number>>(new Set())"));
  check("select-all applies to the visible rows in the active mode", has(panel, "for (const i of visibleIndices)"));
  check("visible rows are results in search, browse page in browse", has(panel, 'mode === "search" ? results : browseIndices'));
  check("search cap is still 50", has(panel, "RESULT_LIMIT = 50"));
  check("search still uses the deferred query", has(panel, "useDeferredValue(query)"));
  check("search still shows the match count with the 50-row note", has(panel, "showing the first ${RESULT_LIMIT}"));
  check("import still goes in batches of 500", has(panel, "IMPORT_BATCH = 500"));
  check("panel never sets overwrite flags (catalog + hand-added stay put)", !has(panel, "overwriteCatalog: true") && !has(panel, "overwriteHandAdded: true"));
  check("loader still dynamic-imports the index (lazy, not static)", has(read(["client", "src", "completeEditionIndex.ts"]), 'import("./complete-edition-index.json")'));
  check("panel has no static import of the index", !has(panel, "complete-edition-index.json"));
  check("picks: page 1 has a catalog row for the badge check", BROWSE_CAT !== undefined, BROWSE_CAT?.[0]);
  check(`picks: browse page ${BROWSE_PAGE} has a new row for the select/import check`, BROWSE_NEW !== undefined, BROWSE_NEW?.[0]);
  check(`picks: browse page ${BROWSE_PAGE} has a second new row for the mode-switch check`, BROWSE_NEW2 !== undefined, BROWSE_NEW2?.[0]);
  check("picks: an over-50-match query exists for the search-cap check", OVER_QUERY !== undefined, `${OVER_QUERY} (${OVER_COUNT} matches)`);
  console.log(`  info picks: CAT=${JSON.stringify(BROWSE_CAT?.[0])} PAGE=${BROWSE_PAGE} NEW=${JSON.stringify(BROWSE_NEW?.[0])} NEW2=${JSON.stringify(BROWSE_NEW2?.[0])} OVER=${OVER_QUERY} (${OVER_COUNT})`);
}

// --- live: browse flow in the real built client ----------------------------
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
    const work = mkdtempSync(join(tmpdir(), "ce-browse-"));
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
      const profile = mkdtempSync(join(tmpdir(), "ce-browse-prof-"));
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
          // Exact-name match on the bold name span (v96): the picks
          // moved to browse page 420 as the catalog grew, and
          // BROWSE_NEW2 ("Tuner") is a substring of 40 earlier Search
          // matches ("Manga Tuner", the "Japanese Tuners" series, …),
          // so a whole-label substring find returns the wrong row's
          // checkbox. The name span is the row's own name, exact.
          const rowChecked = async (name) =>
            evalJs(`(() => { const p = ${panelJs}; if (!p) return false; const l = [...p.querySelectorAll('ul li label')].find((x) => { const b = x.querySelector('span span'); return b && b.textContent === ${JSON.stringify(name)}; }); const cb = l && l.querySelector('input[type="checkbox"]'); return cb ? cb.checked : false; })()`).catch(() => false);
          const panelHas = async (text) =>
            evalJs(`(() => { const p = ${panelJs}; return p ? (p.textContent || '').includes(${JSON.stringify(text)}) : false; })()`).catch(() => false);
          const clickPanelButton = async (text) =>
            evalJs(`(() => { const p = ${panelJs}; if (!p) return false; const b = [...p.querySelectorAll('button')].find((x) => (x.textContent || '').includes(${JSON.stringify(text)})); if (!b || b.disabled) return false; b.click(); return true; })()`).catch(() => false);
          const modePressed = async (label) =>
            evalJs(`(() => { const p = ${panelJs}; if (!p) return false; const b = [...p.querySelectorAll('button')].find((x) => (x.textContent || '').trim().includes(${JSON.stringify(label)})); return b ? b.getAttribute('aria-pressed') === 'true' : false; })()`).catch(() => false);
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
          check("Search toggle starts pressed, Browse starts unpressed", (await modePressed("Search")) === true && (await modePressed("Browse")) === false);
          check("browse count line is absent in Search mode", (await panelHas("Showing")) === false);

          // --- Browse: first page in index order ---------------------------
          check("switching to Browse works", (await clickPanelButton("Browse")) === true);
          check(
            "browse shows the first 50 rows",
            await poll(async () => (await rowCount()) === 50, 12, 500),
            `got ${await rowCount()}`,
          );
          const names50 = await rowNames();
          check("browse first row is the first index row", names50[0] === indexRows[0][0], `got ${JSON.stringify(names50[0])}, want ${JSON.stringify(indexRows[0][0])}`);
          check("browse 50th row is the 50th index row", names50[49] === indexRows[49][0], `got ${JSON.stringify(names50[49])}, want ${JSON.stringify(indexRows[49][0])}`);
          check("browse rows are in index order", eq(names50, page1.map((r) => r[0])), "order drifted");
          check(
            "browse shows 'Showing 50 of 29,039 releases'",
            (await panelHas("Showing 50 of 29,039 releases")) === true,
          );
          check(
            `browse page 1 shows "${BROWSE_CAT[0]}" as "Already in catalog"`,
            (await rowWithStatus(BROWSE_CAT[0], "Already in catalog")) === true,
          );
          check("catalog rows are not selectable in browse", (await evalJs(`(() => { const p = ${panelJs}; const l = [...p.querySelectorAll('ul li label')].find((x) => (x.textContent || '').includes(${JSON.stringify(BROWSE_CAT[0])})); const cb = l && l.querySelector('input[type="checkbox"]'); return cb ? cb.disabled : false; })()`)) === true);

          // --- Load more appends the next 50 -------------------------------
          check("Load more button is present", (await panelHas("Load more")) === true);
          check("Load more appends the next 50", (await clickPanelButton("Load more")) === true);
          check(
            "browse shows 100 rows after Load more",
            await poll(async () => (await rowCount()) === 100, 12, 500),
            `got ${await rowCount()}`,
          );
          check(
            "browse shows 'Showing 100 of 29,039 releases'",
            (await panelHas("Showing 100 of 29,039 releases")) === true,
          );
          const names100 = await rowNames();
          check("browse 100th row is the 100th index row", names100[99] === indexRows[99][0], `got ${JSON.stringify(names100[99])}, want ${JSON.stringify(indexRows[99][0])}`);
          check("browse first 50 rows are unchanged after Load more", eq(names100.slice(0, 50), names50), "first page moved");

          // --- Page forward to the picks page (v96: page 420) ---------------
          // The New picks live on browse page BROWSE_PAGE, not page 1
          // (page 1 has no New rows left at v96). Load more until that
          // page is rendered, then the New badge shows there.
          for (let p = 3; p <= BROWSE_PAGE; p++) {
            check(`Load more reaches page ${p}`, (await clickPanelButton("Load more")) === true);
            check(
              `browse shows ${p * 50} rows after Load more`,
              await poll(async () => (await rowCount()) === p * 50, 12, 500),
              `got ${await rowCount()}`,
            );
          }
          check(
            `browse page ${BROWSE_PAGE} shows "${BROWSE_NEW[0]}" as "New — not in the book yet"`,
            (await rowWithStatus(BROWSE_NEW[0], "New — not in the book yet")) === true,
          );

          // --- Selection survives a mode switch -----------------------------
          // Exact-name match here too (same v96 "Tuner" reason as
          // rowChecked above): the label must be the row's own name,
          // not a longer name containing it.
          const selectRow = async (name) =>
            evalJs(`(() => { const p = ${panelJs}; const l = [...p.querySelectorAll('ul li label')].find((x) => { const b = x.querySelector('span span'); return b && b.textContent === ${JSON.stringify(name)} && (x.textContent || '').includes('New — not in the book yet'); }); if (!l) return false; const cb = l.querySelector('input[type="checkbox"]'); if (!cb || cb.disabled) return false; cb.click(); return cb.checked; })()`).catch(() => false);
          check(`selecting "${BROWSE_NEW2[0]}" in Browse works`, (await selectRow(BROWSE_NEW2[0])) === true);
          check("switching to Search works", (await clickPanelButton("Search")) === true);
          await setSearch("Search the Complete Edition list", BROWSE_NEW2[0]);
          check(
            `selection survives into Search ("${BROWSE_NEW2[0]}" still checked)`,
            await poll(() => rowChecked(BROWSE_NEW2[0])),
            "checkbox lost its check in Search",
          );
          check("switching back to Browse works", (await clickPanelButton("Browse")) === true);
          check(
            `selection survives back into Browse ("${BROWSE_NEW2[0]}" still checked)`,
            await poll(() => rowChecked(BROWSE_NEW2[0])),
            "checkbox lost its check in Browse",
          );
          // Deselect it again so the import below covers exactly one row.
          // (selectRow returns the checkbox state after the click.)
          check(`deselecting "${BROWSE_NEW2[0]}" in Browse works`, (await selectRow(BROWSE_NEW2[0])) === false);
          await sleep(300);
          check("deselected row is unchecked again", (await rowChecked(BROWSE_NEW2[0])) === false);

          // --- Import from Browse -------------------------------------------
          check(`selecting "${BROWSE_NEW[0]}" in Browse works`, (await selectRow(BROWSE_NEW[0])) === true);
          check(
            "import button counts the 1 selected casting in Browse",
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
            "imported row flips to 'Already imported' in Browse",
            await poll(() => rowWithStatus(BROWSE_NEW[0], "Already imported")),
            "status never flipped",
          );

          // --- Search mode is unchanged --------------------------------------
          check("switching to Search works (round 2)", (await clickPanelButton("Search")) === true);
          check("search box accepts input", (await setSearch("Search the Complete Edition list", "16 Angels")) === true);
          check(
            'search "16 Angels" shows an "Already in catalog" row',
            await poll(() => rowWithStatus("16 Angels", "Already in catalog")),
            "no catalog row found",
          );
          check("search box accepts an over-cap query", (await setSearch("Search the Complete Edition list", OVER_QUERY)) === true);
          check(
            `search "${OVER_QUERY}" (${OVER_COUNT} matches) still caps at 50 shown rows`,
            await poll(async () => (await rowCount()) === 50, 12, 500),
            `got ${await rowCount()}`,
          );
          check(
            `search still reports the full match count with the 50-row note`,
            (await panelHas(`${OVER_COUNT.toLocaleString()} matches — showing the first 50`)) === true,
            "match-count line missing or changed",
          );
          check(
            "search still finds a known new casting by name",
            await poll(async () => {
              await setSearch("Search the Complete Edition list", BROWSE_NEW2[0]);
              return rowWithStatus(BROWSE_NEW2[0], "New — not in the book yet");
            }),
            "known new casting not found by search",
          );

          // --- Layout: no horizontal overflow at 390px and 360px ------------
          check(
            "browse layout is viewport-wide at 390px (no horizontal overflow)",
            (await noOverflow()) === true,
            `scrollWidth ${await evalJs(`document.documentElement.scrollWidth`)} vs clientWidth ${await evalJs(`document.documentElement.clientWidth`)}`,
          );
          await send("Emulation.setDeviceMetricsOverride", { width: 360, height: 844, deviceScaleFactor: 2.67, mobile: true });
          await sleep(800);
          check(
            "search layout is viewport-wide at 360px (no horizontal overflow)",
            (await noOverflow()) === true,
            `scrollWidth ${await evalJs(`document.documentElement.scrollWidth`)} vs clientWidth ${await evalJs(`document.documentElement.clientWidth`)}`,
          );
          check("switching to Browse works at 360px", (await clickPanelButton("Browse")) === true);
          await sleep(500);
          check(
            "browse layout is viewport-wide at 360px (no horizontal overflow)",
            (await noOverflow()) === true,
            `scrollWidth ${await evalJs(`document.documentElement.scrollWidth`)} vs clientWidth ${await evalJs(`document.documentElement.clientWidth`)}`,
          );
          ws.close();
        }
      } catch (e) {
        check("chromium runs the browse flow", false, String(e).slice(0, 200));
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
