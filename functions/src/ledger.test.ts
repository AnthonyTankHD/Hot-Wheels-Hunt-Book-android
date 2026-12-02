// Unit tests for the cashable-points ledger — run with `bun test`
// from functions/. They exercise the same processEarn /
// processCashoutRequest code the Cloud Functions call, against an
// in-memory store implementing the LedgerStore interface, so the rules
// are proven without Firebase. The Firestore rules themselves are
// tested separately against the emulator (see emulator-test/).
//
// Run: cd functions && bun test src/ledger.test.ts

import { describe, expect, test } from "bun:test";
import {
  DEFAULT_LEDGER_CONFIG,
  LedgerError,
  processCashoutRequest,
  processEarn,
  validateEarnInput,
  type Balance,
  type CashoutRequest,
  type EarnRecord,
  type LedgerConfig,
  type LedgerEntry,
  type LedgerStore,
  type LedgerTx,
  type PeriodRecord,
  type PhotoHashRecord,
  ZERO_BALANCE,
} from "./ledger";

const UID = "test-user-1";
const OTHER_UID = "test-user-2";
const NOW = Date.UTC(2026, 10, 28, 15, 0, 0);

function hash(n: number): string {
  return n.toString(16).padStart(64, "0");
}

class MemoryStore implements LedgerStore {
  config: LedgerConfig | null = { ...DEFAULT_LEDGER_CONFIG, enabled: true, pilotUids: [] };
  balances = new Map<string, Balance>();
  earns = new Map<string, EarnRecord>();
  hashes = new Map<string, PhotoHashRecord>();
  periods = new Map<string, PeriodRecord>();
  ledger: LedgerEntry[] = [];
  cashouts = new Map<string, CashoutRequest>();

  async getConfig(): Promise<LedgerConfig | null> {
    return this.config;
  }

  async runTransaction<T>(fn: (tx: LedgerTx) => Promise<T>): Promise<T> {
    // Tests run sequentially, so a straight-line "transaction" is a
    // faithful stand-in for the atomicity the Firestore version gets
    // from runTransaction.
    const store = this;
    const tx: LedgerTx = {
      async getBalance(uid) {
        return store.balances.get(uid) ?? null;
      },
      async getEarn(uid, carKey, kind) {
        return store.earns.get(`${uid}__${carKey}__${kind}`) ?? null;
      },
      async getPhotoHash(h) {
        return store.hashes.get(h) ?? null;
      },
      async getPeriod(_uid, periodKey) {
        return store.periods.get(periodKey) ?? null;
      },
      async sumAvailableEarns(uid, nowMs) {
        let total = 0;
        for (const entry of store.ledger) {
          if (
            entry.uid === uid &&
            entry.kind === "earn" &&
            entry.availableAtMs !== null &&
            entry.availableAtMs <= nowMs
          ) {
            total += entry.points;
          }
        }
        return total;
      },
      createEarn(id, record) {
        store.earns.set(id, record);
      },
      createPhotoHash(h, record) {
        store.hashes.set(h, record);
      },
      createLedgerEntry(entry) {
        store.ledger.push(entry);
      },
      createCashout(record) {
        const id = `cashout_${store.cashouts.size + 1}`;
        store.cashouts.set(id, record);
        return id;
      },
      setBalance(uid, balance) {
        store.balances.set(uid, balance);
      },
      setPeriod(_uid, periodKey, period) {
        store.periods.set(periodKey, period);
      },
    };
    return fn(tx);
  }
}

describe("validateEarnInput", () => {
  test("accepts car_owned and car_photo with a SHA-256 photo hash", () => {
    expect(validateEarnInput({ kind: "car_owned", carKey: "bone-shaker", photoHash: hash(1) })).toEqual({
      kind: "car_owned",
      carKey: "bone-shaker",
      photoHash: hash(1),
    });
  });

  test("rejects kinds that are never cashable (daily visit, target, TH)", () => {
    for (const kind of ["daily", "daily_visit", "target", "th", "sth", "extra_copy", "welcome"]) {
      expect(() => validateEarnInput({ kind, carKey: "x", photoHash: hash(1) })).toThrow(LedgerError);
    }
  });

  test("rejects a missing or malformed photo hash", () => {
    expect(() => validateEarnInput({ kind: "car_owned", carKey: "x", photoHash: "" })).toThrow(
      LedgerError,
    );
    expect(() =>
      validateEarnInput({ kind: "car_owned", carKey: "x", photoHash: "not-a-hash" }),
    ).toThrow(LedgerError);
    expect(() => validateEarnInput({ kind: "car_owned", carKey: "x" })).toThrow(LedgerError);
  });
});

describe("processEarn", () => {
  test("verified car log with photo earns 10 cashable points", async () => {
    const store = new MemoryStore();
    const res = await processEarn(store, UID, { kind: "car_owned", carKey: "bone-shaker", photoHash: hash(1) }, NOW);
    expect(res).toEqual({
      awarded: 10,
      alreadyEarned: false,
      balance: 10,
      availableAtMs: NOW + 7 * 24 * 60 * 60 * 1000,
    });
    expect(store.balances.get(UID)).toMatchObject({ balance: 10, lifetimeEarned: 10 });
    // Full audit trail: one ledger entry with the balance after it.
    expect(store.ledger).toHaveLength(1);
    expect(store.ledger[0]).toMatchObject({
      kind: "earn",
      carKey: "bone-shaker",
      points: 10,
      balanceAfter: 10,
    });
  });

  test("first photo on a car earns 5 cashable points", async () => {
    const store = new MemoryStore();
    const res = await processEarn(store, UID, { kind: "car_photo", carKey: "twin-mill", photoHash: hash(2) }, NOW);
    expect(res.awarded).toBe(5);
    expect(res.balance).toBe(5);
  });

  test("same car logged twice earns once — deletes do not reset it", async () => {
    const store = new MemoryStore();
    const event = { kind: "car_owned" as const, carKey: "bone-shaker", photoHash: hash(3) };
    const first = await processEarn(store, UID, event, NOW);
    expect(first.awarded).toBe(10);
    // Second submit, same car and kind (even with a different photo):
    // the once-per-car record answers, no new points.
    const second = await processEarn(
      store,
      UID,
      { kind: "car_owned", carKey: "bone-shaker", photoHash: hash(4) },
      NOW + 1000,
    );
    expect(second).toMatchObject({ awarded: 0, alreadyEarned: true, balance: 10 });
    expect(store.ledger).toHaveLength(1);
  });

  test("same photo used for a different car earns nothing", async () => {
    const store = new MemoryStore();
    await processEarn(store, UID, { kind: "car_owned", carKey: "car-a", photoHash: hash(5) }, NOW);
    await expect(
      processEarn(store, UID, { kind: "car_owned", carKey: "car-b", photoHash: hash(5) }, NOW),
    ).rejects.toThrow(LedgerError);
    expect(store.balances.get(UID)?.balance).toBe(10);
  });

  test("same photo used by a different account earns nothing", async () => {
    const store = new MemoryStore();
    await processEarn(store, UID, { kind: "car_owned", carKey: "car-a", photoHash: hash(6) }, NOW);
    await expect(
      processEarn(store, OTHER_UID, { kind: "car_owned", carKey: "car-a", photoHash: hash(6) }, NOW),
    ).rejects.toThrow(LedgerError);
  });

  test("daily cap: the 21st verified car in one day is refused", async () => {
    const store = new MemoryStore();
    for (let i = 0; i < 20; i++) {
      await processEarn(store, UID, { kind: "car_owned", carKey: `car-${i}`, photoHash: hash(100 + i) }, NOW);
    }
    expect(store.balances.get(UID)?.balance).toBe(200);
    await expect(
      processEarn(store, UID, { kind: "car_owned", carKey: "car-20", photoHash: hash(120) }, NOW),
    ).rejects.toThrow(/Daily cashable cap/);
  });

  test("monthly cap is enforced from the config", async () => {
    const store = new MemoryStore();
    store.config = { ...DEFAULT_LEDGER_CONFIG, enabled: true, pilotUids: [], monthlyCapPoints: 25 };
    await processEarn(store, UID, { kind: "car_owned", carKey: "a", photoHash: hash(201) }, NOW);
    await processEarn(store, UID, { kind: "car_owned", carKey: "b", photoHash: hash(202) }, NOW);
    await expect(
      processEarn(store, UID, { kind: "car_owned", carKey: "c", photoHash: hash(203) }, NOW),
    ).rejects.toThrow(/Monthly cashable cap/);
  });

  test("disabled ledger refuses earns", async () => {
    const store = new MemoryStore();
    store.config = { ...DEFAULT_LEDGER_CONFIG, enabled: false, pilotUids: [] };
    await expect(
      processEarn(store, UID, { kind: "car_owned", carKey: "a", photoHash: hash(7) }, NOW),
    ).rejects.toThrow(/not enabled/);
  });

  test("account outside the pilot is refused", async () => {
    const store = new MemoryStore();
    store.config = { ...DEFAULT_LEDGER_CONFIG, enabled: true, pilotUids: [UID] };
    await expect(
      processEarn(store, OTHER_UID, { kind: "car_owned", carKey: "a", photoHash: hash(8) }, NOW),
    ).rejects.toThrow(/not in the cashable-points pilot/);
  });
});

describe("processCashoutRequest", () => {
  async function earnMany(store: MemoryStore, count: number, startDay: number, days = 1): Promise<void> {
    // Earn `count` cars spread over `days` consecutive days from
    // Nov `startDay`, 12:00 UTC each day. Each earn is 10 points.
    const perDay = Math.ceil(count / days);
    for (let i = 0; i < count; i++) {
      const dayMs = Date.UTC(2026, 10, startDay + Math.floor(i / perDay), 12, 0, 0);
      await processEarn(
        store,
        UID,
        { kind: "car_owned", carKey: `car-${i}`, photoHash: hash(1000 + i) },
        dayMs,
      );
    }
  }

  test("below the $5 minimum (500 points) is refused", async () => {
    const store = new MemoryStore();
    await earnMany(store, 10, 1); // 100 points
    await expect(processCashoutRequest(store, UID, 100, NOW)).rejects.toThrow(/Minimum cash-out/);
  });

  test("points still inside the 7-day hold cannot be cashed out", async () => {
    const store = new MemoryStore();
    // 500 cars would blow the monthly cap, so use a raised-cap config
    // for this test only — the hold rule is what is under test.
    store.config = {
      ...DEFAULT_LEDGER_CONFIG,
      enabled: true,
      pilotUids: [],
      dailyCapPoints: 10000,
      monthlyCapPoints: 10000,
    };
    await earnMany(store, 500, 25, 2); // 5,000 points, all earned Nov 25–26 — inside the hold on Nov 28
    // Nov 28: none of it has cleared the 7-day hold yet.
    await expect(processCashoutRequest(store, UID, 5000, NOW)).rejects.toThrow(/7-day hold/);
  });

  test("a cleared request is held, moves points to heldBalance, and pays nothing", async () => {
    const store = new MemoryStore();
    store.config = {
      ...DEFAULT_LEDGER_CONFIG,
      enabled: true,
      pilotUids: [],
      dailyCapPoints: 10000,
      monthlyCapPoints: 10000,
    };
    await earnMany(store, 500, 1, 21); // 5,000 points, earned Nov 1–21, hold cleared by Nov 28
    const res = await processCashoutRequest(store, UID, 5000, NOW);
    expect(res).toEqual({ requestId: "cashout_1", points: 5000, dollars: 50, status: "held" });
    expect(store.balances.get(UID)).toMatchObject({
      balance: 0,
      heldBalance: 5000,
      lifetimeEarned: 5000,
      lifetimeCashedOut: 0,
    });
    // The request sits at "held" — nothing in Phase 1 can pay it.
    expect(store.cashouts.get("cashout_1")?.status).toBe("held");
    expect(store.ledger.some((e) => e.kind === "cashout_hold" && e.points === -5000)).toBe(true);
  });

  test("cash-out above the balance is refused", async () => {
    const store = new MemoryStore();
    await earnMany(store, 10, 1);
    await expect(processCashoutRequest(store, UID, 5000, NOW)).rejects.toThrow(/Not enough/);
  });
});

describe("audit trail", () => {
  test("every movement records time, reason, and balance after", async () => {
    const store = new MemoryStore();
    await processEarn(store, UID, { kind: "car_owned", carKey: "a", photoHash: hash(301) }, NOW);
    await processEarn(store, UID, { kind: "car_photo", carKey: "a", photoHash: hash(302) }, NOW + 5000);
    expect(store.ledger).toHaveLength(2);
    expect(store.ledger[0].balanceAfter).toBe(10);
    expect(store.ledger[1].balanceAfter).toBe(15);
    for (const entry of store.ledger) {
      expect(entry.createdAtMs).toBeGreaterThan(0);
      expect(entry.reason.length).toBeGreaterThan(0);
    }
  });
});
