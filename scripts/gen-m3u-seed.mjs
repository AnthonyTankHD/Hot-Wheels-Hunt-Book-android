// Generates client/src/music/m3uSeed.ts from Anthony's 10 .m3u files.
// The .m3u files themselves are NOT shipped in the app ZIP (they are
// his files, and the seed below is the deliverable); re-run this any
// time the playlists change.
//
//   bun scripts/gen-m3u-seed.mjs [m3u-dir]
//
// m3u-dir defaults to ~/workspace/user/files/.

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseM3u } from "../client/src/music/m3u.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dir = process.argv[2] ?? join(process.env.HOME ?? "", "workspace", "user", "files");

// Display names Anthony knows, in the same words the Muse preview uses.
const FILES = [
  ["ITS_FUCKING_DUBSTEP_26_6hk1.m3u", "It's Fucking Dubstep"],
  ["Minecraft__1__24_54a6.m3u", "Minecraft"],
  ["DEEZER_17_f0au.m3u", "DEEZER"],
  ["Best_Synthwave_18_nro2.m3u", "Best Synthwave"],
  ["Blegh_Nation_19_7umk.m3u", "Blegh Nation"],
  ["Monstercat_1-30__1__20_2x0i.m3u", "Monstercat 1-30"],
  ["EXCISION__1__25_7enf.m3u", "Excision"],
  ["Krewella__1__21_19vv.m3u", "Krewella"],
  ["HEAVY_ASS_DUBSTEP__1__22_lujz.m3u", "Heavy Ass Dubstep"],
  ["Mistress_Stella__1__23_8572.m3u", "Mistress Stella"],
];

const EXPECTED = {
  "It's Fucking Dubstep": 28,
  Minecraft: 202,
  DEEZER: 815,
  "Best Synthwave": 15,
  "Blegh Nation": 471,
  "Monstercat 1-30": 795,
  Excision: 56,
  Krewella: 25,
  "Heavy Ass Dubstep": 113,
  "Mistress Stella": 4,
};

const playlists = [];
let total = 0;
for (const [file, name] of FILES) {
  const text = readFileSync(join(dir, file), "utf8");
  const songs = parseM3u(text);
  const expected = EXPECTED[name];
  if (songs.length !== expected) {
    console.error(`FAIL ${name}: parsed ${songs.length} songs, expected ${expected} (${file})`);
    process.exit(1);
  }
  total += songs.length;
  playlists.push({ name, songs });
  console.log(`${name}: ${songs.length}`);
}
console.log(`total: ${total} (expected 2524)`);
if (total !== 2524) {
  console.error("FAIL total is not 2524");
  process.exit(1);
}

const out = `// GENERATED — do not edit by hand. Regenerate with:
//   bun scripts/gen-m3u-seed.mjs
// Source: Anthony's 10 .m3u files (2026-12-01), 2,524 songs. Each entry
// keeps the exact .m3u line as \`path\` so export round-trips; title /
// artist are split from the file name by client/src/music/m3u.ts.
// The files are lists of songs on his device, not the music itself —
// playback is Deezer 30-second previews (see MusicHub).
import type { M3uPlaylist } from "./m3u";

export const M3U_SEED: M3uPlaylist[] = ${JSON.stringify(playlists, null, 2)};
`;
writeFileSync(join(root, "client", "src", "music", "m3uSeed.ts"), out);
console.log(`wrote client/src/music/m3uSeed.ts (${out.length} bytes)`);
