import { ByteWriter, fromHex, HASH_LEN, KEY_LEN, toHex, type Holder } from '@proofpath/protocol';
import type { DeviceSigner } from '../device/deviceKey.js';

// The signed actions of 27 Nov, built byte for byte the same way as the
// coordinator checks them (services/api/src/signed-actions.ts):
//   plan edit        guardian or school staff change a child's plan
//   route close      the driver ends the route (blocked while a child is on the van)
//   case resolution  a reviewer resolves a safeguarding case
//   invite claim     a collector's phone claims a guardian's invite
// Each action has its own domain, so a signature for one can never be
// replayed as another. Signing uses this phone's unlocked device key.
//
// NOTE for Hansaka: these encoders are copies of the coordinator's. If they
// move into packages/protocol, this file should import them instead.

export const ACTION_DOMAINS = {
  planEdit: 'proofpath/plan-edit/v1',
  routeClose: 'proofpath/route-close/v1',
  caseResolution: 'proofpath/case-resolution/v1',
  inviteClaim: 'proofpath/invite-claim/v1',
} as const;

export type PlanChangeKind =
  | 'gate_pickup'
  | 'home_collector'
  | 'direct_dropoff'
  | 'self_release'
  | 'confirmed_absence'
  | 'schedule_edit';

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

// ---------------------------------------------------------------- plan edit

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

export function signPlanEdit(signer: DeviceSigner, p: PlanEditPayload): string {
  return toHex(signer.sign(ACTION_DOMAINS.planEdit, encodePlanEdit(p)));
}

// ---------------------------------------------------------------- route close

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

export function signRouteClose(signer: DeviceSigner, p: RouteClosePayload): string {
  return toHex(signer.sign(ACTION_DOMAINS.routeClose, encodeRouteClose(p)));
}

// ---------------------------------------------------------------- case resolution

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

export function signCaseResolution(signer: DeviceSigner, p: CaseResolutionPayload): string {
  return toHex(signer.sign(ACTION_DOMAINS.caseResolution, encodeCaseResolution(p)));
}

// ---------------------------------------------------------------- invite claim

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

export function signInviteClaim(signer: DeviceSigner, p: InviteClaimPayload): string {
  return toHex(signer.sign(ACTION_DOMAINS.inviteClaim, encodeInviteClaim(p)));
}