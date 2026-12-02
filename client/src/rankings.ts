// Editable rankings (v71): Anthony's Top 10, honorable mentions and
// personal favorite are the DEFAULT every fresh install starts with;
// anyone who downloads the app can make the list their own from the
// Rankings view ("Edit my rankings"). Rankings are stored by car NAME
// (not key) and resolve against the live catalog + custom list at
// render time, the same way the read view always resolved them — so a
// ranked car that is not in the catalog yet still keeps its rank with
// a "Not in the catalog yet" note, and nothing is invented.
// Pure functions only — no React, no storage — so the harness
// (scripts/test-rankings.mjs) can exercise them directly. The server
// (server/src/actions.ts) keeps its own matching copy of the defaults
// and the normalize rules for the stored "rankings" meta row; keep the
// two in sync when either changes.

export interface Rankings {
  /** Ten positional slots, 1–10. null = an empty slot ("Tap to pick a car"). */
  top10: (string | null)[];
  /** At most 5, never duplicating the Top 10 or each other. */
  honorable: string[];
  /** Any car, ranked or not. */
  favorite: string;
}

export const DEFAULT_RANKINGS: Rankings = {
  top10: [
    "FusionBusta",
    "24 Ours",
    "16 Angels",
    "Phantom Racer",
    "Sharkruiser",
    "Custom Otto",
    "Street Creeper",
    "Revenger S/T",
    "Twin Mill",
    "Power Rocket",
  ],
  honorable: ["Croc Rod", "Mad Manga", "Rocket Fire", "Splittin' Image II", "Raijin Express"],
  favorite: "Legendary Bone Shaker",
};

export function squashRankName(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, "");
}

// Normalizes a stored or incoming rankings value: the Top 10 is padded
// to 10 slots (null = empty), exact duplicates are dropped (the later
// slot is emptied), honorable mentions are capped at 5 with no
// duplicates of the Top 10 or each other, and an empty favorite falls
// back to the default. No value at all (or garbage) means the default
// list — while a real value with empty slots stays empty, so clearing
// every slot is a choice that sticks.
export function normalizeRankings(input: Partial<Rankings> | null | undefined): Rankings {
  if (input === null || input === undefined || typeof input !== "object" || Array.isArray(input)) {
    return {
      top10: [...DEFAULT_RANKINGS.top10],
      honorable: [...DEFAULT_RANKINGS.honorable],
      favorite: DEFAULT_RANKINGS.favorite,
    };
  }
  const raw = input;
  const top10: (string | null)[] = [];
  const seen = new Set<string>();
  const rawTop = Array.isArray(raw.top10) ? raw.top10 : [];
  for (const name of rawTop) {
    if (top10.length >= 10) break;
    if (typeof name !== "string" || name.trim() === "") {
      top10.push(null);
      continue;
    }
    const clean = name.trim();
    const sq = squashRankName(clean);
    if (seen.has(sq)) {
      top10.push(null);
      continue;
    }
    seen.add(sq);
    top10.push(clean);
  }
  while (top10.length < 10) top10.push(null);
  const honorable: string[] = [];
  const rawHm = Array.isArray(raw.honorable) ? raw.honorable : [];
  for (const name of rawHm) {
    if (honorable.length >= 5) break;
    if (typeof name !== "string" || name.trim() === "") continue;
    const clean = name.trim();
    const sq = squashRankName(clean);
    if (seen.has(sq)) continue;
    seen.add(sq);
    honorable.push(clean);
  }
  const favorite =
    typeof raw.favorite === "string" && raw.favorite.trim() !== ""
      ? raw.favorite.trim()
      : DEFAULT_RANKINGS.favorite;
  return { top10, honorable, favorite };
}

// Picking a car for a Top 10 slot: if the car already holds another
// rank slot, the two slots swap; if it sits in the honorable mentions,
// it moves up (leaving the mentions) and takes the slot; otherwise it
// just takes the slot, replacing whatever was there. Picking the car
// already in this slot changes nothing.
export function pickForTop10(rankings: Rankings, slot: number, name: string): Rankings {
  const clean = name.trim();
  if (clean === "" || slot < 0 || slot > 9) return rankings;
  const sq = squashRankName(clean);
  const top10 = [...rankings.top10];
  const at = top10.findIndex((n) => n !== null && squashRankName(n) === sq);
  if (at === slot) return rankings;
  const honorable = rankings.honorable.filter((n) => squashRankName(n) !== sq);
  if (at >= 0) {
    top10[at] = top10[slot] ?? null;
    top10[slot] = clean;
  } else {
    top10[slot] = clean;
  }
  return { ...rankings, top10, honorable };
}

// Moves a rank slot up (dir -1) or down (dir +1) by swapping with the
// adjacent slot — empty slots swap too. Out-of-range moves do nothing.
export function moveRank(rankings: Rankings, slot: number, dir: -1 | 1): Rankings {
  const other = slot + dir;
  if (slot < 0 || slot > 9 || other < 0 || other > 9) return rankings;
  const top10 = [...rankings.top10];
  const tmp = top10[slot] ?? null;
  top10[slot] = top10[other] ?? null;
  top10[other] = tmp;
  return { ...rankings, top10 };
}

export function clearRankSlot(rankings: Rankings, slot: number): Rankings {
  if (slot < 0 || slot > 9) return rankings;
  const top10 = [...rankings.top10];
  top10[slot] = null;
  return { ...rankings, top10 };
}

// Adds a car to the honorable mentions, or explains plainly why it
// cannot be added: already in the Top 10, already mentioned, or the
// list is full at 5.
export function addHonorable(
  rankings: Rankings,
  name: string,
): { rankings: Rankings; error: string | null } {
  const clean = name.trim();
  if (clean === "") return { rankings, error: null };
  const sq = squashRankName(clean);
  if (rankings.top10.some((n) => n !== null && squashRankName(n) === sq)) {
    return { rankings, error: `"${clean}" is already in your Top 10.` };
  }
  if (rankings.honorable.some((n) => squashRankName(n) === sq)) {
    return { rankings, error: `"${clean}" is already in your honorable mentions.` };
  }
  if (rankings.honorable.length >= 5) {
    return { rankings, error: "You already have 5 honorable mentions — remove one first." };
  }
  return { rankings: { ...rankings, honorable: [...rankings.honorable, clean] }, error: null };
}

export function removeHonorable(rankings: Rankings, index: number): Rankings {
  if (index < 0 || index >= rankings.honorable.length) return rankings;
  return { ...rankings, honorable: rankings.honorable.filter((_, i) => i !== index) };
}

// The favorite can be any car — including one already in the list.
export function setFavorite(rankings: Rankings, name: string): Rankings {
  const clean = name.trim();
  return clean === "" ? rankings : { ...rankings, favorite: clean };
}

// Where a car already sits in the rankings, if anywhere.
export function rankedWhere(rankings: Rankings, name: string): "top10" | "honorable" | null {
  const sq = squashRankName(name);
  if (rankings.top10.some((n) => n !== null && squashRankName(n) === sq)) return "top10";
  if (rankings.honorable.some((n) => squashRankName(n) === sq)) return "honorable";
  return null;
}
