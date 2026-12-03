// Build identity. Bump SPLASH_BUILD_STAMP in every build that republishes
// the client; the first number (v52) is what the in-app updater compares.
// Format: v<number>-<yyyy>-<mm>-<dd>-<short-name>
export const SPLASH_BUILD_STAMP = "v91-2026-12-02-complete-edition-chunks-5-7-variant-nav";

// Version of the native Android shell (the installed APK itself). Bump it
// only when the native side changes (new Capacitor plugin, permissions).
// (Shell 2 added the native music scanner; shell 3 added background playback;
// shell 6 added the scan keep-alive foreground service; shell 7 adds
// per-file embedded cover art in the MusicLibrary plugin.)
// A GitHub update whose shell number differs is not loaded in-app; the
// updater offers the APK download instead.
export const SHELL_VERSION = 7;
