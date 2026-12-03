// Harness for the v80 photo-sheet fix (client/src/sheet-portal.tsx,
// the fadeUp repair in client/src/theme.css).
//
// The bug, in Anthony's words: "When I tap own the pop up just went
// straight down and I had to scroll down to see it." Root cause,
// proven in headless Chromium (see the live section below): every
// tab's view renders inside `.view-anim`, whose entrance animation
// was `fadeUp … ease both`. A fill-forwards animation that animates
// `transform` leaves the element with a computed transform of
// `matrix(1, 0, 0, 1, 0, 0)` forever, and a non-none transform on
// an ancestor makes it the containing block for `position: fixed`
// descendants — so the "Photo required" sheet, rendered inside the
// Cars view, was positioned against the whole tall list instead of
// the viewport and parked at its bottom, below the screen.
//
// The fix: every sheet renders through SheetPortal (a
// createPortal to document.body, plus a shared page-scroll lock),
// and the animation fill is `backwards` so a finished entrance
// leaves no transform behind. The same file also repairs the
// `@keyframes fadeUp` block, whose `to` keyframe and closing brace
// had drifted ~175 lines below the `from`, swallowing the whole
// scan-viewfinder + recognition CSS.
//
// Pure helpers + source wiring + a live headless-Chromium render
// check — no phone, no network. The live section needs a Chromium
// binary (CHROMIUM_PATH, or the Playwright cache) and a built
// client (client/dist-android); it skips cleanly without either.
// Exits non-zero if any check fails.
//
//   bun scripts/test-photo-sheet.mjs

import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { lockSheetScroll, unlockSheetScroll } from "../client/src/sheet-portal.tsx";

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

// --- scroll lock: pure helpers, stubbed document ----------------------
console.log("scroll lock");
{
  const bodyStyle = { overflow: "" };
  const rootStyle = { overflow: "" };
  const prevDoc = globalThis.document;
  globalThis.document = { body: { style: bodyStyle }, documentElement: { style: rootStyle } };
  try {
    lockSheetScroll();
    check("lock hides body overflow", bodyStyle.overflow === "hidden");
    check("lock hides root overflow", rootStyle.overflow === "hidden");
    lockSheetScroll(); // nested sheet (warning inside the photo dialog)
    unlockSheetScroll();
    check("one unlock of a nested lock keeps the page locked", bodyStyle.overflow === "hidden" && rootStyle.overflow === "hidden");
    unlockSheetScroll();
    check("last unlock restores body overflow", bodyStyle.overflow === "");
    check("last unlock restores root overflow", rootStyle.overflow === "");
    // A previous non-empty value is restored, not blanked.
    bodyStyle.overflow = "auto";
    rootStyle.overflow = "auto";
    lockSheetScroll();
    unlockSheetScroll();
    check("unlock restores a previous overflow value", bodyStyle.overflow === "auto" && rootStyle.overflow === "auto");
    // Unbalanced unlocks never throw and never clobber.
    unlockSheetScroll();
    check("extra unlock is a no-op", bodyStyle.overflow === "auto" && rootStyle.overflow === "auto");
  } finally {
    if (prevDoc === undefined) delete globalThis.document;
    else globalThis.document = prevDoc;
  }
}

// --- source wiring: every sheet is portaled ---------------------------
console.log("sheet wiring");
{
  const app = read(["client", "src", "App.tsx"]);
  const recog = read(["client", "src", "recognition", "RecognitionView.tsx"]);
  const portal = read(["client", "src", "sheet-portal.tsx"]);
  check("SheetPortal portals to document.body", has(portal, "createPortal(children, document.body)"));
  check("SheetPortal locks page scroll while open", has(portal, "useSheetScrollLock()"));
  check("App imports SheetPortal", has(app, 'import { SheetPortal } from "./sheet-portal"'));
  check("RecognitionView imports SheetPortal", has(recog, 'import { SheetPortal } from "../sheet-portal"'));

  // Every `fixed inset-0` overlay in the two files must sit inside a
  // <SheetPortal>…</SheetPortal> pair (the scan viewfinder has no
  // `fixed inset-0` class — its positioning comes from .scan-view
  // in theme.css — but it renders inside the portaled photo dialog).
  const assertPortaled = (src, label) => {
    const opens = [...src.matchAll(/<SheetPortal>/g)].map((m) => m.index);
    const closes = [...src.matchAll(/<\/SheetPortal>/g)].map((m) => m.index);
    check(`${label}: SheetPortal opens match closes`, opens.length === closes.length && opens.length > 0, `(${opens.length} vs ${closes.length})`);
    const fixed = [...src.matchAll(/fixed inset-0/g)].map((m) => m.index);
    const covered = fixed.every((i) => opens.some((o, k) => o < i && i < closes[k]));
    check(`${label}: every fixed overlay is inside a SheetPortal`, covered, `(${fixed.length} overlays, ${opens.length} portals)`);
    const stray = opens.some((o, k) => {
      const seg = src.slice(o, closes[k]);
      return !has(seg, "fixed inset-0") && !has(seg, "<ScanVerifyView");
    });
    check(`${label}: every SheetPortal wraps a sheet or the scan view`, !stray);
  };
  assertPortaled(app, "App.tsx");
  assertPortaled(recog, "RecognitionView.tsx");

  check("PhotoVerifyDialog scan view is portaled", /<SheetPortal>\s*<ScanVerifyView/.test(app));
  check("PhotoVerifyDialog sheet is portaled", /<SheetPortal>\s*<div className="fixed inset-0 z-\[75\]/.test(app));
  check("CarSheet is portaled", /<SheetPortal>\s*<div className="fixed inset-0 z-\[60\] flex items-end justify-center bg-black\/55 sm:items-center" role="dialog" aria-modal="true" aria-label=\{car\.n\}>/.test(app));
  check("CustomCarForm is portaled", /<SheetPortal>\s*<div className="fixed inset-0 z-\[70\]/.test(app));
  check("Rankings picker is portaled", /<SheetPortal>\s*<div className="fixed inset-0 z-\[60\] flex items-end justify-center bg-black\/55 sm:items-center" role="dialog" aria-modal="true" aria-label=\{pickerTitle\}>/.test(app));
  check("confirm dialog is portaled", /<SheetPortal>\s*<div className="fixed inset-0 z-\[80\]/.test(app));
  check("RecognitionWarningDialog is portaled", /<SheetPortal>\s*<div className="fixed inset-0 z-\[90\]/.test(recog));

  // The photo-required rule itself is untouched: turning a mark on
  // with no usable photo still opens the dialog, and the mark is
  // only applied after the photo is added.
  check("photo gate still opens the dialog when no usable photo", has(app, "if (!turningOn || hasUsablePhoto(props.photosByCar.get(car.k)))") && has(app, "setVerifyReq({ car, kind, apply })"));
  check("Photo required copy unchanged", has(app, "Photo required") && has(app, "Take or upload a photo") && has(app, "Scan with camera") && has(app, "Cancel — don&apos;t mark it"));
}

// --- CSS: fadeUp repaired, fill fixed, scan styles back ---------------
console.log("theme.css");
{
  const css = read(["client", "src", "theme.css"]);

  // Extract the @keyframes fadeUp block with balanced braces, so a
  // missing closing brace (the v79 shape) fails here instead of
  // silently swallowing the rules after it.
  const start = css.indexOf("@keyframes fadeUp");
  check("fadeUp keyframes exist", start !== -1);
  let depth = 0;
  let end = -1;
  for (let i = css.indexOf("{", start); i < css.length; i++) {
    if (css[i] === "{") depth++;
    else if (css[i] === "}") {
      depth--;
      if (depth === 0) {
        end = i;
        break;
      }
    }
  }
  check("fadeUp block is closed (balanced braces)", end !== -1);
  const block = end === -1 ? "" : css.slice(start, end + 1);
  check("fadeUp has a from and a to keyframe", has(block, "from {") && has(block, "to {"));
  check("fadeUp to keyframe clears the transform", /to\s*\{\s*opacity:\s*1;\s*transform:\s*none;/.test(block));
  check("fadeUp block swallows nothing after it", end === -1 || !css.slice(start, end + 1).includes(".scan-view"));

  check(".view-anim fill is backwards, not both", /\.view-anim\s*\{\s*animation:\s*fadeUp 0\.32s ease backwards;/.test(css));
  check(".pn fill is backwards, not both", /animation:\s*fadeUp 0\.35s ease backwards;/.test(css));
  check("no fadeUp … both fill remains", !/fadeUp[^;]*both/.test(css));

  // The scan + recognition rules that used to sit inside the
  // unclosed keyframes block are top-level rules again.
  const afterFadeUp = end === -1 ? "" : css.slice(end + 1);
  check(".scan-view is a top-level rule again", has(afterFadeUp, ".scan-view {"));
  check(".scan-view is fixed to the viewport", /\.scan-view\s*\{[^}]*position:\s*fixed;[^}]*inset:\s*0;/.test(css));
  check(".scan-video / .scan-frame / .recog-verdict are back", has(afterFadeUp, ".scan-video") && has(afterFadeUp, ".scan-frame") && has(afterFadeUp, ".recog-verdict"));
}

// --- built CSS ----------------------------------------------------------
console.log("built CSS");
const distDir = at("client", "dist-android", "assets");
let builtCss = "";
if (existsSync(distDir)) {
  // All shipped CSS, not just the first file: the lazy MusicHub chunk
  // ships its own .css, and readdir order is not guaranteed — taking
  // only the first .css file can grab the chunk CSS, which has none of
  // the app rules (.scan-view, fadeUp) and fails every check below.
  const cssFiles = readdirSync(distDir).filter((f) => f.endsWith(".css"));
  builtCss = cssFiles.map((f) => readFileSync(join(distDir, f), "utf8")).join("\n");
}
if (builtCss) {
  check("built CSS keeps .scan-view fixed", /\.scan-view\{position:fixed/.test(builtCss));
  check("built CSS fadeUp ends at transform none", /(?:to|100%)\{opacity:1;transform:none\}/.test(builtCss));
  const viewAnim = builtCss.match(/\.view-anim\{[^}]*\}/);
  check("built CSS .view-anim fill is backwards", Boolean(viewAnim && viewAnim[0].includes("fadeUp") && viewAnim[0].includes("backwards")));
} else {
  console.log("  skip built-CSS checks (no client/dist-android yet — run bun run build:android first)");
}

// --- live render check: scrolled view, sheet must be on screen ---------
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
{
  const chromium = findChromium();
  if (!chromium || !builtCss) {
    console.log(`  skip live render (${!chromium ? "no Chromium binary found" : "no built CSS"} — set CHROMIUM_PATH and run bun run build:android for the live check)`);
  } else {
    // The exact shipped CSS, a tall scrolled view, and the two sheet
    // patterns: the OLD shape (a fixed sheet rendered inside the
    // animated view — must be on screen now that the fill is fixed)
    // and the NEW shape (the sheet portaled to <body>).
    const dir = mkdtempSync(join(tmpdir(), "photo-sheet-"));
    const html = `<!doctype html><html><head><meta charset="utf-8"><style>${builtCss}</style>
<style>body{margin:0}.spacer{height:3000px}</style></head><body>
<div class="view-anim" id="va"><div class="spacer"></div>
<div class="fixed inset-0 z-[75] flex items-end justify-center bg-black/55 p-4" id="dlg-old"><div class="hw-dlg-box">old pattern</div></div></div>
<div class="fixed inset-0 z-[75] flex items-end justify-center bg-black/55 p-4" id="dlg-new"><div class="hw-dlg-box">portaled pattern</div></div>
<div class="scan-view" id="scan"></div>
<pre id="out">pending</pre>
<script>
window.scrollTo(0, 2000);
setTimeout(() => {
  // Headless --dump-dom runs on virtual time, which can leave the
  // compositor-driven entrance frozen at its first frame — jump it
  // to its finished state, which is exactly the state the sheet
  // opens in on a real phone (the user taps OWN long after the
  // 0.32 s rise has ended).
  document.getElementById("va").getAnimations().forEach((a) => a.finish());
  const r = (id) => document.getElementById(id).getBoundingClientRect();
  const o = r("dlg-old"), n = r("dlg-new");
  document.getElementById("out").textContent = JSON.stringify({
    viewAnimTransform: getComputedStyle(document.getElementById("va")).transform,
    oldTop: o.top, oldBottom: o.bottom,
    oldInViewport: o.top >= 0 && o.bottom <= window.innerHeight,
    newTop: n.top, newBottom: n.bottom,
    newInViewport: n.top >= 0 && n.bottom <= window.innerHeight,
    scanPosition: getComputedStyle(document.getElementById("scan")).position,
    innerHeight: window.innerHeight, scrollY: window.scrollY,
  });
}, 1500);
</script></body></html>`;
    const file = join(dir, "repro.html");
    writeFileSync(file, html);
    let out = "";
    try {
      out = execFileSync(chromium, ["--headless=new", "--disable-gpu", "--no-sandbox", "--window-size=390,844", "--virtual-time-budget=6000", "--dump-dom", `file://${file}`], { encoding: "utf8", timeout: 60000 });
    } catch (e) {
      check("chromium runs the repro", false, String(e).slice(0, 200));
    }
    const m = out.match(/<pre id="out">([\s\S]*?)<\/pre>/);
    let res = null;
    try {
      res = m ? JSON.parse(m[1]) : null;
    } catch {
      res = null;
    }
    check("repro reports back", res !== null, JSON.stringify(res));
    if (res) {
      check("view-anim keeps no transform after its entrance", res.viewAnimTransform === "none", `got ${res.viewAnimTransform}`);
      check("old-pattern sheet inside the view is on screen when scrolled", res.oldInViewport === true, `top ${res.oldTop} bottom ${res.oldBottom} of ${res.innerHeight} at scrollY ${res.scrollY}`);
      check("portaled sheet is on screen when scrolled", res.newInViewport === true, `top ${res.newTop} bottom ${res.newBottom}`);
      check("scan view is position:fixed in the shipped CSS", res.scanPosition === "fixed", `got ${res.scanPosition}`);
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
  check("DATA-PLAN has a v80 section", has(plan, "## Photo required sheet opens below the viewport") && has(plan, "v80"));
}

// --- summary --------------------------------------------------------------
console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) {
  console.log(`failed: ${failures.join(", ")}`);
  process.exit(1);
}
