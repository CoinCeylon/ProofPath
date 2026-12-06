import type { Holder } from '@proofpath/protocol';
import type { Actor } from '../api.js';
import type { DeviceSigner } from '../device/deviceKey.js';
import { actorHeaders } from '../device/enrolment.js';
import { request, type ChildPlan } from '../handover/coordinator.js';
import { CoordinatorError } from '../registryApi.js';
import {
  signBulkScheduleEdit,
  signSmsConfirm,
  signSmsRequest,
  type BulkChangeKind,
  type BulkSchedulePayload,
  type SignedRelease,
} from './fallbackSigning.js';

// The coordinator's 28 Nov exception routes, as the app uses them:
//
//   POST /api/trips/:tripId/schedules/bulk     school staff sign one absence (or schedule edit)
//                                              for several children, each on its own plan version
//   POST /api/handovers/sms-fallback/request   the driver asks for a one-time code by SMS (H1/H4)
//   POST /api/handovers/sms-fallback/confirm   the driver confirms the code the guardian read out;
//                                              recorded as the WEAKER `sms_otp` attestation
//   POST /api/handovers/self-release           the driver's signed self-release, allowed only under
//                                              the guardian's signed permission on this plan version
//
// The raw SMS code is never returned by the coordinator: it goes only to the
// guardian's phone by SMS.

export interface UpdatedRider {
  riderId: string;
  currentHolder: Holder;
  lastReceiptHash: string;
}

export interface SmsChallenge {
  challengeId: string;
  event: 'H1' | 'H4';
  stopId: string;
  riderIds: string[];
  guardianActorId: string;
  attestation: 'sms_otp';
  expiresAt: string;
  maskedPhone: string | null;
  smsDelivery: { status?: string; channel?: string } & Record<string, unknown>;
}

export interface FallbackCommit {
  receiptHash: string;
  event: string;
  committedAt: string;
  updatedRiders: UpdatedRider[];
}

const json = (actor: Actor) => ({ 'content-type': 'application/json', ...actorHeaders(actor) });

/** One signed absence (or schedule edit) for these children of one school, each on its own plan version. */
export async function submitBulkSchedule(
  actor: Actor,
  signer: DeviceSigner,
  p: { tripId: string; schoolId: string; changeKind: BulkChangeKind; kids: ChildPlan[]; note: string },
): Promise<{ updatedRiders: { id: string; planVersion: number }[]; revokedPassIds: string[] }> {
  const payload: BulkSchedulePayload = {
    tripId: p.tripId,
    schoolId: p.schoolId,
    changeKind: p.changeKind,
    entries: p.kids.map((k) => ({ riderId: k.riderId, expectedVersion: k.planVersion })),
    note: p.note.trim(),
    signedByActorId: actor.id,
    signedAt: Date.now(),
  };
  return request(`/api/trips/${encodeURIComponent(p.tripId)}/schedules/bulk`, {
    method: 'POST',
    headers: json(actor),
    body: JSON.stringify({
      ...payload,
      signerPublicKeyHex: signer.publicKey,
      signatureHex: signBulkScheduleEdit(signer, payload),
    }),
  });
}

export async function requestSmsCode(
  actor: Actor,
  signer: DeviceSigner,
  p: { tripId: string; event: 'H1' | 'H4'; stopId: string; planVersion: number; riderIds: string[] },
): Promise<SmsChallenge> {
  const requestedAt = Date.now();
  const driverSignatureHex = signSmsRequest(signer, {
    ...p,
    driverActorId: actor.id,
    driverKeyHex: signer.publicKey,
    requestedAt,
  });
  return request<SmsChallenge>('/api/handovers/sms-fallback/request', {
    method: 'POST',
    headers: json(actor),
    body: JSON.stringify({ ...p, driverKeyHex: signer.publicKey, requestedAt, driverSignatureHex }),
  });
}

export async function confirmSmsCode(
  actor: Actor,
  signer: DeviceSigner,
  challengeId: string,
  otpCode: string,
): Promise<FallbackCommit> {
  const confirmedAt = Date.now();
  const code = otpCode.trim();
  const driverSignatureHex = signSmsConfirm(signer, {
    challengeId,
    otpCode: code,
    driverActorId: actor.id,
    driverKeyHex: signer.publicKey,
    confirmedAt,
  });
  return request<FallbackCommit>('/api/handovers/sms-fallback/confirm', {
    method: 'POST',
    headers: json(actor),
    body: JSON.stringify({ challengeId, otpCode: code, driverKeyHex: signer.publicKey, confirmedAt, driverSignatureHex }),
  });
}

export function commitSelfRelease(actor: Actor, release: SignedRelease): Promise<FallbackCommit> {
  return request<FallbackCommit>('/api/handovers/self-release', {
    method: 'POST',
    headers: json(actor),
    body: JSON.stringify(release),
  });
}

/** Plain English for the coordinator's refusals on these routes. */
export function explainFallbackError(e: unknown): string {
  if (!(e instanceof CoordinatorError)) return e instanceof Error ? e.message : String(e);
  switch (e.code) {
    case 'version_conflict':
    case 'stale_plan_version':
      return "A child's plan changed since this page loaded. Refresh and try again.";
    case 'school_scope_mismatch':
      return 'These children are not all at your school.';
    case 'signer_key_not_active':
    case 'driver_key_not_active':
      return "This phone's key is not the account's active key. Check Device Setup.";
    case 'guardian_not_authorized':
      return 'No single guardian is listed for every one of these children. Do one family at a time.';
    case 'stage_not_expected':
      return 'This handover is not on these children\'s plan today.';
    case 'holder_mismatch':
    case 'invalid_parent_stage':
    case 'parent_receipt_mismatch':
      return `The coordinator's custody record does not match (${e.code}). Refresh and check where the children are.`;
    case 'invalid_otp':
      return 'That code is not right. Ask the guardian to read it again.';
    case 'otp_expired':
      return 'The code has expired. Send a new one.';
    case 'otp_max_attempts_exceeded':
      return 'Too many wrong codes. Send a new one.';
    case 'otp_already_used':
      return 'That code was already used.';
    case 'otp_challenge_not_found':
      return 'That code request was not found. Send a new one.';
    case 'self_release_not_authorized':
      return 'The guardian has not signed a self-release for this child on today\'s plan. Do not let the child walk alone.';
    case 'trip_closed':
      return 'This trip is already closed.';
    case 'offline':
      return 'Could not reach the coordinator.';
    default:
      return e.message;
  }
}