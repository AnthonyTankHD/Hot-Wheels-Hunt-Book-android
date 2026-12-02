// Hot Wheels TCG — Phase 1: card binder + deck builder.
//
// Every catalog car is a card. Marking a car owned unlocks its card;
// unowned cards show locked. Rarity follows the real car (Mainline
// common, Treasure Hunt rare, Super Treasure Hunt legendary). The deck
// builder enforces the plan's fairness caps (max 2 legendary, 4 rare
// per deck of 6). No battles, packs, or trading here — those are
// Phases 2–4.

import { useEffect, useMemo, useState } from "react";
import "./tcg.css";
import { tcgArtFor } from "./tcgArt";
import {
  TCG_DECK_SIZE,
  TCG_MAX_LEGENDARY,
  TCG_MAX_RARE,
  TCG_TOP_10,
  normalizeName,
  tcgRarity,
  tcgRarityLabel,
  tcgStats,
  type TcgCarLike,
  type TcgRarity,
  type TcgStateLike,
  type TcgStats,
} from "./tcgStats";
import {
  addToDeck,
  canAddToDeck,
  deckCount,
  deckHas,
  deckKeys,
  emptyDeck,
  loadTcgDeck,
  makeActive,
  removeFromDeck,
  saveTcgDeck,
  type TcgDeck,
} from "./tcgStore";

export interface TcgPhotoLike {
  url?: string | null;
  thumbUrl?: string | null;
}

export interface TcgViewProps {
  all: TcgCarLike[];
  stateMap: Map<string, TcgStateLike>;
  photosByCar: Map<string, TcgPhotoLike[]>;
  onToast: (msg: string) => void;
  onOpenCar: (key: string) => void;
}

const PAGE_SIZE = 48;

/** Art for a card: pulled site photo first, then the owner's own
 *  Hunt Book cover photo, then nothing (placeholder). */
function cardArt(
  carKey: string,
  photosByCar: Map<string, TcgPhotoLike[]>,
): string | null {
  const site = tcgArtFor(carKey);
  if (site) return site;
  const photos = photosByCar.get(carKey);
  const cover = photos?.[0];
  return cover?.thumbUrl ?? cover?.url ?? null;
}

function initials(name: string): string {
  const words = name.replace(/[^A-Za-z0-9 ]/g, "").split(" ").filter(Boolean);
  return (words[0]?.[0] ?? "?") + (words[1]?.[0] ?? "");
}

function StatBars({ stats, gold }: { stats: TcgStats; gold?: boolean }) {
  const rows: [string, number][] = [
    ["Speed", stats.speed],
    ["Stunts", stats.stunts],
    ["Durability", stats.durability],
    ["Control", stats.control],
  ];
  return (
    <div>
      {rows.map(([label, value]) => (
        <div className="tcg-stat-row" key={label}>
          <b>{label}</b>
          <span className="tcg-bar">
            <i className={gold ? "gold" : ""} style={{ width: `${value}%` }} />
          </span>
          <span>{value}</span>
        </div>
      ))}
    </div>
  );
}

function CardTile(props: {
  car: TcgCarLike;
  state?: TcgStateLike;
  art: string | null;
  inDeck: boolean;
  onSelect: () => void;
}) {
  const { car, state, art, inDeck, onSelect } = props;
  const owned = Boolean(state?.owned);
  const rarity = tcgRarity(car, state);
  return (
    <button
      type="button"
      className={`tcg-card rarity-${rarity}${owned ? "" : " locked"}`}
      onClick={onSelect}
      aria-label={`${car.n}, ${tcgRarityLabel(rarity)}${owned ? "" : ", locked"}`}
    >
      <span className="tcg-art">
        {art ? (
          <img src={art} alt="" loading="lazy" decoding="async" />
        ) : (
          <span className="tcg-noart">{owned ? initials(car.n) : "?"}</span>
        )}
        <span className="tcg-rarity-tag">
          {rarity === "legendary" ? "★ STH" : rarity === "rare" ? "TH" : "COMMON"}
        </span>
        {inDeck && <span className="tcg-in-deck">✓ DECK</span>}
        {!owned && (
          <span className="tcg-lock">
            🔒<small>Locked</small>
          </span>
        )}
      </span>
      <span className="tcg-name">{car.n}</span>
      <span className="tcg-sub">
        {owned ? (state?.count && state.count > 1 ? `${state.count} copies` : "Owned") : "Not owned yet"}
      </span>
    </button>
  );
}

export function TcgView(props: TcgViewProps) {
  const { all, stateMap, photosByCar, onToast, onOpenCar } = props;
  const [section, setSection] = useState<"binder" | "deck">("binder");
  const [query, setQuery] = useState("");
  const [ownFilter, setOwnFilter] = useState<"all" | "owned" | "locked">("all");
  const [rarityFilter, setRarityFilter] = useState<"all" | TcgRarity>("all");
  const [sort, setSort] = useState<"az" | "owned" | "strong">("az");
  const [page, setPage] = useState(0);
  const [selected, setSelected] = useState<TcgCarLike | null>(null);
  const [deck, setDeck] = useState<TcgDeck>(() => loadTcgDeck());
  const [deckError, setDeckError] = useState<string | null>(null);
  const [deckQuery, setDeckQuery] = useState("");

  useEffect(() => {
    saveTcgDeck(deck);
  }, [deck]);

  const byKey = useMemo(() => new Map(all.map((c) => [c.k, c])), [all]);

  const rarityOf = (key: string): TcgRarity => {
    const car = byKey.get(key);
    return car ? tcgRarity(car, stateMap.get(key)) : "common";
  };

  const ownedCount = useMemo(
    () => all.filter((c) => stateMap.get(c.k)?.owned).length,
    [all, stateMap],
  );

  const showcase = useMemo(() => {
    const byName = new Map(all.map((c) => [normalizeName(c.n), c]));
    return TCG_TOP_10.map((name) => byName.get(normalizeName(name))).filter(
      (c): c is TcgCarLike => c !== undefined,
    );
  }, [all]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    let list = all.filter((c) => {
      const st = stateMap.get(c.k);
      if (ownFilter === "owned" && !st?.owned) return false;
      if (ownFilter === "locked" && st?.owned) return false;
      if (rarityFilter !== "all" && tcgRarity(c, st) !== rarityFilter) return false;
      if (q) {
        const hay = `${c.n} ${c.x ?? ""} ${c.k}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    if (sort === "owned") {
      list = [...list].sort(
        (a, b) =>
          Number(stateMap.get(b.k)?.owned ?? false) - Number(stateMap.get(a.k)?.owned ?? false) ||
          a.n.localeCompare(b.n),
      );
    } else if (sort === "strong") {
      const power = (c: TcgCarLike) => {
        const s = tcgStats(c, stateMap.get(c.k));
        return s.speed + s.stunts + s.durability + s.control;
      };
      list = [...list].sort((a, b) => power(b) - power(a));
    }
    return list;
  }, [all, stateMap, query, ownFilter, rarityFilter, sort]);

  const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const safePage = Math.min(page, pageCount - 1);
  const pageCards = filtered.slice(safePage * PAGE_SIZE, safePage * PAGE_SIZE + PAGE_SIZE);

  const resetPage = () => setPage(0);

  const deckRarities = deckKeys(deck).map(rarityOf);
  const deckLegendary = deckRarities.filter((r) => r === "legendary").length;
  const deckRare = deckRarities.filter((r) => r === "rare").length;

  const tryAdd = (car: TcgCarLike) => {
    const st = stateMap.get(car.k);
    const check = canAddToDeck(deck, car.k, tcgRarity(car, st), Boolean(st?.owned), rarityOf);
    if (!check.ok) {
      setDeckError(check.reason);
      onToast(check.reason);
      return;
    }
    setDeckError(null);
    setDeck(addToDeck(deck, car.k));
  };

  const deckPicker = useMemo(() => {
    const q = deckQuery.trim().toLowerCase();
    return all
      .filter((c) => stateMap.get(c.k)?.owned)
      .filter((c) => {
        if (!q) return true;
        return `${c.n} ${c.x ?? ""}`.toLowerCase().includes(q);
      })
      .sort((a, b) => a.n.localeCompare(b.n));
  }, [all, stateMap, deckQuery]);

  const selectedState = selected ? stateMap.get(selected.k) : undefined;
  const selectedStats = selected ? tcgStats(selected, selectedState) : null;
  const selectedRarity = selected ? tcgRarity(selected, selectedState) : "common";
  const selectedInDeck = selected ? deckHas(deck, selected.k) : false;

  return (
    <div className="tcg-wrap">
      <div className="tcg-head">
        <h2>🃏 Hot Wheels TCG</h2>
        <p>
          Every car is a card. Mark a car owned and its card unlocks — your
          shelf is your card pool. Battles, packs and trading come in later
          phases; Phase 1 is your binder and your deck.
        </p>
        <div className="tcg-counts">
          <span className="tcg-pill">{ownedCount} / {all.length} cards unlocked</span>
          <span className="tcg-pill">Deck: {deckCount(deck)} / {TCG_DECK_SIZE}</span>
          <span className="tcg-pill">★ {deckLegendary} / {TCG_MAX_LEGENDARY} legendary</span>
          <span className="tcg-pill">TH {deckRare} / {TCG_MAX_RARE} rare</span>
        </div>
      </div>

      <div className="tcg-tabs" role="tablist" aria-label="Card game sections">
        <button type="button" className={`tcg-tab${section === "binder" ? " on" : ""}`} onClick={() => setSection("binder")}>
          📇 Card Binder
        </button>
        <button type="button" className={`tcg-tab${section === "deck" ? " on" : ""}`} onClick={() => setSection("deck")}>
          🃏 Deck Builder ({deckCount(deck)}/{TCG_DECK_SIZE})
        </button>
      </div>

      {section === "binder" && (
        <>
          {showcase.length > 0 && (
            <div className="tcg-showcase">
              <h3>🔥 Your Top 10 — front and center</h3>
              <div className="tcg-showcase-row">
                {showcase.map((car) => (
                  <CardTile
                    key={car.k}
                    car={car}
                    state={stateMap.get(car.k)}
                    art={cardArt(car.k, photosByCar)}
                    inDeck={deckHas(deck, car.k)}
                    onSelect={() => setSelected(car)}
                  />
                ))}
              </div>
            </div>
          )}

          <div className="tcg-tools">
            <input
              className="tcg-search"
              type="search"
              placeholder="Search cards…"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                resetPage();
              }}
              aria-label="Search cards"
            />
            <div className="tcg-chip-row">
              {(["all", "owned", "locked"] as const).map((f) => (
                <button
                  key={f}
                  type="button"
                  className={`tcg-chip${ownFilter === f ? " on" : ""}`}
                  onClick={() => {
                    setOwnFilter(f);
                    resetPage();
                  }}
                >
                  {f === "all" ? "All cards" : f === "owned" ? "Unlocked" : "Locked"}
                </button>
              ))}
              {(["all", "common", "rare", "legendary"] as const).map((r) => (
                <button
                  key={r}
                  type="button"
                  className={`tcg-chip${rarityFilter === r ? " on" : ""}`}
                  onClick={() => {
                    setRarityFilter(r);
                    resetPage();
                  }}
                >
                  {r === "all" ? "Any rarity" : r === "legendary" ? "★ Legendary" : r === "rare" ? "Rare" : "Common"}
                </button>
              ))}
              {(["az", "owned", "strong"] as const).map((s) => (
                <button
                  key={s}
                  type="button"
                  className={`tcg-chip${sort === s ? " on" : ""}`}
                  onClick={() => setSort(s)}
                >
                  {s === "az" ? "A–Z" : s === "owned" ? "Owned first" : "Strongest first"}
                </button>
              ))}
            </div>
            <span className="tcg-result">
              {filtered.length} card{filtered.length === 1 ? "" : "s"}
              {query || ownFilter !== "all" || rarityFilter !== "all" ? " match" : ""}
            </span>
          </div>

          <div className="tcg-grid">
            {pageCards.map((car) => (
              <CardTile
                key={car.k}
                car={car}
                state={stateMap.get(car.k)}
                art={cardArt(car.k, photosByCar)}
                inDeck={deckHas(deck, car.k)}
                onSelect={() => setSelected(car)}
              />
            ))}
          </div>

          <div className="tcg-pager">
            <button type="button" className="tcg-page-btn" disabled={safePage <= 0} onClick={() => setPage(safePage - 1)}>
              ← Prev
            </button>
            <span className="tcg-page-info">
              Page {safePage + 1} of {pageCount}
            </span>
            <button
              type="button"
              className="tcg-page-btn"
              disabled={safePage >= pageCount - 1}
              onClick={() => setPage(safePage + 1)}
            >
              Next →
            </button>
          </div>
        </>
      )}

      {section === "deck" && (
        <>
          <div className="tcg-head">
            <h2>Your deck — {deckCount(deck)} / {TCG_DECK_SIZE}</h2>
            <p>
              One car starts active, the rest wait on the bench. Tap a slot to
              see that card. A deck can hold at most {TCG_MAX_LEGENDARY} legendary
              and {TCG_MAX_RARE} rare cards.
            </p>
          </div>

          {deckError && <div className="tcg-err" role="alert">{deckError}</div>}

          <div className="tcg-deck-slots">
            {Array.from({ length: TCG_DECK_SIZE }, (_, i) => {
              const key = i === 0 ? deck.active : deck.bench[i - 1];
              const car = key ? byKey.get(key) : undefined;
              const isActive = i === 0;
              if (!car) {
                return (
                  <div className={`tcg-slot${isActive ? " active-slot" : ""}`} key={i}>
                    <span className="tcg-slot-empty">{isActive ? "★" : "＋"}</span>
                    <span className="tcg-slot-tag">{isActive ? "ACTIVE — empty" : "Bench — empty"}</span>
                    <span className="tcg-slot-hint">Pick a card below</span>
                  </div>
                );
              }
              const art = cardArt(car.k, photosByCar);
              const rarity = tcgRarity(car, stateMap.get(car.k));
              return (
                <div
                  className={`tcg-slot filled${isActive ? " active-slot" : ""}`}
                  key={car.k}
                  onClick={() => setSelected(car)}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") setSelected(car);
                  }}
                >
                  {art ? <img src={art} alt="" loading="lazy" /> : <span className="tcg-slot-empty">🔥</span>}
                  <span className="tcg-slot-name">{car.n}</span>
                  <span className="tcg-slot-tag">
                    {isActive ? "★ ACTIVE" : "BENCH"} · {rarity === "legendary" ? "★ STH" : rarity === "rare" ? "TH" : "COMMON"}
                  </span>
                </div>
              );
            })}
          </div>

          <div className="tcg-deck-actions">
            <button
              type="button"
              className="tcg-btn"
              disabled={deckCount(deck) === 0}
              onClick={() => {
                setDeck(emptyDeck());
                setDeckError(null);
                onToast("Deck cleared.");
              }}
            >
              Clear deck
            </button>
            <span className="tcg-note">
              Your deck saves on this device automatically. Battles arrive in
              Phase 2 — for now, build the deck.
            </span>
          </div>

          <div className="tcg-tools">
            <input
              className="tcg-search"
              type="search"
              placeholder="Search your unlocked cards…"
              value={deckQuery}
              onChange={(e) => setDeckQuery(e.target.value)}
              aria-label="Search your unlocked cards"
            />
            <span className="tcg-result">{deckPicker.length} unlocked cards to pick from</span>
          </div>

          <div className="tcg-grid">
            {deckPicker.slice(0, 48).map((car) => {
              const inDeck = deckHas(deck, car.k);
              return (
                <div key={car.k} style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                  <CardTile
                    car={car}
                    state={stateMap.get(car.k)}
                    art={cardArt(car.k, photosByCar)}
                    inDeck={inDeck}
                    onSelect={() => setSelected(car)}
                  />
                  <button
                    type="button"
                    className="tcg-btn primary"
                    disabled={inDeck}
                    onClick={() => tryAdd(car)}
                  >
                    {inDeck ? "✓ In deck" : "＋ Add to deck"}
                  </button>
                </div>
              );
            })}
          </div>
          {deckPicker.length > 48 && (
            <span className="tcg-result">Showing the first 48 — search to narrow it down.</span>
          )}
        </>
      )}

      {selected && selectedStats && (
        <div
          className="tcg-sheet-backdrop"
          onClick={() => setSelected(null)}
          role="dialog"
          aria-modal="true"
          aria-label={`${selected.n} card details`}
        >
          <div className="tcg-sheet" onClick={(e) => e.stopPropagation()}>
            <div className="tcg-sheet-art">
              {cardArt(selected.k, photosByCar) ? (
                <img src={cardArt(selected.k, photosByCar) ?? ""} alt={selected.n} />
              ) : (
                <span className="tcg-noart">{selectedState?.owned ? initials(selected.n) : "?"}</span>
              )}
            </div>
            <h3>{selected.n}</h3>
            <div className="tcg-sheet-sub">
              <span className="tcg-pill">{tcgRarityLabel(selectedRarity)}</span>{" "}
              {selectedState?.owned
                ? `Owned${selectedState.count && selectedState.count > 1 ? ` · ${selectedState.count} copies` : ""}`
                : "🔒 Locked — mark the car owned to unlock this card"}
              {selected.x ? ` · ${selected.x}` : ""}
            </div>
            <div className="tcg-stats">
              <StatBars stats={selectedStats} gold={selectedRarity === "legendary"} />
            </div>
            <p className="tcg-note">
              {selectedRarity === "legendary"
                ? "Super Treasure Hunt — the gold frame, the biggest stats. Your chase card."
                : selectedRarity === "rare"
                  ? "Treasure Hunt — flame frame with a stat boost over the common version."
                  : "Mainline common — the backbone of every deck."}
            </p>
            <div className="tcg-sheet-btns">
              {selectedInDeck ? (
                <>
                  <button
                    type="button"
                    className="tcg-btn primary"
                    disabled={deck.active === selected.k}
                    onClick={() => {
                      setDeck(makeActive(deck, selected.k));
                      onToast(`${selected.n} is active now.`);
                    }}
                  >
                    ★ Make active
                  </button>
                  <button
                    type="button"
                    className="tcg-btn"
                    onClick={() => {
                      setDeck(removeFromDeck(deck, selected.k));
                      onToast(`${selected.n} removed from your deck.`);
                    }}
                  >
                    Remove from deck
                  </button>
                </>
              ) : (
                <button type="button" className="tcg-btn primary" onClick={() => tryAdd(selected)}>
                  ＋ Add to deck
                </button>
              )}
              <button type="button" className="tcg-btn" onClick={() => onOpenCar(selected.k)}>
                Open in Cars →
              </button>
              <button type="button" className="tcg-btn" onClick={() => setSelected(null)}>
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
