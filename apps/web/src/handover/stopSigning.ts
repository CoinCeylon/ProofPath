import {
  DOMAINS,
  encodeHandoverQr,
  encodeStopOffer,
  encodeStopReturn,
  newNonce,
  offerWindow,
  stopReturnFor,
  toHex,
  type ChildLink,
  type Role,
  type StopOffer,
  type StopReturn,
} from '@proofpath/protocol';
import type { DeviceSigner } from '../device/deviceKey.js';
import type { ChildPlan } from './coordinator.js';

// Builds and signs stop handover messages (H1 morning boarding, H4 home stop,
// a collector's gate pickup, a guardian's direct drop-off at the school gate,
// and a transfer between two drivers) with THIS phone's unlocked device key.
// The receiver signs an offer for one family and shows it as a QR; the giver
// scans it, signs a return and shows that as a QR. Signing uses exactly the
// protocol's byte layout and domains.

export type StopEvent = 'H1' | 'H4' | 'gate_pickup' | 'direct_dropoff' | 'driver_transfer';

/** Events that start a child's day, so the child has no prior receipt. */
const STARTS_CHAIN: readonly StopEvent[] = ['H1', 'direct_dropoff'];

/** The home stop of a family, named after its first listed guardian. */
export function homeStopId(guardianId: string): string {
  return `home:${guardianId}`;
}

export interface SignedOffer {
  offer: StopOffer;
  signature: string;
  qr: string;
}

export interface SignedReturn {
  ret: StopReturn;
  signature: string;
  qr: string;
}

/** The school gate, as a stop (direct drop-off and gate pickup). */
export function gateStopId(schoolId: string): string {
  return `gate:${schoolId}`;
}

/** Children for an offer: each child's current receipt becomes its prior receipt (none for H1 or direct drop-off). */
export function childLinks(event: StopEvent, children: ChildPlan[]): ChildLink[] {
  const starts = STARTS_CHAIN.includes(event);
  return children.map((c) => ({ childRef: c.saltedRef, priorReceipt: starts ? null : c.lastReceiptHash }));
}

export function makeStopOffer(
  signer: DeviceSigner,
  p: {
    event: StopEvent;
    tripId: string;
    stopId: string;
    planVersion: number;
    giverRole: Role;
    receiverRole: Role;
    children: ChildLink[];
  },
  now: number = Date.now(),
): SignedOffer {
  const offer: StopOffer = {
    event: p.event,
    attestation: 'two_device',
    tripId: p.tripId,
    stopId: p.stopId,
    planVersion: p.planVersion,
    giverRole: p.giverRole,
    receiverRole: p.receiverRole,
    receiverKey: signer.publicKey,
    children: p.children,
    nonce: newNonce(),
    ...offerWindow(now),
  };
  const signature = toHex(signer.sign(DOMAINS.stopOffer, encodeStopOffer(offer)));
  return { offer, signature, qr: encodeHandoverQr({ kind: 'stop-offer', offer, signature }) };
}

export function makeStopReturn(signer: DeviceSigner, offer: StopOffer, now: number = Date.now()): SignedReturn {
  const ret = stopReturnFor(offer, signer.publicKey, now);
  const signature = toHex(signer.sign(DOMAINS.stopReturn, encodeStopReturn(ret)));
  return { ret, signature, qr: encodeHandoverQr({ kind: 'stop-return', ret, signature }) };
}