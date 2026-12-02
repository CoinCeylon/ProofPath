import { Constr, Data } from '@lucid-evolution/lucid';
import { toHex, utf8, type GateStage, type TripSealDatum, type TripSealRedeemer } from '@proofpath/protocol';

// Plutus Data for the trip-seal validator (contracts/aiken/lib/proofpath/seal.ak).
// Aiken records are constructor 0 with their fields in order; enums are
// constructors in declaration order; Option is Some = 0, None = 1.

const some = (x: Data) => new Constr(0, [x]);
const none = () => new Constr(1, []);
const text = (s: string) => toHex(utf8(s));

/** Phase { H2, H3 } */
const phase = (p: 'H2' | 'H3') => new Constr(p === 'H2' ? 0 : 1, []);
/** SealOutcome { Complete, Discrepancy, Incomplete } */
const OUTCOME = { Complete: 0, Discrepancy: 1, Incomplete: 2 } as const;
/** Fault { MissingRequired, Mismatch } */
const FAULT = { missing_required: 0, mismatch: 1 } as const;

const gateStage = (s: GateStage) => new Constr(0, [text(s.schoolId), phase(s.phase)]);

/** TripSeal, one entry of the redeemer. */
export function tripSealData(t: TripSealRedeemer): Constr<Data> {
  return new Constr(0, [
    t.tripRef,
    text(t.tripId),
    t.schools.map((s) => new Constr(0, [text(s.schoolId), s.policyId])),
    t.expected.map(gateStage),
    t.batches.map(
      (b) =>
        new Constr(0, [b.offer, b.receiverSignature, b.giver ? some(new Constr(0, [b.giver.message, b.giver.signature])) : none()]),
    ),
    BigInt(t.missingStops),
    BigInt(t.openCases),
    t.receiptsRoot,
  ]);
}

/** SealRedeemer { day_start, cutoff, trips }: one van's day. */
export function sealRedeemer(r: { dayStart: number; cutoff: number; trips: TripSealRedeemer[] }): string {
  return Data.to(new Constr(0, [BigInt(r.dayStart), BigInt(r.cutoff), r.trips.map(tripSealData)]));
}

/** SealDatum: the permanent record locked with each seal token. */
export function sealDatum(d: TripSealDatum): string {
  return Data.to(
    new Constr(0, [
      d.tripRef,
      BigInt(d.dayStart),
      new Constr(OUTCOME[d.outcome], []),
      d.faults.map((f) => new Constr(FAULT[f], [])),
      d.gates.map((g) => new Constr(0, [phase(g.phase), g.receiverRoot, g.giverRoot === null ? none() : some(g.giverRoot)])),
      d.receiptsRoot,
    ]),
  );
}
