// Harness for the Real-Time Recognition Bot (client/src/recognition/).
// Runs the app's own TS loader + forward pass on the held-out
// validation tensors (see gen_fixture.py) and checks the source
// wiring — no phone, no network. Exits non-zero if any check fails.
//
//   bun scripts/test-recognition.mjs

import { readFileSync, existsSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  RECOGNITION_EXPERIMENTAL,
  RECOGNITION_THRESHOLD,
  RECOGNITION_WARNING_HEADLINE,
  labelForP,
  parseModel,
  predictTensor,
  resultForP,
} from "../client/src/recognition/model.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const at = (...p) => join(root, ...p);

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
function has(text, sub) {
  return typeof text === "string" && text.includes(sub);
}

// --- label rule -------------------------------------------------------
console.log("label rule");
check("threshold is the tuned 0.65, not 0.5", RECOGNITION_THRESHOLD === 0.65);
check("0.65+ is in-game", labelForP(0.65) === "ingame");
check("0.649 is real", labelForP(0.649) === "real");
check("0.99 is in-game", labelForP(0.99) === "ingame");
check("0.01 is real", labelForP(0.01) === "real");
check("result carries confidence = p for in-game", resultForP(0.9).confidence === 0.9);
check("result carries confidence = 1-p for real", resultForP(0.2).confidence === 0.8);
check(
  "warning headline is Anthony's exact line",
  RECOGNITION_WARNING_HEADLINE === "Bruh Nice Try but you need the Real Casting",
);
check("model is not flagged experimental", RECOGNITION_EXPERIMENTAL === false);

// --- model files ------------------------------------------------------
console.log("model files");
const modelDir = at("client", "src", "recognition", "model");
const modelJsonPath = join(modelDir, "model.json");
const shardPath = join(modelDir, "group1-shard1of1.bin");
const metaPath = join(modelDir, "meta.json");
check("model.json exists", existsSync(modelJsonPath));
check("weights shard exists", existsSync(shardPath));
check("meta.json exists", existsSync(metaPath));
const totalBytes =
  (existsSync(modelJsonPath) ? statSync(modelJsonPath).size : 0) +
  (existsSync(shardPath) ? statSync(shardPath).size : 0);
check(`model total is under 2 MB (${totalBytes} bytes)`, totalBytes > 0 && totalBytes < 2_000_000);
const meta = existsSync(metaPath) ? JSON.parse(readFileSync(metaPath, "utf8")) : {};
check("meta threshold matches the code threshold", meta.threshold === RECOGNITION_THRESHOLD);
check("meta held-out accuracy is at least 80%", typeof meta.val_accuracy === "number" && meta.val_accuracy >= 0.8);
console.log(`  (meta: val_accuracy ${meta.val_accuracy}, threshold ${meta.threshold})`);

// --- TS inference on the held-out set ---------------------------------
console.log("held-out inference (app's own TS forward pass)");
const modelJson = JSON.parse(readFileSync(modelJsonPath, "utf8"));
const shardBuf = readFileSync(shardPath);
const shard = shardBuf.buffer.slice(shardBuf.byteOffset, shardBuf.byteOffset + shardBuf.byteLength);
let model = null;
try {
  model = parseModel(modelJson, shard);
  check("model parses (topology + manifest)", model.ops.length > 0);
} catch (err) {
  check(`model parses (topology + manifest) — ${err.message}`, false);
}
const fixture = JSON.parse(readFileSync(at("scripts", "test-recognition-fixture.json"), "utf8"));
check("fixture has 58 held-out images", fixture.items.length === 58);
if (model) {
  let tp = 0, fn = 0, tn = 0, fp = 0;
  const misses = [];
  for (const item of fixture.items) {
    const bytes = Buffer.from(item.pixels_b64, "base64");
    const input = new Float32Array(bytes.length);
    for (let i = 0; i < bytes.length; i++) input[i] = bytes[i] / 255;
    const p = predictTensor(model, input);
    const label = labelForP(p);
    const truth = item.label === 1 ? "ingame" : "real";
    if (label === "ingame" && truth === "ingame") tp++;
    else if (label === "real" && truth === "ingame") { fn++; misses.push(item.file); }
    else if (label === "real" && truth === "real") tn++;
    else { fp++; misses.push(item.file); }
  }
  const acc = (tp + tn) / fixture.items.length;
  console.log(`  (TS inference: acc ${acc.toFixed(3)} — in-game ${tp}/${tp + fn} caught, real ${tn}/${tn + fp} passed)`);
  if (misses.length > 0) console.log(`  (misses: ${misses.join(", ")})`);
  check("TS inference accuracy is at least 95%", acc >= 0.95);
  check("TS inference catches at least 7/8 in-game shots", tp >= 7);
  check("TS inference passes at least 47/50 real photos", tn >= 47);
}

// --- source wiring ----------------------------------------------------
console.log("source wiring");
const appTsx = readFileSync(at("client", "src", "App.tsx"), "utf8");
const recogView = readFileSync(at("client", "src", "recognition", "RecognitionView.tsx"), "utf8");
const modelTs = readFileSync(at("client", "src", "recognition", "model.ts"), "utf8");
const buildAndroid = readFileSync(at("client", "build-android.mjs"), "utf8");
const themeCss = readFileSync(at("client", "src", "theme.css"), "utf8");
check("recognition is a Tab", has(appTsx, '"recognition"'));
check("Recognition tab renders the view", has(appTsx, "tab === \"recognition\""));
check("sidebar has a Recognition entry", has(appTsx, '"Recognition"'));
check("Home has a Recognition card", has(appTsx, 'aria-label="Recognition"'));
check("PhotoVerifyDialog checks the photo", has(appTsx, "checkPhoto(file)") || has(appTsx, "checkPhoto(f)"));
check("CarSheet checks picked photos", has(appTsx, "files.map((f) => checkPhoto(f))"));
check("Gallery checks the picked photo", has(appTsx, "checkPhoto(file)"));
check("warning dialog is rendered in App.tsx", has(appTsx, "<RecognitionWarningDialog"));
check("warning dialog has an Add anyway button", has(recogView, "Add anyway"));
check("warning dialog has a Cancel button", has(recogView, "Cancel — don"));
check("live view samples about once a second", has(recogView, "1000"));
check("live view handles camera denial", has(recogView, "classifyCameraError"));
check("live view offers photo upload when denied", has(recogView, "Pick a photo to check"));
check("live in-game verdict uses Anthony's line", has(recogView, "RECOGNITION_WARNING_HEADLINE"));
check("model loader fetches model.json + shard", has(modelTs, "model.json") && has(modelTs, "group1-shard1of1.bin"));
check("checkPhoto returns null when the model can't load", has(modelTs, "return null"));
check("build-android copies the model into the bundle", has(buildAndroid, "recognition-model"));
check("theme has verdict styles", has(themeCss, ".recog-verdict"));
check("no TCG touched by recognition", !has(appTsx, "TcgView"));
check("no cashable UI touched by recognition", !has(recogView, "cashable"));

console.log(`\n${pass} passed, ${fail} failed${fail ? ` — ${failures.join("; ")}` : ""}`);
process.exit(fail ? 1 : 0);
