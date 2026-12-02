"use strict";
// Cloud Functions entry point — Phase 1 (points-to-cash plan, Nov 28 2026).
//
// Two callables, both requiring a signed-in Firebase Auth user:
//
//   submitCashableEarn({ kind, carKey, photoHash })
//     Awards cashable points for a verified earn: a car marked owned for
//     the first time with a photo (car_owned, +10) or the first photo on
//     a car (car_photo, +5). The server decides the award — the client
//     never sends a points value. Once per car per account, one photo
//     one earn across all accounts, daily/monthly caps, 7-day hold.
//     Returns { awarded, alreadyEarned, balance, availableAtMs }.
//
//   requestCashout({ points })
//     Creates a HELD cash-out request (gift-card rail) and moves the
//     points into heldBalance. Phase 1 executes NO payout — a held
//     request can only be decided by Phase 2 code or a human.
//     Returns { requestId, points, dollars, status: "held" }.
//
// DEPLOY GATE — these functions CANNOT run on the project's current
// free Spark plan. Cloud Functions are a Blaze-only product: deploying
// requires linking a Cloud Billing account (upgrade to Blaze). At pilot
// scale the usage stays inside the free quotas (2M invocations/month,
// 50k Firestore reads / 20k writes a day), so the expected bill is $0
// — but the billing account must exist. Until the project is upgraded,
// the functions cannot be deployed and the ledger stays empty, which
// is the safe direction: nothing cashable can be earned.
//
// Local test: `bun run serve` in functions/ starts the emulators
// (functions + Firestore) — no billing account needed for that.
Object.defineProperty(exports, "__esModule", { value: true });
exports.requestCashout = exports.submitCashableEarn = void 0;
const app_1 = require("firebase-admin/app");
const https_1 = require("firebase-functions/v2/https");
const firestore_store_1 = require("./firestore-store");
const ledger_1 = require("./ledger");
(0, app_1.initializeApp)();
const store = new firestore_store_1.FirestoreStore();
function toHttpsError(error) {
    if (error instanceof ledger_1.LedgerError) {
        return new https_1.HttpsError(error.code, error.message);
    }
    // Never leak internals to the client.
    return new https_1.HttpsError("internal", "Something went wrong recording the cashable points.");
}
exports.submitCashableEarn = (0, https_1.onCall)(async (request) => {
    if (!request.auth) {
        throw new https_1.HttpsError("unauthenticated", "Sign in to earn cashable points.");
    }
    try {
        return await (0, ledger_1.processEarn)(store, request.auth.uid, request.data, Date.now());
    }
    catch (error) {
        throw toHttpsError(error);
    }
});
exports.requestCashout = (0, https_1.onCall)(async (request) => {
    if (!request.auth) {
        throw new https_1.HttpsError("unauthenticated", "Sign in to request a cash-out.");
    }
    try {
        return await (0, ledger_1.processCashoutRequest)(store, request.auth.uid, request.data?.points, Date.now());
    }
    catch (error) {
        throw toHttpsError(error);
    }
});
//# sourceMappingURL=index.js.map