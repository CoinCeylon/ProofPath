import { fromHex, verifyInclusion, type GateEvidence, type SealOutcome } from '@proofpath/protocol';
import type { Actor } from '../api.js';
import { actorHeaders } from '../device/enrolment.js';
import { request } from '../handover/coordinator.js';
import { CoordinatorError } from '../registryApi.js';

// The coordinator's 28 Nov seal and audit API, as the reviewer audit page
// (and a guardian's receipt check) uses it:
//
//   GET /api/trips/:tripId/seals        the trip's seal outcome, with MISSING evidence and
//                                       MISMATCHES kept apart, weak (SMS) attestations,
//                                       role-scoped Merkle inclusion proofs and the published
//                                       Cardano / Midnight receipts
//   GET /api/trips/:tripId/gate-claims  every gate batch as both phones signed it (both lists)
//   GET /api/seals/preprod              the live preprod seal run (Cardano tx, Midnight tx ids)
//
// The page never trusts the coordinator's "verified" flag on an inclusion
// proof, nor the root sent with it: it checks every proof again on this phone
// against the root read from the Cardano seal transaction (chainSeal.ts).

const HASH_LEN = 32;

export interface GateStageRef {
  schoolId: string;
  phase: 'H2' | 'H3';
}

export interface InclusionProofView {
  receiptHash: string;
  kind: 'stop' | 'gate_rider' | 'gate_batch' | 'release';
  event: string;
  riderIds: string[];
  attestation: string;
  index: number;
  treeSize: number;
  siblings: string[];
  receiptsRoot: string;
  verified: boolean;
}

export interface PublishedSeal {
  tripId: string;
  tripRef: string;
  outcome: SealOutcome;
  faults: ('missing_required' | 'mismatch')[];
  receiptsRoot: string;
  manifestDigest: string;
  cardanoTxHash: string;
  cardanoPolicyId?: string;
  cardanoAddress?: string;
  cardanoUnit?: string;
  midnightContractAddress?: string;
  midnightIssueTxIds: string[];
  midnightSpendTxIds: string[];
  recordedByActorId: string;
  recordedAt: string;
  explorerUrl: string;
}

export interface TripSealView {
  tripId: string;
  vanId: string;
  date: string;
  tripRef: string;
  outcome: SealOutcome;
  faults: ('missing_required' | 'mismatch')[];
  missingRequired: { missingGates: GateStageRef[]; missingStops: number };
  mismatches: {
    mismatchedBatchIds: string[];
    openCaseIds: string[];
    openCaseCount: number;
    refusedBatches: { batchId: string; phase: 'H2' | 'H3'; schoolId: string; reasons: string[] }[];
  };
  weakAttestations: { receiptHash: string; event: string; riderIds: string[]; attestation: 'sms_otp'; committedAt: string }[];
  receiptsRoot: string;
  totalReceiptsCount: number;
  planVersion: number;
  manifestDigest: string | null;
  manifestExported: boolean;
  inclusionProofs: InclusionProofView[];
  publishedSeal: PublishedSeal | null;
  midnightSummary: {
    contractAddress: string | null;
    spentPassCount: number;
    pendingSpendCount: number;
    issueTxIds: string[];
    spendTxIds: string[];
  };
}

/** One gate batch as both phones signed it (from GET /api/trips/:tripId/gate-claims). */
export interface GateClaimRecord {
  claimId: string;
  receipt: string;
  schoolId: string;
  phase: 'H2' | 'H3';
  batchId: string;
  planVersion: number;
  givingActorId: string | null;
  receivingActorId: string | null;
  rootsMatch: boolean;
  matchedRiderIds: string[];
  mismatchRiderIds: string[];
  pendingParentRiderIds: string[];
  conflictRiderIds: string[];
  caseIds: string[];
  committedAt: string;
  evidence: GateEvidence;
}

export function fetchTripSeal(actor: Actor, tripId: string): Promise<TripSealView> {
  return request<TripSealView>(`/api/trips/${encodeURIComponent(tripId)}/seals`, { headers: actorHeaders(actor) });
}

export async function fetchGateClaims(actor: Actor, tripId: string): Promise<GateClaimRecord[]> {
  const { gateClaims } = await request<{ gateClaims: GateClaimRecord[] }>(
    `/api/trips/${encodeURIComponent(tripId)}/gate-claims`,
    { headers: actorHeaders(actor) },
  );
  return gateClaims;
}

/**
 * Checks a Merkle inclusion proof on this phone (RFC 9162) against the root
 * GIVEN HERE (the one read from the Cardano seal), never the root the
 * coordinator sent with the proof.
 */
export function checkInclusionAgainst(p: InclusionProofView, rootHex: string): boolean {
  try {
    return verifyInclusion(
      fromHex(p.receiptHash, HASH_LEN),
      p.index,
      p.treeSize,
      p.siblings.map((s) => fromHex(s, HASH_LEN)),
      fromHex(rootHex, HASH_LEN),
    );
  } catch {
    return false;
  }
}

/** Links on the public Cardano preprod explorer. */
export const cardanoscan = {
  tx: (hash: string) => `https://preprod.cardanoscan.io/transaction/${hash}`,
  policy: (policyId: string) => `https://preprod.cardanoscan.io/tokenPolicy/${policyId}`,
  address: (address: string) => `https://preprod.cardanoscan.io/address/${address}`,
};

export function explainAuditError(e: unknown): string {
  if (!(e instanceof CoordinatorError)) return e instanceof Error ? e.message : String(e);
  switch (e.code) {
    case 'trip_not_found':
      return 'That trip does not exist.';
    case 'forbidden':
    case 'school_scope_mismatch':
      return 'This account cannot see that trip.';
    case 'offline':
      return 'Could not reach the coordinator.';
    default:
      return e.message;
  }
}