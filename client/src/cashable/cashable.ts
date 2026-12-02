// Cashable-points reporting — Phase 1 (points-to-cash plan, Nov 28 2026).
//
// The app never writes cashable points itself. It only REPORTS earn
// events to the Cloud Function `submitCashableEarn`, which awards the
// points on the server after checking the account, the once-per-car
// rule, the photo-hash dedup, and the daily/monthly caps. The local
// shop points are untouched by this module.
//
// Reporting is fire-and-forget by design: it never blocks a save, never
// changes a toast, and never throws to the caller. If the phone is
// offline or the collector is not signed in, the event waits in a
// small localStorage queue and is retried on the next report or app
// start. A retry is safe — the server dedups by (account, car, kind),
// so a re-sent event earns nothing twice.
//
// Only two earn kinds exist, and both need a photo:
//   car_owned — a car marked owned for the first time, with a photo
//     attached (the photo-required rule). Server awards +10.
//   car_photo — the first photo on a car. Server awards +5.
// Daily visits, targets, Treasure Hunts, and extra copies are
// shop-only and are NEVER reported here.

import { getAuth } from "firebase/auth";
import { getFunctions, httpsCallable } from "firebase/functions";
import { getFirebaseApp, getFirebaseAuth, isFirebaseConfigured } from "../chat/firebase-config";

export type CashableEarnKind = "car_owned" | "car_photo";

export interface CashableEarnEvent {
  kind: CashableEarnKind;
  carKey: string;
  photoHash: string;
}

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

function recentPhotoHash(carKey: string): string | null {
  const entry = recentHashes.get(carKey);
  if (!entry) return null;
  if (Date.now() - entry.atMs > RECENT_HASH_TTL_MS) {
    recentHashes.delete(carKey);
    return null;
  }
  return entry.hash;
}

// ---------------------------------------------------------------------------
// Pending queue (offline safety), persisted in localStorage.
// ---------------------------------------------------------------------------

const QUEUE_KEY = "hw-cashable-pending-v1";

function loadQueue(): CashableEarnEvent[] {
  try {
    const raw = window.localStorage.getItem(QUEUE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (e): e is CashableEarnEvent =>
        typeof e === "object" &&
        e !== null &&
        (e.kind === "car_owned" || e.kind === "car_photo") &&
        typeof e.carKey === "string" &&
        typeof e.photoHash === "string",
    );
  } catch {
    return [];
  }
}

function saveQueue(events: CashableEarnEvent[]): void {
  try {
    if (events.length === 0) {
      window.localStorage.removeItem(QUEUE_KEY);
    } else {
      window.localStorage.setItem(QUEUE_KEY, JSON.stringify(events));
    }
  } catch {
    // Storage unavailable: the in-memory report below still runs, and
    // the event is simply lost if the app closes before it lands.
  }
}

async function submitEvent(event: CashableEarnEvent): Promise<boolean> {
  if (!isFirebaseConfigured()) return false;
  if (!getAuth(getFirebaseApp()).currentUser) return false;
  try {
    const fn = httpsCallable(getFunctions(getFirebaseApp()), "submitCashableEarn");
    await fn({ kind: event.kind, carKey: event.carKey, photoHash: event.photoHash });
    return true;
  } catch (error) {
    // Offline, or the server refused the event: keep it queued.
    // A server refusal (already earned, cap hit) is also safe to
    // retry — the server answers already-earned for repeats.
    console.warn("[cashable] earn report failed, will retry", error);
    return false;
  }
}

// Flushes run one at a time, in order, each re-reading the queue fresh
// so events added mid-flush are picked up by the next run.
let flushChain: Promise<void> = Promise.resolve();

export function flushCashableQueue(): Promise<void> {
  flushChain = flushChain
    .then(async () => {
      const queue = loadQueue();
      if (queue.length === 0) return;
      const remaining: CashableEarnEvent[] = [];
      for (const event of queue) {
        const ok = await submitEvent(event);
        if (!ok) remaining.push(event);
      }
      saveQueue(remaining);
    })
    .catch(() => undefined);
  return flushChain;
}

/** Queue one earn event and flush. Never throws. */
export function reportCashableEarn(
  kind: CashableEarnKind,
  carKey: string,
  photoHash: string,
): void {
  const queue = loadQueue();
  queue.push({ kind, carKey, photoHash });
  saveQueue(queue);
  void flushCashableQueue();
}

// ---------------------------------------------------------------------------
// Owned-mark hook. Called from the setCar success path when a car has
// just become owned. The hash comes from the photo that was just added
// (via notePhotoHash) or, when the car already had a photo, from the
// first usable photo in the cached book state. If no photo bytes are
// reachable, the event is skipped — a safe under-award, never an
// over-award.
// ---------------------------------------------------------------------------

export async function reportOwnedForCar(
  carKey: string,
  photos: Array<{ carKey: string | null; url: string }> | null | undefined,
): Promise<void> {
  const cached = recentPhotoHash(carKey);
  if (cached) {
    // The photo was just added in this flow (the dialog reports the
    // car_photo earn itself), so only the owned earn is due here.
    reportCashableEarn("car_owned", carKey, cached);
    return;
  }
  const photo = photos?.find((p) => p.carKey === carKey && p.url);
  if (!photo) return;
  try {
    const blob = await (await fetch(photo.url)).blob();
    const hash = await sha256Hex(blob);
    if (!hash) return;
    reportCashableEarn("car_owned", carKey, hash);
    // The photo predates this mark, so its first-photo earn was never
    // reported (the dialog reports it when the photo is added). The
    // server dedups by kind, so this is a no-op if it already earned.
    reportCashableEarn("car_photo", carKey, hash);
  } catch {
    // Photo unreadable: skip silently.
  }
}

// ---------------------------------------------------------------------------
// Cash-out request — Phase 2 entry point. The callable creates a HELD
// request only; no payout executes in Phase 1. Kept here so Phase 2's
// UI has one place to call; nothing in Phase 1 calls it.
// ---------------------------------------------------------------------------

export interface CashoutResult {
  requestId: string;
  points: number;
  dollars: number;
  status: string;
}

export async function requestCashout(points: number): Promise<CashoutResult> {
  if (!isFirebaseConfigured()) throw new Error("Cash-out is not set up yet.");
  if (!getFirebaseAuth().currentUser) throw new Error("Sign in to request a cash-out.");
  const fn = httpsCallable(getFunctions(getFirebaseApp()), "requestCashout");
  const res = await fn({ points });
  return res.data as CashoutResult;
}
