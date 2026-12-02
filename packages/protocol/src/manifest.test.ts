import { describe, expect, it } from 'vitest';
import { hash, toHex, utf8 } from './bytes.js';
import { checkDayManifest, dayManifestDigest, dayManifestSigned, encodeDayManifest, planEditsRoot, signDayManifest, type DayManifest } from './manifest.js';
import { keyPairFromSeed } from './signing.js';

const coordinator = keyPairFromSeed(hash(utf8('manifest-test/coordinator')));
const h = (label: string) => toHex(hash(utf8(label)));

function sampleManifest(over: Partial<DayManifest> = {}): DayManifest {
  return {
    vanId: 'van-1',
    dayStart: Date.parse('2026-11-28T00:00:00Z'),
    cutoff: Date.parse('2026-11-28T12:00:00Z'),
    issuedAt: Date.parse('2026-11-28T12:05:00Z'),
    coordinatorKey: toHex(coordinator.publicKey),
    trips: [
      {
        tripId: 'trip-1',
        tripRef: h('trip-ref'),
        planVersion: 2,
        planEditsRoot: planEditsRoot([h('edit-1')]),
        schools: [{ schoolId: 'school-a', policyId: 'ab'.repeat(28) }],
        gates: [
          { schoolId: 'school-a', phase: 'H2' },
          { schoolId: 'school-a', phase: 'H3' },
        ],
        stops: [
          { childRef: h('child-1'), kind: 'H1' },
          { childRef: h('child-1'), kind: 'H4' },
        ],
      },
    ],
    ...over,
  };
}

describe('day manifest', () => {
  it('is signed by the coordinator under its own domain', () => {
    const signed = signDayManifest(sampleManifest(), coordinator.secretKey);
    expect(dayManifestSigned(signed)).toBe(true);
    expect(dayManifestSigned({ ...signed, manifest: sampleManifest({ cutoff: signed.manifest.cutoff + 1 }) })).toBe(false);
    expect(dayManifestSigned({ ...signed, signature: '00'.repeat(64) })).toBe(false);
  });

  it('changes its bytes when an expected stage or plan edit changes', () => {
    const base = sampleManifest();
    const trip = base.trips[0]!;
    const fewerGates = sampleManifest({ trips: [{ ...trip, gates: trip.gates.slice(0, 1) }] });
    const otherEdits = sampleManifest({ trips: [{ ...trip, planEditsRoot: planEditsRoot([h('edit-1'), h('edit-2')]) }] });
    const digests = [base, fewerGates, otherEdits].map(dayManifestDigest);
    expect(new Set(digests).size).toBe(3);
  });

  it('refuses malformed fields', () => {
    const trip = sampleManifest().trips[0]!;
    expect(() => encodeDayManifest(sampleManifest({ coordinatorKey: 'ab' }))).toThrow(/coordinatorKey/);
    expect(() => encodeDayManifest(sampleManifest({ trips: [{ ...trip, schools: [{ schoolId: 'school-a', policyId: 'ab' }] }] }))).toThrow(/policyId/);
    expect(() => encodeDayManifest(sampleManifest({ trips: [{ ...trip, tripId: '' }] }))).toThrow(/tripId/);
  });

  it('roots no plan edits as the empty tree', () => {
    expect(planEditsRoot([])).toBe(toHex(hash()));
    expect(planEditsRoot([h('a'), h('b')])).not.toBe(planEditsRoot([h('b'), h('a')]));
  });
});

describe('checking a manifest after the cutoff', () => {
  const key = toHex(coordinator.publicKey);
  const signed = (m: DayManifest) => signDayManifest(m, coordinator.secretKey);
  const afterCutoff = Date.parse('2026-11-28T12:10:00Z');

  it('accepts the coordinator’s manifest once the cutoff has passed', () => {
    expect(checkDayManifest(signed(sampleManifest()), { coordinatorKey: key, now: afterCutoff })).toEqual([]);
  });

  it('refuses it before the cutoff, or signed before the cutoff', () => {
    const m = sampleManifest();
    expect(checkDayManifest(signed(m), { coordinatorKey: key, now: m.cutoff - 1 })).toEqual(['before_cutoff']);
    expect(checkDayManifest(signed(sampleManifest({ issuedAt: m.cutoff - 1 })), { coordinatorKey: key, now: afterCutoff })).toEqual([
      'signed_before_cutoff',
    ]);
  });

  it('refuses another coordinator, a bad signature and a day over 24 hours', () => {
    const other = keyPairFromSeed(hash(utf8('manifest-test/other')));
    const m = sampleManifest({ coordinatorKey: toHex(other.publicKey) });
    expect(checkDayManifest(signDayManifest(m, other.secretKey), { coordinatorKey: key, now: afterCutoff })).toEqual(['wrong_coordinator']);
    expect(checkDayManifest({ ...signed(sampleManifest()), signature: '11'.repeat(64) }, { coordinatorKey: key, now: afterCutoff })).toEqual([
      'signature_invalid',
    ]);
    const long = sampleManifest({ dayStart: Date.parse('2026-11-27T11:59:59Z') });
    expect(checkDayManifest(signed(long), { coordinatorKey: key, now: afterCutoff })).toEqual(['day_too_long']);
  });

  it('refuses repeated trips and stages, and gates at a school the trip does not name', () => {
    const trip = sampleManifest().trips[0]!;
    const check = (m: DayManifest) => checkDayManifest(signed(m), { coordinatorKey: key, now: afterCutoff });
    expect(check(sampleManifest({ trips: [trip, { ...trip, tripId: 'trip-2' }] }))).toEqual(['duplicate_trip']);
    expect(check(sampleManifest({ trips: [{ ...trip, gates: [trip.gates[0]!, trip.gates[0]!] }] }))).toEqual(['duplicate_stage']);
    expect(check(sampleManifest({ trips: [{ ...trip, stops: [trip.stops[0]!, trip.stops[0]!] }] }))).toEqual(['duplicate_stage']);
    expect(check(sampleManifest({ trips: [{ ...trip, gates: [{ schoolId: 'school-b', phase: 'H2' }] }] }))).toEqual([
      'stage_for_unknown_school',
    ]);
    expect(check(sampleManifest({ trips: [] }))).toEqual(['no_trips']);
    const broken = { manifest: sampleManifest({ coordinatorKey: 'zz' }), signature: '00'.repeat(64) };
    expect(checkDayManifest(broken, { coordinatorKey: key, now: afterCutoff })).toEqual(['malformed']);
  });
});
