# Hot Wheels Hunt Book — Android

**Your whole Hot Wheels collection, in your pocket. Hunt it. Log it. Show it off.**

A Hot Wheels collection tracker for Android — MIT licensed, open source. Built for
collector Anthony Tankersley from his own original Hunt Book app, and now it belongs
to every collector who wants it. Your data lives on your phone, not on somebody's
server. The only thing that ever touches the internet is the chat — everything else
is yours.

## Get the app

No Play Store, no account, no fuss. Grab the latest APK from
[Releases](https://github.com/AnthonyTankHD/Hot-Wheels-Hunt-Book-android/releases),
install it on your phone, and you're in. New versions install right over the old
one and keep everything — your cars, your photos, your points. The app can also
check for updates itself: **Settings → Check GitHub for updates.**

Current version: **v91** — Complete Edition chunks 5–7 are in (catalog
16,853 and climbing), and you can swipe through a casting's variants right
in its detail sheet.

## The fun guide

### The Collection — this is the whole point

- **16,853-car catalog — and growing.** The Complete Edition import is
  pulling in the full Hot Wheels list (36,819 cars, 1968–2026), three chunks
  at a time. Chunks 1–7 are in so far; chunks 8–15 land in v92–v94. Mark
  cars owned, flag Treasure Hunts and Super Treasure Hunts, add photos of
  your actual castings, track duplicates, and leave notes for yourself.
- **One card per casting.** Variants group under the casting name — tap to
  expand, or swipe left and right in the detail sheet to flip through them.
- **Settings can pull in a casting right now.** The Complete Edition
  importer searches the full 36,819-car list inside the app and imports any
  casting you pick, without waiting for its chunk.
- **Disney Pixar Cars are in here too** — all 360 of them, with their real
  rarity: Chase, Super Chase, and Scavenger Hunt. (Disney never had Treasure
  Hunts. If somebody tells you otherwise, they're wrong.)
- **Photo rule: no photo, no owned.** You mark a car owned, you prove it with
  a photo of the real casting. That's the rule and the app holds you to it.
- **Hunt targets and a budget.** Tell the app what you're hunting and what
  you're allowed to spend, and it'll keep score.

### The Recognition Bot — it knows

Snap a photo of a car and the Bot checks it's the real die-cast, not a
screenshot from a game. Try to slip a game screenshot past it and it'll hit
you with: **"Bruh Nice Try but you need the Real Casting."** It warns, it
never blocks — but it knows.

### Games — your cars, on the screen too

Full rosters for **Hot Wheels Unleashed, Unleashed 2 Turbocharged, and
Infinite Rush**, DLC included. The Photo Gallery has a whole Game gallery
section: your in-game screenshots (tagged by game, zero points, never mixed
up with your real collection) next to the physical cars that appear in the
games. Game cars and real cars live side by side, and the app never confuses
the two.

### My Rankings — the eternal argument

Your Top 10 of all time, fully editable, with honorable mentions and a
personal favorite slot. Ships with Anthony's list as the default —
FusionBusta at #1, obviously. Change it to yours. Defend it in the chat.

### Points, badges, streaks, Rewards Shop

Every find earns points — new car, duplicate, Treasure Hunt, photo, hunt
target, even just showing up. Streaks, badges, levels, and a Rewards Shop
where points buy titles and frames. The hunt is the game, and the app keeps
the score.

### Music — your hunt soundtrack

The Music section scans the music **on your phone** and plays it in the app —
playlists, albums, artists, the works. Import and export your own `.m3u`
playlists, watch the flame visualizer while it plays, and run it in the
background with the Beat That themed player.

### Movies — the theater in your pocket

All five Hot Wheels films — World Race and the four AcceleRacers — stream
right in the app from the Internet Archive. No downloads, no account. Just
pick a film and press play.

### Chat Rooms — the only cloud part

Talk to other collectors in **General, Trading, Show Off, and Treasure
Hunts**, or make your own room. Sign up with an email and password. This is
the one part that uses the internet — your collection, photos, music, and
everything else never leaves your phone.

### Backup — one tap, the whole book

**Download everything** builds ONE file with your entire book: collection,
photos, rankings, shop purchases, titles, chat history with the in-app
Manager, game screenshots, your whole music store, your deck, and your
settings. Restore merges it back in and never deletes anything. Back up
before you uninstall — uninstalling deletes the app's data, and the backup
is the thing that brings it back.

### Hot Wheels Manager — the helper in your pocket

An offline helper that lives in the app: your counts, your lists, what to
hunt next, and a little hype when you need it. No account, no connection,
just answers from your own book.

## The house rules

1. **Only real die-cast cars you own go in the book.** A car you unlocked in
   a game is not owned. A screenshot is not a photo.
2. **No photo, no owned.** Same rule for Treasure Hunts and Disney Chase marks.
3. **Your data is yours.** Local-first, backup in one file, no account needed
   for anything except chat.

## The full car list

The whole Complete Edition list lives in this repo too:
[hot-wheels-complete-edition-list.csv](hot-wheels-complete-edition-list.csv)
(36,819 cars, every column),
[hot-wheels-complete-edition-list.pdf](hot-wheels-complete-edition-list.pdf)
(1,268 pages, A–Z by casting), and
[hot-wheels-complete-edition-checklist.pdf](hot-wheels-complete-edition-checklist.pdf)
(1,398 pages, same list with an **Own** checkbox on every row — print it
and tick off the cars you own). Source:
[rabernethy/HotWheelsCompleteList](https://github.com/rabernethy/HotWheelsCompleteList).

## For builders

The full source is in this repo, right next to the ZIP the releases are built
from. Stack: Capacitor + React + Drizzle + SQLite (sql.js), built with Bun.

```bash
bun install
bun run build:android   # builds the Android client
```

Releases are built by the **Build Android APK** workflow in this repo, from
`hot-wheels-hunt-book-android.zip`. The app's own data lives on the device
(SQLite in IndexedDB); the `data/` directory and the signing keystore are
part of the tree.

## Origin

Started as Anthony's own single-page Hunt Book HTML app, rebuilt as a Muse
fullstack app, then set free as open source. The blue/flame look with the
gold Ultimate Edition layer is the original style, kept on purpose — it
still looks like his app, because it is.

MIT licensed. Happy hunting.
