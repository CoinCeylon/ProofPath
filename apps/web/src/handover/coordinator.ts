import { verifyStopEvidence, type EventKind, type Holder, type Phase, type Role, type StopEvidence } from '@proofpath/protocol';
import type { Actor, School } from '../api.js';
import type { CaseResolution, CustodyCase } from '../incidents/incidentApi.js';
import { actorHeaders } from '../device/enrolment.js';
import { CoordinatorError } from '../registryApi.js';
import { keepWitness, markWitness } from '../witness/witnessStore.js';

// The coordinator's custody API used by the guardian and driver pages:
//
//   GET  /api/trips/:tripId/plans  each child's plan, current holder and witness accounts
//   POST /api/handovers            commit a two-witness stop handover (H1, H4); the same
//                                  signed evidence sent twice returns the same receipt
//
// Before sending, this phone keeps its own copy of the signed pair (see
// witness/witnessStore.ts), so the evidence survives a failed send.

export interface WitnessAccount {
  kind: 'stop' | 'gate';
  event: EventKind;
  receiptHash: string;
  giverRole: Role;
  giverKey: string;
  giverActorId: string | null;
  receiverRole: Role;
  receiverKey: string;
  receiverActorId: string | null;
  capturedAt: string;
  committedAt: string;
  attestation: string;
}

/** A collector the guardian approved for this child on the current plan version. */
export interface AuthorizedCollector {
  collectorActorId: string;
  collectorKeyHex: string;
  stopId: string;
  authorizedByActorId: string;
  authorizedAt: string;
}

export interface ChildPlan {
  riderId: string;
  saltedRef: string;
  displayName: string;
  grade: string;
  schoolId: string;
  guardianIds: string[];
  planVersion: number;
  expectedStages: Phase[];
  currentHolder: Holder;
  lastReceiptHash: string | null;
  lastEventKind: EventKind | null;
  lastHolderActorId: string | null;
  authorizedCollector: AuthorizedCollector | null;
  witnessAccounts: WitnessAccount[];
  /** Gate batches the coordinator holds for this child until their parent receipt arrives. */
  pendingGateBatches?: { batchId: string; phase: 'H2' | 'H3'; requiredParentReceipt: string; targetHolder: Holder }[];
  /** Offline stop handovers the coordinator holds for this child until their parent arrives. */
  pendingStopHandovers?: { id: string; event: EventKind; stopId: string; requiredParentReceipt: string }[];
  openCases: CustodyCase[];
  resolvedCases: CustodyCase[];
  /** Reviewer-signed resolutions of this child's cases, shown on the guardian's timeline. */
  resolutions: CaseResolution[];
}

export interface PlansResponse {
  trip: { id: string; date: string; vanLabel: string; driverId: string; schoolIds: string[]; status: 'open' | 'closed' };
  schools: School[];
  plans: ChildPlan[];
}

export interface CommitResult {
  receiptHash: string;
  event: EventKind;
  committedAt: string;
  idempotentReplay: boolean;
  updatedRiders: { riderId: string; currentHolder: Holder; lastReceiptHash: string }[];
}

export async function request<T>(url: string, init: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, init);
  } catch {
    throw new CoordinatorError('offline', 0, 'No connection. Check your internet and try again.');
  }
  if (!res.ok) {
    let code = `http_${res.status}`;
    let message = `The coordinator answered HTTP ${res.status}.`;
    try {
      const body = (await res.json()) as { error?: string; message?: string };
      if (body.error && body.error !== 'Not Found') code = body.error;
      if (body.message) message = body.message;
    } catch {
      // keep the HTTP status message
    }
    throw new CoordinatorError(code, res.status, message);
  }
  return (await res.json()) as T;
}

export function fetchPlans(actor: Actor, tripId: string): Promise<PlansResponse> {
  return request<PlansResponse>(`/api/trips/${encodeURIComponent(tripId)}/plans`, { headers: actorHeaders(actor) });
}

export async function commitStopHandover(actor: Actor, evidence: StopEvidence): Promise<CommitResult> {
  const id = verifyStopEvidence(evidence).receipt;
  if (id) {
    // Storage problems must never block the handover itself.
    await keepWitness({
      id,
      kind: 'stop',
      event: evidence.offer.event,
      tripId: evidence.offer.tripId,
      myRole: actor.role === evidence.offer.receiverRole ? 'receiver' : 'giver',
      actorId: actor.id,
      evidence,
    }).catch(() => undefined);
  }
  try {
    const result = await request<CommitResult>('/api/handovers', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...actorHeaders(actor) },
      body: JSON.stringify({ evidence }),
    });
    if (id) await markWitness(id, { committedAt: result.committedAt }).catch(() => undefined);
    return result;
  } catch (e) {
    if (id) await markWitness(id, { error: explainCommitError(e) }).catch(() => undefined);
    throw e;
  }
}

/** Plain English for the coordinator's handover refusals. */
export function explainCommitError(e: unknown): string {
  if (!(e instanceof CoordinatorError)) return e instanceof Error ? e.message : String(e);
  switch (e.code) {
    case 'expired_offer':
      return 'The code ran out of time before it was saved. This phone kept the handover and will send it by itself.';
    case 'nonce_reused':
      return 'That code was already used. Show a new code.';
    case 'device_key_disabled':
      return 'One of the two phones needs to be set up again. Open My Phone.';
    case 'parent_receipt_mismatch':
    case 'holder_mismatch':
    case 'invalid_parent_stage':
      return 'This does not match who has the child right now. Refresh and try again.';
    case 'stale_plan_version':
      return 'Today\'s plan changed. Refresh and show a new code.';
    case 'guardian_not_authorized':
      return 'This parent is not listed for every child here.';
    case 'guardian_key_not_enrolled':
      return 'The parent\'s phone is not set up yet. Set it up in My Phone.';
    case 'not_registered':
    case 'wrong_role':
    case 'expired':
    case 'operator_not_approved':
      return 'This driver is not approved yet. Ask the van company to approve this phone.';
    case 'offline':
      return 'No connection. The handover is saved on both phones and will send by itself when you are back online.';
    default:
      return e.message;
  }
}