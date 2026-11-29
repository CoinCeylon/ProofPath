import { fromHex, HASH_LEN, hash, toHex, utf8 } from './bytes.js';
import type { SealOutcome } from './custody.js';
import { ByteWriter } from './encoding.js';

// The seal outcome rule from the implementation plan (28 Nov, day manifest):
// missing required proof → Incomplete; otherwise any mismatch → Discrepancy;
// otherwise Complete. When both faults occur the outcome is Incomplete, and
// both are kept in the audit record.

export interface SealFindings {
  /** Expected stages in the signed plan manifest with no committed proof. */
  missingRequired: number;
  /** Gate batches whose two signed roots differ, plus open mismatch cases. */
  mismatches: number;
}

export interface SealResult {
  outcome: SealOutcome;
  /** Every fault found, for the audit record, even when the outcome names only one. */
  faults: ('missing_required' | 'mismatch')[];
}

export function sealOutcome(f: SealFindings): SealResult {
  if (!Number.isInteger(f.missingRequired) || f.missingRequired < 0) throw new Error('missingRequired must be a count');
  if (!Number.isInteger(f.mismatches) || f.mismatches < 0) throw new Error('mismatches must be a count');
  const faults: SealResult['faults'] = [];
  if (f.missingRequired > 0) faults.push('missing_required');
  if (f.mismatches > 0) faults.push('mismatch');
  const outcome: SealOutcome = f.missingRequired > 0 ? 'Incomplete' : f.mismatches > 0 ? 'Discrepancy' : 'Complete';
  return { outcome, faults };
}

export const TRIP_REF_DOMAIN = 'proofpath/trip-ref/v1';

/**
 * The trip's public name in its seal: BLAKE2b-256 over the trip salt and id.
 * The salt is fresh per trip, so seals from different days can't be linked.
 */
export function tripRef(tripSaltHex: string, tripId: string): string {
  const body = new ByteWriter().fixed(fromHex(tripSaltHex), HASH_LEN, 'tripSalt').text(tripId, 'tripId').finish();
  return toHex(hash(utf8(`${TRIP_REF_DOMAIN}\n`), body));
}

/** A gate stage the signed plan manifest requires. */
export interface GateStage {
  schoolId: string;
  phase: 'H2' | 'H3';
}

/** A gate batch as the seal sees it, after its signatures and credentials have been checked. */
export interface SealedBatch extends GateStage {
  /** The giver returned the offer, so both sides signed. */
  paired: boolean;
  /** Both sides signed the same observed root and count. */
  matched: boolean;
}

/**
 * Counts a trip's faults the way the trip-seal validator does: a required gate
 * stage with no paired batch is missing, and a paired batch whose roots differ
 * is a mismatch. Missing stop stages and open cases come from the coordinator.
 */
export function tripSealFindings(t: {
  expected: readonly GateStage[];
  batches: readonly SealedBatch[];
  missingStops: number;
  openCases: number;
}): SealFindings {
  const same = (a: GateStage, b: GateStage) => a.schoolId === b.schoolId && a.phase === b.phase;
  for (const b of t.batches) {
    if (!t.expected.some((s) => same(s, b))) throw new Error(`batch for ${b.phase} at ${b.schoolId} is not a required stage`);
  }
  const missingGates = t.expected.filter((s) => !t.batches.some((b) => b.paired && same(s, b))).length;
  const mismatchedGates = t.batches.filter((b) => b.paired && !b.matched).length;
  return { missingRequired: missingGates + t.missingStops, mismatches: mismatchedGates + t.openCases };
}
