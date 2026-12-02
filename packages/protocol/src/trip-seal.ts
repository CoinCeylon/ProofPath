import { compareBytes, fromHex, HASH_LEN, KEY_LEN, SIG_LEN, toHex } from './bytes.js';
import type { SealOutcome } from './custody.js';
import { OFFER_TTL_MS } from './events.js';
import {
  DOMAINS,
  encodeGateOffer,
  encodeGateReturn,
  gateOfferDigest,
  type GateOffer,
  type GateReturn,
  type Hex,
} from './evidence.js';
import type { ManifestTrip, StopStage } from './manifest.js';
import { inclusionProof, merkleRoot } from './merkle.js';
import { checkKey, type Registry, type RegistryRole } from './registry.js';
import { sealOutcome, tripSealFindings, type GateStage } from './seal.js';
import { verify } from './signing.js';

// Builds one trip's seal the way the trip-seal validator will check it
// (contracts/aiken/lib/proofpath/seal.ak, expected_datum). A batch the
// validator would refuse fails the whole van's transaction, so the relayer
// leaves it out and sends it to review instead. Everything left is genuine,
// so the datum computed here is the only one the validator will accept.

/** One gate batch as the devices signed it. `giver` is missing when the giver never returned the offer. */
export interface SealBatchInput {
  offer: GateOffer;
  receiverSignature: Hex;
  giver?: { ret: GateReturn; signature: Hex };
}

/** What the coordinator holds for one trip at the cutoff. */
export interface TripDayEvidence {
  trip: ManifestTrip;
  batches: SealBatchInput[];
  /** Stop stages with a committed receipt. */
  committedStops: StopStage[];
  /** Mismatch and parent-conflict cases still open at the cutoff. */
  openCases: number;
  /** Every receipt of the trip, for the receipts root and family inclusion paths. */
  receipts: Hex[];
}

/** One trip in the seal redeemer (SealRedeemer.trips in seal.ak), bytes as hex. */
export interface TripSealRedeemer {
  tripRef: Hex;
  tripId: string;
  schools: { schoolId: string; policyId: Hex }[];
  expected: GateStage[];
  batches: { offer: Hex; receiverSignature: Hex; giver: { message: Hex; signature: Hex } | null }[];
  missingStops: number;
  openCases: number;
  receiptsRoot: Hex;
}

/** The permanent record (SealDatum in seal.ak). No names, keys, child refs or times. */
export interface TripSealDatum {
  tripRef: Hex;
  dayStart: number;
  outcome: SealOutcome;
  faults: ('missing_required' | 'mismatch')[];
  gates: { phase: 'H2' | 'H3'; receiverRoot: Hex; giverRoot: Hex | null }[];
  receiptsRoot: Hex;
}

export type BatchRefusal =
  | 'malformed'
  | 'wrong_roles'
  | 'unknown_school'
  | 'other_trip'
  | 'stage_not_required'
  | 'receiver_signature_invalid'
  | 'giver_signature_invalid'
  | 'offer_digest_mismatch'
  | 'same_key_both_sides'
  | 'outside_offer_window'
  | 'outside_trip_day'
  | 'roster_mismatch'
  | 'receiver_not_credentialed'
  | 'giver_not_credentialed';

export interface TripSealBuild {
  redeemer: TripSealRedeemer;
  datum: TripSealDatum;
  /** Batches left out because the validator would refuse them; each goes to review. */
  refused: { batchId: string; phase: 'H2' | 'H3'; schoolId: string; reasons: BatchRefusal[] }[];
}

const PHASE_ROLES = {
  H2: { giver: 'driver', receiver: 'gate_staff' },
  H3: { giver: 'gate_staff', receiver: 'driver' },
} as const;

/** Receipts in byte order, so the same receipts always give the same root. */
const receiptOrder = (receipts: readonly Hex[]) => [...new Set(receipts)].map((r) => fromHex(r, HASH_LEN)).sort(compareBytes);

/** Merkle root over a trip's receipts in byte order. */
export function receiptsRoot(receipts: readonly Hex[]): Hex {
  return toHex(merkleRoot(receiptOrder(receipts)));
}

/** A family's proof that its receipt is in the sealed trip: check with verifyInclusion against the seal's receipts root. */
export function receiptInclusion(receipts: readonly Hex[], receipt: Hex): { index: number; treeSize: number; siblings: Hex[] } {
  const order = receiptOrder(receipts);
  const index = order.findIndex((r) => toHex(r) === receipt);
  if (index < 0) throw new Error('receipt is not in this trip');
  return { index, treeSize: order.length, siblings: inclusionProof(order, index).map(toHex) };
}

function sigOk(domain: string, message: Uint8Array, sig: Hex, key: Hex): boolean {
  try {
    return verify(domain, message, fromHex(sig, SIG_LEN), fromHex(key, KEY_LEN));
  } catch {
    return false;
  }
}

function checkBatch(
  b: SealBatchInput,
  trip: ManifestTrip,
  day: { dayStart: number; cutoff: number; registry: Registry },
): BatchRefusal[] {
  const o = b.offer;
  let offerBytes: Uint8Array;
  let returnBytes: Uint8Array | null = null;
  try {
    offerBytes = encodeGateOffer(o);
    if (b.giver) returnBytes = encodeGateReturn(b.giver.ret);
  } catch {
    return ['malformed'];
  }
  const reasons: BatchRefusal[] = [];
  const roles = PHASE_ROLES[o.scope.phase];
  if (o.giverRole !== roles.giver || o.receiverRole !== roles.receiver) reasons.push('wrong_roles');
  const school = trip.schools.find((s) => s.schoolId === o.scope.schoolId);
  if (!school) reasons.push('unknown_school');
  if (o.scope.tripId !== trip.tripId) reasons.push('other_trip');
  if (!trip.gates.some((g) => g.schoolId === o.scope.schoolId && g.phase === o.scope.phase)) reasons.push('stage_not_required');
  if (!sigOk(DOMAINS.gateOffer, offerBytes, b.receiverSignature, o.receiverKey)) reasons.push('receiver_signature_invalid');
  if (!(o.expiresAt > o.issuedAt) || o.expiresAt - o.issuedAt > OFFER_TTL_MS) reasons.push('outside_offer_window');
  if (o.issuedAt < day.dayStart || o.expiresAt > day.cutoff) reasons.push('outside_trip_day');

  const credentialed = (key: Hex, role: RegistryRole, at: number) =>
    checkKey(day.registry, { publicKey: key, role, at, schoolIds: [o.scope.schoolId] }).ok;

  if (!b.giver || !returnBytes) {
    if (!credentialed(o.receiverKey, roles.receiver, o.issuedAt)) reasons.push('receiver_not_credentialed');
    return reasons;
  }
  const r = b.giver.ret;
  if (r.offerDigest !== gateOfferDigest(o)) reasons.push('offer_digest_mismatch');
  if (!sigOk(DOMAINS.gateReturn, returnBytes, b.giver.signature, r.giverKey)) reasons.push('giver_signature_invalid');
  if (r.giverKey === o.receiverKey) reasons.push('same_key_both_sides');
  if (r.capturedAt < o.issuedAt || r.capturedAt > o.expiresAt) reasons.push('outside_offer_window');
  if (r.rosterSize !== o.rosterSize) reasons.push('roster_mismatch');
  if (!credentialed(o.receiverKey, roles.receiver, r.capturedAt)) reasons.push('receiver_not_credentialed');
  if (!credentialed(r.giverKey, roles.giver, r.capturedAt)) reasons.push('giver_not_credentialed');
  return [...new Set(reasons)];
}

/**
 * Builds one trip's redeemer entry and the datum its seal must carry, from the
 * manifest trip and the evidence at the cutoff. `registry` is the credential
 * registry as the seal transaction's reference inputs will show it.
 */
export function buildTripSeal(e: TripDayEvidence, day: { dayStart: number; cutoff: number; registry: Registry }): TripSealBuild {
  const refused: TripSealBuild['refused'] = [];
  const kept: SealBatchInput[] = [];
  for (const b of e.batches) {
    const reasons = checkBatch(b, e.trip, day);
    if (reasons.length === 0) kept.push(b);
    else refused.push({ batchId: b.offer.scope.batchId, phase: b.offer.scope.phase, schoolId: b.offer.scope.schoolId, reasons });
  }

  const committed = new Set(e.committedStops.map((s) => `${s.childRef}/${s.kind}`));
  const missingStops = e.trip.stops.filter((s) => !committed.has(`${s.childRef}/${s.kind}`)).length;
  const matched = (b: SealBatchInput) =>
    !!b.giver && b.giver.ret.observedRoot === b.offer.observedRoot && b.giver.ret.observedCount === b.offer.observedCount;
  const findings = tripSealFindings({
    expected: e.trip.gates,
    batches: kept.map((b) => ({ schoolId: b.offer.scope.schoolId, phase: b.offer.scope.phase, paired: !!b.giver, matched: matched(b) })),
    missingStops,
    openCases: e.openCases,
  });
  const { outcome, faults } = sealOutcome(findings);
  const root = receiptsRoot(e.receipts);

  return {
    redeemer: {
      tripRef: e.trip.tripRef,
      tripId: e.trip.tripId,
      schools: e.trip.schools.map((s) => ({ schoolId: s.schoolId, policyId: s.policyId })),
      expected: e.trip.gates.map((g) => ({ schoolId: g.schoolId, phase: g.phase })),
      batches: kept.map((b) => ({
        offer: toHex(encodeGateOffer(b.offer)),
        receiverSignature: b.receiverSignature,
        giver: b.giver ? { message: toHex(encodeGateReturn(b.giver.ret)), signature: b.giver.signature } : null,
      })),
      missingStops,
      openCases: e.openCases,
      receiptsRoot: root,
    },
    datum: {
      tripRef: e.trip.tripRef,
      dayStart: day.dayStart,
      outcome,
      faults,
      gates: kept.map((b) => ({
        phase: b.offer.scope.phase,
        receiverRoot: b.offer.observedRoot,
        giverRoot: b.giver ? b.giver.ret.observedRoot : null,
      })),
      receiptsRoot: root,
    },
    refused,
  };
}
