// Harness for the v84 Game gallery layout fix (client/src/App.tsx
// GalleryView header row, client/src/theme.css .gallery-head-row).
//
// The bug, in Anthony's words (screenshot, 2026-12-02, v82 on his
// Galaxy S24): "Yeah you might wanna fix this problem" — the whole
// gallery view was clipped: text started mid-word at the left edge
// ("...tion", "...shots", "(0)"), the "Add screenshot" button and the
// section chips ran off the edges, and the right ~third of the screen
// was empty blue background.
//
// Root cause, proven in headless Chromium (see the live section
// below): the Game gallery header row was one non-wrapping flex row —
// the "Game gallery" heading plus a span holding the game-tag select
// and the "Add screenshot" button. The span's min-content width is
// ~390px (the select's intrinsic width from its longest option +
// the 136px button), and the outer row never wrapped and never shrank
// the span below it, so the row laid out 506px wide inside a ~346px
// panel at 390px viewport (146px of overflow at 360px, his S24's
// width). The document grew that wide, so the phone's WebView could
// sit horizontally scrolled — text clipped at the left edge, empty
// blue on the right. Home and Collection measured clean at both
// widths; the header row was the ONLY overflow source in the gallery.
//
// The fix: the row wraps (`.gallery-head-row`: flex-wrap + gap) and
// the controls span takes a 240px flex basis with min-width 0
// (`.gallery-head-controls`), so on a phone it drops to its own
// full-width line and the select shrinks inside it instead of pushing
// the page wider. At tablet/desktop widths the row stays one line.
// No behavior changed: same section switch, sub-views, filters, Add
// screenshot flow, same blue/flame + gold style.
//
// Source checks + a live headless-Chromium render check — no phone,
// no network. The live section needs a Chromium binary
// (CHROMIUM_PATH, or the Playwright cache) and a built client
// (client/dist-android); it skips cleanly without either.
// Exits non-zero if any check fails.
//
// v85 extension: the Videos header in the same GalleryView used the old
// non-wrapping row (audit finding 10) — it now uses .gallery-head-row
// too, checked in the source wiring below; the live render already
// measures it, since the Videos section renders inside the gallery tab.
//
//   bun scripts/test-game-gallery-layout.mjs

import { spawn, execSync } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer as netCreateServer } from "node:net";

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
    console.log(`  FAIL ${name} ${extra}`);
  }
}

// --- source wiring ----------------------------------------------------------
console.log("source wiring");
{
  const css = read(["client", "src", "theme.css"]);
  check("theme.css has .gallery-head-row", has(css, ".gallery-head-row {"));
  check("head row wraps", /\.gallery-head-row \{[^}]*flex-wrap:\s*wrap/.test(css));
  check("head row has a gap", /\.gallery-head-row \{[^}]*gap:\s*8px/.test(css));
  check("theme.css has .gallery-head-controls", has(css, ".gallery-head-controls {"));
  check("controls span has a 240px flex basis", /\.gallery-head-controls \{[^}]*flex:\s*1 1 240px/.test(css));
  check("controls span can shrink (min-width 0)", /\.gallery-head-controls \{[^}]*min-width:\s*0/.test(css));
  check("controls button never squeezes", /\.gallery-head-controls \.hw-btn \{[^}]*flex:\s*none/.test(css));

  const app = read(["client", "src", "App.tsx"]);
  check("GalleryView header uses .gallery-head-row", has(app, '<div className="gallery-head-row">'));
  check("game-tag span uses .gallery-head-controls", has(app, '<span className="gallery-head-controls">'));
  check(
    "header row still holds the game tag picker button + Add screenshot",
    has(app, "Game for the next screenshot (currently") && has(app, '"Add screenshot"'),
  );
  check("section switch + sub-view switch untouched", has(app, 'aria-label="Gallery section"') && has(app, 'aria-label="Game gallery view"'));
  // v85 (audit finding 10): the Videos header in the same view used the
  // old non-wrapping row — same fix, same class. The live render below
  // already covers it: the Videos section renders inside the gallery
  // tab, so the viewport-wide checks measure its header row too.
  check("Videos header uses .gallery-head-row (v85)",
    /gallery-head-row">\s*<h2[^>]*>Videos \(/.test(app));
}

// --- live render check: no horizontal overflow at phone width --------------
console.log("live render (headless Chromium)");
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
{
  const chromium = findChromium();
  if (!chromium || !existsSync(builtIndex)) {
    console.log(
      `  skip live render (${!chromium ? "no Chromium binary found" : "no built client"} — set CHROMIUM_PATH and run bun run build:android for the live check)`,
    );
  } else {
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
    const profile = mkdtempSync(join(tmpdir(), "gallery-layout-"));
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
        `http://127.0.0.1:${httpPort}/`,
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
        const setWidth = (w) =>
          send("Emulation.setDeviceMetricsOverride", { width: w, height: 844, deviceScaleFactor: 2.67, mobile: true });
        await setWidth(390);
        for (let i = 0; i < 60; i++) {
          if (await evalJs(`!!document.querySelector('.hdr')`).catch(() => false)) break;
          await sleep(500);
        }
        await sleep(1500);
        // Headless: the splash jingle cannot start without a trusted
        // tap gesture, so the splash never dismisses on its own here.
        // Remove its DOM node — layout underneath is what is checked.
        await evalJs(`(() => { const s = document.querySelector('.splash'); if (s) s.remove(); return true; })()`);
        await sleep(500);
        const click = async (js) => evalJs(js);
        await click(`document.querySelector('.mb')?.click()`);
        await sleep(800);
        const wentGallery = await click(
          `(() => { const el = [...document.querySelectorAll('.hw-side .nv')].find(e => (e.textContent || '').includes('Photo Gallery')); if (el) { el.click(); return true; } return false; })()`,
        );
        check("navigated to the Photo Gallery", wentGallery === true);
        await sleep(1200);

        const MEASURE = `(() => {
          const vw = window.innerWidth;
          const de = document.documentElement;
          const bad = [];
          document.querySelectorAll('.hw-main-wrap *').forEach((el) => {
            const r = el.getBoundingClientRect();
            if (r.width === 0 || r.height === 0) return;
            if (r.right > vw + 0.5 || r.left < -0.5) bad.push((el.className.baseVal !== undefined ? el.className.baseVal : el.className || el.tagName).toString().slice(0, 60) + ' ' + Math.round(r.left) + '..' + Math.round(r.right));
          });
          const rect = (sel) => { const el = document.querySelector(sel); if (!el) return null; const r = el.getBoundingClientRect(); return { left: Math.round(r.left), right: Math.round(r.right) }; };
          const switches = [...document.querySelectorAll('.gallery-switch button')].map((b) => { const r = b.getBoundingClientRect(); return { t: (b.textContent || '').trim().slice(0, 20), left: Math.round(r.left), right: Math.round(r.right) }; });
          return { vw, scrollX: window.scrollX, docScrollW: de.scrollWidth, docClientW: de.clientWidth,
            h2: [...document.querySelectorAll('.view-anim h2')].map((h) => h.textContent).slice(0, 2),
            headSelect: rect('.gallery-head-controls .game-tag-picker-btn'), headBtn: rect('.gallery-head-controls .hw-btn'),
            switches, offenders: bad.slice(0, 6) };
        })()`;
        const states = [
          ["Collection", `(() => { const b = [...document.querySelectorAll('.gallery-switch button')].find(e => (e.textContent || '').includes('Collection')); b?.click(); return true; })()`],
          ["Screenshots", `(() => { const b = [...document.querySelectorAll('.gallery-switch button')].find(e => (e.textContent || '').includes('Game gallery')); b?.click(); return true; })()`],
          ["Cars in games", `(() => { const b = [...document.querySelectorAll('.gallery-switch button')].find(e => (e.textContent || '').includes('Cars in games')); b?.click(); return true; })()`],
        ];
        for (const width of [390, 360]) {
          await setWidth(width);
          await sleep(600);
          // The splash node can come back on a re-render; take it out
          // again before each measurement round.
          await evalJs(`(() => { const s = document.querySelector('.splash'); if (s) s.remove(); return true; })()`);
          for (const [label, navJs] of states) {
            await click(navJs);
            await sleep(900);
            const m = await evalJs(MEASURE);
            const tag = `${label} @ ${width}px`;
            check(`${tag}: document is exactly viewport-wide`, m && m.docScrollW === m.docClientW, m ? `scrollWidth ${m.docScrollW} vs ${m.docClientW}` : "no measure");
            check(`${tag}: page is not scrolled sideways`, m && m.scrollX === 0, m ? `scrollX ${m.scrollX}` : "");
            check(`${tag}: nothing sticks out of the viewport`, m && m.offenders.length === 0, m ? m.offenders.join(" | ") : "");
            if (label !== "Collection") {
              check(
                `${tag}: game-tag picker button is fully on screen`,
                m && m.headSelect && m.headSelect.left >= 0 && m.headSelect.right <= m.vw,
                m && m.headSelect ? JSON.stringify(m.headSelect) : "no picker button",
              );
              check(
                `${tag}: Add screenshot button is fully on screen`,
                m && m.headBtn && m.headBtn.left >= 0 && m.headBtn.right <= m.vw,
                m && m.headBtn ? JSON.stringify(m.headBtn) : "no button",
              );
            }
            check(
              `${tag}: every switch button is fully on screen`,
              m && m.switches.every((s) => s.left >= 0 && s.right <= m.vw),
              m ? m.switches.filter((s) => s.left < 0 || s.right > m.vw).map((s) => JSON.stringify(s)).join(" ") : "",
            );
          }
        }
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
  check("DATA-PLAN has a v84 section", has(plan, "## Game gallery layout — header row overflow on phones") && has(plan, "v84"));
}

// --- summary --------------------------------------------------------------
console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) {
  console.log(`failed: ${failures.join(", ")}`);
  process.exit(1);
}
