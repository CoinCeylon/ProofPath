import { verifyGateEvidence, type GateEvidence } from '@proofpath/protocol';
import type { Actor } from '../api.js';
import { actorHeaders } from '../device/enrolment.js';
import { request } from '../handover/coordinator.js';
import { CoordinatorError } from '../registryApi.js';
import { keepWitness, markWitness } from '../witness/witnessStore.js';

// POST /api/gate-claims: the coordinator checks both signed roots, both
// lists and the giver's parent map, then moves only the children BOTH phones
// ticked whose exact parent receipt it already holds. Children ticked by only
// one phone keep their holder and get a mismatch case. Sending the same
// evidence twice gives the same result.
//
// Before sending, this phone keeps its own copy of the signed batch (see
// witness/witnessStore.ts), so the evidence survives a failed send.
//
// The time a batch was committed comes from the coordinator's own record
// (GET /api/trips/:tripId/gate-claims), never from this phone's clock.

export interface GateClaimResult {
  claimId: string;
  receipt: string;
  rootsMatch: boolean;
  matchedRiderIds: string[];
  pendingParentRiderIds: string[];
  conflictRiderIds: string[];
  mismatchRiderIds: string[];
  mismatchCaseId: string | null;
  caseIds: string[];
  idempotentReplay: boolean;
}

/** The coordinator's own commit time for a gate batch, or null if it cannot be read. */
async function coordinatorCommitTime(actor: Actor, tripId: string, receipt: string): Promise<string | null> {
  try {
    const { gateClaims } = await request<{ gateClaims: { receipt: string; committedAt: string }[] }>(
      `/api/trips/${encodeURIComponent(tripId)}/gate-claims`,
      { headers: actorHeaders(actor) },
    );
    return gateClaims.find((g) => g.receipt === receipt)?.committedAt ?? null;
  } catch {
    return null;
  }
}

export async function submitGateClaim(actor: Actor, evidence: GateEvidence): Promise<GateClaimResult> {
  const id = verifyGateEvidence(evidence).receipt;
  if (id) {
    // Storage problems must never block the handover itself.
    await keepWitness({
      id,
      kind: 'gate',
      event: evidence.offer.scope.phase,
      tripId: evidence.offer.scope.tripId,
      myRole: actor.role === evidence.offer.receiverRole ? 'receiver' : 'giver',
      actorId: actor.id,
      evidence,
    }).catch(() => undefined);
  }
  try {
    const result = await request<GateClaimResult>('/api/gate-claims', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...actorHeaders(actor) },
      body: JSON.stringify({ evidence }),
    });
    if (id) {
      const committedAt = await coordinatorCommitTime(actor, evidence.offer.scope.tripId, result.receipt);
      await markWitness(id, { committedAt }).catch(() => undefined);
    }
    return result;
  } catch (e) {
    if (id) await markWitness(id, { error: explainGateError(e) }).catch(() => undefined);
    throw e;
  }
}

export function explainGateError(e: unknown): string {
  if (!(e instanceof CoordinatorError)) return e instanceof Error ? e.message : String(e);
  switch (e.code) {
    case 'expired_offer':
      return 'The gate offer expired before the coordinator received it, so nobody moved. This phone kept the signed batch (My Records). Make a new offer.';
    case 'roster_mismatch':
      return "The batch roster does not match the coordinator's list of children for this school.";
    case 'school_scope_mismatch':
      return 'These gate staff do not belong to this school.';
    case 'same_role_signers':
      return 'A gate batch needs one driver and one gate staff, with different keys.';
    case 'device_key_disabled':
      return 'One of the two phones signed with a key that has been replaced or revoked.';
    case 'nonce_reused':
      return 'This gate offer was already used. Make a new offer.';
    case 'offline':
      return 'Could not reach the coordinator. Both phones still hold the signed batch.';
    default:
      return e.message;
  }
}

/** A one-line summary of what the coordinator did with a batch. */
export function describeGateResult(r: GateClaimResult, name: (riderId: string) => string): string {
  const parts = [`Handed over: ${r.matchedRiderIds.map(name).join(', ') || 'nobody'}`];
  if (r.mismatchRiderIds.length) parts.push(`Ticked on one phone only, sent to safeguarding: ${r.mismatchRiderIds.map(name).join(', ')}`);
  if (r.pendingParentRiderIds.length) parts.push(`Waiting for an earlier handover: ${r.pendingParentRiderIds.map(name).join(', ')}`);
  if (r.conflictRiderIds.length) parts.push(`Records do not match, sent to safeguarding: ${r.conflictRiderIds.map(name).join(', ')}`);
  return parts.join(' · ');
}