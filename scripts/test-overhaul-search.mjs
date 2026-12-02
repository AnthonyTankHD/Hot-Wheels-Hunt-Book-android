// Harness for the v85 overhaul search work (client/src/App.tsx).
//
// P1-1 (audit finding 2): the Cars search recomputed everything on every
// keystroke — useDeferredValue like Music search already does, and drop
// the redundant second full A–Z sort (azFiltered).
// P2-3 (audit finding 9): GalleryView had no search — a search box in
// the Cars/owned/missing style, filtering the photo groups by car name.
// P1-7 (audit finding 10): the Videos header row gets the same
// .gallery-head-row wrap class the GalleryView header got in v84.
//
// Source checks only — no build, no phone, no network. Exits non-zero
// if any check fails.
//
//   bun scripts/test-overhaul-search.mjs

import { readFileSync } from "node:fs";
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

const app = read(["client", "src", "App.tsx"]);

// --- P1-1: deferred Cars search --------------------------------------------
console.log("P1-1 deferred Cars search");
{
  // The Cars list (CarsView) defers the query the same way MusicHub does.
  check("CarsView uses useDeferredValue(query)", has(app, "const deferredQuery = useDeferredValue(query);"));
  check("filtered reads the deferred query, not the raw one",
    has(app, "const q = deferredQuery.trim().toLowerCase();"));
  check("filtered memo depends on deferredQuery",
    /\[props\.all, props\.stateMap, deferredQuery, filter, rarityFilter, targetsOnly, targetKeys\]/.test(app));
  // The redundant second full sort is gone; the jump reuses `ordered`
  // when the list is already A–Z and sorts on the spot only on a tap.
  check("azFiltered is gone (no second full A–Z sort)", !has(app, "azFiltered"));
  check("jumpToLetter reuses ordered when the sort is A–Z",
    has(app, 'const az = sort === "az" ? ordered : [...filtered].sort(compareAz);'));
  check("jumpToLetter finds the letter in that A–Z order",
    has(app, "const idx = az.findIndex((c) => displayInitial(c) === letter);"));
}

// --- P2-3: gallery search ----------------------------------------------------
console.log("P2-3 gallery search");
{
  check("GalleryView has a galleryQuery state", has(app, 'const [galleryQuery, setGalleryQuery] = useState("");'));
  check("search box matches the Cars search style",
    has(app, 'placeholder="Search by car name…"') && has(app, 'aria-label="Search gallery by car name"'));
  check("search box clears like the Cars one",
    has(app, 'aria-label="Clear search"') && has(app, "onClick={() => setGalleryQuery(\"\")}"));
  check("groups filter by car name (case-insensitive substring)",
    has(app, "return photoGroups.filter((g) => g.car && g.car.n.toLowerCase().includes(q));"));
  check("collection renders the filtered groups",
    has(app, "renderPhotoGroups(visibleGroups)"));
  check("no-match state says so plainly",
    has(app, 'No photos match “{galleryQuery}”.'));
  // Search only: no pagination was added (rendering all filtered groups
  // with lazy images is the same as today, just fewer of them).
  check("no pagination added to the gallery", !/galleryPage|visibleGroups\.slice/.test(app));
}

// --- P1-7: Videos header wrap -------------------------------------------------
console.log("P1-7 Videos header wrap");
{
  check("Videos header uses .gallery-head-row",
    /gallery-head-row">\s*<h2[^>]*>Videos \(/.test(app));
  check("Videos header still holds the heading + Add video button",
    has(app, "<h2 className=\"hw-h2\">Videos ({data.videos.length})</h2>") && has(app, '"Add video"'));
  check("the old non-wrapping Videos header row is gone",
    !has(app, '<div className="flex items-baseline justify-between">\n          <h2 className="hw-h2">Videos ('));
}

// --- summary ------------------------------------------------------------------
console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) {
  console.log(`failed: ${failures.join(", ")}`);
  process.exit(1);
}
