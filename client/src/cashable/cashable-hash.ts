// Cashable photo-hash helpers — Firebase-free on purpose.
//
// v85: these used to live in ./cashable.ts, but that module imports
// Firebase (auth/functions/config), and App.tsx calls sha256Hex /
// notePhotoHash on the photo-save hot path. Keeping the pure helpers
// here means the hot paths stay synchronous and Firebase stays out of
// the main bundle — the reporting half of cashable.ts loads on demand
// via dynamic import instead. cashable.ts re-exports these two so
// existing importers keep working; the recent-hash Map lives here too
// so notePhotoHash (App.tsx) and recentPhotoHash (cashable.ts) share
// the same instance.

// ---------------------------------------------------------------------------
// Photo hashing — SHA-256 of the full photo bytes. The hash is the server's
// duplicate-photo evidence: the same bytes claimed twice earn nothing.
// Returns null when hashing is unavailable (never throws).
// ---------------------------------------------------------------------------

export async function sha256Hex(data: Blob): Promise<string | null> {
  try {
    const digest = await crypto.subtle.digest("SHA-256", await data.arrayBuffer());
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Recent-photo-hash cache. The owned-mark hook runs while applyMark() is
// still in flight, so the hash of a photo that was JUST added is handed
// to it through this short-lived cache instead of the (stale) cached
// book state, which does not have the new photo yet.
// ---------------------------------------------------------------------------

const recentHashes = new Map<string, { hash: string; atMs: number }>();
const RECENT_HASH_TTL_MS = 10 * 60 * 1000;

export function notePhotoHash(carKey: string, photoHash: string): void {
  recentHashes.set(carKey, { hash: photoHash, atMs: Date.now() });
}

export function recentPhotoHash(carKey: string): string | null {
  const entry = recentHashes.get(carKey);
  if (!entry) return null;
  if (Date.now() - entry.atMs > RECENT_HASH_TTL_MS) {
    recentHashes.delete(carKey);
    return null;
  }
  return entry.hash;
}
