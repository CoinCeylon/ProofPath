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

const OUTCOMES = ['Complete', 'Discrepancy', 'Incomplete'] as const;
const FAULTS = ['missing_required', 'mismatch'] as const;
const PHASES = ['H2', 'H3'] as const;

/** Reads a seal's datum back from chain: the inverse of sealDatum. Throws if the bytes are not a SealDatum. */
export function readSealDatum(cbor: string): TripSealDatum {
  const bad = (): never => {
    throw new Error('not a SealDatum');
  };
  const constr = (x: Data | undefined, fields: number) => (x instanceof Constr && x.fields.length === fields ? x : bad());
  const bytes = (x: Data | undefined) => (typeof x === 'string' ? x : bad());
  const list = (x: Data | undefined) => (Array.isArray(x) ? x : bad());
  const tag = <T>(x: Data | undefined, names: readonly T[]): T => names[constr(x, 0).index] ?? bad();
  /** Option<ByteArray>: Some = 0 [bytes], None = 1 []. */
  const option = (x: Data | undefined) => {
    if (x instanceof Constr && x.index === 0 && x.fields.length === 1) return bytes(x.fields[0]);
    if (x instanceof Constr && x.index === 1 && x.fields.length === 0) return null;
    return bad();
  };

  const d = constr(Data.from(cbor), 6);
  if (d.index !== 0 || typeof d.fields[1] !== 'bigint') bad();
  return {
    tripRef: bytes(d.fields[0]),
    dayStart: Number(d.fields[1]),
    outcome: tag(d.fields[2], OUTCOMES),
    faults: list(d.fields[3]).map((f) => tag(f, FAULTS)),
    gates: list(d.fields[4]).map((g) => {
      const record = constr(g, 3);
      if (record.index !== 0) bad();
      const [phaseOf, receiverRoot, giverRoot] = record.fields;
      return { phase: tag(phaseOf, PHASES), receiverRoot: bytes(receiverRoot), giverRoot: option(giverRoot) };
    }),
    receiptsRoot: bytes(d.fields[5]),
  };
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
