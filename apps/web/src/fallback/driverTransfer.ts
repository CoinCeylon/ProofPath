import type { ChildLink, Hex } from '@proofpath/protocol';
import type { ChildPlan } from '../handover/coordinator.js';

// Driver transfer: the children on the van move from this driver to another
// credentialed driver (a substitute), as a normal two-phone stop handover
// (event driver_transfer: the RECEIVING driver shows a signed offer, the
// giving driver scans it and signs the return).
//
// The receiving driver is not on this trip yet, so their phone cannot load
// the children's plans. Before the handover, the giving driver's phone shows
// a "transfer setup" code with exactly what the offer needs: the trip, the
// plan version, and each child's salted reference and current receipt (with
// a first name, only so the receiving driver can check who is boarding).
// The setup code is unsigned and is never stored: the coordinator checks
// every receipt in the signed pair against its own records anyway.

const PREFIX = 'PPXFER1:';
const HEX64 = /^[0-9a-f]{64}$/;

export interface TransferSetup {
  tripId: string;
  planVersion: number;
  stopId: string;
  children: { childRef: Hex; priorReceipt: Hex; name: string }[];
}

function toBase64Url(text: string): string {
  const bytes = new TextEncoder().encode(text);
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(b64: string): string {
  const bin = atob(b64.replace(/-/g, '+').replace(/_/g, '/'));
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
}

/** Where the transfer happens: on the van itself. */
export function transferStopId(tripId: string): string {
  return `van:${tripId}`;
}

export function makeTransferSetup(tripId: string, kids: ChildPlan[]): TransferSetup {
  const first = kids[0];
  if (!first) throw new Error('Pick at least one child.');
  if (kids.some((k) => k.planVersion !== first.planVersion)) {
    throw new Error('These children are on different plan versions. Transfer one plan version at a time.');
  }
  if (kids.some((k) => k.lastReceiptHash === null)) throw new Error('Every child must already be on the van.');
  return {
    tripId,
    planVersion: first.planVersion,
    stopId: transferStopId(tripId),
    children: kids.map((k) => ({
      childRef: k.saltedRef,
      priorReceipt: k.lastReceiptHash ?? '',
      name: k.displayName.split(' ')[0] ?? k.displayName,
    })),
  };
}

export function encodeTransferSetup(setup: TransferSetup): string {
  return PREFIX + toBase64Url(JSON.stringify(setup));
}

export function isTransferSetup(text: string): boolean {
  return text.startsWith(PREFIX);
}

/** Reads a setup code, or throws if it is not a complete one. */
export function decodeTransferSetup(text: string): TransferSetup {
  if (!isTransferSetup(text)) throw new Error('That is not a driver transfer setup code.');
  let raw: Partial<TransferSetup>;
  try {
    raw = JSON.parse(fromBase64Url(text.slice(PREFIX.length))) as Partial<TransferSetup>;
  } catch {
    throw new Error('That transfer setup code could not be read. Ask the driver to show it again.');
  }
  const ok =
    typeof raw.tripId === 'string' &&
    typeof raw.planVersion === 'number' &&
    typeof raw.stopId === 'string' &&
    Array.isArray(raw.children) &&
    raw.children.length > 0 &&
    raw.children.every(
      (c) =>
        typeof c?.childRef === 'string' &&
        HEX64.test(c.childRef) &&
        typeof c.priorReceipt === 'string' &&
        HEX64.test(c.priorReceipt) &&
        typeof c.name === 'string',
    );
  if (!ok) throw new Error('That transfer setup code is incomplete. Ask the driver to show it again.');
  return raw as TransferSetup;
}

export function setupLinks(setup: TransferSetup): ChildLink[] {
  return setup.children.map((c) => ({ childRef: c.childRef, priorReceipt: c.priorReceipt }));
}