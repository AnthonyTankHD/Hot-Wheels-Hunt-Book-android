// Game gallery (v82): the games a screenshot can be tagged with, and the
// pure helpers that split the Photo Gallery into its sections.
//
// Two different game lists live here on purpose — they answer different
// questions:
//  - GAME_SCREENSHOT_GAMES is the tag picker for a screenshot Anthony
//    adds himself: the game the shot came from (Unleashed, Beat That!,
//    Toy Box, ...). The tag is optional — a screenshot can stay untagged.
//  - GAME_GALLERY_GAMES is the three games with catalog rosters
//    (Unleashed 1 / 2, Infinite Rush), used by the "Cars in games"
//    view: a physical car shows there when its catalog tags carry that
//    game's code ("1", "2", "R"). DLC cars carry the base game's code
//    too (a U1 DLC car is tagged "1" + "P"), so they count as in the
//    game, exactly like the sidebar tiles count them.
//
// Nothing here touches car data: screenshots are never attached to a
// car, never verify a mark, and never award points — the server actions
// enforce that, these helpers only filter and label.

export const GAME_SCREENSHOT_GAMES = [
  { code: "unleashed1", label: "Hot Wheels Unleashed" },
  { code: "unleashed2", label: "Hot Wheels Unleashed 2: Turbocharged" },
  { code: "infinite-rush", label: "Hot Wheels Infinite Rush" },
  { code: "beat-that", label: "Hot Wheels Beat That!" },
  { code: "toy-box", label: "Toy Box (N64)" },
  { code: "cars-2006", label: "Cars (2006)" },
  { code: "other", label: "Other game" },
] as const;

export type GameScreenshotGame = (typeof GAME_SCREENSHOT_GAMES)[number]["code"];

/** A stored game tag: "" means untagged, otherwise one of the codes above. */
export function isGameScreenshotGame(code: string): code is GameScreenshotGame {
  return GAME_SCREENSHOT_GAMES.some((g) => g.code === code);
}

export function gameScreenshotLabel(code: string): string | null {
  if (!code) return null;
  return GAME_SCREENSHOT_GAMES.find((g) => g.code === code)?.label ?? null;
}

export const GAME_GALLERY_GAMES = [
  { code: "1", label: "Unleashed 1" },
  { code: "2", label: "Unleashed 2" },
  { code: "R", label: "Infinite Rush" },
] as const;

export type GameGalleryGame = (typeof GAME_GALLERY_GAMES)[number]["code"];

/** True when a car's catalog tags carry the game's roster code. */
export function carInGame(tags: string, game: GameGalleryGame): boolean {
  return tags.includes(game);
}

/** The photo groups whose car is in ANY of the three game rosters —
    the "All games" base for the Cars in games view. Groups with no car
    attached never belong to a game. */
export function carsInAnyGame<T extends { car?: { t: string } | undefined }>(groups: readonly T[]): T[] {
  return groups.filter(
    (g) =>
      g.car !== undefined &&
      (carInGame(g.car.t, "1") || carInGame(g.car.t, "2") || carInGame(g.car.t, "R")),
  );
}

/** The screenshots shown for one filter: "all", one screenshot-game code,
    or "untagged" (screenshots with no game tag). */
export function filterGameScreenshots<T extends { game: string }>(list: readonly T[], filter: string): T[] {
  if (filter === "all") return [...list];
  if (filter === "untagged") return list.filter((s) => !s.game);
  return list.filter((s) => s.game === filter);
}

/** The photo groups (one per car with photos) whose car is in the given
    game's roster. "all" keeps every group; a game code keeps only the
    groups whose car carries that game's tag. Groups with no car attached
    never belong to a game. */
export function gameCarsWithPhotos<T extends { car?: { t: string } | undefined }>(
  groups: readonly T[],
  game: string,
): T[] {
  if (game === "all") return [...groups];
  return groups.filter((g) => g.car !== undefined && carInGame(g.car.t, game as GameGalleryGame));
}
