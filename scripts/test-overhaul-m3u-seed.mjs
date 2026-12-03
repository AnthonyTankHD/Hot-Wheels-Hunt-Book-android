// Harness for the v85 M3U seed move (client/src/music/store.ts): the
// 455 KB / 2,524-song seed is no longer statically imported into the
// main bundle — it loads with a dynamic import inside the seed
// function, only when seeding is actually due. Seed-once semantics
// must be EXACTLY unchanged: the m3uSeeded flag is checked first,
// seeding happens once, the flag is set after, a playlist the user
// deletes stays deleted, and the seeded playlists are identical to
// today (same names, counts, total, and spot-checked songs as
// test-playlists.mjs). The store's IndexedDB is stubbed in memory
// (no phone, no browser); the store module is re-imported fresh
// between phases so the second load really re-runs the seed path.
// Exits non-zero if any check fails.
//
//   bun scripts/test-overhaul-m3u-seed.mjs

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { M3U_SEED } from "../client/src/music/m3uSeed.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const at = (...p) => join(root, ...p);
const read = (p) => readFileSync(at(...p), "utf8");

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
function eq(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// --- stubbed IndexedDB (one shared "kv" store, survives re-imports) ---
const idbStores = new Map();
const idbDb = {
  createObjectStore(name) {
    if (!idbStores.has(name)) idbStores.set(name, new Map());
  },
  transaction(name) {
    if (!idbStores.has(name)) idbStores.set(name, new Map());
    const map = idbStores.get(name);
    const tx = {
      oncomplete: null,
      onerror: null,
      objectStore: () => ({
        get(key) {
          const r = {};
          queueMicrotask(() => {
            r.result = map.get(key);
            r.onsuccess?.();
          });
          return r;
        },
        put(value, key) {
          const r = {};
          map.set(key, value);
          queueMicrotask(() => r.onsuccess?.());
          return r;
        },
      }),
    };
    queueMicrotask(() => tx.oncomplete?.());
    return tx;
  },
};
globalThis.indexedDB = {
  open() {
    const req = {};
    queueMicrotask(() => {
      req.result = idbDb;
      if (!idbStores.has("kv")) req.onupgradeneeded?.();
      req.onsuccess?.();
    });
    return req;
  },
};

const EXPECTED = [
  ["It's Fucking Dubstep", 28],
  ["Minecraft", 202],
  ["DEEZER", 815],
  ["Best Synthwave", 15],
  ["Blegh Nation", 471],
  ["Monstercat 1-30", 795],
  ["Excision", 56],
  ["Krewella", 25],
  ["Heavy Ass Dubstep", 113],
  ["Mistress Stella", 4],
];
const findSong = (list, title) => M3U_SEED.find((p) => p.name === list)?.songs.find((s) => s.title === title);

// --- 1. first load seeds exactly like today -----------------------------
console.log("first load seeds");
{
  const store = await import("../client/src/music/store.ts?harness=seed-first");
  await store.loadMusicStore();
  const snap = store.getMusicSnapshot();
  check("store is ready after load", snap.ready === true);
  check("seed has 10 playlists", snap.playlists.length === 10, String(snap.playlists.length));
  check("seed playlist names match", eq(snap.playlists.map((p) => p.name), EXPECTED.map(([n]) => n)));
  check(
    "seed counts match",
    eq(snap.playlists.map((p) => p.items.length), EXPECTED.map(([, n]) => n)),
  );
  check(
    "seed total is 2,524 songs",
    snap.playlists.reduce((n, p) => n + p.items.length, 0) === 2524,
  );
  check(
    "seeded items are .m3u rows with title/artist/path",
    snap.playlists.every((p) => p.items.every((i) => i.kind === "m3u" && i.title.trim() !== "" && i.path.trim() !== "")),
  );
  check(
    "seeded songs match the seed file song for song",
    snap.playlists.every((p) => {
      const seed = M3U_SEED.find((s) => s.name === p.name);
      return !!seed && eq(p.items.map((i) => [i.title, i.artist, i.path]), seed.songs.map((s) => [s.title, s.artist, s.path]));
    }),
  );
  check("DEEZER has Across the Nation", snap.playlists.find((p) => p.name === "DEEZER")?.items.find((i) => i.title === "Across the Nation")?.artist === "The Union Underground");
  check("Monstercat 1-30 has Feint - Atlas", snap.playlists.find((p) => p.name === "Monstercat 1-30")?.items.find((i) => i.title === "Atlas")?.artist === "Feint");
  check("Minecraft has C418 - Alpha", snap.playlists.find((p) => p.name === "Minecraft")?.items.find((i) => i.title === "Alpha")?.artist === "C418");
  check("Excision has Deviance", snap.playlists.find((p) => p.name === "Excision")?.items.find((i) => i.title === "Deviance")?.artist === "Excision");
  check("Krewella has Alive", snap.playlists.find((p) => p.name === "Krewella")?.items.find((i) => i.title === "Alive")?.artist === "Krewella");
  check("m3uSeeded flag is set to v76 after seeding", idbStores.get("kv")?.get("m3uSeeded") === "v76");
  check("spot checks agree with the seed file itself", findSong("DEEZER", "Across the Nation")?.artist === "The Union Underground");
}

// --- 2. second load is a no-op (flag gates the seed) ---------------------
console.log("second load is a no-op");
{
  const store = await import("../client/src/music/store.ts?harness=seed-second");
  await store.loadMusicStore();
  const snap = store.getMusicSnapshot();
  check("second load still has exactly 10 playlists (no duplicates)", snap.playlists.length === 10, String(snap.playlists.length));
  check(
    "second load keeps the same names and counts",
    eq(snap.playlists.map((p) => p.name), EXPECTED.map(([n]) => n)) &&
      eq(snap.playlists.map((p) => p.items.length), EXPECTED.map(([, n]) => n)),
  );
  check("flag is still v76 after the second load", idbStores.get("kv")?.get("m3uSeeded") === "v76");
}

// --- 3. a deleted seeded playlist stays deleted --------------------------
console.log("deleted playlist stays deleted");
{
  const store = await import("../client/src/music/store.ts?harness=seed-delete");
  await store.loadMusicStore();
  const before = store.getMusicSnapshot();
  check("delete phase starts with 10 playlists", before.playlists.length === 10);
  store.setPlaylists(before.playlists.filter((p) => p.name !== "Krewella"));
  await sleep(400); // setPlaylists persists on a 200 ms debounce
  const persisted = idbStores.get("kv")?.get("playlists") ?? [];
  check("the deletion persisted to the store", persisted.length === 9 && !persisted.some((p) => p.name === "Krewella"));
  const reloaded = await import("../client/src/music/store.ts?harness=seed-reload");
  await reloaded.loadMusicStore();
  const snap = reloaded.getMusicSnapshot();
  check("reload still has 9 playlists", snap.playlists.length === 9, String(snap.playlists.length));
  check("Krewella was NOT re-seeded", !snap.playlists.some((p) => p.name === "Krewella"));
  check(
    "the other 9 seeded playlists are intact",
    eq(snap.playlists.map((p) => p.name), EXPECTED.map(([n]) => n).filter((n) => n !== "Krewella")),
  );
  check("flag is still set after the reload", idbStores.get("kv")?.get("m3uSeeded") === "v76");
}

// --- 4. source wiring: dynamic import, no static import ------------------
console.log("source wiring");
const storeSrc = read(["client", "src", "music", "store.ts"]);
check("no static m3uSeed import in store.ts", !has(storeSrc, 'from "./m3uSeed"') && !/^import \{ M3U_SEED \}/m.test(storeSrc));
check("the seed loads with a dynamic import", has(storeSrc, 'await import("./m3uSeed")'));
check(
  "the flag is checked BEFORE the dynamic import runs",
  (() => {
    const fn = storeSrc.slice(storeSrc.indexOf("async function seedM3uPlaylists"));
    return fn.indexOf('kvGet<string>("m3uSeeded")') < fn.indexOf('await import("./m3uSeed")') && fn.indexOf("M3U_SEED_VERSION) return") < fn.indexOf('await import("./m3uSeed")');
  })(),
);
check("seed version is still v76", has(storeSrc, 'M3U_SEED_VERSION = "v76"'));
check("a seed failure still never breaks loading", has(storeSrc, "Seeding must never break the music store loading"));
check("a seeded name that already exists is still skipped", has(storeSrc, "have.has(seed.name"));
check(
  "no other file statically imports the seed into the bundle",
  (() => {
    // store.ts is the only importer (grep-verified); m3u.ts only
    // mentions the file in a comment, gen-m3u-seed writes it.
    const app = read(["client", "src", "App.tsx"]);
    const backup = read(["client", "src", "local-first-backup.ts"]);
    return !has(app, "m3uSeed") && !has(backup, 'from "./music/m3uSeed"') && !has(backup, "M3U_SEED");
  })(),
);

// --- 5. build identity ----------------------------------------------------
console.log("stamp");
const stamp = read(["client", "src", "build-stamp.ts"]);
check('stamp is v91-2026-12-02-complete-edition-chunks-5-7-variant-nav', has(stamp, '"v91-2026-12-02-complete-edition-chunks-5-7-variant-nav"'));

// --- summary --------------------------------------------------------------
console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) {
  console.log(`failed: ${failures.join(", ")}`);
  process.exit(1);
}
