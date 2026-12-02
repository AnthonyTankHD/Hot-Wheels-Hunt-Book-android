// Hot Wheels TCG — deck storage and deck rules (Phase 1).
//
// The deck lives in localStorage, the same pattern the app already
// uses for its own client-side settings (theme, OTA state). One deck:
// one active car + up to five on the bench, six total, exactly as the
// plan's deck of 6 (1 active + bench).

import { TCG_DECK_SIZE, TCG_MAX_LEGENDARY, TCG_MAX_RARE, type TcgRarity } from "./tcgStats";
import { normalizeTcgDeck } from "../local-first-backup";

export interface TcgDeck {
  active: string | null;
  bench: string[];
}

export const TCG_DECK_KEY = "hunt-book-tcg-deck";

export function emptyDeck(): TcgDeck {
  return { active: null, bench: [] };
}

export function deckKeys(deck: TcgDeck): string[] {
  return deck.active ? [deck.active, ...deck.bench] : [...deck.bench];
}

export function deckCount(deck: TcgDeck): number {
  return deckKeys(deck).length;
}

export function deckHas(deck: TcgDeck, carKey: string): boolean {
  return deckKeys(deck).includes(carKey);
}

export function loadTcgDeck(): TcgDeck {
  try {
    const raw = window.localStorage.getItem(TCG_DECK_KEY);
    if (!raw) return emptyDeck();
    const parsed = JSON.parse(raw) as Partial<TcgDeck>;
    const active = typeof parsed.active === "string" ? parsed.active : null;
    const bench = Array.isArray(parsed.bench)
      ? parsed.bench.filter((k): k is string => typeof k === "string")
      : [];
    // Dedupe and cap at the deck size; drop the active key from the bench.
    const keys = [...new Set([active, ...bench].filter((k): k is string => k !== null))].slice(0, TCG_DECK_SIZE);
    return { active: keys[0] ?? null, bench: keys.slice(1) };
  } catch {
    return emptyDeck();
  }
}

export function saveTcgDeck(deck: TcgDeck): void {
  try {
    window.localStorage.setItem(TCG_DECK_KEY, JSON.stringify(deck));
  } catch {
    // Storage full or unavailable (private mode): the deck just won't
    // survive a reload. Nothing else breaks.
  }
}

/**
 * Restores a TCG deck from a backup (v83): validates first and writes
 * nothing when the deck is unusable. Returns false when it refuses.
 */
export function restoreTcgDeck(value: unknown): boolean {
  const deck = normalizeTcgDeck(value);
  if (!deck) return false;
  saveTcgDeck(deck);
  return true;
}

/** Why a card can't join the deck, in plain words for the toast. */
export function canAddToDeck(
  deck: TcgDeck,
  carKey: string,
  rarity: TcgRarity,
  owned: boolean,
  rarityOf: (key: string) => TcgRarity,
): { ok: true } | { ok: false; reason: string } {
  if (!owned) return { ok: false, reason: "That card is still locked — mark the car owned to unlock it." };
  if (deckHas(deck, carKey)) return { ok: false, reason: "That card is already in your deck." };
  if (deckCount(deck) >= TCG_DECK_SIZE) {
    return { ok: false, reason: `Your deck is full — ${TCG_DECK_SIZE} cards max. Remove one first.` };
  }
  const rarities = deckKeys(deck).map(rarityOf);
  if (rarity === "legendary" && rarities.filter((r) => r === "legendary").length >= TCG_MAX_LEGENDARY) {
    return { ok: false, reason: `A deck can hold at most ${TCG_MAX_LEGENDARY} legendary cards.` };
  }
  if (rarity === "rare" && rarities.filter((r) => r === "rare").length >= TCG_MAX_RARE) {
    return { ok: false, reason: `A deck can hold at most ${TCG_MAX_RARE} rare cards.` };
  }
  return { ok: true };
}

export function addToDeck(deck: TcgDeck, carKey: string): TcgDeck {
  if (deckHas(deck, carKey)) return deck;
  if (!deck.active) return { active: carKey, bench: deck.bench };
  if (deck.bench.length >= TCG_DECK_SIZE - 1) return deck;
  return { active: deck.active, bench: [...deck.bench, carKey] };
}

export function removeFromDeck(deck: TcgDeck, carKey: string): TcgDeck {
  if (deck.active === carKey) {
    // The next bench car rolls up to active, like a knockout in battle.
    const [next, ...rest] = deck.bench;
    return { active: next ?? null, bench: rest };
  }
  return { active: deck.active, bench: deck.bench.filter((k) => k !== carKey) };
}

export function makeActive(deck: TcgDeck, carKey: string): TcgDeck {
  if (deck.active === carKey || !deckHas(deck, carKey)) return deck;
  return { active: carKey, bench: [deck.active, ...deck.bench.filter((k) => k !== carKey)].filter((k): k is string => k !== null) };
}
