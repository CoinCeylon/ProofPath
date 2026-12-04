import {
  ByteWriter,
  fromHex,
  hash,
  HASH_LEN,
  KEY_LEN,
  SIG_LEN,
  sign,
  signedDigest,
  toHex,
  utf8,
  verify,
  PHASES,
  type Holder,
  type Phase,
} from '@proofpath/protocol';
import type { PassLocation, PlanChangeKind } from './seed.js';

// Canonical binary encodings + Ed25519 sign/verify helpers for 27–28 Nov coordinator actions.
// Every message uses a unique ProofPath domain tag so signatures cannot be replayed across actions.

export const ACTION_DOMAINS = {
  planEdit: 'proofpath/plan-edit/v1',
  bulkScheduleEdit: 'proofpath/bulk-schedule-edit/v1',
  routeClose: 'proofpath/route-close/v1',
  caseResolution: 'proofpath/case-resolution/v1',
  inviteClaim: 'proofpath/invite-claim/v1',
  passApproval: 'proofpath/pass-approval/v1',
  smsFallbackRequest: 'proofpath/sms-fallback-request/v1',
  smsFallbackConfirm: 'proofpath/sms-fallback-confirm/v1',
} as const;

const PLAN_CHANGE_CODES: Readonly<Record<PlanChangeKind, number>> = {
  gate_pickup: 1,
  home_collector: 2,
  direct_dropoff: 3,
  self_release: 4,
  confirmed_absence: 5,
  schedule_edit: 6,
};

const HOLDER_CODES: Readonly<Record<Holder, number>> = {
  guardian: 1,
  driver: 2,
  school: 3,
  collector: 4,
  released: 5,
};

const LOCATION_CODES: Readonly<Record<PassLocation, number>> = {
  school_gate: 1,
  home_stop: 2,
};

function writeOptionalText(w: ByteWriter, value: string | undefined, field: string): void {
  if (value === undefined || value.length === 0) {
    w.u8(0);
  } else {
    w.u8(1).text(value, field);
  }
}

function writeOptionalHex(w: ByteWriter, hex: string | undefined, len: number, field: string): void {
  if (hex === undefined || hex.length === 0) {
    w.u8(0);
  } else {
    w.u8(1).fixed(fromHex(hex, len), len, field);
  }
}

function verifyHexSig(domain: string, bytes: Uint8Array, signatureHex: string, publicKeyHex: string): boolean {
  try {
    const sig = fromHex(signatureHex, SIG_LEN);
    const pub = fromHex(publicKeyHex, KEY_LEN);
    return verify(domain, bytes, sig, pub);
  } catch {
    return false;
  }
}

/** Human-readable 16-char fingerprint (e.g. `A1B2-C3D4-E5F6-0718`) for out-of-band guardian verification. */
export function keyFingerprint(publicKeyHex: string): string {
  const digest = toHex(hash(utf8('proofpath/key-fingerprint/v1\n'), fromHex(publicKeyHex, KEY_LEN)));
  const short = digest.slice(0, 16).toUpperCase();
  return `${short.slice(0, 4)}-${short.slice(4, 8)}-${short.slice(8, 12)}-${short.slice(12, 16)}`;
}

// ---------------------------------------------------------------- Plan edit

export interface PlanEditPayload {
  tripId: string;
  riderIds: string[];
  expectedVersion: number;
  changeKind: PlanChangeKind;
  stopId?: string | undefined;
  collectorActorId?: string | undefined;
  collectorKeyHex?: string | undefined;
  note?: string | undefined;
  signedByActorId: string;
  signedAt: number;
}

export function encodePlanEdit(p: PlanEditPayload): Uint8Array {
  const sortedRiders = [...p.riderIds].sort();
  if (sortedRiders.length === 0) throw new Error('riderIds must not be empty');
  const w = new ByteWriter()
    .text(p.tripId, 'tripId')
    .list(sortedRiders, (w2, id) => w2.text(id, 'riderId'), 'riderIds')
    .u32(p.expectedVersion)
    .u8(PLAN_CHANGE_CODES[p.changeKind]);
  writeOptionalText(w, p.stopId, 'stopId');
  writeOptionalText(w, p.collectorActorId, 'collectorActorId');
  writeOptionalHex(w, p.collectorKeyHex, KEY_LEN, 'collectorKeyHex');
  writeOptionalText(w, p.note, 'note');
  return w.text(p.signedByActorId, 'signedByActorId').u64(p.signedAt).finish();
}

export function planEditDigest(p: PlanEditPayload): string {
  return signedDigest(ACTION_DOMAINS.planEdit, encodePlanEdit(p));
}

export function signPlanEdit(p: PlanEditPayload, secretKey: Uint8Array): string {
  return toHex(sign(ACTION_DOMAINS.planEdit, encodePlanEdit(p), secretKey));
}

export function verifyPlanEdit(p: PlanEditPayload, signatureHex: string, publicKeyHex: string): boolean {
  try {
    return verifyHexSig(ACTION_DOMAINS.planEdit, encodePlanEdit(p), signatureHex, publicKeyHex);
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------- School-signed bulk schedule edit (28 Nov)

const PHASE_CODES: Readonly<Record<Phase, number>> = {
  H1: 1,
  H2: 2,
  H3: 3,
  H4: 4,
};

export interface BulkScheduleWatchdogWindow {
  phase: Phase;
  deadlineAtMs: number;
  nextContactPhone?: string | undefined;
}

export interface BulkScheduleEntry {
  riderId: string;
  expectedVersion: number;
}

export interface BulkScheduleEditPayload {
  tripId: string;
  schoolId: string;
  changeKind: 'schedule_edit' | 'confirmed_absence';
  entries: BulkScheduleEntry[];
  expectedStages?: Phase[] | undefined;
  watchdogWindows?: BulkScheduleWatchdogWindow[] | undefined;
  note: string;
  signedByActorId: string;
  signedAt: number;
}

export function encodeBulkScheduleEdit(p: BulkScheduleEditPayload): Uint8Array {
  const sorted = [...p.entries].sort((a, b) => a.riderId.localeCompare(b.riderId));
  if (sorted.length === 0) throw new Error('entries must not be empty');
  const w = new ByteWriter()
    .text(p.tripId, 'tripId')
    .text(p.schoolId, 'schoolId')
    .u8(PLAN_CHANGE_CODES[p.changeKind])
    .list(sorted, (w2, item) => w2.text(item.riderId, 'riderId').u32(item.expectedVersion), 'entries');

  if (p.expectedStages === undefined) {
    w.u8(0);
  } else {
    const sortedStages = [...p.expectedStages].sort(
      (a, b) => PHASE_CODES[a] - PHASE_CODES[b],
    );
    w.u8(1).list(
      sortedStages,
      (w2, stage) => {
        if (!(PHASES as readonly string[]).includes(stage)) {
          throw new Error(`Invalid expected stage: ${String(stage)}`);
        }
        w2.u8(PHASE_CODES[stage]);
      },
      'expectedStages',
    );
  }

  if (p.watchdogWindows === undefined) {
    w.u8(0);
  } else {
    const sortedWindows = [...p.watchdogWindows].sort(
      (a, b) =>
        (PHASE_CODES[a.phase] ?? 0) - (PHASE_CODES[b.phase] ?? 0) ||
        a.deadlineAtMs - b.deadlineAtMs ||
        (a.nextContactPhone?.trim() ?? '').localeCompare(b.nextContactPhone?.trim() ?? ''),
    );
    w.u8(1).list(
      sortedWindows,
      (w2, wd) => {
        if (!(PHASES as readonly string[]).includes(wd.phase)) {
          throw new Error(`Invalid watchdog phase: ${String(wd.phase)}`);
        }
        w2.u8(PHASE_CODES[wd.phase]).u64(wd.deadlineAtMs);
        if (wd.nextContactPhone !== undefined) {
          w2.u8(1).text(wd.nextContactPhone.trim(), 'nextContactPhone');
        } else {
          w2.u8(0);
        }
      },
      'watchdogWindows',
    );
  }

  return w
    .text(p.note.trim(), 'note')
    .text(p.signedByActorId, 'signedByActorId')
    .u64(p.signedAt)
    .finish();
}

export function bulkScheduleEditDigest(p: BulkScheduleEditPayload): string {
  return signedDigest(ACTION_DOMAINS.bulkScheduleEdit, encodeBulkScheduleEdit(p));
}

export function signBulkScheduleEdit(p: BulkScheduleEditPayload, secretKey: Uint8Array): string {
  return toHex(sign(ACTION_DOMAINS.bulkScheduleEdit, encodeBulkScheduleEdit(p), secretKey));
}

export function verifyBulkScheduleEdit(
  p: BulkScheduleEditPayload,
  signatureHex: string,
  publicKeyHex: string,
): boolean {
  try {
    return verifyHexSig(ACTION_DOMAINS.bulkScheduleEdit, encodeBulkScheduleEdit(p), signatureHex, publicKeyHex);
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------- Route close

export interface RouteClosePayload {
  tripId: string;
  driverActorId: string;
  driverKeyHex: string;
  requestedAt: number;
}

export function encodeRouteClose(p: RouteClosePayload): Uint8Array {
  return new ByteWriter()
    .text(p.tripId, 'tripId')
    .text(p.driverActorId, 'driverActorId')
    .fixed(fromHex(p.driverKeyHex, KEY_LEN), KEY_LEN, 'driverKeyHex')
    .u64(p.requestedAt)
    .finish();
}

export function signRouteClose(p: RouteClosePayload, secretKey: Uint8Array): string {
  return toHex(sign(ACTION_DOMAINS.routeClose, encodeRouteClose(p), secretKey));
}

export function verifyRouteClose(p: RouteClosePayload, signatureHex: string): boolean {
  try {
    return verifyHexSig(ACTION_DOMAINS.routeClose, encodeRouteClose(p), signatureHex, p.driverKeyHex);
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------- Case resolution

export interface CaseResolutionPayload {
  caseId: string;
  tripId: string;
  resolvedHolder: Holder;
  resolutionSummary: string;
  reviewerActorId: string;
  reviewerKeyHex: string;
  resolvedAt: number;
}

export function encodeCaseResolution(p: CaseResolutionPayload): Uint8Array {
  return new ByteWriter()
    .text(p.caseId, 'caseId')
    .text(p.tripId, 'tripId')
    .u8(HOLDER_CODES[p.resolvedHolder])
    .text(p.resolutionSummary.trim(), 'resolutionSummary')
    .text(p.reviewerActorId, 'reviewerActorId')
    .fixed(fromHex(p.reviewerKeyHex, KEY_LEN), KEY_LEN, 'reviewerKeyHex')
    .u64(p.resolvedAt)
    .finish();
}

export function signCaseResolution(p: CaseResolutionPayload, secretKey: Uint8Array): string {
  return toHex(sign(ACTION_DOMAINS.caseResolution, encodeCaseResolution(p), secretKey));
}

export function verifyCaseResolution(p: CaseResolutionPayload, signatureHex: string): boolean {
  try {
    return verifyHexSig(ACTION_DOMAINS.caseResolution, encodeCaseResolution(p), signatureHex, p.reviewerKeyHex);
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------- Collector invite claim

export interface InviteClaimPayload {
  inviteToken: string;
  tripId: string;
  collectorActorId: string;
  collectorKeyHex: string;
  passCommitmentHex: string;
  claimedAt: number;
}

export function encodeInviteClaim(p: InviteClaimPayload): Uint8Array {
  return new ByteWriter()
    .text(p.inviteToken, 'inviteToken')
    .text(p.tripId, 'tripId')
    .text(p.collectorActorId, 'collectorActorId')
    .fixed(fromHex(p.collectorKeyHex, KEY_LEN), KEY_LEN, 'collectorKeyHex')
    .fixed(fromHex(p.passCommitmentHex, HASH_LEN), HASH_LEN, 'passCommitmentHex')
    .u64(p.claimedAt)
    .finish();
}

export function signInviteClaim(p: InviteClaimPayload, secretKey: Uint8Array): string {
  return toHex(sign(ACTION_DOMAINS.inviteClaim, encodeInviteClaim(p), secretKey));
}

export function verifyInviteClaim(p: InviteClaimPayload, signatureHex: string): boolean {
  try {
    return verifyHexSig(ACTION_DOMAINS.inviteClaim, encodeInviteClaim(p), signatureHex, p.collectorKeyHex);
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------- Pass guardian approval

export interface PassApprovalPayload {
  passId: string;
  tripId: string;
  riderIds: string[];
  location: PassLocation;
  stopId: string;
  expectedVersion: number;
  collectorActorId: string;
  collectorKeyHex: string;
  passCommitmentHex: string;
  approvedByActorId: string;
  approvedAt: number;
}

export function encodePassApproval(p: PassApprovalPayload): Uint8Array {
  const sortedRiders = [...p.riderIds].sort();
  if (sortedRiders.length === 0) throw new Error('riderIds must not be empty');
  return new ByteWriter()
    .text(p.passId, 'passId')
    .text(p.tripId, 'tripId')
    .list(sortedRiders, (w2, id) => w2.text(id, 'riderId'), 'riderIds')
    .u8(LOCATION_CODES[p.location])
    .text(p.stopId, 'stopId')
    .u32(p.expectedVersion)
    .text(p.collectorActorId, 'collectorActorId')
    .fixed(fromHex(p.collectorKeyHex, KEY_LEN), KEY_LEN, 'collectorKeyHex')
    .fixed(fromHex(p.passCommitmentHex, HASH_LEN), HASH_LEN, 'passCommitmentHex')
    .text(p.approvedByActorId, 'approvedByActorId')
    .u64(p.approvedAt)
    .finish();
}

export function signPassApproval(p: PassApprovalPayload, secretKey: Uint8Array): string {
  return toHex(sign(ACTION_DOMAINS.passApproval, encodePassApproval(p), secretKey));
}

export function verifyPassApproval(
  p: PassApprovalPayload,
  signatureHex: string,
  guardianPublicKeyHex: string,
): boolean {
  try {
    return verifyHexSig(ACTION_DOMAINS.passApproval, encodePassApproval(p), signatureHex, guardianPublicKeyHex);
  } catch {
    return false;
  }
}
// ---------------------------------------------------------------- SMS OTP fallback handover (28 Nov)

export interface SmsFallbackRequestPayload {
  tripId: string;
  event: 'H1' | 'H4';
  stopId: string;
  planVersion: number;
  riderIds: string[];
  driverActorId: string;
  driverKeyHex: string;
  requestedAt: number;
}

export function encodeSmsFallbackRequest(p: SmsFallbackRequestPayload): Uint8Array {
  const sortedRiders = [...p.riderIds].sort();
  if (sortedRiders.length === 0) throw new Error('riderIds must not be empty');
  return new ByteWriter()
    .text(p.tripId, 'tripId')
    .u8(p.event === 'H1' ? 1 : 4)
    .text(p.stopId, 'stopId')
    .u32(p.planVersion)
    .list(sortedRiders, (w2, id) => w2.text(id, 'riderId'), 'riderIds')
    .text(p.driverActorId, 'driverActorId')
    .fixed(fromHex(p.driverKeyHex, KEY_LEN), KEY_LEN, 'driverKeyHex')
    .u64(p.requestedAt)
    .finish();
}

export function signSmsFallbackRequest(p: SmsFallbackRequestPayload, secretKey: Uint8Array): string {
  return toHex(sign(ACTION_DOMAINS.smsFallbackRequest, encodeSmsFallbackRequest(p), secretKey));
}

export function verifySmsFallbackRequest(p: SmsFallbackRequestPayload, signatureHex: string): boolean {
  try {
    return verifyHexSig(
      ACTION_DOMAINS.smsFallbackRequest,
      encodeSmsFallbackRequest(p),
      signatureHex,
      p.driverKeyHex,
    );
  } catch {
    return false;
  }
}

export interface SmsFallbackConfirmPayload {
  challengeId: string;
  otpCode: string;
  driverActorId: string;
  driverKeyHex: string;
  confirmedAt: number;
}

export function encodeSmsFallbackConfirm(p: SmsFallbackConfirmPayload): Uint8Array {
  return new ByteWriter()
    .text(p.challengeId, 'challengeId')
    .text(p.otpCode.trim(), 'otpCode')
    .text(p.driverActorId, 'driverActorId')
    .fixed(fromHex(p.driverKeyHex, KEY_LEN), KEY_LEN, 'driverKeyHex')
    .u64(p.confirmedAt)
    .finish();
}

export function signSmsFallbackConfirm(p: SmsFallbackConfirmPayload, secretKey: Uint8Array): string {
  return toHex(sign(ACTION_DOMAINS.smsFallbackConfirm, encodeSmsFallbackConfirm(p), secretKey));
}

export function verifySmsFallbackConfirm(p: SmsFallbackConfirmPayload, signatureHex: string): boolean {
  try {
    return verifyHexSig(
      ACTION_DOMAINS.smsFallbackConfirm,
      encodeSmsFallbackConfirm(p),
      signatureHex,
      p.driverKeyHex,
    );
  } catch {
    return false;
  }
}