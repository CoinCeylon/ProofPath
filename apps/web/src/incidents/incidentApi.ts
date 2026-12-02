import type { EventKind, Holder } from '@proofpath/protocol';
import type { Actor } from '../api.js';
import {
  signCaseResolution,
  signPlanEdit,
  signRouteClose,
  type PlanChangeKind,
} from '../actions/signedActions.js';
import type { DeviceSigner } from '../device/deviceKey.js';
import { actorHeaders } from '../device/enrolment.js';
import { request } from '../handover/coordinator.js';
import { CoordinatorError } from '../registryApi.js';

// The coordinator's 27 Nov incident API, as the app uses it:
//
//   POST /api/trips/:tripId/plans    a signed plan change (guardian or school staff)
//   GET  /api/trips/:tripId/sweep    children still with the driver
//   POST /api/trips/:tripId/close    the driver's signed route close (blocked by the sweep)
//   GET  /api/cases                  safeguarding cases in this account's scope
//   POST /api/cases/:caseId/resolve  a reviewer's signed resolution
//   GET  /api/alerts                 alerts in this account's scope
//   POST /api/alerts/:alertId/ack    "I have seen this", once (in the app or by SMS link)
//
// Every change is signed with this phone's unlocked device key.

// ---------------------------------------------------------------- types

export interface CaseResolution {
  resolutionId: string;
  caseId: string;
  tripId: string;
  riderId: string | null;
  resolvedHolder: Holder;
  resolutionSummary: string;
  reviewerActorId: string;
  reviewerKeyHex: string;
  reviewerSignatureHex: string;
  resolvedAt: string;
  recordedAt: string;
}

export interface CustodyCase {
  id: string;
  tripId: string;
  schoolId: string;
  riderId: string | null;
  childRef: string | null;
  phase: EventKind;
  kind: 'gate_mismatch' | 'parent_conflict' | 'claim_dispute' | 'sweep_blocked';
  status: 'open' | 'resolved';
  observedBy?: 'giver' | 'receiver' | 'both';
  batchReceipt: string;
  giverKey: string;
  giverActorId: string | null;
  giverObservedRoot?: string;
  receiverKey: string;
  receiverActorId: string | null;
  receiverObservedRoot?: string;
  claimedParentReceipt?: string;
  currentRiderReceipt?: string | null;
  summary: string;
  createdAt: string;
  resolution?: CaseResolution;
}

export interface SweepRider {
  riderId: string;
  displayName: string;
  grade: string;
  schoolId: string;
  currentHolder: Holder;
  lastReceiptHash: string | null;
}

export interface SweepStatus {
  tripId: string;
  status: 'open' | 'closed';
  canClose: boolean;
  blockedRiderIds: string[];
  blockedRiders: SweepRider[];
  closedAt: string | null;
}

export interface CustodyAlert {
  id: string;
  tripId: string;
  schoolIds: string[];
  riderIds: string[];
  tier: 1 | 2 | 3;
  kind: 'routine_handover' | 'missed_window' | 'gate_mismatch' | 'parent_conflict' | 'sweep_failure';
  event?: EventKind;
  status: 'delivered' | 'open' | 'acknowledged' | 'escalated';
  dutyAlarm: boolean;
  summary: string;
  caseId?: string;
  ackEligibleActorIds?: string[];
  acknowledgedAt?: string;
  acknowledgedBy?: string;
  acknowledgedChannel?: 'in_app' | 'sms_link' | 'case_resolution';
  escalatedAt?: string;
  createdAt: string;
}

export interface AckResult {
  alertId: string;
  acknowledgedAt: string;
  acknowledgedBy: string;
  channel: 'in_app' | 'sms_link';
}

// ---------------------------------------------------------------- plan edits

export interface PlanEditRequest {
  tripId: string;
  riderIds: string[];
  expectedVersion: number;
  changeKind: PlanChangeKind;
  stopId?: string;
  note?: string;
}

export async function submitPlanEdit(actor: Actor, signer: DeviceSigner, edit: PlanEditRequest): Promise<void> {
  const payload = {
    tripId: edit.tripId,
    riderIds: edit.riderIds,
    expectedVersion: edit.expectedVersion,
    changeKind: edit.changeKind,
    ...(edit.stopId ? { stopId: edit.stopId } : {}),
    ...(edit.note ? { note: edit.note } : {}),
    signedByActorId: actor.id,
    signedAt: Date.now(),
  };
  await request(`/api/trips/${encodeURIComponent(edit.tripId)}/plans`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...actorHeaders(actor) },
    body: JSON.stringify({ ...payload, signerPublicKeyHex: signer.publicKey, signatureHex: signPlanEdit(signer, payload) }),
  });
}

// ---------------------------------------------------------------- sweep and close

export function fetchSweep(actor: Actor, tripId: string): Promise<SweepStatus> {
  return request<SweepStatus>(`/api/trips/${encodeURIComponent(tripId)}/sweep`, { headers: actorHeaders(actor) });
}

export async function closeRoute(actor: Actor, signer: DeviceSigner, tripId: string): Promise<{ closedAt: string }> {
  const payload = { tripId, driverActorId: actor.id, driverKeyHex: signer.publicKey, requestedAt: Date.now() };
  return request<{ closedAt: string }>(`/api/trips/${encodeURIComponent(tripId)}/close`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...actorHeaders(actor) },
    body: JSON.stringify({
      driverKeyHex: payload.driverKeyHex,
      requestedAt: payload.requestedAt,
      driverSignatureHex: signRouteClose(signer, payload),
    }),
  });
}

// ---------------------------------------------------------------- cases

export async function fetchCases(actor: Actor, filter: { tripId?: string; status?: 'open' | 'resolved' } = {}): Promise<CustodyCase[]> {
  const q = new URLSearchParams();
  if (filter.tripId) q.set('tripId', filter.tripId);
  if (filter.status) q.set('status', filter.status);
  const qs = q.toString();
  const { cases } = await request<{ cases: CustodyCase[] }>(`/api/cases${qs ? `?${qs}` : ''}`, {
    headers: actorHeaders(actor),
  });
  return cases;
}

export async function resolveCase(
  actor: Actor,
  signer: DeviceSigner,
  c: CustodyCase,
  resolvedHolder: Holder,
  resolutionSummary: string,
): Promise<CaseResolution> {
  const payload = {
    caseId: c.id,
    tripId: c.tripId,
    resolvedHolder,
    resolutionSummary: resolutionSummary.trim(),
    reviewerActorId: actor.id,
    reviewerKeyHex: signer.publicKey,
    resolvedAt: Date.now(),
  };
  const { resolution } = await request<{ resolution: CaseResolution }>(`/api/cases/${encodeURIComponent(c.id)}/resolve`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...actorHeaders(actor) },
    body: JSON.stringify({
      resolvedHolder: payload.resolvedHolder,
      resolutionSummary: payload.resolutionSummary,
      reviewerKeyHex: payload.reviewerKeyHex,
      resolvedAt: payload.resolvedAt,
      reviewerSignatureHex: signCaseResolution(signer, payload),
    }),
  });
  return resolution;
}

// ---------------------------------------------------------------- alerts

export async function fetchAlerts(actor: Actor, filter: { tripId?: string; status?: string } = {}): Promise<CustodyAlert[]> {
  const q = new URLSearchParams();
  if (filter.tripId) q.set('tripId', filter.tripId);
  if (filter.status) q.set('status', filter.status);
  const qs = q.toString();
  const { alerts } = await request<{ alerts: CustodyAlert[] }>(`/api/alerts${qs ? `?${qs}` : ''}`, {
    headers: actorHeaders(actor),
  });
  return alerts;
}

/** An in-app tap: the signed-in account acknowledges the alert. */
export function ackAlertInApp(actor: Actor, alertId: string): Promise<AckResult> {
  return request<AckResult>(`/api/alerts/${encodeURIComponent(alertId)}/ack`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...actorHeaders(actor) },
    body: JSON.stringify({ channel: 'in_app' }),
  });
}

/** The SMS link: the one-use token from the link acknowledges the alert, with no sign-in. */
export function ackAlertBySmsLink(alertId: string, ackToken: string): Promise<AckResult> {
  return request<AckResult>(`/api/alerts/${encodeURIComponent(alertId)}/ack`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ channel: 'sms_link', ackToken }),
  });
}

// ---------------------------------------------------------------- errors

/** Plain English for the coordinator's incident refusals. */
export function explainIncidentError(e: unknown): string {
  if (!(e instanceof CoordinatorError)) return e instanceof Error ? e.message : String(e);
  switch (e.code) {
    case 'end_of_route_sweep_blocked':
      return 'The route cannot close: a child is still with the driver. A case and an alarm have been raised.';
    case 'version_conflict':
    case 'stale_plan_version':
      return 'The plan changed since this page loaded. Refresh and try again.';
    case 'unauthorized_plan_edit':
      return 'This account may not make that plan change.';
    case 'signer_key_not_active':
    case 'driver_key_not_active':
    case 'reviewer_key_not_active':
      return "This phone's key is not an active registered key for this account. Check Device Setup.";
    case 'invalid_signature':
      return 'The coordinator could not verify the signature. Unlock the key again and retry.';
    case 'case_already_resolved':
      return 'This case was already resolved.';
    case 'trip_closed':
      return 'The trip is already closed.';
    case 'ack_token_already_used':
      return 'This alert was already acknowledged.';
    case 'ack_token_expired':
      return 'This acknowledgement link has expired. Acknowledge the alert in the app instead.';
    case 'invalid_ack_token':
      return 'This acknowledgement link is not valid for this alert.';
    case 'offline':
      return 'Could not reach the coordinator. Check the connection and try again.';
    default:
      return e.message;
  }
}