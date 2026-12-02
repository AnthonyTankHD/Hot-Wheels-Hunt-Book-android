// Emulator test for the cashable-points ledger — Phase 1.
//
// Run with the emulators up (from the repo root):
//   JAVA_HOME=~/workspace/jdk17-temurin \
//     ~/.bun/bin/firebase emulators:start --only auth,firestore,functions
// then in another shell:
//   node functions/emulator-test/run.mjs
//
// What it proves (the unit tests prove the ledger math; this proves the
// wiring): the functions load in the emulator, the callable enforces
// auth, the transaction writes land in real Firestore, the rules deny
// direct client writes to the ledger, and the existing chat rules
// still behave. It does NOT deploy anything and it does NOT touch the
// real Firebase project — everything runs against the local emulators.
//
// Exit 0 = all checks pass. Any failure prints the check name and
// exits 1.

import { initializeApp as initAdmin } from "firebase-admin/app";
import { getFirestore as getAdminFirestore } from "firebase-admin/firestore";
import { initializeApp as initClient } from "firebase/app";
import {
  connectAuthEmulator,
  createUserWithEmailAndPassword,
  getAuth,
  signInWithEmailAndPassword,
} from "firebase/auth";
import { connectFirestoreEmulator, getFirestore } from "firebase/firestore";
import { connectFunctionsEmulator, getFunctions, httpsCallable } from "firebase/functions";
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
} from "@firebase/rules-unit-testing";
import { doc, getDoc, setDoc } from "firebase/firestore";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const RULES = readFileSync(join(__dirname, "..", "..", "firestore.rules"), "utf8");

const PROJECT_ID = "hot-wheels-hunt-book";
const FIREBASE_CONFIG = {
  apiKey: "fake-api-key",
  authDomain: `${PROJECT_ID}.firebaseapp.com`,
  projectId: PROJECT_ID,
};

const HASH_1 = "a".repeat(64);
const HASH_2 = "b".repeat(64);

let failures = 0;
function check(name, ok, extra = "") {
  // eslint-disable-next-line no-console
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? ` — ${extra}` : ""}`);
  if (!ok) failures += 1;
}

async function main() {
  // --- Admin SDK pointed at the emulators (seeding + verification) ---
  process.env.FIRESTORE_EMULATOR_HOST = "localhost:8080";
  process.env.FIREBASE_AUTH_EMULATOR_HOST = "localhost:9099";
  const adminApp = initAdmin({ projectId: PROJECT_ID });
  const adminDb = getAdminFirestore(adminApp);

  // --- Client SDK pointed at the emulators ---
  const clientApp = initClient(FIREBASE_CONFIG);
  const auth = getAuth(clientApp);
  const db = getFirestore(clientApp);
  const functions = getFunctions(clientApp);
  connectAuthEmulator(auth, "http://localhost:9099");
  connectFirestoreEmulator(db, "localhost", 8080);
  connectFunctionsEmulator(functions, "localhost", 5001);

  // --- Seed the pilot config (as the deploy checklist requires) ---
  await adminDb.doc("cashable_config/global").set({
    enabled: true,
    pilotUids: [], // replaced with the real Auth-emulator uid just below
    ratePointsPerDollar: 100,
    minCashoutPoints: 500,
    holdDays: 7,
    dailyCapPoints: 200,
    monthlyCapPoints: 2000,
  });

  // --- Sign in as the pilot user ---
  const cred = await createUserWithEmailAndPassword(auth, "pilot@example.com", "test-password-1");
  const pilotUid = cred.user.uid;
  // The pilot allowlist must hold the real uid the Auth emulator issued.
  await adminDb.doc("cashable_config/global").update({ pilotUids: [pilotUid] });

  const submitEarn = httpsCallable(functions, "submitCashableEarn");
  const requestCashout = httpsCallable(functions, "requestCashout");

  // 1. Verified car log with photo earns 10.
  const r1 = await submitEarn({ kind: "car_owned", carKey: "bone-shaker", photoHash: HASH_1 });
  check("earn: verified car log with photo awards 10", r1.data.awarded === 10 && r1.data.balance === 10, JSON.stringify(r1.data));

  // 2. Same car again earns nothing (already-earned, no double count).
  const r2 = await submitEarn({ kind: "car_owned", carKey: "bone-shaker", photoHash: HASH_2 });
  check("earn: same car twice earns once", r2.data.awarded === 0 && r2.data.alreadyEarned === true, JSON.stringify(r2.data));

  // 3. First photo on the car earns 5.
  const r3 = await submitEarn({ kind: "car_photo", carKey: "bone-shaker", photoHash: HASH_2 });
  check("earn: first photo on a car awards 5", r3.data.awarded === 5 && r3.data.balance === 15, JSON.stringify(r3.data));

  // 4. Same photo for a different car is refused.
  try {
    await submitEarn({ kind: "car_owned", carKey: "twin-mill", photoHash: HASH_1 });
    check("earn: same photo, different car is refused", false, "call succeeded");
  } catch (e) {
    check("earn: same photo, different car is refused", e.code === "functions/already-exists", e.code);
  }

  // 5. A kind that is never cashable (daily visit) is refused.
  try {
    await submitEarn({ kind: "daily", carKey: "twin-mill", photoHash: "c".repeat(64) });
    check("earn: daily-visit kind is refused", false, "call succeeded");
  } catch (e) {
    check("earn: daily-visit kind is refused", e.code === "functions/invalid-argument", e.code);
  }

  // 6. Unauthenticated calls are refused.
  await auth.signOut();
  try {
    await submitEarn({ kind: "car_owned", carKey: "x", photoHash: "d".repeat(64) });
    check("earn: unauthenticated call is refused", false, "call succeeded");
  } catch (e) {
    check("earn: unauthenticated call is refused", e.code === "functions/unauthenticated", e.code);
  }
  // Sign back in for the remaining checks.
  await signInWithEmailAndPassword(auth, "pilot@example.com", "test-password-1");

  // 7. Ledger state in Firestore matches the calls above.
  const balSnap = await adminDb.doc(`cashable_balances/${pilotUid}`).get();
  const bal = balSnap.data();
  check("ledger: balance is 15 after the earns", bal?.balance === 15 && bal?.lifetimeEarned === 15, JSON.stringify(bal));
  const ledgerSnap = await adminDb
    .collection("cashable_ledger")
    .where("uid", "==", pilotUid)
    .get();
  check(
    "ledger: two earn entries with running balances 10 and 15",
    ledgerSnap.size === 2 &&
      ledgerSnap.docs.map((d) => d.data().balanceAfter).sort().join(",") === "10,15",
    `entries: ${ledgerSnap.size}`,
  );

  // 8. Cash-out below the minimum is refused (proves the callable validates).
  try {
    await requestCashout({ points: 100 });
    check("cashout: below-minimum request is refused", false, "call succeeded");
  } catch (e) {
    check("cashout: below-minimum request is refused", e.code === "functions/failed-precondition", e.code);
  }

  // 9. A cleared held request: seed 6,000 available points, then request 5,000.
  const pastMs = Date.now() - 8 * 24 * 60 * 60 * 1000;
  await adminDb.doc(`cashable_balances/${pilotUid}`).set({
    balance: 6000,
    lifetimeEarned: 6000,
    lifetimeCashedOut: 0,
    heldBalance: 0,
    updatedAtMs: pastMs,
  });
  await adminDb.collection("cashable_ledger").add({
    uid: pilotUid,
    kind: "earn",
    carKey: "seed-car",
    photoHash: "e".repeat(64),
    points: 6000,
    balanceAfter: 6000,
    reason: "Seeded for emulator test",
    earnedAtMs: pastMs,
    availableAtMs: pastMs + 7 * 24 * 60 * 60 * 1000,
    createdAtMs: pastMs,
  });
  const r9 = await requestCashout({ points: 5000 });
  check(
    "cashout: cleared request is HELD at $50, no payout",
    r9.data.status === "held" && r9.data.points === 5000 && r9.data.dollars === 50,
    JSON.stringify(r9.data),
  );
  const bal2 = (await adminDb.doc(`cashable_balances/${pilotUid}`).get()).data();
  check(
    "cashout: points moved to heldBalance, balance reduced",
    bal2?.balance === 1000 && bal2?.heldBalance === 5000,
    JSON.stringify(bal2),
  );
  const reqSnap = await adminDb
    .collection("cashable_cashouts")
    .where("uid", "==", pilotUid)
    .get();
  check("cashout: held request doc exists with status held", reqSnap.size === 1 && reqSnap.docs[0].data().status === "held");

  // --- Rules tests (direct client access, no functions involved) ---
  const testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { host: "localhost", port: 8080, rules: RULES },
  });
  const alice = testEnv.authenticatedContext(pilotUid);
  const bob = testEnv.authenticatedContext("someone-else");
  const anon = testEnv.unauthenticatedContext();

  // Direct client write to the ledger is denied — the core Phase 1 guarantee.
  await assertFails(
    setDoc(doc(alice.firestore(), "cashable_ledger", "forged-entry"), {
      uid: pilotUid,
      kind: "earn",
      points: 999999,
    }),
  ).then(
    () => check("rules: direct client write to cashable_ledger is denied", true),
    () => check("rules: direct client write to cashable_ledger is denied", false),
  );
  await assertFails(
    setDoc(doc(alice.firestore(), "cashable_balances", pilotUid), { balance: 999999 }),
  ).then(
    () => check("rules: direct client write to cashable_balances is denied", true),
    () => check("rules: direct client write to cashable_balances is denied", false),
  );
  await assertFails(
    setDoc(doc(alice.firestore(), "cashable_photo_hashes", "f".repeat(64)), { uid: pilotUid }),
  ).then(
    () => check("rules: direct client write to cashable_photo_hashes is denied", true),
    () => check("rules: direct client write to cashable_photo_hashes is denied", false),
  );

  // Owner can read their own balance; nobody else can; anon cannot.
  await assertSucceeds(getDoc(doc(alice.firestore(), "cashable_balances", pilotUid))).then(
    () => check("rules: owner can read own balance", true),
    () => check("rules: owner can read own balance", false),
  );
  await assertFails(getDoc(doc(bob.firestore(), "cashable_balances", pilotUid))).then(
    () => check("rules: another user cannot read your balance", true),
    () => check("rules: another user cannot read your balance", false),
  );
  await assertFails(getDoc(doc(anon.firestore(), "cashable_balances", pilotUid))).then(
    () => check("rules: signed-out users cannot read balances", true),
    () => check("rules: signed-out users cannot read balances", false),
  );

  // Existing chat rules still behave (regression check).
  await assertSucceeds(
    setDoc(doc(alice.firestore(), "rooms/general/messages", "test-msg-1"), {
      uid: pilotUid,
      displayName: "Pilot",
      text: "hello",
      createdAt: Date.now(),
      likedBy: {},
    }),
  ).then(
    () => check("rules: chat rooms still accept signed-in messages", true),
    () => check("rules: chat rooms still accept signed-in messages", false),
  );
  await assertFails(
    setDoc(doc(bob.firestore(), "rooms/general/messages", "test-msg-1"), {
      uid: pilotUid,
      displayName: "Pilot",
      text: "edited by someone else",
      createdAt: Date.now(),
      likedBy: {},
    }),
  ).then(
    () => check("rules: chat messages still cannot be edited by others", true),
    () => check("rules: chat messages still cannot be edited by others", false),
  );

  await testEnv.cleanup();
  // eslint-disable-next-line no-console
  console.log(failures === 0 ? "\nALL EMULATOR CHECKS PASSED" : `\n${failures} CHECK(S) FAILED`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => {
  // eslint-disable-next-line no-console
  console.error("Emulator test crashed:", e);
  process.exit(1);
});
