import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  buildTripSeal,
  fromHex,
  gateOfferDigest,
  hash,
  receiptInclusion,
  receiptsRoot,
  signGateOffer,
  signGateReturn,
  toHex,
  utf8,
  verifyInclusion,
  type GateEvidence,
  type GateStage,
  type ManifestTrip,
  type Registry,
  type SealBatchInput,
} from '@proofpath/protocol';
import { fixtureKey } from './build.js';

// The relayer's seal builder against the signed fixtures: it must reach the
// same outcomes as the validator's generated tests (seal_fixture.ak) and
// leave out every forgery the validator refuses.

const read = <T>(name: string): T => JSON.parse(readFileSync(new URL(`../${name}`, import.meta.url), 'utf8')) as T;
const { examples, tripId } = read<{ tripId: string; examples: { name: string; kind: string; evidence: unknown }[] }>('examples.json');
const { registry } = read<{ registry: Registry }>('registry.json');

const gate = (name: string): GateEvidence => examples.find((e) => e.name === name)?.evidence as GateEvidence;
const batch = (e: GateEvidence, oneSided = false): SealBatchInput => ({
  offer: e.offer,
  receiverSignature: e.receiverSignature,
  ...(oneSided ? {} : { giver: { ret: e.ret, signature: e.giverSignature } }),
});

const a2: GateStage = { schoolId: 'school-a', phase: 'H2' };
const a3: GateStage = { schoolId: 'school-a', phase: 'H3' };
const b2: GateStage = { schoolId: 'school-b', phase: 'H2' };
const day = { dayStart: Date.parse('2026-11-26T00:00:00Z'), cutoff: Date.parse('2026-11-26T12:00:00Z'), registry };

const trip = (gates: GateStage[], stops: ManifestTrip['stops'] = []): ManifestTrip => ({
  tripId,
  tripRef: '01'.repeat(32),
  planVersion: 1,
  planEditsRoot: toHex(hash()),
  schools: [
    { schoolId: 'school-a', policyId: 'aa'.repeat(28) },
    { schoolId: 'school-b', policyId: 'bb'.repeat(28) },
  ],
  gates,
  stops,
});

const seal = (gates: GateStage[], batches: SealBatchInput[], extra: { openCases?: number; stops?: ManifestTrip['stops'] } = {}) =>
  buildTripSeal({ trip: trip(gates, extra.stops), batches, committedStops: [], openCases: extra.openCases ?? 0, receipts: [] }, day);

/** A real batch re-signed by another receiver key, like the forgeries in seal_fixture.ak. */
function resignedReceiver(e: GateEvidence, label: string, receiverRole = e.offer.receiverRole): SealBatchInput {
  const kp = fixtureKey(label);
  const offer = { ...e.offer, receiverKey: toHex(kp.publicKey), receiverRole, scope: { ...e.offer.scope, batchId: `forged-${label}` } };
  const ret = { ...e.ret, offerDigest: gateOfferDigest(offer) };
  const giver = fixtureKey('driver-1');
  return { offer, receiverSignature: signGateOffer(offer, kp.secretKey), giver: { ret, signature: signGateReturn(ret, giver.secretKey) } };
}

describe('relayer seal builder', () => {
  it('seals school A’s matched day as Complete', () => {
    const s = seal([a2, a3], [batch(gate('h2-school-a')), batch(gate('h3-school-a'))]);
    expect(s.refused).toEqual([]);
    expect(s.datum.outcome).toBe('Complete');
    expect(s.datum.gates.map((g) => g.receiverRoot === g.giverRoot)).toEqual([true, true]);
  });

  it('records differing roots as a Discrepancy instead of refusing them', () => {
    const s = seal([a2, a3], [batch(gate('h2-school-a')), batch(gate('h3-school-a-unticked'))]);
    expect(s.refused).toEqual([]);
    expect(s.datum).toMatchObject({ outcome: 'Discrepancy', faults: ['mismatch'] });
  });

  it('counts a one-sided batch as missing and keeps both faults on the demo day', () => {
    expect(seal([a2, a3], [batch(gate('h2-school-a')), batch(gate('h3-school-a'), true)]).datum.outcome).toBe('Incomplete');
    const demo = seal([a2, b2, a3], [batch(gate('h2-school-a')), batch(gate('h2-school-b-wrong-parent')), batch(gate('h3-school-a'))], {
      openCases: 1,
      stops: [{ childRef: '04'.repeat(32), kind: 'H4' }],
    });
    expect(demo.datum).toMatchObject({ outcome: 'Incomplete', faults: ['missing_required', 'mismatch'] });
    expect(demo.redeemer.missingStops).toBe(1);
  });

  it('leaves out forgeries the validator would refuse and sends them to review', () => {
    const h2a = gate('h2-school-a');
    const s = seal(
      [a2],
      [
        resignedReceiver(h2a, 'driver-sub-1'),
        resignedReceiver(h2a, 'gate-b'),
        resignedReceiver(h2a, 'gate-a-old'),
        resignedReceiver(h2a, 'driver-1'),
        { ...batch(h2a), offer: { ...h2a.offer, observedCount: h2a.offer.observedCount - 1 } },
        batch(gate('h3-school-a')),
      ],
    );
    expect(s.refused.map((r) => r.reasons)).toEqual([
      ['receiver_not_credentialed'],
      ['receiver_not_credentialed'],
      ['receiver_not_credentialed'],
      ['same_key_both_sides', 'receiver_not_credentialed'],
      ['receiver_signature_invalid', 'offer_digest_mismatch'],
      ['stage_not_required'],
    ]);
    expect(s.redeemer.batches).toEqual([]);
    expect(s.datum.outcome).toBe('Incomplete');
  });

  it('refuses an unapproved operator’s driver and batches outside the trip day', () => {
    const h2a = gate('h2-school-a');
    const driverX = fixtureKey('driver-x');
    const ret = { ...h2a.ret, giverKey: toHex(driverX.publicKey) };
    const unapproved = { ...batch(h2a), giver: { ret, signature: signGateReturn(ret, driverX.secretKey) } };
    expect(seal([a2], [unapproved]).refused[0]?.reasons).toEqual(['giver_not_credentialed']);
    const early = buildTripSeal(
      { trip: trip([a2]), batches: [batch(h2a)], committedStops: [], openCases: 0, receipts: [] },
      { ...day, cutoff: h2a.offer.expiresAt - 1 },
    );
    expect(early.refused[0]?.reasons).toEqual(['outside_trip_day']);
  });

  it('gives each family an inclusion path to the sealed receipts root', () => {
    const receipts = ['h1', 'h2', 'h3', 'h4', 'h5'].map((l) => toHex(hash(utf8(l))));
    const root = receiptsRoot(receipts);
    expect(receiptsRoot([...receipts].reverse())).toBe(root);
    const path = receiptInclusion(receipts, receipts[3]!);
    expect(verifyInclusion(fromHex(receipts[3]!), path.index, path.treeSize, path.siblings.map((s) => fromHex(s)), fromHex(root))).toBe(true);
  });
});
