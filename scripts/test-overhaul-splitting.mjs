// Harness for the v85 overhaul code-splitting (finding 1): the v84
// client shipped one 2,243,592 B JS bundle, parsed on every cold open.
// v85 enables `splitting: true` in client/build-android.mjs and lazy-loads
// the heavy tabs (Chat Rooms, MusicHub, Manager, Recognition) plus the
// M3U seed (dynamic import in client/src/music/store.ts), so each lands
// in its own chunk under client/dist-android/assets — the same dir the
// shell serves and the OTA packer walks.
//
// Source checks + built-bundle checks. Needs a built client
// (`bun run build:android`); the bundle checks skip cleanly without one,
// the source checks still run. Exits non-zero if any check fails.
//
// One check is expected to fail until integration lands (kept as a hard
// check so the gap stays visible, with the blocker named in the failure
// text):
//  - the v85 stamp: client/src/build-stamp.ts is bumped separately at
//    integration; this harness checks for "v91-2026-12-02-complete-edition-chunks-5-7-variant-nav".
//
// The Firebase gap is CLOSED in this same overhaul (it used to be the
// second expected failure): App.tsx -> cashable/cashable.ts ->
// chat/firebase-config.ts statically imported firebase/app + auth +
// firestore, so Firebase rode in main even after ChatRoomsView went
// lazy. The fix split cashable.ts — the pure photo-hash helpers moved
// to client/src/cashable/cashable-hash.ts (no Firebase imports) and
// App.tsx dynamic-imports the reporting half (loadCashable) at the
// call sites, so Firebase now lives in the cashable chunk, loaded only
// when an earn is reported.
//
//   bun scripts/test-overhaul-splitting.mjs

import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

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

// --- source wiring ------------------------------------------------------------
console.log("source wiring");
{
  const build = read(["client", "build-android.mjs"]);
  check("build-android.mjs enables splitting", /splitting:\s*true/.test(build));
  check("build keeps chunk naming under assets/", has(build, 'chunk: "assets/[name]-[hash].[ext]"'));

  const app = read(["client", "src", "App.tsx"]);
  check("ChatRoomsView is React.lazy", /const ChatRoomsView = lazy\(\(\) => import\("\.\/chat\/ChatRooms"\)/.test(app));
  check("MusicHub is React.lazy", /const MusicHub = lazy\(\(\) => import\("\.\/music\/MusicHub"\)/.test(app));
  check("ManagerView is React.lazy", /const ManagerView = lazy\(\(\) => import\("\.\/ManagerView"\)/.test(app));
  check("RecognitionView is React.lazy", /const RecognitionView = lazy\(\(\) =>\s*import\("\.\/recognition\/RecognitionView"\)/.test(app));
  check("no static import of the lazy tabs survives",
    !has(app, 'from "./chat/ChatRooms"') &&
      !has(app, 'from "./music/MusicHub"') &&
      !has(app, 'from "./ManagerView"') &&
      !has(app, 'from "./recognition/RecognitionView"'));
  check("lazy tabs render under Suspense with the plain loading line",
    has(app, "<Suspense fallback={<TabLoading />}>") && has(app, "Loading…"));
  check("Home/Collection stay in the main bundle (CarsView, GalleryView static)",
    /function CarsView\(/.test(app) && /function GalleryView\(/.test(app));
  check("MusicHub gets onConfirm threaded through",
    has(app, "<MusicHub") && /<MusicHub[^>]*onConfirm=\{setConfirm\}/s.test(app));

  const store = read(["client", "src", "music", "store.ts"]);
  check("m3uSeed loads via dynamic import, not a static import",
    !/^import \{ M3U_SEED \}/m.test(store) && has(store, 'await import("./m3uSeed")'));
}

// --- built bundle ---------------------------------------------------------------
console.log("built bundle");
const dist = at("client", "dist-android");
const assetsDir = join(dist, "assets");
if (!existsSync(join(dist, "index.html")) || !existsSync(assetsDir)) {
  console.log("  skip built-bundle checks (no built client — run bun run build:android)");
} else {
  const jsFiles = readdirSync(assetsDir).filter((f) => f.endsWith(".js"));
  const readAsset = (f) => readFileSync(join(assetsDir, f), "utf8");
  const sizeOf = (f) => statSync(join(assetsDir, f)).size;
  check(`multiple JS chunks in dist-android/assets (${jsFiles.length} files)`, jsFiles.length >= 6);

  // The main (App) chunk is the one holding the lazy import sites —
  // match the dynamic import calls, not the entry chunk's manifest
  // table (which merely lists every chunk filename).
  const mainFile = jsFiles.find((f) => {
    const t = readAsset(f);
    return has(t, 'import("./ChatRooms-') && has(t, 'import("./MusicHub-') && has(t, 'import("./ManagerView-');
  });
  check("a main App chunk holds the lazy import sites", mainFile !== undefined);
  if (mainFile) {
    const mainText = readAsset(mainFile);
    const mainSize = sizeOf(mainFile);
    console.log(`  main bundle: ${mainFile} — ${mainSize.toLocaleString("en-US")} B (v84 was 2,243,592 B)`);
    check("main bundle is well under 1 MB",
      mainSize < 1_000_000,
      `${mainSize.toLocaleString("en-US")} B — check what is still riding in main (v84 was 2,243,592 B)`);
    // M3U seed content: a playlist name + a song path from the seed data.
    check("M3U seed content is NOT in the main bundle",
      !has(mainText, "It's Fucking Dubstep") && !has(mainText, "[Dubstep] Blaqout - Destroy.mp3"));
    // Chat Rooms UI code lives in its lazy chunk, not in main.
    check("Chat Rooms code is NOT in the main bundle",
      !has(mainText, "Unnamed room") && !has(mainText, "Sign in to open a room."));
    // TCG view code: TcgView is not imported anywhere, so it is in no
    // chunk at all — the check is that it is not in main.
    check("TCG view code is NOT in the main bundle", !has(mainText, "tcg-in-deck"));
    // Firebase: the project config must NOT be in main — v85 moved it
    // out by splitting cashable.ts (see the header note).
    check("Firebase project config is NOT in the main bundle",
      !has(mainText, "hot-wheels-hunt-book.firebaseapp.com"),
      "config is back in main — check for a static import of cashable.ts or firebase-config.ts");
  }

  // Each lazy tab + the seed is its own chunk in dist-android/assets.
  const chunkHas = (prefix, marker) => {
    const f = jsFiles.find((name) => name.startsWith(prefix));
    return f !== undefined && has(readAsset(f), marker);
  };
  check("ChatRooms lazy chunk exists and holds the view", chunkHas("ChatRooms-", "Unnamed room"));
  check("MusicHub lazy chunk exists", jsFiles.some((f) => f.startsWith("MusicHub-")));
  check("ManagerView lazy chunk exists", jsFiles.some((f) => f.startsWith("ManagerView-")));
  check("RecognitionView lazy chunk exists", jsFiles.some((f) => f.startsWith("RecognitionView-")));
  const seedFile = jsFiles.find((f) => f.startsWith("m3uSeed-"));
  check("m3uSeed is its own chunk holding the seed data",
    seedFile !== undefined && has(readAsset(seedFile), "It's Fucking Dubstep"));
  check("ChatRooms chunk uses Firebase (Firestore rooms)",
    chunkHas("ChatRooms-", "firestore"));

  // --- stamp + OTA ------------------------------------------------------------
  console.log("stamp + OTA");
  const stampSrc = read(["client", "src", "build-stamp.ts"]);
  const stamp = /SPLASH_BUILD_STAMP\s*=\s*"([^"]+)"/.exec(stampSrc)?.[1];
  console.log(`  stamp in build-stamp.ts: ${stamp}`);
  check('stamp is "v91-2026-12-02-complete-edition-chunks-5-7-variant-nav"', stamp === "v91-2026-12-02-complete-edition-chunks-5-7-variant-nav",
    "build-stamp.ts is bumped separately at integration");
  check("shell stays 7 (no native change)", /SHELL_VERSION = 7/.test(stampSrc));
  const tmp = mkdtempSync(join(tmpdir(), "ota-overhaul-"));
  try {
    const out = join(tmp, "bundle.json");
    const r = spawnSync("node", ["scripts/make-ota-bundle.mjs", out], { cwd: root, encoding: "utf8" });
    check("OTA bundle still packs (make-ota-bundle.mjs exits 0)", r.status === 0, (r.stderr ?? "").slice(0, 200));
    if (r.status === 0) {
      const bundle = JSON.parse(readFileSync(out, "utf8"));
      check("OTA bundle stamp matches the source stamp", bundle.stamp === stamp, `bundle stamp ${bundle.stamp}`);
      check("OTA bundle carries the lazy chunks",
        bundle.files.some((f) => f.path.startsWith("assets/ChatRooms-")) &&
          bundle.files.some((f) => f.path.startsWith("assets/MusicHub-")) &&
          bundle.files.some((f) => f.path.startsWith("assets/m3uSeed-")));
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

// --- summary --------------------------------------------------------------------
console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) {
  console.log(`failed: ${failures.join(", ")}`);
  process.exit(1);
}
