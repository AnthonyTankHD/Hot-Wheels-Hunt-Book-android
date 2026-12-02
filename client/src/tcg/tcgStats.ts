// Hot Wheels TCG — card stats and rarity (Phase 1).
//
// THE PLAN'S RULE, MADE CONCRETE
// The design plan says stat values are "assigned per casting when the
// card set is built, using the car's type, series, and real-world
// counterpart as the guide" and that "the same casting always has the
// same base stats, so a trade is a fair, known thing — rarity frame is
// what changes the power." It gives no numeric scale or per-car table,
// so this module is the starting rule, built only from what the app
// already knows about each car (name, tag codes, details):
//
//   1. Scale is 10–99 per stat.
//   2. Base: a deterministic hash of the car key seeds each stat in a
//      30–70 band — the same casting always rolls the same base stats.
//   3. Archetype: keywords in the name/details push one stat +12
//      (drag/F1 = Speed, stunt/loop/drift = Stunts, truck/off-road =
//      Durability, rally/circuit = Control; Fantasy castings +8 Stunts).
//      One +12 per archetype at most, so a name never stacks itself.
//   4. Rarity boost, exactly as the plan words it: rare (Treasure Hunt)
//      gets a stat boost (+8 to every stat), legendary (Super Treasure
//      Hunt) gets the biggest stats (+15 to every stat). Clamped 10–99.
//
// These are STARTING values, not final — the plan flags all numbers as
// tunable in testing. Nothing here invents a new system; it is the
// plan's stated rule with the numbers filled in so the binder can ship.

export type TcgRarity = "common" | "rare" | "legendary";

export interface TcgStats {
  speed: number;
  stunts: number;
  durability: number;
  control: number;
}

export interface TcgCarLike {
  k: string;
  n: string;
  t: string;
  x?: string;
}

export interface TcgStateLike {
  owned?: boolean;
  isTh?: boolean;
  isSth?: boolean;
  count?: number;
}

/** Rarity follows the real car: Mainline = common, Treasure Hunt = rare,
 *  Super Treasure Hunt = legendary. STH is the catalog S tag or a state
 *  flag, exactly like the sidebar counts; TH is a state flag. */
export function tcgRarity(car: TcgCarLike, state?: TcgStateLike): TcgRarity {
  if (car.t.includes("S") || state?.isSth) return "legendary";
  if (state?.isTh) return "rare";
  return "common";
}

export function tcgRarityLabel(rarity: TcgRarity): string {
  return rarity === "legendary" ? "★ Legendary" : rarity === "rare" ? "Rare" : "Common";
}

/** FNV-1a hash: small, stable, and the same in every browser. */
function fnv1a(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
}

const clamp = (v: number): number => Math.max(10, Math.min(99, Math.round(v)));

// Keyword families: [stat, ...needles]. Needles match against the
// lower-cased "name + details" string; one +12 per stat at most.
const ARCHETYPES: [keyof TcgStats, string[]][] = [
  ["speed", ["drag", "f1", "formula", "land speed", "jet", "rocket", "nitro", "mach", "velocity", "supersonic", "top speed", "speedster"]],
  ["stunts", ["stunt", "loop", "jump", "drift", "ramp", "flip", "wheelie", "track star", "motorcycle", "freestyle", "airborne"]],
  ["durability", ["truck", "off-road", "off road", "baja", "4x4", "monster", "tank", "hauler", "pickup", "tow ", "armored", "tractor", "rig", "van"]],
  ["control", ["rally", "circuit", "precision", "grand tour", "chase", "pursuit", "roadster", "canyon", "apex", "slalom"]],
];

export function tcgStats(car: TcgCarLike, state?: TcgStateLike): TcgStats {
  const seed = fnv1a(car.k);
  const stats: TcgStats = {
    speed: 30 + (seed % 41),
    stunts: 30 + ((seed >>> 8) % 41),
    durability: 30 + ((seed >>> 16) % 41),
    control: 30 + ((seed >>> 24) % 41),
  };
  const hay = `${car.n} ${car.x ?? ""}`.toLowerCase();
  for (const [stat, needles] of ARCHETYPES) {
    if (needles.some((n) => hay.includes(n))) stats[stat] += 12;
  }
  // Fantasy castings are stunt machines by nature.
  if (car.t.includes("F")) stats.stunts += 8;
  // Rarity boost: rare gets a stat boost, legendary gets the biggest stats.
  const rarity = tcgRarity(car, state);
  const boost = rarity === "legendary" ? 15 : rarity === "rare" ? 8 : 0;
  return {
    speed: clamp(stats.speed + boost),
    stunts: clamp(stats.stunts + boost),
    durability: clamp(stats.durability + boost),
    control: clamp(stats.control + boost),
  };
}

/** Deck caps from the plan's fairness rules. */
export const TCG_DECK_SIZE = 6;
export const TCG_MAX_LEGENDARY = 2;
export const TCG_MAX_RARE = 4;

/** Anthony's all-time Top 10, for the binder showcase strip. */
export const TCG_TOP_10 = [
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
];

/** Name lookup that ignores case, spaces and punctuation, so
 *  "Revenger S/T" finds the car whatever its key derivation did. */
export function normalizeName(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]/g, "");
}
