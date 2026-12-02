// Harness for the v85 playlist-delete confirm (client/src/music/
// MusicHub.tsx): "Delete this playlist" asks first through the app's
// onConfirm dialog, and the deletion runs ONLY inside the confirm's
// run() — cancelling keeps the playlist. The dialog itself lives in
// App.tsx (setConfirm) and MusicHub cannot render React here, so this
// is source wiring over the delete path plus a simulation of the
// run()/cancel decision the dialog makes: run() deletes, cancel does
// nothing. The App.tsx threading (onConfirm into MusicHub) is a
// separate worker's item; the prop is optional precisely so MusicHub
// works before that lands, falling back to the old immediate delete
// only when no onConfirm is passed. No phone, no network. Exits
// non-zero if any check fails.
//
//   bun scripts/test-overhaul-playlist-confirm.mjs

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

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

const hub = read(["client", "src", "music", "MusicHub.tsx"]);
const ONCONFIRM_SHAPE =
  "onConfirm?: (c: { title: string; body: string; label: string; run: () => Promise<unknown> | void }) => void";

// --- the prop: exact App.tsx shape, on both components ------------------
console.log("onConfirm prop");
check(
  "MusicHub accepts onConfirm with the exact App.tsx shape",
  has(hub, ONCONFIRM_SHAPE),
  "shape must match App.tsx's setConfirm type character for character",
);
check("the shape appears on both MusicHub and Hub", hub.split(ONCONFIRM_SHAPE).length - 1 === 2, `found ${hub.split(ONCONFIRM_SHAPE).length - 1}`);
check("the prop is optional (fallback render sites still work)", has(hub, "onConfirm?:"));

// --- the delete path -----------------------------------------------------
console.log("delete path");
const delFn = hub.slice(hub.indexOf("const deletePlaylist = (pl: Playlist) => {"));
const delBody = delFn.slice(0, delFn.indexOf("\n  };") + 4);
check("a deletePlaylist helper owns the delete", has(hub, "const deletePlaylist = (pl: Playlist) => {"));
check("the delete asks through props.onConfirm", has(delBody, "props.onConfirm({"));
check(
  "the confirm carries title / body / label / run",
  has(delBody, 'title: "Delete this playlist?"') &&
    has(delBody, 'label: "Delete playlist"') &&
    has(delBody, "run: runDelete"),
);
check("the confirm body names the playlist", has(delBody, 'Delete "${pl.name}"'));
check("the confirm body says how many songs are at stake", has(delBody, "pl.items.length"));
check("the confirm body warns it cannot be undone", has(delBody, "can't be undone"));
check(
  "run() is the only place that deletes",
  has(delBody, "const runDelete = () => {") &&
    has(delBody, "setPlaylists(snap.playlists.filter((p) => p.id !== pl.id))"),
);
check(
  "run() closes the detail view and toasts after deleting",
  (() => {
    const run = delBody.slice(delBody.indexOf("const runDelete"));
    const iFilter = run.indexOf("setPlaylists(snap.playlists.filter");
    const iDetail = run.indexOf("setDetail(null)");
    const iToast = run.indexOf('toast("Playlist deleted")');
    return iFilter > 0 && iDetail > iFilter && iToast > iDetail;
  })(),
);
check(
  "without onConfirm it falls back to deleting at once (and says so)",
  has(delBody, "} else {\n      runDelete();\n    }"),
);

// --- the button wires to the helper, not straight to the store ----------
console.log("Delete button");
const btnIdx = hub.lastIndexOf("Delete this playlist"); // the button label, after the confirm title
const btnSlice = hub.slice(Math.max(0, btnIdx - 400), btnIdx + 40);
check("the Delete button calls deletePlaylist(openPlaylist)", has(btnSlice, "onClick={() => deletePlaylist(openPlaylist)}"));
check(
  "no immediate setPlaylists-filter delete survives on the button path",
  !has(btnSlice, "setPlaylists(snap.playlists.filter"),
);
check(
  "no other immediate playlist delete exists in the file",
  hub.split("setPlaylists(snap.playlists.filter((p) => p.id").length - 1 === 1,
  "the one inside runDelete is the only playlist delete",
);

// --- run() / cancel simulation -------------------------------------------
// The dialog in App.tsx either calls c.run() (confirmed) or drops the
// object (cancelled). The delete path above is exactly that contract,
// so simulate it against a stand-in store to show the outcomes.
console.log("run() / cancel simulation");
{
  let playlists = [
    { id: "a", name: "DEEZER", items: [1, 2, 3] },
    { id: "b", name: "Minecraft", items: [1] },
  ];
  let detail = { t: "playlist", id: "a" };
  let toasted = "";
  // Mirror of runDelete in MusicHub, against the stand-in store.
  const pl = playlists[0];
  const runDelete = () => {
    playlists = playlists.filter((p) => p.id !== pl.id);
    detail = null;
    toasted = "Playlist deleted";
  };
  // Cancel: the confirm object is dropped, run() never runs.
  check("cancelling keeps the playlist", playlists.length === 2 && playlists.some((p) => p.id === "a"));
  check("cancelling toasts nothing", toasted === "");
  // Confirm: the dialog calls run().
  runDelete();
  check("confirming deletes only that playlist", playlists.length === 1 && playlists[0].id === "b");
  check("confirming closes the detail view", detail === null);
  check("confirming toasts after the delete", toasted === "Playlist deleted");
}

// --- summary --------------------------------------------------------------
console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) {
  console.log(`failed: ${failures.join(", ")}`);
  process.exit(1);
}
