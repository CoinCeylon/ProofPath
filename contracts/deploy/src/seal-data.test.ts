import { describe, expect, it } from 'vitest';
import { readSealDatum, sealDatum, sealRedeemer } from './seal-data.js';

// Shapes only: whether the validator reads these bytes the same way is
// proved by sealing on the emulator (seal-tx.test.ts).

const root = 'ab'.repeat(32);

describe('seal plutus data', () => {
  it('encodes the datum with the Aiken constructor order', () => {
    const datum = sealDatum({
      tripRef: '01'.repeat(32),
      dayStart: 1,
      outcome: 'Incomplete',
      faults: ['missing_required', 'mismatch'],
      gates: [{ phase: 'H3', receiverRoot: root, giverRoot: null }],
      receiptsRoot: root,
    });
    // SealDatum (121) [trip_ref, 1, Incomplete = 123, [MissingRequired = 121, Mismatch = 122], [GateRecord [H3 = 122, root, None = 122]], root]
    expect(datum).toBe(
      `d8799f5820${'01'.repeat(32)}01d87b809fd87980d87a80ff9fd8799fd87a805820${root}d87a80ffff5820${root}ff`,
    );
  });

  it('encodes the redeemer with the trip id as utf-8 bytes and a missing giver as None', () => {
    const redeemer = sealRedeemer({
      dayStart: 0,
      cutoff: 2,
      trips: [
        {
          tripRef: '01'.repeat(32),
          tripId: 'trip-1',
          schools: [{ schoolId: 'a', policyId: 'cc'.repeat(28) }],
          expected: [{ schoolId: 'a', phase: 'H2' }],
          batches: [{ offer: '0a', receiverSignature: '0b', giver: null }],
          missingStops: 1,
          openCases: 0,
          receiptsRoot: root,
        },
      ],
    });
    expect(redeemer.startsWith('d8799f0002')).toBe(true);
    expect(redeemer).toContain(Buffer.from('trip-1').toString('hex'));
    expect(redeemer).toContain('9fd8799f410a410bd87a80ffff');
  });

  it('reads a datum back exactly as it was written', () => {
    const datum = {
      tripRef: '01'.repeat(32),
      dayStart: 1796153978000,
      outcome: 'Discrepancy' as const,
      faults: ['mismatch' as const],
      gates: [
        { phase: 'H2' as const, receiverRoot: root, giverRoot: 'cd'.repeat(32) },
        { phase: 'H3' as const, receiverRoot: root, giverRoot: null },
      ],
      receiptsRoot: root,
    };
    expect(readSealDatum(sealDatum(datum))).toEqual(datum);
  });

  it('refuses bytes that are not a seal datum', () => {
    expect(() => readSealDatum(sealRedeemer({ dayStart: 0, cutoff: 2, trips: [] }))).toThrow('not a SealDatum');
    // Outcome constructor 3, one past Incomplete (d87b80 → d87c80)
    const incomplete = sealDatum({ tripRef: '01'.repeat(32), dayStart: 1, outcome: 'Incomplete', faults: [], gates: [], receiptsRoot: root });
    expect(incomplete.split('d87b80')).toHaveLength(2);
    expect(() => readSealDatum(incomplete.replace('d87b80', 'd87c80'))).toThrow('not a SealDatum');
  });
});
