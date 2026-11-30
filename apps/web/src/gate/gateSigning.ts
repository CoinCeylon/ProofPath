import {
  DOMAINS,
  encodeGateOffer,
  encodeGateReturn,
  encodeHandoverQr,
  gateReturnFor,
  newNonce,
  observedSet,
  offerWindow,
  parentMap,
  toHex,
  type GateOffer,
  type GateReturn,
  type GateScope,
  type Hex,
  type ParentLink,
  type Role,
} from '@proofpath/protocol';
import type { DeviceSigner } from '../device/deviceKey.js';
import { encodeGateList } from './gateLists.js';

// Builds and signs gate batch messages (H2 school arrival, H3 afternoon
// boarding) with THIS phone's unlocked device key. Each phone signs only what
// it saw itself: the receiver signs the batch scope and its own ticked set;
// the giver signs the offer digest, its own ticked set, and the exact parent
// receipt of each child it hands over.

export type GatePhase = 'H2' | 'H3';

/** H2: the driver gives to gate staff. H3: gate staff give to the driver. */
export function gateRoles(phase: GatePhase): { giverRole: Role; receiverRole: Role } {
  return phase === 'H2' ? { giverRole: 'driver', receiverRole: 'gate_staff' } : { giverRole: 'gate_staff', receiverRole: 'driver' };
}

/** A fresh batch name, chosen by the receiver and copied by the giver from the offer. */
export function newBatchId(phase: GatePhase, schoolId: string, now: number = Date.now()): string {
  return `${phase}-${schoolId}-${now.toString(36)}`;
}

export interface SignedGateOffer {
  offer: GateOffer;
  signature: Hex;
  qr: string;
  listQr: string;
}

export interface SignedGateReturn {
  ret: GateReturn;
  signature: Hex;
  qr: string;
  listQr: string;
}

export function makeGateOffer(
  signer: DeviceSigner,
  scope: GateScope,
  roster: Hex[],
  observed: Hex[],
  now: number = Date.now(),
): SignedGateOffer {
  const { giverRole, receiverRole } = gateRoles(scope.phase);
  const offer: GateOffer = {
    scope,
    giverRole,
    receiverRole,
    receiverKey: signer.publicKey,
    ...observedSet(roster, observed),
    nonce: newNonce(),
    ...offerWindow(now),
  };
  const signature = toHex(signer.sign(DOMAINS.gateOffer, encodeGateOffer(offer)));
  return {
    offer,
    signature,
    qr: encodeHandoverQr({ kind: 'gate-offer', offer, signature }),
    listQr: encodeGateList({ kind: 'receiver', observed }),
  };
}

export function makeGateReturn(
  signer: DeviceSigner,
  offer: GateOffer,
  roster: Hex[],
  observed: Hex[],
  parents: ParentLink[],
  now: number = Date.now(),
): SignedGateReturn {
  const ret = gateReturnFor(offer, signer.publicKey, observedSet(roster, observed), parentMap(parents), now);
  const signature = toHex(signer.sign(DOMAINS.gateReturn, encodeGateReturn(ret)));
  return {
    ret,
    signature,
    qr: encodeHandoverQr({ kind: 'gate-return', ret, signature }),
    listQr: encodeGateList({ kind: 'giver', observed, parents }),
  };
}