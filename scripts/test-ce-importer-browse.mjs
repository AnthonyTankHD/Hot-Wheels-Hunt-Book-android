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

const STAMP = "v99-2026-12-05-complete-edition-name-cleanup";
const squash = (s) => (s || "").toLowerCase().replace(/[^a-z0-9]/g, "");

// Index rows are positional arrays:
//   [name, series, year, color, wheels, origin, rarity, variants, seg]
const index = JSON.parse(read(["client", "src", "complete-edition-index.json"]));
const indexRows = index.rows;

// Deterministic picks from the index + catalog (not hardcoded names):
// BROWSE_CAT = first row of page 1 already in the built-in catalog.
// At v97 the import is COMPLETE — no index row is New anywhere, so
// there is no select/import target left; the live flow asserts that
// end state instead (all rows "Already in catalog", nothing
// selectable, import button at (0) and disabled). Selection
// persistence across modes cannot be exercised live with 0 New rows.
const catalogNames = new Set(CATALOG.map((c) => squash(c.n)));
const page1 = indexRows.slice(0, 50);
const BROWSE_CAT = page1.find((r) => catalogNames.has(squash(r[0])));
const NEW_TOTAL = indexRows.filter((r) => !catalogNames.has(squash(r[0]))).length;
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
  check("stamp is v98 (bumped for the Complete Edition rename ship)", has(read(["client", "src", "build-stamp.ts"]), `"${STAMP}"`));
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
  check("picks: no New rows remain anywhere (import complete)", NEW_TOTAL === 0, `${NEW_TOTAL} New rows left`);
  check("picks: an over-50-match query exists for the search-cap check", OVER_QUERY !== undefined, `${OVER_QUERY} (${OVER_COUNT} matches)`);
  console.log(`  info picks: CAT=${JSON.stringify(BROWSE_CAT?.[0])} NEW_TOTAL=${NEW_TOTAL} OVER=${OVER_QUERY} (${OVER_COUNT})`);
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

          // --- No New rows anywhere (import complete at v97) ---------------
          // Page 1 had no New rows left at v96; chunks 14–15 filled the
          // rest, so the first 100 rows — like every row — are catalog
          // rows. The import button sits at (0) and disabled.
          check(
            'browse shows no "New — not in the book yet" row in the first 100',
            (await evalJs(`(() => { const p = ${panelJs}; return [...p.querySelectorAll('ul li label')].every((l) => !(l.textContent || '').includes('New — not in the book yet')); })()`)) === true,
            "a New row appeared",
          );
          check(
            'browse first 100 rows are all "Already in catalog"',
            (await evalJs(`(() => { const p = ${panelJs}; return [...p.querySelectorAll('ul li label')].every((l) => (l.textContent || '').includes('Already in catalog')); })()`)) === true,
            "a row is not Already in catalog",
          );
          check(
            "import button reads 'Import selected (0)' and is disabled in Browse",
            (await evalJs(`(() => { const p = ${panelJs}; const b = [...p.querySelectorAll('button')].find((x) => (x.textContent || '').includes('Import selected')); return b ? (b.textContent || '').includes('(0)') && b.disabled : false; })()`)) === true,
            "import button is enabled or non-zero",
          );

          // --- Mode switch keeps the browse page (no selection to carry) --
          // With 0 New rows there is nothing selectable, so the shared-
          // selection persistence cannot be exercised live here; the
          // switch itself and the rendered page must survive the round
          // trip unchanged.
          check("switching to Search works", (await clickPanelButton("Search")) === true);
          await setSearch("Search the Complete Edition list", "16 Angels");
          check(
            'search "16 Angels" shows an "Already in catalog" row',
            await poll(() => rowWithStatus("16 Angels", "Already in catalog")),
            "no catalog row found",
          );
          check("switching back to Browse works", (await clickPanelButton("Browse")) === true);
          check(
            "browse still shows 100 rows after the mode round trip",
            await poll(async () => (await rowCount()) === 100, 12, 500),
            `got ${await rowCount()}`,
          );
          const namesAfter = await rowNames();
          check("browse first row is still the first index row after the round trip", namesAfter[0] === indexRows[0][0], `got ${JSON.stringify(namesAfter[0])}`);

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
          check("search box accepts a broad query", (await setSearch("Search the Complete Edition list", "20")) === true);
          check(
            'search "20" shows no "New — not in the book yet" row',
            await poll(async () =>
              evalJs(`(() => { const p = ${panelJs}; return [...p.querySelectorAll('ul li label')].every((l) => !(l.textContent || '').includes('New — not in the book yet')); })()`),
            ),
            "a New row appeared in search",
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
