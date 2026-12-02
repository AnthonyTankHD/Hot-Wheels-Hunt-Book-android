"use strict";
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
Object.defineProperty(exports, "__esModule", { value: true });
exports.FirestoreStore = void 0;
const firestore_1 = require("firebase-admin/firestore");
const config_1 = require("./config");
const ledger_1 = require("./ledger");
function col(db, name) {
    return db.collection(name);
}
class FirestoreTx {
    tx;
    db;
    constructor(tx, db) {
        this.tx = tx;
        this.db = db;
    }
    ref(collection, id) {
        return col(this.db, collection).doc(id);
    }
    async getBalance(uid) {
        const snap = await this.tx.get(this.ref(config_1.CASHABLE_COLLECTIONS.balances, uid));
        return snap.exists ? snap.data() : null;
    }
    async getEarn(uid, carKey, kind) {
        const snap = await this.tx.get(this.ref(config_1.CASHABLE_COLLECTIONS.earns, `${uid}__${carKey}__${kind}`));
        return snap.exists ? snap.data() : null;
    }
    async getPhotoHash(hash) {
        const snap = await this.tx.get(this.ref(config_1.CASHABLE_COLLECTIONS.photoHashes, hash));
        return snap.exists ? snap.data() : null;
    }
    async getPeriod(uid, periodKey) {
        const snap = await this.tx.get(this.ref(config_1.CASHABLE_COLLECTIONS.periods, periodKey));
        return snap.exists ? snap.data() : null;
    }
    async sumAvailableEarns(uid, nowMs) {
        const snap = await this.tx.get(col(this.db, config_1.CASHABLE_COLLECTIONS.ledger).where("uid", "==", uid));
        let total = 0;
        for (const doc of snap.docs) {
            const entry = doc.data();
            if (entry.kind === "earn" &&
                entry.availableAtMs !== null &&
                entry.availableAtMs <= nowMs) {
                total += entry.points;
            }
        }
        return total;
    }
    createEarn(id, record) {
        this.tx.set(this.ref(config_1.CASHABLE_COLLECTIONS.earns, id), record);
    }
    createPhotoHash(hash, record) {
        this.tx.set(this.ref(config_1.CASHABLE_COLLECTIONS.photoHashes, hash), record);
    }
    createLedgerEntry(entry) {
        this.tx.set(col(this.db, config_1.CASHABLE_COLLECTIONS.ledger).doc(), entry);
    }
    createCashout(record) {
        const ref = col(this.db, config_1.CASHABLE_COLLECTIONS.cashouts).doc();
        this.tx.set(ref, record);
        return ref.id;
    }
    setBalance(uid, balance) {
        this.tx.set(this.ref(config_1.CASHABLE_COLLECTIONS.balances, uid), balance);
    }
    setPeriod(uid, periodKey, period) {
        this.tx.set(this.ref(config_1.CASHABLE_COLLECTIONS.periods, periodKey), period);
    }
}
class FirestoreStore {
    db;
    constructor(db) {
        this.db = db ?? (0, firestore_1.getFirestore)();
    }
    async getConfig() {
        const snap = await col(this.db, config_1.CASHABLE_COLLECTIONS.config).doc("global").get();
        if (!snap.exists)
            return null;
        const data = snap.data();
        // Fill any missing field from the compiled-in defaults so a
        // half-written config doc can never produce an undefined cap.
        return { ...ledger_1.DEFAULT_LEDGER_CONFIG, ...data };
    }
    async runTransaction(fn) {
        return this.db.runTransaction(async (tx) => fn(new FirestoreTx(tx, this.db)));
    }
}
exports.FirestoreStore = FirestoreStore;
//# sourceMappingURL=firestore-store.js.map