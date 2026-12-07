import {
  ByteWriter,
  DOMAINS,
  encodeRelease,
  fromHex,
  KEY_LEN,
  toHex,
  type ChildLink,
  type ReleaseStatement,
} from '@proofpath/protocol';
import type { DeviceSigner } from '../device/deviceKey.js';

// The signed actions of 28 Nov, built byte for byte the same way as the
// coordinator checks them (services/api/src/signed-actions.ts):
//   bulk schedule edit    school staff confirm an absence (or a schedule
//                         edit) for several children at once, each on its
//                         own plan version
//   SMS fallback request  the driver asks for a one-time code to be sent by
//                         SMS to a guardian who cannot scan (H1 or H4)
//   SMS fallback confirm  the driver confirms the code the guardian read out
// and the driver's self-release statement (protocol DOMAINS.release), signed
// under the guardian's signed self-release permission.
// Each has its own domain, so a signature for one can never be replayed as
// another. Signing uses this phone's unlocked device key.
//
// NOTE for Hansaka: the first three encoders are copies of the coordinator's.
// If they move into packages/protocol, this file should import them instead.

export const FALLBACK_DOMAINS = {
  bulkScheduleEdit: 'proofpath/bulk-schedule-edit/v1',
  smsFallbackRequest: 'proofpath/sms-fallback-request/v1',
  smsFallbackConfirm: 'proofpath/sms-fallback-confirm/v1',
} as const;

// ---------------------------------------------------------------- bulk schedule edit

/** Same codes as the plan edit (signedActions.ts PLAN_CHANGE_CODES). */
const BULK_CHANGE_CODES = { confirmed_absence: 5, schedule_edit: 6 } as const;
export type BulkChangeKind = keyof typeof BULK_CHANGE_CODES;

export interface BulkScheduleEntry {
  riderId: string;
  /** The child's plan version now; each child may be on a different one. */
  expectedVersion: number;
}

export interface BulkSchedulePayload {
  tripId: string;
  schoolId: string;
  changeKind: BulkChangeKind;
  entries: BulkScheduleEntry[];
  note: string;
  signedByActorId: string;
  signedAt: number;
}

/** Without expected stages or watchdog windows (both written as "absent"). */
export function encodeBulkScheduleEdit(p: BulkSchedulePayload): Uint8Array {
  const sorted = [...p.entries].sort((a, b) => a.riderId.localeCompare(b.riderId));
  if (sorted.length === 0) throw new Error('entries must not be empty');
  return new ByteWriter()
    .text(p.tripId, 'tripId')
    .text(p.schoolId, 'schoolId')
    .u8(BULK_CHANGE_CODES[p.changeKind])
    .list(sorted, (w2, item) => w2.text(item.riderId, 'riderId').u32(item.expectedVersion), 'entries')
    .u8(0)
    .u8(0)
    .text(p.note.trim(), 'note')
    .text(p.signedByActorId, 'signedByActorId')
    .u64(p.signedAt)
    .finish();
}

export function signBulkScheduleEdit(signer: DeviceSigner, p: BulkSchedulePayload): string {
  return toHex(signer.sign(FALLBACK_DOMAINS.bulkScheduleEdit, encodeBulkScheduleEdit(p)));
}

// ---------------------------------------------------------------- SMS fallback

export interface SmsRequestPayload {
  tripId: string;
  event: 'H1' | 'H4';
  stopId: string;
  planVersion: number;
  riderIds: string[];
  driverActorId: string;
  driverKeyHex: string;
  requestedAt: number;
}

export function encodeSmsRequest(p: SmsRequestPayload): Uint8Array {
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

export function signSmsRequest(signer: DeviceSigner, p: SmsRequestPayload): string {
  return toHex(signer.sign(FALLBACK_DOMAINS.smsFallbackRequest, encodeSmsRequest(p)));
}

export interface SmsConfirmPayload {
  challengeId: string;
  otpCode: string;
  driverActorId: string;
  driverKeyHex: string;
  confirmedAt: number;
}

export function encodeSmsConfirm(p: SmsConfirmPayload): Uint8Array {
  return new ByteWriter()
    .text(p.challengeId, 'challengeId')
    .text(p.otpCode.trim(), 'otpCode')
    .text(p.driverActorId, 'driverActorId')
    .fixed(fromHex(p.driverKeyHex, KEY_LEN), KEY_LEN, 'driverKeyHex')
    .u64(p.confirmedAt)
    .finish();
}

export function signSmsConfirm(signer: DeviceSigner, p: SmsConfirmPayload): string {
  return toHex(signer.sign(FALLBACK_DOMAINS.smsFallbackConfirm, encodeSmsConfirm(p)));
}

// ---------------------------------------------------------------- self-release

export interface SignedRelease {
  statement: ReleaseStatement;
  driverSignature: string;
}

/** The driver's signed statement that these children walked home alone from their stop. */
export function makeRelease(
  signer: DeviceSigner,
  p: { tripId: string; stopId: string; planVersion: number; children: ChildLink[] },
  now: number = Date.now(),
): SignedRelease {
  const statement: ReleaseStatement = {
    tripId: p.tripId,
    stopId: p.stopId,
    planVersion: p.planVersion,
    driverKey: signer.publicKey,
    children: p.children,
    capturedAt: now,
  };
  return { statement, driverSignature: toHex(signer.sign(DOMAINS.release, encodeRelease(statement))) };
}