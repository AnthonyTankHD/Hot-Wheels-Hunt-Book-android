/* ---------------- Real-Time Recognition Bot ----------------
   Tells a real photo of a physical die-cast car from an in-game
   screenshot, so the book only ever holds cars Anthony actually owns
   IRL. The model is a small binary CNN (64x64 input, ~26k params,
   ~103 KB) trained on his own book photos (real) vs public Hot
   Wheels Infinite Rush screenshots (in-game), exported in genuine
   TensorFlow.js layers-model format (model.json + one float32 shard).

   The runtime is a minimal interpreter for that one fixed topology
   (conv/relu/pool/global-average/dense/sigmoid) written in plain JS
   on purpose: it keeps the app fully offline with no ~1 MB tfjs
   dependency, and the forward pass is ~10M multiply-adds — fast
   enough to sample a live camera about once a second. The model
   files are copied next to the bundle by client/build-android.mjs
   (and client/build.mjs) into `recognition-model/` and fetched
   relative to the page, the same way sql-wasm.js/wasm are loaded.

   Training: ~/workspace/recognition-data/train.py
   (retrain: ~/workspace/recognition-venv/bin/python ~/workspace/recognition-data/train.py,
   then copy model.json + group1-shard1of1.bin + meta.json here).
   Held-out validation (58 images, 50 real + 8 in-game): 98.3%
   accurate at the tuned threshold below — 8/8 in-game caught, 49/50
   real passed. The one miss was a 130x180 photo with a glitched
   pastel block in it. A photo of a TV/screen showing the game is
   out of scope for v1.

   The check WARNS, never hard-blocks: a real photo can still be
   added with "Add anyway". If the model fails to load, the check is
   skipped quietly — the photo flow never breaks because of this. */

export const RECOGNITION_INPUT_SIZE = 64;

/** Decision threshold, tuned on the held-out set (not 0.5): at 0.65
    the model caught 8/8 in-game shots while passing 49/50 real photos. */
export const RECOGNITION_THRESHOLD = 0.65;

/** False while held-out accuracy is >= 80% — the UI labels the bot
    EXPERIMENTAL only if a retrain ever drops below that. */
export const RECOGNITION_EXPERIMENTAL = false;

/** Anthony's exact words for the warning (2026-12-01): the headline
    of the photo-check dialog and the live-mode verdict when the bot
    calls something in-game. */
export const RECOGNITION_WARNING_HEADLINE = "Bruh Nice Try but you need the Real Casting";

/** Supporting line under the headline in the photo-check dialog. */
export const RECOGNITION_WARNING_BODY =
  "This looks like a game screenshot — the book only takes real cars you own.";

export type RecognitionLabel = "real" | "ingame";

export type RecognitionResult = {
  label: RecognitionLabel;
  /** Model output: probability the image is an in-game screenshot. */
  pIngame: number;
  /** Confidence in the returned label (pIngame, or 1 - pIngame). */
  confidence: number;
};

/** Pure label rule, so the threshold is testable without a model. */
export function labelForP(pIngame: number, threshold: number = RECOGNITION_THRESHOLD): RecognitionLabel {
  return pIngame >= threshold ? "ingame" : "real";
}

export function resultForP(pIngame: number, threshold: number = RECOGNITION_THRESHOLD): RecognitionResult {
  const label = labelForP(pIngame, threshold);
  return { label, pIngame, confidence: label === "ingame" ? pIngame : 1 - pIngame };
}

/* ---- tfjs-format parsing (pure, DOM-free) ---- */

type Tensor = { data: Float32Array; shape: number[] };

type Op =
  | { op: "conv"; kernel: Tensor; bias: Tensor; outChannels: number }
  | { op: "pool" }
  | { op: "gap" }
  | { op: "dense"; kernel: Tensor; bias: Tensor; units: number; activation: "relu" | "sigmoid" };

export type RecognitionModel = { ops: Op[]; inputSize: number };

type ModelJson = {
  modelTopology: { config: { layers: { class_name: string; config: Record<string, unknown> }[] } };
  weightsManifest: { paths: string[]; weights: { name: string; shape: number[]; dtype: string }[] }[];
};

/** Builds the op list from a tfjs layers-model JSON + its weight shard.
    Throws on any shape/name mismatch so a bad model fails loudly at
    load time instead of silently misclassifying. */
export function parseModel(modelJson: ModelJson, shard: ArrayBuffer): RecognitionModel {
  const manifest = modelJson.weightsManifest?.[0]?.weights;
  if (!manifest || manifest.length === 0) throw new Error("recognition model: empty weights manifest");
  let offset = 0;
  const byName = new Map<string, Tensor>();
  for (const entry of manifest) {
    if (entry.dtype !== "float32") throw new Error(`recognition model: unsupported dtype ${entry.dtype}`);
    const count = entry.shape.reduce((a, b) => a * b, 1);
    const bytes = count * 4;
    if (offset + bytes > shard.byteLength) throw new Error("recognition model: shard is shorter than the manifest");
    byName.set(entry.name, { data: new Float32Array(shard, offset, count), shape: entry.shape });
    offset += bytes;
  }
  const weight = (layerName: string, kind: "kernel" | "bias"): Tensor => {
    const t = byName.get(`${layerName}/${kind}`);
    if (!t) throw new Error(`recognition model: missing weight ${layerName}/${kind}`);
    return t;
  };

  const ops: Op[] = [];
  for (const layer of modelJson.modelTopology.config.layers) {
    const name = String(layer.config.name ?? "");
    switch (layer.class_name) {
      case "InputLayer":
      case "Dropout":
      case "Activation":
        break; // No weights, identity at inference.
      case "Conv2D": {
        const kernel = weight(name, "kernel");
        const bias = weight(name, "bias");
        if (kernel.shape.length !== 4 || kernel.shape[3] !== bias.shape[0]) {
          throw new Error(`recognition model: bad conv shape for ${name}`);
        }
        ops.push({ op: "conv", kernel, bias, outChannels: kernel.shape[3]! });
        break;
      }
      case "MaxPooling2D":
        ops.push({ op: "pool" });
        break;
      case "GlobalAveragePooling2D":
        ops.push({ op: "gap" });
        break;
      case "Dense": {
        const kernel = weight(name, "kernel");
        const bias = weight(name, "bias");
        const units = Number(layer.config.units);
        if (kernel.shape.length !== 2 || kernel.shape[1] !== units || bias.shape[0] !== units) {
          throw new Error(`recognition model: bad dense shape for ${name}`);
        }
        const activation = layer.config.activation === "sigmoid" ? "sigmoid" : "relu";
        ops.push({ op: "dense", kernel, bias, units, activation });
        break;
      }
      default:
        throw new Error(`recognition model: unsupported layer ${layer.class_name}`);
    }
  }
  if (ops.length === 0) throw new Error("recognition model: no ops parsed");
  return { ops, inputSize: RECOGNITION_INPUT_SIZE };
}

/* ---- forward pass (plain JS, NHWC float32) ---- */

function conv2dRelu(
  input: Float32Array, inH: number, inW: number, inC: number,
  kernel: Tensor, bias: Tensor, outC: number,
): { data: Float32Array; h: number; w: number; c: number } {
  // TF kernel layout: [kh, kw, inC, outC], valid padding, stride 1.
  const outH = inH - 2;
  const outW = inW - 2;
  const out = new Float32Array(outH * outW * outC);
  const k = kernel.data;
  for (let y = 0; y < outH; y++) {
    for (let x = 0; x < outW; x++) {
      for (let oc = 0; oc < outC; oc++) {
        let sum = bias.data[oc] ?? 0;
        for (let ky = 0; ky < 3; ky++) {
          for (let kx = 0; kx < 3; kx++) {
            const inBase = ((y + ky) * inW + (x + kx)) * inC;
            const kBase = ((ky * 3 + kx) * inC) * outC + oc;
            for (let ic = 0; ic < inC; ic++) {
              sum += input[inBase + ic]! * k[kBase + ic * outC]!;
            }
          }
        }
        out[(y * outW + x) * outC + oc] = sum > 0 ? sum : 0;
      }
    }
  }
  return { data: out, h: outH, w: outW, c: outC };
}

function maxPool2(input: Float32Array, h: number, w: number, c: number) {
  const outH = Math.floor(h / 2);
  const outW = Math.floor(w / 2);
  const out = new Float32Array(outH * outW * c);
  for (let y = 0; y < outH; y++) {
    for (let x = 0; x < outW; x++) {
      for (let ch = 0; ch < c; ch++) {
        const a = input[((y * 2) * w + x * 2) * c + ch]!;
        const b = input[((y * 2) * w + x * 2 + 1) * c + ch]!;
        const d = input[((y * 2 + 1) * w + x * 2) * c + ch]!;
        const e = input[((y * 2 + 1) * w + x * 2 + 1) * c + ch]!;
        out[(y * outW + x) * c + ch] = Math.max(a, b, d, e);
      }
    }
  }
  return { data: out, h: outH, w: outW, c };
}

/** Runs the model on a 64x64x3 float tensor (RGB, 0..1) and returns
    P(in-game). Pure — the Node smoke test calls this directly. */
export function predictTensor(model: RecognitionModel, input: Float32Array): number {
  let data = input;
  let h = model.inputSize;
  let w = model.inputSize;
  let c = 3;
  for (const op of model.ops) {
    if (op.op === "conv") {
      const r = conv2dRelu(data, h, w, c, op.kernel, op.bias, op.outChannels);
      data = r.data;
      h = r.h;
      w = r.w;
      c = r.c;
    } else if (op.op === "pool") {
      const r = maxPool2(data, h, w, c);
      data = r.data;
      h = r.h;
      w = r.w;
      c = r.c;
    } else if (op.op === "gap") {
      const out = new Float32Array(c);
      const n = h * w;
      for (let i = 0; i < data.length; i++) out[i % c] = (out[i % c] ?? 0) + data[i]! / n;
      data = out;
      h = 1;
      w = 1;
    } else {
      const out = new Float32Array(op.units);
      for (let u = 0; u < op.units; u++) {
        let sum = op.bias.data[u] ?? 0;
        for (let i = 0; i < c; i++) sum += data[i]! * op.kernel.data[i * op.units + u]!;
        out[u] = op.activation === "sigmoid" ? 1 / (1 + Math.exp(-sum)) : sum > 0 ? sum : 0;
      }
      data = out;
      c = op.units;
      h = 1;
      w = 1;
    }
  }
  if (data.length !== 1) throw new Error("recognition model: expected a single output");
  return data[0]!;
}

/* ---- image loading + classification (browser) ---- */

/** Draws any image source to a 64x64 canvas and returns RGB floats,
    the same squash-resize the training loader used. */
export function tensorFromSource(source: CanvasImageSource): Float32Array {
  const canvas = document.createElement("canvas");
  canvas.width = RECOGNITION_INPUT_SIZE;
  canvas.height = RECOGNITION_INPUT_SIZE;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("recognition: no 2d canvas");
  ctx.drawImage(source, 0, 0, RECOGNITION_INPUT_SIZE, RECOGNITION_INPUT_SIZE);
  const px = ctx.getImageData(0, 0, RECOGNITION_INPUT_SIZE, RECOGNITION_INPUT_SIZE).data;
  const out = new Float32Array(RECOGNITION_INPUT_SIZE * RECOGNITION_INPUT_SIZE * 3);
  for (let i = 0, j = 0; i < px.length; i += 4, j += 3) {
    out[j] = px[i]! / 255;
    out[j + 1] = px[i + 1]! / 255;
    out[j + 2] = px[i + 2]! / 255;
  }
  return out;
}

async function bitmapFromFile(file: File): Promise<CanvasImageSource> {
  // createImageBitmap honors EXIF orientation, so a phone photo is
  // classified the way it looks, not sideways.
  if (typeof createImageBitmap === "function") {
    try {
      return await createImageBitmap(file, { imageOrientation: "from-image" });
    } catch {
      // Fall through to the <img> path.
    }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("image load failed"));
      el.src = url;
    });
    return img;
  } finally {
    URL.revokeObjectURL(url);
  }
}

let modelPromise: Promise<RecognitionModel> | null = null;

/** Lazy-loads and caches the model. The first call fetches the two
    model files; later calls reuse the promise. */
export function ensureModel(): Promise<RecognitionModel> {
  if (!modelPromise) {
    modelPromise = (async () => {
      const base = new URL("recognition-model/", document.baseURI);
      const [jsonRes, binRes] = await Promise.all([
        fetch(new URL("model.json", base)),
        fetch(new URL("group1-shard1of1.bin", base)),
      ]);
      if (!jsonRes.ok || !binRes.ok) throw new Error("recognition model files not found");
      const modelJson = (await jsonRes.json()) as ModelJson;
      const shard = await binRes.arrayBuffer();
      return parseModel(modelJson, shard);
    })();
    // A failed load must not poison later tries (e.g. after an OTA).
    modelPromise.catch(() => {
      modelPromise = null;
    });
  }
  return modelPromise;
}

/** Classifies one picked/captured photo. Returns null when the model
    can't load — the caller treats that as "no verdict" and carries on
    without the check, never blocking the photo. */
export async function checkPhoto(file: File): Promise<RecognitionResult | null> {
  try {
    const model = await ensureModel();
    const source = await bitmapFromFile(file);
    const p = predictTensor(model, tensorFromSource(source));
    return resultForP(p);
  } catch {
    return null;
  }
}

/** Classifies the current frame of a live <video> (camera) element.
    Returns null when the video has no frame yet or the model can't load. */
export async function checkVideoFrame(video: HTMLVideoElement): Promise<RecognitionResult | null> {
  try {
    if (!video.videoWidth || !video.videoHeight) return null;
    const model = await ensureModel();
    const p = predictTensor(model, tensorFromSource(video));
    return resultForP(p);
  } catch {
    return null;
  }
}
