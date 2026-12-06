// Regression test for the Settings "Import from Complete Edition"
// importer (shipped v90, with chunks 2–4; at v97 the import is
// complete — every index casting is in the catalog, so this suite
// asserts the 0-New end state and exercises importCastings with
// synthetic new castings instead of index picks).
//
// A Settings panel that searches the bundled Complete Edition index
// (29,039 collapsed releases from the Showcase catalog) and imports the
// picked castings through the existing importCastings action, so Anthony
// can pull in a casting right now instead of waiting for its chunk.
// Imported castings land as custom entries, NOT owned, no points. A
// casting already in the built-in catalog is left alone ("Already in
// catalog"); one already imported shows as "Already imported". The index
// loads LAZILY (dynamic import) only when the importer opens — never at
// startup, never in the main bundle.
//
// Source checks + live actions (real server actions against fresh
// in-memory SQLite DBs, bun:sqlite + drizzle) + a live headless-Chromium
// check against the real built client. The live Chromium section needs a
// Chromium binary (CHROMIUM_PATH, or the Playwright cache) and a built
// client (client/dist-android); it skips cleanly without either.
// Exits non-zero if any check fails.
//
//   bun scripts/test-settings-complete-edition-import.mjs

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

// --- CSV (RFC 4180, same parser shape as scripts/gen-complete-edition.mjs) ---
function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = "";
  let quoted = false;
  const src = text.replace(/^\uFEFF/, "");
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') { field += '"'; i++; } else quoted = false;
      } else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") { row.push(field); field = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i++;
      row.push(field); field = "";
      rows.push(row); row = [];
    } else field += ch;
  }
  if (field !== "" || row.length > 0) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim() !== ""));
}

const STAMP = "v99-2026-12-05-complete-edition-name-cleanup";
const squash = (s) => (s || "").toLowerCase().replace(/[^a-z0-9]/g, "");

// Index rows are positional arrays:
//   [name, series, year, color, wheels, origin, rarity, variants, seg]
const index = JSON.parse(read(["client", "src", "complete-edition-index.json"]));
const indexRows = index.rows;

// details/tags builders — mirror client/src/completeEditionIndex.ts exactly.
const RARITY_LABEL = { "treasure hunt": "Treasure Hunt", "super treasure hunt": "Super Treasure Hunt", chase: "Chase" };
function ceDetailsFor(row) {
  const [, series, year, color, wheels, origin, rarity, variants] = row;
  const parts = [year || null, series || null, color || null, wheels || null, origin || null].filter(Boolean);
  if (rarity) parts.push(rarity);
  if (variants > 1) parts.push(`${variants} variants`);
  return parts.join(" · ");
}
function ceTagsFor(row) {
  const year = parseInt(row[2], 10);
  let tags = "";
  if (year >= 2015 && year <= 2027) tags += String.fromCharCode("a".charCodeAt(0) + (year - 2015));
  if (row[8] === "H") tags += "M";
  return tags;
}
const toImportCar = (row) => ({ name: row[0], tags: ceTagsFor(row), details: ceDetailsFor(row) });

// Deterministic picks, computed from the index + catalog (not hardcoded
// names, so the test survives the data). At v97 the import is COMPLETE:
// every index casting name is already in the built-in catalog, so
// newNames is empty — the importer has run out of job, and this suite
// asserts that end state. CAT1 = the first "16 Angels" index row (a
// catalog casting). The importCastings action tests below use synthetic
// new castings (index-row shape, names that exist nowhere in the
// catalog or the index) so the import path is still exercised; TWIN =
// two synthetic rows sharing one new casting name (same-name variants
// in one import call must add one and skip the other).
const catalogNames = new Set(CATALOG.map((c) => squash(c.n)));
const byName = new Map();
for (const row of indexRows) {
  const sq = squash(row[0]);
  if (!byName.has(sq)) byName.set(sq, []);
  byName.get(sq).push(row);
}
const newNames = [...byName.keys()].filter((sq) => !catalogNames.has(sq));
const CAT1 = indexRows.find((r) => r[0] === "16 Angels");
const SYNTH1 = ["Zz Test Casting", "HW Test Series", "2024", "Red", "5SP", "Malaysia", "", 1, "H"];
const SYNTH2 = ["Zz Test Casting Two", "HW Test Series", "2025", "Blue", "5SP", "Malaysia", "", 1, "H"];
const SYNTH3 = ["Zz Test Casting Three", "HW Test Series", "2023", "Green", "5SP", "Malaysia", "", 1, "H"];
const TWIN = [
  ["Zz Twin Casting", "HW Test Series", "2024", "Red", "5SP", "Malaysia", "", 1, "H"],
  ["Zz Twin Casting", "HW Test Series", "2025", "Blue", "5SP", "Malaysia", "", 1, "H"],
];

// --- source wiring ----------------------------------------------------------
console.log("source wiring");
{
  check("index generator exists", existsSync(at("scripts", "gen-complete-edition-index.mjs")));
  check("index JSON exists", existsSync(at("client", "src", "complete-edition-index.json")));
  check("index is version 1", index.v === 1, `got v ${index.v}`);
  check("index has 29,039 collapsed variants", indexRows.length === 29039, `got ${indexRows.length}`);
  check("every index row has 9 fields", indexRows.every((r) => Array.isArray(r) && r.length === 9), "a row has the wrong shape");
  check("every index row has a non-empty name", indexRows.every((r) => typeof r[0] === "string" && r[0].trim() !== ""));
  check("every index row's year is blank or a 4-digit year", indexRows.every((r) => r[2] === "" || /^\d{4}$/.test(r[2])), "a row has a bad year");
  check("every index row's variants count is >= 1", indexRows.every((r) => Number.isInteger(r[7]) && r[7] >= 1));
  check(
    "every index row's seg is a known segment code",
    indexRows.every((r) => ["H", "A", "P", "S", "T", "E", "L", "M", ""].includes(r[8])),
    "a row has an unknown seg code",
  );
  check(
    "every index row's rarity is blank or a known label",
    indexRows.every((r) => ["", "Treasure Hunt", "Super Treasure Hunt", "Chase"].includes(r[6])),
    "a row has an unknown rarity",
  );
  check("no QA test rows in the index", !indexRows.some((r) => r[0].startsWith("QA_Playground")));
  const table = JSON.parse(read(["customize", "complete-edition-chunks.json"]));
  const tableCollapsed = table.reduce((n, c) => n + c.collapsed_variants, 0);
  check(
    "index rows + 2 QA rows = the chunk table's 29,041 collapsed variants",
    indexRows.length + 2 === tableCollapsed,
    `index ${indexRows.length}, table ${tableCollapsed}`,
  );
  // Cross-check vs the chunk generator: every emitted chunk-1 row must
  // match an index row with the same name + same rebuilt details.
  const ceRows = parseCsv(read(["customize", "complete-edition.csv"]));
  const ceHeader = ceRows[0] ?? [];
  const ceData = ceRows.slice(1).map((r) => Object.fromEntries(ceHeader.map((h, i) => [h, r[i] ?? ""])));
  const indexByNameDetails = new Map(indexRows.map((r) => [`${r[0]}|${ceDetailsFor(r)}`, r]));
  const missing = ceData.filter((r) => !indexByNameDetails.has(`${r.name}|${r.details}`));
  check("every import row matches an index row (same name + details)", missing.length === 0, JSON.stringify(missing.slice(0, 2)));
  check("CeImportPanel.tsx exists", existsSync(at("client", "src", "CeImportPanel.tsx")));
  check("completeEditionIndex.ts exists", existsSync(at("client", "src", "completeEditionIndex.ts")));
  const app = read(["client", "src", "App.tsx"]);
  check("App.tsx renders CeImportPanel in Settings after AhwImportPanel", app.indexOf("<CeImportPanel") > app.indexOf("<AhwImportPanel"));
  check("App.tsx passes the custom cars to the panel", has(app, "customCars={props.data.customCars}"));
  const loader = read(["client", "src", "completeEditionIndex.ts"]);
  check("loader dynamic-imports the index (lazy, not static)", has(loader, 'import("./complete-edition-index.json")'));
  check("App.tsx has no static import of the index", !has(app, "complete-edition-index.json"));
  check("CeImportPanel has no static import of the index", !has(read(["client", "src", "CeImportPanel.tsx"]), "complete-edition-index.json"));
  check("panel calls importCastings in batches of 500", has(read(["client", "src", "CeImportPanel.tsx"]), "IMPORT_BATCH = 500"));
  check("panel never sets overwrite flags (catalog + hand-added stay put)", !has(read(["client", "src", "CeImportPanel.tsx"]), "overwriteCatalog: true") && !has(read(["client", "src", "CeImportPanel.tsx"]), "overwriteHandAdded: true"));
  const stamp = read(["client", "src", "build-stamp.ts"]);
  check(`stamp is ${STAMP} (bumped for the Browse-mode ship)`, has(stamp, `"${STAMP}"`));
  check("shell stays 7 (no native change)", /SHELL_VERSION = 7/.test(stamp));
  check("picks: no New castings remain (import complete — 0 new names)", newNames.length === 0, `got ${newNames.length} new names`);
  check("picks: CAT1 is a 16 Angels row (catalog casting)", CAT1 !== undefined, "no 16 Angels row in the index");
  check("picks: synthetic test castings are new (not in the catalog)", [SYNTH1, SYNTH2, SYNTH3].every((r) => !catalogNames.has(squash(r[0]))));
  check("picks: twin rows share one new casting name", TWIN.length === 2 && squash(TWIN[0][0]) === squash(TWIN[1][0]) && !catalogNames.has(squash(TWIN[0][0])));
  console.log(`  info picks: newNames=${newNames.length} CAT1=${JSON.stringify(CAT1?.[0])} SYNTH1=${JSON.stringify(SYNTH1[0])}`);
}

// --- live actions: importCastings against a seeded book ---------------------
console.log("live actions (importCastings)");
{
  function openDb() {
    const sqlite = new Database(":memory:");
    const journal = JSON.parse(read(["drizzle", "meta", "_journal.json"]));
    for (const e of [...journal.entries].sort((a, b) => a.idx - b.idx)) {
      sqlite.exec(read(["drizzle", `${e.tag}.sql`]));
    }
    return drizzle(sqlite, { schema });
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
  // Seeded book: 16 Angels owned x1 (10 pts) + Custom Otto owned (10) =
  // 20 lifetime / 20 spendable, 2 owned. The import must not touch any
  // of it.
  const db = openDb();
  const ctx = makeCtx(db);
  await call(ctx, "setCarState", { carKey: "16angels", owned: true });
  await call(ctx, "setCarState", { carKey: "customotto", owned: true });
  const before = await call(ctx, "getState", {});
  check("seeded book: 2 owned, 20 / 20 points", before.stats.owned === 2 && before.points.lifetime === 20 && before.points.balance === 20, JSON.stringify(before.stats) + " " + JSON.stringify(before.points));
  check("seeded book: no custom cars yet", before.customCars.length === 0, `got ${before.customCars.length}`);

  const customByKey = (s) => new Map(s.customCars.map((c) => [c.carKey, c]));
  // 1. A genuinely new casting imports as a custom entry (synthetic —
  // no index name is new any more at v97).
  const r1 = await call(ctx, "importCastings", { cars: [toImportCar(SYNTH1)], overwriteHandAdded: false, overwriteCatalog: false });
  check("new casting imports: added 1, updated 0, skipped 0", r1.added === 1 && r1.updated === 0 && r1.skipped === 0, JSON.stringify(r1));
  const s1 = await call(ctx, "getState", {});
  const key1 = `ahw-${squash(SYNTH1[0])}`;
  check("new casting lands as a custom car under the ahw- key", customByKey(s1).has(key1), JSON.stringify([...customByKey(s1).keys()]));
  check("imported car's details match the index mapping", customByKey(s1).get(key1)?.details === ceDetailsFor(SYNTH1), JSON.stringify(customByKey(s1).get(key1)?.details));
  check("imported car's tags match the index mapping", customByKey(s1).get(key1)?.tags === ceTagsFor(SYNTH1), JSON.stringify(customByKey(s1).get(key1)?.tags));
  check("imported car is NOT owned", !s1.carStates.some((r) => r.carKey === key1 && r.owned));
  check("import earns NO points (still 20 / 20)", s1.points.lifetime === 20 && s1.points.balance === 20, JSON.stringify(s1.points));
  check("owned count is still 2 after the import", s1.stats.owned === 2, `got ${s1.stats.owned}`);
  // 2. Re-importing the same casting does not duplicate it.
  const r2 = await call(ctx, "importCastings", { cars: [toImportCar(SYNTH1)], overwriteHandAdded: false, overwriteCatalog: false });
  check("re-import: added 0, updated 1, skipped 0", r2.added === 0 && r2.updated === 1 && r2.skipped === 0, JSON.stringify(r2));
  const s2 = await call(ctx, "getState", {});
  check("re-import leaves exactly one custom car for the name", s2.customCars.filter((c) => c.carKey === key1).length === 1, `got ${s2.customCars.filter((c) => c.carKey === key1).length}`);
  // 3. A casting already in the built-in catalog is left alone.
  const r3 = await call(ctx, "importCastings", { cars: [toImportCar(CAT1)], overwriteHandAdded: false, overwriteCatalog: false });
  check("catalog casting is skipped, never duplicated", r3.added === 0 && r3.updated === 0 && r3.skipped === 1, JSON.stringify(r3));
  const s3 = await call(ctx, "getState", {});
  check("catalog skip adds no custom car", s3.customCars.length === 1, `got ${s3.customCars.length}`);
  check("catalog entry itself is untouched (16 Angels still owned x1, no override)", s3.carStates.find((r) => r.carKey === "16angels")?.owned === true && !s3.catalogOverrides?.some?.((o) => o.carKey === "16angels"));
  // 4. Two variants of one new casting in a single call: one added, one skipped.
  const r4 = await call(ctx, "importCastings", { cars: TWIN.map(toImportCar), overwriteHandAdded: false, overwriteCatalog: false });
  check("same-name twins in one call: added 1, skipped 1", r4.added === 1 && r4.skipped === 1, JSON.stringify(r4));
  // 5. A batch of two different new castings adds both.
  const r5 = await call(ctx, "importCastings", { cars: [toImportCar(SYNTH2), toImportCar(SYNTH3)], overwriteHandAdded: false, overwriteCatalog: false });
  check("batch of two new castings: added 2", r5.added === 2 && r5.updated === 0 && r5.skipped === 0, JSON.stringify(r5));
  const s5 = await call(ctx, "getState", {});
  check("final custom-car count is 4 (SYNTH1 + TWIN + SYNTH2 + SYNTH3)", s5.customCars.length === 4, `got ${s5.customCars.length}: ${JSON.stringify(s5.customCars.map((c) => c.carKey))}`);
  check("final owned/points still untouched (2 owned, 20 / 20)", s5.stats.owned === 2 && s5.points.lifetime === 20 && s5.points.balance === 20, JSON.stringify(s5.stats) + " " + JSON.stringify(s5.points));
}

// --- build outputs: the index is a separate lazy chunk ----------------------
console.log("build outputs");
{
  const dist = at("client", "dist-android");
  const assetsDir = join(dist, "assets");
  if (!existsSync(join(dist, "index.html"))) {
    console.log("  skip build outputs (no built client — run bun run build:android for the chunk check)");
  } else {
    const assets = readdirSync(assetsDir);
    const indexChunks = assets.filter((f) => f.startsWith("complete-edition-index-") && f.endsWith(".js"));
    check("built client has exactly one complete-edition-index chunk", indexChunks.length === 1, JSON.stringify(indexChunks));
    const mainChunks = assets.filter((f) => f.startsWith("main-") && f.endsWith(".js"));
    check("built client has exactly one main chunk", mainChunks.length === 1, JSON.stringify(mainChunks));
    if (indexChunks.length === 1 && mainChunks.length === 1) {
      const mainJs = readFileSync(join(assetsDir, mainChunks[0]), "utf8");
      const chunkJs = readFileSync(join(assetsDir, indexChunks[0]), "utf8");
      // A row text that exists only in the index (an index row's full
      // JSON row) must be in the chunk and NOT in the main bundle.
      const marker = JSON.stringify(indexRows[0]);
      check("index chunk contains the index data", chunkJs.includes(marker), `marker ${marker}`);
      check("main bundle does NOT contain the index data", !mainJs.includes(marker), "index data leaked into main");
      check("main bundle references the index chunk (dynamic import)", mainJs.includes(indexChunks[0]));
      check("index chunk is ~3 MB (the full 29,039-row list)", chunkJs.length > 2_500_000 && chunkJs.length < 3_500_000, `${chunkJs.length} bytes`);
    }
  }
}

// --- live: importer flow in the real built client ----------------------------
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
// is bundled). Same seed pattern as test-movie-section.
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
    const work = mkdtempSync(join(tmpdir(), "ce-import-"));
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
      const profile = mkdtempSync(join(tmpdir(), "ce-import-prof-"));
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
          const indexLoaded = async () =>
            evalJs(`performance.getEntriesByType('resource').some((e) => (e.name || '').includes('complete-edition-index'))`).catch(() => false);
          const poll = async (fn, tries = 24, delay = 500) => {
            for (let i = 0; i < tries; i++) {
              if (await fn().catch(() => false)) return true;
              await sleep(delay);
            }
            return false;
          };
          const rowWithStatus = async (name, status) =>
            evalJs(`(() => [...document.querySelectorAll('li label')].some((l) => (l.textContent || '').includes(${JSON.stringify(name)}) && (l.textContent || '').includes(${JSON.stringify(status)})))()`).catch(() => false);

          await click(`document.querySelector('.mb')?.click()`);
          await sleep(800);
          check("navigated to Backup & Settings (Profile)", (await nav("Backup & Settings")) === true);
          await sleep(1200);
          // The index must NOT be loaded at startup: no resource for it yet.
          check("index chunk is not loaded at startup", (await indexLoaded()) === false);
          // Scroll the panel into view and open the importer.
          const panelFound = await evalJs(`(() => { const h = [...document.querySelectorAll('p')].find((p) => (p.textContent || '').includes('Import castings from the Complete Edition list')); if (!h) return false; h.scrollIntoView({ block: 'center' }); return true; })()`).catch(() => false);
          check("Complete Edition panel is in the Settings section", panelFound === true);
          await sleep(500);
          const opened = await evalJs(`(() => { const b = [...document.querySelectorAll('button')].find((x) => (x.textContent || '').includes('Open the Complete Edition list')); if (!b) return false; b.click(); return true; })()`).catch(() => false);
          check("importer opens from Settings", opened === true);
          check(
            "search box appears after the index loads",
            await poll(async () => evalJs(`!!document.querySelector('input[aria-label="Search the Complete Edition list"]')`)),
            "search box never appeared",
          );
          check("index chunk loads only when the importer opens", (await indexLoaded()) === true);
          check(
            "importer reports the list size",
            await poll(async () => evalJs(`[...document.querySelectorAll('p')].some((p) => /29,039 releases in the list/.test(p.textContent || ''))`)),
            "list-size line missing",
          );
          // Search by name: a catalog casting shows "Already in catalog".
          check("search box accepts input", (await setSearch("Search the Complete Edition list", "16 Angels")) === true);
          check(
            'search "16 Angels" shows an "Already in catalog" row',
            await poll(() => rowWithStatus("16 Angels", "Already in catalog")),
            "no catalog row found",
          );
          // The import is complete at v97: no row anywhere is "New".
          // A broad search ("20" matches thousands) shows only catalog
          // rows, their checkboxes are disabled, and the import button
          // sits at (0) and disabled — nothing left to import.
          check("search box accepts a broad query", (await setSearch("Search the Complete Edition list", "20")) === true);
          await sleep(1200);
          check(
            'broad search "20" shows no "New — not in the book yet" row',
            (await evalJs(`[...document.querySelectorAll('li label')].every((l) => !(l.textContent || '').includes('New — not in the book yet'))`)) === true,
            "a New row appeared",
          );
          check(
            'broad search "20" shows "Already in catalog" rows',
            (await evalJs(`[...document.querySelectorAll('li label')].some((l) => (l.textContent || '').includes('Already in catalog'))`)) === true,
            "no catalog rows shown",
          );
          check(
            "catalog rows' checkboxes are disabled (nothing selectable)",
            (await evalJs(`[...document.querySelectorAll('li label input[type="checkbox"]')].every((cb) => cb.disabled)`)) === true,
            "a checkbox is enabled",
          );
          check(
            "import button reads 'Import selected (0)' and is disabled",
            (await evalJs(`(() => { const b = [...document.querySelectorAll('button')].find((x) => (x.textContent || '').includes('Import selected')); return b ? (b.textContent || '').includes('(0)') && b.disabled : false; })()`)) === true,
            "import button is enabled or non-zero",
          );
          // New-only mode: the note reads "0 new", the list line reads
          // "0 new releases", and a search finds 0 new matches.
          const newOnlyOn = await evalJs(`(() => { const b = [...document.querySelectorAll('button')].find((x) => (x.textContent || '').includes('New only')); if (!b) return false; b.click(); return true; })()`).catch(() => false);
          check("New only toggle switches on", newOnlyOn === true);
          await sleep(800);
          check(
            "New only note reads '0 new — not in the book yet'",
            (await evalJs(`[...document.querySelectorAll('span')].some((s) => (s.textContent || '').includes('0 new — not in the book yet'))`)) === true,
            "note missing or non-zero",
          );
          await setSearch("Search the Complete Edition list", "");
          await sleep(800);
          check(
            "New only list line reads '0 new releases in the list'",
            (await evalJs(`[...document.querySelectorAll('p')].some((p) => (p.textContent || '').includes('0 new releases in the list'))`)) === true,
            "list line missing or non-zero",
          );
          check("search box accepts input with New only on", (await setSearch("Search the Complete Edition list", "16 Angels")) === true);
          check(
            "New only search finds 0 new matches",
            await poll(async () => evalJs(`[...document.querySelectorAll('p')].some((p) => /0 new matches/.test(p.textContent || ''))`)),
            "match count is not 0 new matches",
          );
          check(
            "importer layout is viewport-wide at 390px (no horizontal overflow)",
            (await evalJs(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`)) === true,
            `scrollWidth ${await evalJs(`document.documentElement.scrollWidth`)} vs clientWidth ${await evalJs(`document.documentElement.clientWidth`)}`,
          );
          ws.close();
        }
      } catch (e) {
        check("chromium runs the importer flow", false, String(e).slice(0, 200));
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
