// Firestore-backed LedgerStore — the production implementation.
//
// Every write the ledger makes goes through here, inside a Firestore
// transaction, using the Admin SDK (which bypasses security rules — the
// rules deny all client writes to these collections, so the functions
// are the only writer). Reads inside the transaction use the
// transaction object, so the checks (once-per-car, photo-hash dedup,
// caps, hold) and the writes are atomic: two racing earn events for
// the same car cannot both land.
//
// Note on sumAvailableEarns: it queries by uid only and filters kind /
// availableAtMs in code, so no composite index is needed. At pilot
// scale (one collector) that is a handful of documents; at public
// scale it wants a composite index on (uid, kind, availableAtMs).

import {
  getFirestore,
  type DocumentReference,
  type Firestore,
  type Transaction,
} from "firebase-admin/firestore";
import { CASHABLE_COLLECTIONS, type CashableEarnKind } from "./config";
import {
  DEFAULT_LEDGER_CONFIG,
  type Balance,
  type CashoutRequest,
  type EarnRecord,
  type LedgerConfig,
  type LedgerEntry,
  type LedgerStore,
  type LedgerTx,
  type PeriodRecord,
  type PhotoHashRecord,
} from "./ledger";

function col(db: Firestore, name: string) {
  return db.collection(name);
}

class FirestoreTx implements LedgerTx {
  constructor(
    private readonly tx: Transaction,
    private readonly db: Firestore,
  ) {}

  private ref(collection: string, id: string): DocumentReference {
    return col(this.db, collection).doc(id);
  }

  async getBalance(uid: string): Promise<Balance | null> {
    const snap = await this.tx.get(this.ref(CASHABLE_COLLECTIONS.balances, uid));
    return snap.exists ? (snap.data() as Balance) : null;
  }

  async getEarn(uid: string, carKey: string, kind: CashableEarnKind): Promise<EarnRecord | null> {
    const snap = await this.tx.get(
      this.ref(CASHABLE_COLLECTIONS.earns, `${uid}__${carKey}__${kind}`),
    );
    return snap.exists ? (snap.data() as EarnRecord) : null;
  }

  async getPhotoHash(hash: string): Promise<PhotoHashRecord | null> {
    const snap = await this.tx.get(this.ref(CASHABLE_COLLECTIONS.photoHashes, hash));
    return snap.exists ? (snap.data() as PhotoHashRecord) : null;
  }

  async getPeriod(uid: string, periodKey: string): Promise<PeriodRecord | null> {
    const snap = await this.tx.get(this.ref(CASHABLE_COLLECTIONS.periods, periodKey));
    return snap.exists ? (snap.data() as PeriodRecord) : null;
  }

  async sumAvailableEarns(uid: string, nowMs: number): Promise<number> {
    const snap = await this.tx.get(
      col(this.db, CASHABLE_COLLECTIONS.ledger).where("uid", "==", uid),
    );
    let total = 0;
    for (const doc of snap.docs) {
      const entry = doc.data() as LedgerEntry;
      if (
        entry.kind === "earn" &&
        entry.availableAtMs !== null &&
        entry.availableAtMs <= nowMs
      ) {
        total += entry.points;
      }
    }
    return total;
  }

  createEarn(id: string, record: EarnRecord): void {
    this.tx.set(this.ref(CASHABLE_COLLECTIONS.earns, id), record);
  }

  createPhotoHash(hash: string, record: PhotoHashRecord): void {
    this.tx.set(this.ref(CASHABLE_COLLECTIONS.photoHashes, hash), record);
  }

  createLedgerEntry(entry: LedgerEntry): void {
    this.tx.set(col(this.db, CASHABLE_COLLECTIONS.ledger).doc(), entry);
  }

  createCashout(record: CashoutRequest): string {
    const ref = col(this.db, CASHABLE_COLLECTIONS.cashouts).doc();
    this.tx.set(ref, record);
    return ref.id;
  }

  setBalance(uid: string, balance: Balance): void {
    this.tx.set(this.ref(CASHABLE_COLLECTIONS.balances, uid), balance);
  }

  setPeriod(uid: string, periodKey: string, period: PeriodRecord): void {
    this.tx.set(this.ref(CASHABLE_COLLECTIONS.periods, periodKey), period);
  }
}

export class FirestoreStore implements LedgerStore {
  private readonly db: Firestore;

  constructor(db?: Firestore) {
    this.db = db ?? getFirestore();
  }

  async getConfig(): Promise<LedgerConfig | null> {
    const snap = await col(this.db, CASHABLE_COLLECTIONS.config).doc("global").get();
    if (!snap.exists) return null;
    const data = snap.data() as Partial<LedgerConfig>;
    // Fill any missing field from the compiled-in defaults so a
    // half-written config doc can never produce an undefined cap.
    return { ...DEFAULT_LEDGER_CONFIG, ...data };
  }

  async runTransaction<T>(fn: (tx: LedgerTx) => Promise<T>): Promise<T> {
    return this.db.runTransaction(async (tx) => fn(new FirestoreTx(tx, this.db)));
  }
}
