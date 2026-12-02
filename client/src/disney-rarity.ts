// Disney Pixar Cars rarity (v79): Chase / Super Chase / Scavenger Hunt.
//
// Disney Pixar Cars have NO Treasure Hunt. Their rarity system is:
//   Chase — since 2008, at most 20,000 units, a one-time release never
//     re-released as Mainline (the Cars equivalent of a Treasure Hunt);
//   Super Chase — since 2011, at most 4,000 units, the rarest (the
//     equivalent of a Super Treasure Hunt);
//   Scavenger Hunt series — 2018–2020, 24 releases, special finishes
//     such as metallic paint or synthetic rubber tires.
//
// The marks are OWNERSHIP marks, like TH/STH: they go on cars Anthony
// owns, with the same owned-plus-photo rule. They are never pre-marked
// and never seeded — he owns 0 Disney cars, so every count starts 0/—.
// Marking one awards no points.
//
// Totals come from the catalog, not from hard-coded numbers:
//   Chase — the Disney entries whose details carry a "· Chase" segment
//     (34 in the 360-car import, counted live here);
//   Super Chase / Scavenger Hunt — the catalog records neither, so the
//     totals come from the one car that is both: Sgt. Highgear, the
//     2018 DXV90 Deluxe release (Disney•Pixar CARS Wiki), keyed here
//     so the totals stay data-driven (1 and 1) instead of literals.

import { CATALOG } from "./catalog";

export type DisneyRarity = "chase" | "superChase" | "scavenger";

/** Guard toast when a Disney rarity mark is attempted on a car that is
 *  not owned, or owned without a photo of the casting. */
export const DISNEY_RARITY_GUARD_TOAST =
  "Mark it owned first — Chase marks go on cars you own, with a photo of the casting";

/**
 * The only Super Chase car in the book, and the only Scavenger Hunt
 * car: Sgt. Highgear (key dccars2dsgthighgear), Cars 2 Deluxe, first
 * release 2018_DXV90 Mainline. The catalog carries no "Super Chase"
 * or "Scavenger" text for it, so the key list — not a hard-coded
 * total — is what makes the 0/1 counts real.
 */
export const SUPER_CHASE_KEYS: readonly string[] = ["dccars2dsgthighgear"];
export const SCAVENGER_HUNT_KEYS: readonly string[] = ["dccars2dsgthighgear"];

/** A Disney car whose details carry a "· Chase" segment is a Chase release. */
export function isDisneyChaseCar(car: { t: string; x?: string }): boolean {
  return car.t.includes("C") && (car.x ?? "").includes("· Chase");
}

/** Eligible totals for the three rarities, counted from the catalog:
 *  Chase 34, Super Chase 1, Scavenger Hunt 1. */
export function disneyRarityTotals(): { chase: number; superChase: number; scavenger: number } {
  const chase = CATALOG.filter((c) => isDisneyChaseCar(c)).length;
  const inCatalog = (key: string) => CATALOG.some((c) => c.k === key);
  const superChase = SUPER_CHASE_KEYS.filter(inCatalog).length;
  const scavenger = SCAVENGER_HUNT_KEYS.filter(inCatalog).length;
  return { chase, superChase, scavenger };
}

/** The owned-plus-photo rule, shared by the car sheet and the tile
 *  toggle: a Disney rarity mark only goes on a car that is owned AND
 *  has a photo of the casting. */
export function canMarkDisneyRarity(owned: boolean, hasPhoto: boolean): boolean {
  return owned && hasPhoto;
}

/** Chip label + CSS class per rarity, in the TH/STH chip style:
 *  Chase red, Super Chase gold, Scavenger Hunt teal. */
export const DISNEY_RARITY_META: Record<DisneyRarity, { label: string; cls: string }> = {
  chase: { label: "CHASE", cls: "tag-chase" },
  superChase: { label: "SUPER CHASE", cls: "tag-superchase" },
  scavenger: { label: "SCAVENGER HUNT", cls: "tag-scavenger" },
};

/** The rarity chips a car state row carries (at most one — the marks
 *  are mutually exclusive, enforced in setCarState — but every set
 *  flag renders, so a stale row can never hide a mark). */
export function disneyRarityChips(state: {
  isChase?: boolean;
  isSuperChase?: boolean;
  isScavenger?: boolean;
}): { kind: DisneyRarity; label: string; cls: string }[] {
  const out: { kind: DisneyRarity; label: string; cls: string }[] = [];
  if (state.isChase) out.push({ kind: "chase", ...DISNEY_RARITY_META.chase });
  if (state.isSuperChase) out.push({ kind: "superChase", ...DISNEY_RARITY_META.superChase });
  if (state.isScavenger) out.push({ kind: "scavenger", ...DISNEY_RARITY_META.scavenger });
  return out;
}
