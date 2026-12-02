// Guard test: every relative import in the shipped sources must resolve
// to a file inside the ship manifest. Catches the v83 failure class —
// a source directory (client/src/tcg/, 5 sources + 123 images) that the
// package silently dropped while the fork still built fine.
//
// Run: bun scripts/test-ship-manifest.mjs   (exit 1 on any gap)
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { shipManifest, ROOT } from "./ship-manifest.mjs";

const manifest = new Set(shipManifest());
const EXTS = [".tsx", ".ts", ".js", ".mjs", ".jsx", ".cjs", ".css", ".json", ".png", ".jpg", ".jpeg", ".mp3", ".htm", ".html", ".bin", ".wasm"];

function resolveInManifest(fromFile, spec) {
  // Test-harness imports carry a query string (e.g. store.ts?harness=seed-first);
  // the shipped file is the path before the query, so strip it (and any fragment).
  const clean = spec.split("?")[0].split("#")[0];
  const base = resolve(dirname(fromFile), clean);
  const rel = base.slice(ROOT.length + 1);
  const candidates = [rel];
  for (const ext of EXTS) candidates.push(rel + ext);
  for (const ext of [".tsx", ".ts", ".js", ".mjs", ".jsx"]) candidates.push(rel + "/index" + ext);
  return candidates.find((c) => manifest.has(c)) ?? null;
}

const loaderFor = (f) =>
  f.endsWith(".tsx") ? "tsx" : f.endsWith(".ts") ? "ts" : f.endsWith(".jsx") ? "jsx" : "js";

let failures = 0;
let checked = 0;

for (const rel of [...manifest].sort()) {
  const full = join(ROOT, rel);
  if (!existsSync(full)) {
    console.error(`MANIFEST ENTRY MISSING ON DISK: ${rel}`);
    failures++;
    continue;
  }
  if (!/\.(ts|tsx|js|mjs|jsx)$/.test(rel)) continue;
  if (rel.includes("node_modules")) continue;
  const code = readFileSync(full, "utf8");
  const transpiler = new Bun.Transpiler({ loader: loaderFor(full) });
  let imports;
  try {
    imports = transpiler.scanImports(code);
  } catch (e) {
    console.error(`SCAN FAILED ${rel}: ${e.message}`);
    failures++;
    continue;
  }
  for (const imp of imports) {
    const spec = imp.path;
    if (!spec.startsWith(".")) continue; // bare import: node_modules, installed by bun install
    checked++;
    if (!resolveInManifest(full, spec)) {
      console.error(`MISSING: ${rel} imports "${spec}" — target is not in the ship manifest`);
      failures++;
    }
  }
}

console.log(`ship-manifest audit: ${checked} relative imports checked, ${manifest.size} files in manifest, ${failures} failure(s)`);
if (failures > 0) {
  console.error("FAIL — fix the manifest (scripts/ship-manifest.mjs) or add the missing files before shipping.");
  process.exit(1);
}
console.log("OK — every shipped import resolves inside the manifest.");
