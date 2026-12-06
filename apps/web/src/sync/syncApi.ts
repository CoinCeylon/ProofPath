import type { EventKind, GateEvidence, ReleaseStatement, StopEvidence } from '@proofpath/protocol';
import type { Actor } from '../api.js';
import { actorHeaders } from '../device/enrolment.js';
import { request } from '../handover/coordinator.js';

// The coordinator's offline sync API (28 Nov, services/api/src/routes/sync.ts):
//
//   POST /api/sync          a queue of signed pairs captured offline. The
//                           coordinator checks each capture time against its
//                           offer window and its own clock, commits a pair
//                           whose exact parent receipt it holds, BUFFERS one
//                           whose parent has not arrived yet, and sends stale
//                           plans or conflicting parents to review.
//   GET  /api/sync/pending  pairs the coordinator is still holding for a parent,
//                           in this account's scope.
//
// Sending the same pair twice never moves a child twice: the second time it
// comes back as `idempotent_replay` with the same receipt.

export type SyncItem =
  | { clientItemId: string; kind: 'stop'; evidence: StopEvidence; deviceClockMs?: number }
  | { clientItemId: string; kind: 'gate'; evidence: GateEvidence; deviceClockMs?: number }
  | {
      clientItemId: string;
      kind: 'release';
      statement: ReleaseStatement;
      driverSignature: string;
      deviceClockMs?: number;
    };

export interface SyncItemOutcome {
  clientItemId: string;
  kind: 'stop' | 'gate' | 'release';
  status: 'committed' | 'idempotent_replay' | 'buffered' | 'rejected';
  receipt?: string;
  claimId?: string;
  pendingId?: string;
  pendingParentRiderIds?: string[];
  matchedRiderIds?: string[];
  conflictRiderIds?: string[];
  mismatchRiderIds?: string[];
  error?: string;
  message?: string;
  flaggedForReview: boolean;
  clockFlags: string[];
  reviewCaseIds: string[];
}

export interface PromotedPendingItem {
  pendingId: string;
  kind: 'stop' | 'release';
  receipt: string;
  event: EventKind;
  riderIds: string[];
}

export interface SyncResult {
  ok: true;
  /** The coordinator's own clock at the sync, in ms. */
  syncTimeMs: number;
  /** How far this phone's clock is from the coordinator's (null if not sent). */
  deviceClockSkewMs: number | null;
  flaggedForReview: boolean;
  results: SyncItemOutcome[];
  /** Pairs held earlier that this sync let through, because their parent arrived. */
  promotedFromBuffer: PromotedPendingItem[];
}

export interface PendingSync {
  pendingGateParents: { tripId: string; riderId: string; gateReceipt: string; requiredParentReceipt: string; phase: 'H2' | 'H3' }[];
  pendingStopParents: { id: string; tripId: string; event: EventKind; requiredParents: { riderId: string; requiredParentReceipt: string }[] }[];
  pendingReleaseParents: { id: string; tripId: string; requiredParents: { riderId: string; requiredParentReceipt: string }[] }[];
}

export function postSync(actor: Actor, items: SyncItem[]): Promise<SyncResult> {
  return request<SyncResult>('/api/sync', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...actorHeaders(actor) },
    // The phone's clock is sent only so the coordinator can flag skew; it never decides a time.
    body: JSON.stringify({ deviceClockMs: Date.now(), items }),
  });
}

export function fetchPendingSync(actor: Actor, tripId?: string): Promise<PendingSync> {
  const q = tripId ? `?tripId=${encodeURIComponent(tripId)}` : '';
  return request<PendingSync>(`/api/sync/pending${q}`, { headers: actorHeaders(actor) });
}

/** Plain English for one item's outcome. */
export function describeOutcome(o: SyncItemOutcome): string {
  const review = o.flaggedForReview
    ? ` Sent to review${o.clockFlags.length ? ` (${o.clockFlags.join(', ')})` : ''}.`
    : '';
  switch (o.status) {
    case 'committed':
      return `Recorded by the coordinator.${review}`;
    case 'idempotent_replay':
      return `The coordinator already had it (same receipt).${review}`;
    case 'buffered':
      return `Held by the coordinator until the earlier handover it depends on arrives.${review}`;
    case 'rejected':
      return `Refused: ${o.message ?? o.error ?? 'no reason given'}.${review}`;
  }
}