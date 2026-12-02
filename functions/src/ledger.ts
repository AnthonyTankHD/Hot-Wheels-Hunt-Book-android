// Cashable-points ledger — Phase 1 (points-to-cash plan, Nov 28 2026).
//
// The ledger is the money-like state of the app, so it lives ONLY on the
// server: every record is written by a Cloud Function through the Admin
// SDK, never by the app. Firestore rules deny all client writes to
// these collections (see firestore.rules). The app can read its own
// balance and ledger; it cannot change them.
//
// This file is deliberately framework-free: the rules of the ledger
// (validation, once-per-car, photo-hash dedup, caps, 7-day hold) live in
// pure functions over a small Store interface. The Firestore
// implementation is at the bottom; the unit tests run the same code
// against an in-memory store. If the rules are wrong, the tests catch
// them without ever touching Firebase.
//
// What the ledger does NOT do (Phase 2+): execute payouts. requestCashout
// only creates a HELD request and moves the points into heldBalance.
// Nothing in Phase 1 calls a gift-card or PayPal API.

import { CASHABLE_CONFIG, CASHABLE_COLLECTIONS, type CashableEarnKind } from "./config";

// ---------------------------------------------------------------------------
// Errors: plain Errors with a Firebase-style code, so index.ts can map them
// to HttpsError and the tests can assert on them without firebase-functions.
// ---------------------------------------------------------------------------

export type LedgerErrorCode =
  | "invalid-argument"
  | "permission-denied"
  | "failed-precondition"
  | "already-exists";

export class LedgerError extends Error {
  code: LedgerErrorCode;
  constructor(code: LedgerErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

// ---------------------------------------------------------------------------
// Records (all timestamps are epoch milliseconds — plain numbers, so the
// same shapes work in Firestore and in the in-memory test store).
// ---------------------------------------------------------------------------

export interface LedgerConfig {
  enabled: boolean;
  pilotUids: string[];
  ratePointsPerDollar: number;
  minCashoutPoints: number;
  holdDays: number;
  dailyCapPoints: number;
  monthlyCapPoints: number;
}

export const DEFAULT_LEDGER_CONFIG: LedgerConfig = {
  enabled: false,
  pilotUids: [],
  ratePointsPerDollar: CASHABLE_CONFIG.ratePointsPerDollar,
  minCashoutPoints: CASHABLE_CONFIG.minCashoutPoints,
  holdDays: CASHABLE_CONFIG.holdDays,
  dailyCapPoints: CASHABLE_CONFIG.dailyCapPoints,
  monthlyCapPoints: CASHABLE_CONFIG.monthlyCapPoints,
};

export interface Balance {
  balance: number;
  lifetimeEarned: number;
  lifetimeCashedOut: number;
  heldBalance: number;
  updatedAtMs: number;
}

export const ZERO_BALANCE: Balance = {
  balance: 0,
  lifetimeEarned: 0,
  lifetimeCashedOut: 0,
  heldBalance: 0,
  updatedAtMs: 0,
};

export type LedgerEntryKind =
  | "earn"
  | "cashout_hold"
  | "cashout_release"
  | "cashout_paid"
  | "adjust";

export interface LedgerEntry {
  uid: string;
  kind: LedgerEntryKind;
  carKey: string | null;
  photoHash: string | null;
  points: number;
  balanceAfter: number;
  reason: string;
  earnedAtMs: number | null;
  availableAtMs: number | null;
  createdAtMs: number;
}

export interface EarnRecord {
  uid: string;
  carKey: string;
  kind: CashableEarnKind;
  photoHash: string;
  points: number;
  earnedAtMs: number;
}

export interface PhotoHashRecord {
  uid: string;
  carKey: string;
  kind: CashableEarnKind;
  firstSeenAtMs: number;
}

export interface PeriodRecord {
  uid: string;
  key: string;
  kind: "day" | "month";
  earned: number;
  updatedAtMs: number;
}

export interface CashoutRequest {
  uid: string;
  points: number;
  dollars: number;
  rail: "gift_card";
  status: "held" | "paid" | "released" | "rejected";
  createdAtMs: number;
  decidedAtMs: number | null;
  note: string;
}

// ---------------------------------------------------------------------------
// Store interface: everything the ledger needs from Firestore, behind one
// seam. FirestoreStore (below) implements it with real transactions;
// the tests implement it with Maps.
// ---------------------------------------------------------------------------

export interface LedgerTx {
  getBalance(uid: string): Promise<Balance | null>;
  getEarn(uid: string, carKey: string, kind: CashableEarnKind): Promise<EarnRecord | null>;
  getPhotoHash(hash: string): Promise<PhotoHashRecord | null>;
  getPeriod(uid: string, periodKey: string): Promise<PeriodRecord | null>;
  /** Sum of earn points whose 7-day hold has expired. Runs inside the tx. */
  sumAvailableEarns(uid: string, nowMs: number): Promise<number>;
  createEarn(id: string, record: EarnRecord): void;
  createPhotoHash(hash: string, record: PhotoHashRecord): void;
  createLedgerEntry(entry: LedgerEntry): void;
  createCashout(record: CashoutRequest): string;
  setBalance(uid: string, balance: Balance): void;
  setPeriod(uid: string, periodKey: string, period: PeriodRecord): void;
}

export interface LedgerStore {
  getConfig(): Promise<LedgerConfig | null>;
  runTransaction<T>(fn: (tx: LedgerTx) => Promise<T>): Promise<T>;
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

const SHA256_HEX = /^[0-9a-f]{64}$/;

export interface EarnInput {
  kind: CashableEarnKind;
  carKey: string;
  photoHash: string;
}

export function validateEarnInput(input: unknown): EarnInput {
  if (typeof input !== "object" || input === null) {
    throw new LedgerError("invalid-argument", "Earn event must be an object.");
  }
  const { kind, carKey, photoHash } = input as Record<string, unknown>;
  if (kind !== "car_owned" && kind !== "car_photo") {
    throw new LedgerError("invalid-argument", "kind must be car_owned or car_photo.");
  }
  if (typeof carKey !== "string" || carKey.length < 1 || carKey.length > 200) {
    throw new LedgerError("invalid-argument", "carKey must be a non-empty string.");
  }
  if (typeof photoHash !== "string" || !SHA256_HEX.test(photoHash)) {
    throw new LedgerError(
      "invalid-argument",
      "photoHash must be the SHA-256 hex of the photo (64 lowercase hex chars).",
    );
  }
  return { kind, carKey, photoHash };
}

export function earnId(uid: string, carKey: string, kind: CashableEarnKind): string {
  return `${uid}__${carKey}__${kind}`;
}

export function dayKey(nowMs: number): string {
  return new Date(nowMs).toISOString().slice(0, 10);
}

export function monthKey(nowMs: number): string {
  return new Date(nowMs).toISOString().slice(0, 7);
}

function periodId(uid: string, key: string): string {
  return `${uid}__${key}`;
}

// ---------------------------------------------------------------------------
// Earn: the heart of Phase 1.
// ---------------------------------------------------------------------------

export interface EarnResult {
  awarded: number;
  alreadyEarned: boolean;
  balance: number;
  availableAtMs: number;
}

export async function processEarn(
  store: LedgerStore,
  uid: string,
  rawInput: unknown,
  nowMs: number,
): Promise<EarnResult> {
  const config = (await store.getConfig()) ?? DEFAULT_LEDGER_CONFIG;
  if (!config.enabled) {
    throw new LedgerError(
      "failed-precondition",
      "The cashable ledger is not enabled yet — the pilot has not been switched on.",
    );
  }
  if (config.pilotUids.length > 0 && !config.pilotUids.includes(uid)) {
    throw new LedgerError(
      "permission-denied",
      "This account is not in the cashable-points pilot.",
    );
  }
  const input = validateEarnInput(rawInput);
  const points = CASHABLE_CONFIG.earnPoints[input.kind];
  const availableAtMs = nowMs + config.holdDays * 24 * 60 * 60 * 1000;

  return store.runTransaction(async (tx) => {
    // Once per car per account: a car earns cashable points once, and
    // deleting it from the collection does not reset it — the earn
    // record lives here, not on the phone.
    const existing = await tx.getEarn(uid, input.carKey, input.kind);
    if (existing) {
      const balance = (await tx.getBalance(uid)) ?? ZERO_BALANCE;
      return {
        awarded: 0,
        alreadyEarned: true,
        balance: balance.balance,
        availableAtMs: existing.earnedAtMs + config.holdDays * 24 * 60 * 60 * 1000,
      };
    }

    // One photo, one earn — across ALL accounts. The same photo bytes
    // claimed for a different car, or by a different collector, earn
    // nothing. (The hash is of the full photo bytes, so a re-cropped
    // copy is a different hash; that is a known limit, documented in
    // the Phase 1 report — the caps and the pilot size bound it.)
    const hashRecord = await tx.getPhotoHash(input.photoHash);
    if (hashRecord) {
      throw new LedgerError(
        "already-exists",
        "This photo has already been used for a cashable earn.",
      );
    }

    // Daily / monthly caps, from the period aggregates.
    const day = await tx.getPeriod(uid, periodId(uid, dayKey(nowMs)));
    const month = await tx.getPeriod(uid, periodId(uid, monthKey(nowMs)));
    if ((day?.earned ?? 0) + points > config.dailyCapPoints) {
      throw new LedgerError(
        "failed-precondition",
        `Daily cashable cap reached (${config.dailyCapPoints} points).`,
      );
    }
    if ((month?.earned ?? 0) + points > config.monthlyCapPoints) {
      throw new LedgerError(
        "failed-precondition",
        `Monthly cashable cap reached (${config.monthlyCapPoints} points).`,
      );
    }

    const balance = (await tx.getBalance(uid)) ?? { ...ZERO_BALANCE };
    const newBalance: Balance = {
      balance: balance.balance + points,
      lifetimeEarned: balance.lifetimeEarned + points,
      lifetimeCashedOut: balance.lifetimeCashedOut,
      heldBalance: balance.heldBalance,
      updatedAtMs: nowMs,
    };

    tx.createEarn(earnId(uid, input.carKey, input.kind), {
      uid,
      carKey: input.carKey,
      kind: input.kind,
      photoHash: input.photoHash,
      points,
      earnedAtMs: nowMs,
    });
    tx.createPhotoHash(input.photoHash, {
      uid,
      carKey: input.carKey,
      kind: input.kind,
      firstSeenAtMs: nowMs,
    });
    tx.createLedgerEntry({
      uid,
      kind: "earn",
      carKey: input.carKey,
      photoHash: input.photoHash,
      points,
      balanceAfter: newBalance.balance,
      reason:
        input.kind === "car_owned"
          ? `Verified car log with photo: ${input.carKey}`
          : `First photo on a car: ${input.carKey}`,
      earnedAtMs: nowMs,
      availableAtMs,
      createdAtMs: nowMs,
    });
    tx.setBalance(uid, newBalance);
    tx.setPeriod(uid, periodId(uid, dayKey(nowMs)), {
      uid,
      key: dayKey(nowMs),
      kind: "day",
      earned: (day?.earned ?? 0) + points,
      updatedAtMs: nowMs,
    });
    tx.setPeriod(uid, periodId(uid, monthKey(nowMs)), {
      uid,
      key: monthKey(nowMs),
      kind: "month",
      earned: (month?.earned ?? 0) + points,
      updatedAtMs: nowMs,
    });

    return { awarded: points, alreadyEarned: false, balance: newBalance.balance, availableAtMs };
  });
}

// ---------------------------------------------------------------------------
// Cash-out request: structure only. Creates a HELD request and moves the
// points into heldBalance. No payout API is called anywhere in Phase 1 —
// paying is Phase 2's job, and a held request can only be decided by a
// human or by Phase 2 code.
// ---------------------------------------------------------------------------

export interface CashoutResult {
  requestId: string;
  points: number;
  dollars: number;
  status: "held";
}

export async function processCashoutRequest(
  store: LedgerStore,
  uid: string,
  rawPoints: unknown,
  nowMs: number,
): Promise<CashoutResult> {
  const config = (await store.getConfig()) ?? DEFAULT_LEDGER_CONFIG;
  if (!config.enabled) {
    throw new LedgerError(
      "failed-precondition",
      "The cashable ledger is not enabled yet — the pilot has not been switched on.",
    );
  }
  if (config.pilotUids.length > 0 && !config.pilotUids.includes(uid)) {
    throw new LedgerError(
      "permission-denied",
      "This account is not in the cashable-points pilot.",
    );
  }
  if (typeof rawPoints !== "number" || !Number.isInteger(rawPoints) || rawPoints <= 0) {
    throw new LedgerError("invalid-argument", "points must be a positive whole number.");
  }
  if (rawPoints < config.minCashoutPoints) {
    throw new LedgerError(
      "failed-precondition",
      `Minimum cash-out is ${config.minCashoutPoints} cashable points ($${(
        config.minCashoutPoints / config.ratePointsPerDollar
      ).toFixed(0)}).`,
    );
  }

  return store.runTransaction(async (tx) => {
    const balance = (await tx.getBalance(uid)) ?? { ...ZERO_BALANCE };
    if (rawPoints > balance.balance) {
      throw new LedgerError(
        "failed-precondition",
        `Not enough cashable points (balance ${balance.balance}).`,
      );
    }
    // Available = earns whose 7-day hold has expired, minus points
    // already held in other requests and points already cashed out.
    const availableEarns = await tx.sumAvailableEarns(uid, nowMs);
    const available = availableEarns - balance.heldBalance - balance.lifetimeCashedOut;
    if (rawPoints > available) {
      throw new LedgerError(
        "failed-precondition",
        `Only ${Math.max(0, available)} of your ${balance.balance} cashable points ` +
          `have cleared the ${config.holdDays}-day hold.`,
      );
    }

    const dollars = rawPoints / config.ratePointsPerDollar;
    const requestId = tx.createCashout({
      uid,
      points: rawPoints,
      dollars,
      rail: "gift_card",
      status: "held",
      createdAtMs: nowMs,
      decidedAtMs: null,
      note: "Phase 1: held request only — no payout executed.",
    });
    const newBalance: Balance = {
      balance: balance.balance - rawPoints,
      lifetimeEarned: balance.lifetimeEarned,
      lifetimeCashedOut: balance.lifetimeCashedOut,
      heldBalance: balance.heldBalance + rawPoints,
      updatedAtMs: nowMs,
    };
    tx.createLedgerEntry({
      uid,
      kind: "cashout_hold",
      carKey: null,
      photoHash: null,
      points: -rawPoints,
      balanceAfter: newBalance.balance,
      reason: `Cash-out request held (${requestId}): ${rawPoints} points = $${dollars.toFixed(2)} gift card`,
      earnedAtMs: null,
      availableAtMs: null,
      createdAtMs: nowMs,
    });
    tx.setBalance(uid, newBalance);
    return { requestId, points: rawPoints, dollars, status: "held" as const };
  });
}
