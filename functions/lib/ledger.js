"use strict";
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
Object.defineProperty(exports, "__esModule", { value: true });
exports.ZERO_BALANCE = exports.DEFAULT_LEDGER_CONFIG = exports.LedgerError = void 0;
exports.validateEarnInput = validateEarnInput;
exports.earnId = earnId;
exports.dayKey = dayKey;
exports.monthKey = monthKey;
exports.processEarn = processEarn;
exports.processCashoutRequest = processCashoutRequest;
const config_1 = require("./config");
class LedgerError extends Error {
    code;
    constructor(code, message) {
        super(message);
        this.code = code;
    }
}
exports.LedgerError = LedgerError;
exports.DEFAULT_LEDGER_CONFIG = {
    enabled: false,
    pilotUids: [],
    ratePointsPerDollar: config_1.CASHABLE_CONFIG.ratePointsPerDollar,
    minCashoutPoints: config_1.CASHABLE_CONFIG.minCashoutPoints,
    holdDays: config_1.CASHABLE_CONFIG.holdDays,
    dailyCapPoints: config_1.CASHABLE_CONFIG.dailyCapPoints,
    monthlyCapPoints: config_1.CASHABLE_CONFIG.monthlyCapPoints,
};
exports.ZERO_BALANCE = {
    balance: 0,
    lifetimeEarned: 0,
    lifetimeCashedOut: 0,
    heldBalance: 0,
    updatedAtMs: 0,
};
// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------
const SHA256_HEX = /^[0-9a-f]{64}$/;
function validateEarnInput(input) {
    if (typeof input !== "object" || input === null) {
        throw new LedgerError("invalid-argument", "Earn event must be an object.");
    }
    const { kind, carKey, photoHash } = input;
    if (kind !== "car_owned" && kind !== "car_photo") {
        throw new LedgerError("invalid-argument", "kind must be car_owned or car_photo.");
    }
    if (typeof carKey !== "string" || carKey.length < 1 || carKey.length > 200) {
        throw new LedgerError("invalid-argument", "carKey must be a non-empty string.");
    }
    if (typeof photoHash !== "string" || !SHA256_HEX.test(photoHash)) {
        throw new LedgerError("invalid-argument", "photoHash must be the SHA-256 hex of the photo (64 lowercase hex chars).");
    }
    return { kind, carKey, photoHash };
}
function earnId(uid, carKey, kind) {
    return `${uid}__${carKey}__${kind}`;
}
function dayKey(nowMs) {
    return new Date(nowMs).toISOString().slice(0, 10);
}
function monthKey(nowMs) {
    return new Date(nowMs).toISOString().slice(0, 7);
}
function periodId(uid, key) {
    return `${uid}__${key}`;
}
async function processEarn(store, uid, rawInput, nowMs) {
    const config = (await store.getConfig()) ?? exports.DEFAULT_LEDGER_CONFIG;
    if (!config.enabled) {
        throw new LedgerError("failed-precondition", "The cashable ledger is not enabled yet — the pilot has not been switched on.");
    }
    if (config.pilotUids.length > 0 && !config.pilotUids.includes(uid)) {
        throw new LedgerError("permission-denied", "This account is not in the cashable-points pilot.");
    }
    const input = validateEarnInput(rawInput);
    const points = config_1.CASHABLE_CONFIG.earnPoints[input.kind];
    const availableAtMs = nowMs + config.holdDays * 24 * 60 * 60 * 1000;
    return store.runTransaction(async (tx) => {
        // Once per car per account: a car earns cashable points once, and
        // deleting it from the collection does not reset it — the earn
        // record lives here, not on the phone.
        const existing = await tx.getEarn(uid, input.carKey, input.kind);
        if (existing) {
            const balance = (await tx.getBalance(uid)) ?? exports.ZERO_BALANCE;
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
            throw new LedgerError("already-exists", "This photo has already been used for a cashable earn.");
        }
        // Daily / monthly caps, from the period aggregates.
        const day = await tx.getPeriod(uid, periodId(uid, dayKey(nowMs)));
        const month = await tx.getPeriod(uid, periodId(uid, monthKey(nowMs)));
        if ((day?.earned ?? 0) + points > config.dailyCapPoints) {
            throw new LedgerError("failed-precondition", `Daily cashable cap reached (${config.dailyCapPoints} points).`);
        }
        if ((month?.earned ?? 0) + points > config.monthlyCapPoints) {
            throw new LedgerError("failed-precondition", `Monthly cashable cap reached (${config.monthlyCapPoints} points).`);
        }
        const balance = (await tx.getBalance(uid)) ?? { ...exports.ZERO_BALANCE };
        const newBalance = {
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
            reason: input.kind === "car_owned"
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
async function processCashoutRequest(store, uid, rawPoints, nowMs) {
    const config = (await store.getConfig()) ?? exports.DEFAULT_LEDGER_CONFIG;
    if (!config.enabled) {
        throw new LedgerError("failed-precondition", "The cashable ledger is not enabled yet — the pilot has not been switched on.");
    }
    if (config.pilotUids.length > 0 && !config.pilotUids.includes(uid)) {
        throw new LedgerError("permission-denied", "This account is not in the cashable-points pilot.");
    }
    if (typeof rawPoints !== "number" || !Number.isInteger(rawPoints) || rawPoints <= 0) {
        throw new LedgerError("invalid-argument", "points must be a positive whole number.");
    }
    if (rawPoints < config.minCashoutPoints) {
        throw new LedgerError("failed-precondition", `Minimum cash-out is ${config.minCashoutPoints} cashable points ($${(config.minCashoutPoints / config.ratePointsPerDollar).toFixed(0)}).`);
    }
    return store.runTransaction(async (tx) => {
        const balance = (await tx.getBalance(uid)) ?? { ...exports.ZERO_BALANCE };
        if (rawPoints > balance.balance) {
            throw new LedgerError("failed-precondition", `Not enough cashable points (balance ${balance.balance}).`);
        }
        // Available = earns whose 7-day hold has expired, minus points
        // already held in other requests and points already cashed out.
        const availableEarns = await tx.sumAvailableEarns(uid, nowMs);
        const available = availableEarns - balance.heldBalance - balance.lifetimeCashedOut;
        if (rawPoints > available) {
            throw new LedgerError("failed-precondition", `Only ${Math.max(0, available)} of your ${balance.balance} cashable points ` +
                `have cleared the ${config.holdDays}-day hold.`);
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
        const newBalance = {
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
        return { requestId, points: rawPoints, dollars, status: "held" };
    });
}
//# sourceMappingURL=ledger.js.map