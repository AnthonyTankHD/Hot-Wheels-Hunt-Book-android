# Building the Android APK

This turns the Hunt Book into a standalone Android app. Nothing runs on a
server: the same actions from `server/src/actions.ts` run inside the app,
on SQLite (WebAssembly) saved to the phone, with photos/videos/music kept
in the app's own storage.

## Easiest: build it in the cloud (no Android Studio)

1. Put this folder in a GitHub repo (private is fine).
2. Open the repo's **Actions** tab, pick **Build Android APK**, press **Run workflow**.
3. When it finishes (about 5–10 minutes), open the run and download the
   **hot-wheels-hunt-book-apk** artifact. Unzip it to get `app-debug.apk`.
4. Copy the APK to your phone and open it. Allow "install unknown apps"
   for your file manager or browser when Android asks.

## Or build on your own computer

Needs Bun, Node 22+, JDK 21 and the Android SDK (Android Studio installs it).

```bash
bun install
bun run build:android          # bundle -> client/dist-android/
node scripts/prepare-android.mjs   # adds android/, camera permission, icon
cd android && ./gradlew assembleDebug
# APK: android/app/build/outputs/apk/debug/app-debug.apk
```

## What is different from the desktop version

- Data lives in the app (IndexedDB). **Uninstalling the app deletes it** —
  use Backup & Settings → Download everything now and then. Backups and
  CSV/ZIP exports open the Android share sheet so you can save them to Files or Drive.
- The two "supplied backup / songs" import buttons report "not found"
  (they read files from a computer). Restoring a backup `.json` from the
  file picker works as before.
- Chat Rooms (sidebar, Media) are online multi-user chat: sign up with
  an email + password account, then talk in General, Trading, Show Off,
  and Treasure Hunts, or make your own room. They need a Firebase project
  (Auth + Firestore) — see `client/src/chat/firebase-config.ts` and
  `firestore.rules`. Until one is wired up the Chat Rooms view shows a
  setup notice and everything else works as before. The old "Chat with
  Hot Wheels Manager" (local fallback replies, no AI model) is gone.
- `bun run start` (the desktop server) still works unchanged.

## Notes

- This is a **debug** APK, fine for your own phone. A Play Store release
  needs a signing key and `./gradlew bundleRelease`.
- The app id is `com.huntbook.hotwheels` (`capacitor.config.json`);
  changing it later makes Android treat it as a different app.
- `assets/icon.png` was upscaled from the 256px `icon.webp`; a bigger
  source image gives a sharper launcher icon.

## Customizing

Names, icon, colors, cars, tags and filters are plain files in
`customize/` — see `customize/README.md`. To change them from your phone
without re-uploading the zip, put the edited files (`app.json`,
`lists.json`, `my-cars.csv`, `cars.csv`, `icon.png`) at the top level of
your GitHub repo; the workflow in `.github/workflows/build-apk.yml`
(or the phone-friendly `build.yml`) uses them instead of the zip's copies.

## Importing castings from allhotwheels.com

In the Android app, Backup & Settings → **Import castings from
allhotwheels.com** scans the site's public Browse pages (one page about
every 1.5 seconds, text only), lists each casting once, and adds the ones
not already in your checklist (matched by name, ignoring case and
punctuation). Scanning again refreshes the castings an earlier scan added
(no duplicates); built-in checklist cars and cars you added by hand are
never duplicated or changed, so your owned marks and game tags stay. A full scan is roughly 1,500 pages (about 40 minutes);
pause and resume any time. Progress is saved, so closing the app is fine.

- The site address and pause length are constants at the top of
  `client/src/ahw-import.ts` (`SOURCE_SITE`, `REQUEST_DELAY_MS`).
- It only works in the Android app; a web page can't read another site's
  pages. Imported cars are normal custom cars (you can edit or delete them).
- If the site changes its layout, the scan stops with a message instead
  of importing wrong data.
- Please keep the pause polite. The site's terms ask users not to
  overload it, and the data is the site's community catalog.

## Updating the app from your GitHub repo

Every run of the **Build Android APK** workflow also publishes a GitHub
Release (named after the build stamp in `client/src/build-stamp.ts`) with
two files: `app-debug.apk` and `bundle.json`. In the app, Settings ->
**Check GitHub for updates**:

1. Enter the repo as `owner/name` once. For a **private** repo also paste a
   fine-grained personal access token with read access to the repo's
   *Contents* (stored only on the phone).
2. Tap **Check GitHub for updates**. If the release is newer than the build
   on the phone, tap **Update now**, then **Restart into the new build**.
   Your collection, photos and settings are not touched.
3. If a new build fails to start, the next launch goes back to the previous
   build by itself and does not retry the broken one.

Rules for new builds:

- Bump `SPLASH_BUILD_STAMP` in `client/src/build-stamp.ts` (v53, v54, ...)
  in every build you want phones to pick up; the release is named after it.
- If a change needs a new native permission or plugin, also bump
  `SHELL_VERSION`. The app then offers the APK from the release page
  instead of loading it in-app.
- All builds are signed with `scripts/hunt-book.keystore`, so an APK
  installs over the old app and keeps its data. (Debug-grade key, fine for
  a personal phone; do not use it for the Play Store.)
- The first install of this version cannot go over an older APK that was
  signed with a different random key: back up (Download everything now),
  uninstall, install, then restore.

## Music (Build v53+)

The Music tab scans the phone's music through Android's media list
(`scripts/android-native/MusicLibraryPlugin.java`, installed by
`scripts/prepare-android.mjs`). Nothing is copied; songs play in place.
This needs the **v53 APK** (shell version 2) because it adds a native
plugin and the "Music and audio" permission; it cannot arrive as an
in-app GitHub update.

- Songs / Albums / Artists / Playlists: all stored in the web view's
  IndexedDB (`client/src/music/store.ts`), not in the Hunt Book database.
  Backups from Backup & Settings do not include this library; rescan and
  re-link after a reinstall.
- Deezer: public API only (`client/src/music/deezer.ts`). Deezer is not
  accepting new developer apps, so sign-in is not possible. Search, charts,
  public playlists/profiles, covers and 30-second previews work; full songs
  open in the Deezer app. "Link your library" matches each phone song to
  Deezer one request at a time (about 130 ms apart; a few thousand songs
  take 10-20 minutes) and can be paused.
- "Saved" tab: the original player for songs copied into the app.
- Sound still stops when the app leaves the screen (App.tsx rule).

## Background playback (Build v54+, shell version 3)

Music in the new Music screens keeps playing when the app is minimized or
the screen is off. While it plays, a "music playing" notification is shown
(`MusicKeepAliveService.java`); that is what stops Android from freezing
the app. Turn it off per phone with "Background on/off" in the full player
(it is saved). Allow notifications when Android asks (Android 13+); the
music works either way, the notification just may be hidden.

- The notification has Previous / Pause / Next buttons (Build v58+, shell
  version 4: needs the APK, not an in-app update). Pause stops the music and
  removes the notification; open the app to play again.
- The "Saved" tab's original player still stops when the app leaves the
  screen.
- This adds a native service and permissions, so it needs the v54 APK.
