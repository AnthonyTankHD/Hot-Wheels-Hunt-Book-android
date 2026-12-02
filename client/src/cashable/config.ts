// Client mirror of the cashable-points values — Phase 1 (Nov 28 2026).
//
// The server values in functions/src/config.ts are the source of truth;
// this file only mirrors the numbers the app shows or sends. If a value
// changes on the server, change it here too.
export const CASHABLE_CLIENT_CONFIG = {
  // 100 cashable points = $1 (Anthony's pay table, 2026-12-01).
  ratePointsPerDollar: 100,
  // $5 minimum cash-out = 500 cashable points.
  minCashoutPoints: 500,
  // Cashable points unlock for cash-out 7 days after they are earned.
  holdDays: 7,
  earnPoints: {
    car_owned: 10,
    car_photo: 5,
  } as const,
} as const;
