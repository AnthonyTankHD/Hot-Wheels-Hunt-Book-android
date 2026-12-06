// Complete Edition name cleanup — post-derivation display-name override
// (overhaul plan §5.2/§5.3, Ship 2 / v99).
//
// The mapping table (scripts/ce-name-cleanup-table.json, 1,882 entries) maps
// wart display names -> clean display names. It is applied AFTER keys are
// computed, in all three places that turn a raw name into a display name:
//   scripts/gen-complete-edition.mjs       (emitted CE csv name, after candidateKey)
//   scripts/gen-complete-edition-index.mjs (importer index row name)
//   scripts/apply-customize.mjs            (catalog name, after key derivation)
// NEVER apply the table (or any title-casing) inside castname() or before a
// key is derived — that would re-derive keys for already-shipped chunks and
// break owned/photo/plan data saved under the old keys (plan §5.2).
// The table itself was drafted by scripts/ce-name-cleanup-build-table.mjs
// (rule + hand review of the odd shapes + acronym allowlist); the table is
// the artifact of record — the builder is the audit trail, not the build.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const CLEANUP_TABLE = JSON.parse(
  readFileSync(join(dirname(fileURLToPath(import.meta.url)), "ce-name-cleanup-table.json"), "utf8")
);

/** Post-derivation display-name override: clean name if the raw name is a wart, else unchanged. */
export function cleanupName(name) {
  return CLEANUP_TABLE[name] ?? name;
}
