// Build the GitHub APK-build ZIP from the LIVE ship manifest.
//
//   bun scripts/make-ship-zip.mjs [output-path]
//
// Default output is the pipeline's candidate ZIP:
//   ~/workspace/android-chat-build/hot-wheels-hunt-book-android.zip
//
// The audit (scripts/test-ship-manifest.mjs) runs first and aborts the
// pack on any import that would not resolve inside the package — the
// v83 failure was a ZIP built from a stale frozen manifest, so this
// script never uses one. The output file is always rebuilt from scratch
// (zip updates in place would keep stale entries).
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, rmSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { shipManifest, ROOT } from "./ship-manifest.mjs";

const out =
  process.argv[2] ??
  join(process.env.HOME ?? "", "workspace", "android-chat-build", "hot-wheels-hunt-book-android.zip");

// 1. Audit first — abort if any shipped import falls outside the manifest.
execFileSync("bun", [join(ROOT, "scripts", "test-ship-manifest.mjs")], { stdio: "inherit" });

// 2. Fresh ZIP from the live manifest.
const manifest = shipManifest();
const parent = dirname(ROOT);
const dirName = basename(ROOT);
rmSync(out, { force: true });
const paths = manifest.map((rel) => `${dirName}/${rel}`);
execFileSync("zip", ["-q", out, ...paths], { cwd: parent, stdio: "inherit" });

const size = statSync(out).size;
const sha = createHash("sha256").update(readFileSync(out)).digest("hex");
console.log(`ship ZIP ok: ${manifest.length} files, ${size} bytes`);
console.log(`  ${out}`);
console.log(`  sha256 ${sha}`);
