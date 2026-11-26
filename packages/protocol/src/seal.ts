import type { SealOutcome } from './custody.js';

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
