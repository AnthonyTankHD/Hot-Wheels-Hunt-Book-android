"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.CASHABLE_COLLECTIONS = exports.CASHABLE_CONFIG = void 0;
// Cashable-points configuration — Phase 1 (points-to-cash plan, Nov 28 2026).
//
// Locked-in decisions (Anthony, 2026-11-28 ~09:46 CST, "All the recommended ones"):
//   1. Audience: Anthony only, private pilot.
//   2. Funding: his own $50 pilot pot to start.
//   3. Rate: 1,000 points = $1, and ONLY points earned after launch are cashable.
//   4. First payout rail: gift cards first (PayPal later).
//   5. Minimum cash-out: $5.
//
// These values are the server-side source of truth. The client mirrors the
// display values in client/src/cashable/config.ts — if a value changes here,
// change it there too. The per-user pilot allowlist lives in Firestore
// (cashable_config/global) so it can be set without a redeploy; see
// ledger.ts getConfig().
exports.CASHABLE_CONFIG = {
    // 1,000 cashable points = $1.
    ratePointsPerDollar: 1000,
    // $5 minimum cash-out = 5,000 cashable points.
    minCashoutPoints: 5000,
    // Cashable points unlock for cash-out 7 days after they are earned.
    holdDays: 7,
    // Anti-farming caps. Normal hunting never hits these: 200/day is
    // 13+ verified car logs with photos in one day; 2,000/month is
    // ~133. Farming always hits them.
    dailyCapPoints: 200,
    monthlyCapPoints: 2000,
    // Cashable points awarded per verified earn kind. These mirror the
    // local shop-points values (server/src/actions.ts POINT_VALUES) so
    // the two balances mean the same thing — but they are separate
    // balances: shop points live on the phone, cashable points live
    // only in this server ledger.
    earnPoints: {
        // A car marked owned for the first time, with a photo attached
        // (the photo-required rule). Same value as local +10 new-car.
        car_owned: 10,
        // The first photo on a car. Same value as local +5 photo.
        car_photo: 5,
    },
};
// Firestore document IDs / collection names for the ledger. Kept in one
// place so the rules file, the functions, and the tests all agree.
exports.CASHABLE_COLLECTIONS = {
    balances: "cashable_balances",
    ledger: "cashable_ledger",
    earns: "cashable_earns",
    photoHashes: "cashable_photo_hashes",
    periods: "cashable_periods",
    cashouts: "cashable_cashouts",
    config: "cashable_config",
};
//# sourceMappingURL=config.js.map