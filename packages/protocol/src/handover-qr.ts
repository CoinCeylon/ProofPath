import { concat, fromHex, HASH_LEN, KEY_LEN, NONCE_LEN, SIG_LEN, toHex } from './bytes.js';
import { ROLE_CODES, type Role } from './custody.js';
import { ByteReader } from './encoding.js';
import {
  ATTESTATION_CODES,
  EVENT_KINDS,
  EVENT_RULES,
  OFFER_TTL_MS,
  type Attestation,
  type EventKind,
} from './events.js';
import {
  DOMAINS,
  encodeGateOffer,
  encodeGateReturn,
  encodeStopOffer,
  encodeStopReturn,
  gateReceipt,
  signedDigest,
  verifyStopEvidence,
  type ChildLink,
  type EvidenceError,
  type GateOffer,
  type GateReturn,
  type Hex,
  type ObservedSet,
  type StopOffer,
  type StopReturn,
  type StopVerdict,
} from './evidence.js';
import { verify } from './signing.js';

// The QR codes the two phones show each other during a handover.
//
// A QR carries one signed message: the exact canonical bytes from evidence.ts
// plus the signer's Ed25519 signature. Scanning decodes those bytes back into
// the message and checks the signature against the key inside it, so a
// scanned QR always authenticates itself. Text form, so QR alphanumeric mode
// can store it compactly:
//
//   "PP1:" ‖ base45( kind[1] ‖ message ‖ signature[64] )
//
// Layouts are in EVIDENCE.md ("QR codes").

export const QR_PREFIX = 'PP1:';

/** Tolerated clock difference between the two phones when an offer is scanned. */
export const CLOCK_SKEW_MS = 5_000;

export const QR_KIND_CODES = {
  'stop-offer': 1,
  'stop-return': 2,
  'gate-offer': 3,
  'gate-return': 4,
} as const;
export type QrKind = keyof typeof QR_KIND_CODES;

export type HandoverQr =
  | { kind: 'stop-offer'; offer: StopOffer; signature: Hex }
  | { kind: 'stop-return'; ret: StopReturn; signature: Hex }
  | { kind: 'gate-offer'; offer: GateOffer; signature: Hex }
  | { kind: 'gate-return'; ret: GateReturn; signature: Hex };

export type QrErrorCode =
  | 'not_proofpath'
  | 'bad_encoding'
  | 'unknown_kind'
  | 'malformed'
  | 'signature_invalid';

export class QrError extends Error {
  constructor(
    readonly code: QrErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'QrError';
  }
}

// ---------------------------------------------------------------- base45 (RFC 9285)

const B45 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ $%*+-./:';

export function toBase45(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 2) {
    if (i + 1 < bytes.length) {
      let n = (bytes[i] as number) * 256 + (bytes[i + 1] as number);
      for (let k = 0; k < 3; k++) {
        out += B45[n % 45];
        n = Math.floor(n / 45);
      }
    } else {
      const n = bytes[i] as number;
      out += (B45[n % 45] as string) + B45[Math.floor(n / 45)];
    }
  }
  return out;
}

export function fromBase45(text: string): Uint8Array {
  const values = Array.from(text, (ch) => {
    const v = B45.indexOf(ch);
    if (v < 0) throw new Error(`invalid base45 character ${JSON.stringify(ch)}`);
    return v;
  });
  if (values.length % 3 === 1) throw new Error('invalid base45 length');
  const out: number[] = [];
  for (let i = 0; i < values.length; i += 3) {
    const [c, d, e] = values.slice(i, i + 3) as [number, number, number?];
    if (e === undefined) {
      const n = c + d * 45;
      if (n > 0xff) throw new Error('invalid base45 value');
      out.push(n);
    } else {
      const n = c + d * 45 + e * 2025;
      if (n > 0xffff) throw new Error('invalid base45 value');
      out.push(n >> 8, n & 0xff);
    }
  }
  return Uint8Array.from(out);
}

// ---------------------------------------------------------------- decoders

const invert = <K extends string>(codes: Readonly<Record<K, number>>): Map<number, K> =>
  new Map(Object.entries(codes).map(([k, v]) => [v as number, k as K]));

const ROLE_BY_CODE = invert<Role>(ROLE_CODES);
const ATTESTATION_BY_CODE = invert<Attestation>(ATTESTATION_CODES);
const EVENT_BY_CODE = new Map<number, EventKind>(EVENT_KINDS.map((k) => [EVENT_RULES[k].code, k]));
const KIND_BY_CODE = invert<QrKind>(QR_KIND_CODES);

function lookup<T>(map: Map<number, T>, code: number, field: string): T {
  const v = map.get(code);
  if (v === undefined) throw new Error(`${field}: unknown code ${code}`);
  return v;
}

const hex = (r: ByteReader, length: number, field: string): Hex => toHex(r.fixed(length, field));

/** Rejects any input that is not the one canonical encoding (for example children out of salted order). */
function canonical<T>(bytes: Uint8Array, value: T, encode: (v: T) => Uint8Array): T {
  if (toHex(encode(value)) !== toHex(bytes)) throw new Error('not the canonical encoding');
  return value;
}

export function decodeStopOffer(bytes: Uint8Array): StopOffer {
  const r = new ByteReader(bytes);
  const event = lookup(EVENT_BY_CODE, r.u8('event'), 'event');
  if (EVENT_RULES[event].shape !== 'stop') throw new Error(`${event} is not a stop event`);
  const offer: StopOffer = {
    event,
    attestation: lookup(ATTESTATION_BY_CODE, r.u8('attestation'), 'attestation'),
    tripId: r.text('tripId'),
    stopId: r.text('stopId'),
    planVersion: r.u32('planVersion'),
    giverRole: lookup(ROLE_BY_CODE, r.u8('giverRole'), 'giverRole'),
    receiverRole: lookup(ROLE_BY_CODE, r.u8('receiverRole'), 'receiverRole'),
    receiverKey: hex(r, KEY_LEN, 'receiverKey'),
    children: r.list((r2): ChildLink => {
      const childRef = hex(r2, HASH_LEN, 'childRef');
      const flag = r2.u8('priorReceipt flag');
      if (flag > 1) throw new Error('priorReceipt flag must be 0 or 1');
      return { childRef, priorReceipt: flag === 1 ? hex(r2, HASH_LEN, 'priorReceipt') : null };
    }, 'children'),
    nonce: hex(r, NONCE_LEN, 'nonce'),
    issuedAt: r.u64('issuedAt'),
    expiresAt: r.u64('expiresAt'),
  };
  r.done();
  return canonical(bytes, offer, encodeStopOffer);
}

export function decodeStopReturn(bytes: Uint8Array): StopReturn {
  const r = new ByteReader(bytes);
  const ret: StopReturn = {
    offerDigest: hex(r, HASH_LEN, 'offerDigest'),
    giverKey: hex(r, KEY_LEN, 'giverKey'),
    capturedAt: r.u64('capturedAt'),
  };
  r.done();
  return canonical(bytes, ret, encodeStopReturn);
}

export function decodeGateOffer(bytes: Uint8Array): GateOffer {
  const r = new ByteReader(bytes);
  const phase = lookup(EVENT_BY_CODE, r.u8('phase'), 'phase');
  if (phase !== 'H2' && phase !== 'H3') throw new Error(`${phase} is not a gate event`);
  const offer: GateOffer = {
    scope: {
      tripId: r.text('tripId'),
      schoolId: r.text('schoolId'),
      phase,
      batchId: r.text('batchId'),
      planVersion: r.u32('planVersion'),
    },
    giverRole: lookup(ROLE_BY_CODE, r.u8('giverRole'), 'giverRole'),
    receiverRole: lookup(ROLE_BY_CODE, r.u8('receiverRole'), 'receiverRole'),
    receiverKey: hex(r, KEY_LEN, 'receiverKey'),
    rosterSize: r.u16('rosterSize'),
    observedCount: r.u16('observedCount'),
    observedRoot: hex(r, HASH_LEN, 'observedRoot'),
    nonce: hex(r, NONCE_LEN, 'nonce'),
    issuedAt: r.u64('issuedAt'),
    expiresAt: r.u64('expiresAt'),
  };
  r.done();
  return canonical(bytes, offer, encodeGateOffer);
}

export function decodeGateReturn(bytes: Uint8Array): GateReturn {
  const r = new ByteReader(bytes);
  const ret: GateReturn = {
    offerDigest: hex(r, HASH_LEN, 'offerDigest'),
    giverKey: hex(r, KEY_LEN, 'giverKey'),
    capturedAt: r.u64('capturedAt'),
    rosterSize: r.u16('rosterSize'),
    observedCount: r.u16('observedCount'),
    observedRoot: hex(r, HASH_LEN, 'observedRoot'),
    parentCount: r.u16('parentCount'),
    parentMapRoot: hex(r, HASH_LEN, 'parentMapRoot'),
  };
  r.done();
  return canonical(bytes, ret, encodeGateReturn);
}

// ---------------------------------------------------------------- QR text

/** The signed bytes, signing domain and signer key for one QR message. */
function parts(qr: HandoverQr): { message: Uint8Array; domain: string; key: Hex } {
  switch (qr.kind) {
    case 'stop-offer':
      return { message: encodeStopOffer(qr.offer), domain: DOMAINS.stopOffer, key: qr.offer.receiverKey };
    case 'stop-return':
      return { message: encodeStopReturn(qr.ret), domain: DOMAINS.stopReturn, key: qr.ret.giverKey };
    case 'gate-offer':
      return { message: encodeGateOffer(qr.offer), domain: DOMAINS.gateOffer, key: qr.offer.receiverKey };
    case 'gate-return':
      return { message: encodeGateReturn(qr.ret), domain: DOMAINS.gateReturn, key: qr.ret.giverKey };
  }
}

export function encodeHandoverQr(qr: HandoverQr): string {
  const { message } = parts(qr);
  return QR_PREFIX + toBase45(concat(Uint8Array.of(QR_KIND_CODES[qr.kind]), message, fromHex(qr.signature, SIG_LEN)));
}

/** Decodes a scanned QR and checks its signature. Throws QrError. */
export function decodeHandoverQr(text: string): HandoverQr {
  if (!text.startsWith(QR_PREFIX)) throw new QrError('not_proofpath', 'This is not a ProofPath handover code');
  let raw: Uint8Array;
  try {
    raw = fromBase45(text.slice(QR_PREFIX.length));
  } catch (e) {
    throw new QrError('bad_encoding', `Unreadable code: ${(e as Error).message}`);
  }
  if (raw.length < 1 + SIG_LEN) throw new QrError('malformed', 'Code is too short');
  const kind = KIND_BY_CODE.get(raw[0] as number);
  if (!kind) throw new QrError('unknown_kind', `Unknown code type ${raw[0]}`);
  const body = raw.slice(1, raw.length - SIG_LEN);
  const signature = toHex(raw.slice(raw.length - SIG_LEN));

  let qr: HandoverQr;
  try {
    switch (kind) {
      case 'stop-offer':
        qr = { kind, offer: decodeStopOffer(body), signature };
        break;
      case 'stop-return':
        qr = { kind, ret: decodeStopReturn(body), signature };
        break;
      case 'gate-offer':
        qr = { kind, offer: decodeGateOffer(body), signature };
        break;
      case 'gate-return':
        qr = { kind, ret: decodeGateReturn(body), signature };
        break;
    }
  } catch (e) {
    throw new QrError('malformed', `Malformed ${kind}: ${(e as Error).message}`);
  }

  const { domain, key } = parts(qr);
  if (!verify(domain, body, fromHex(signature), fromHex(key, KEY_LEN))) {
    throw new QrError('signature_invalid', `The ${kind} signature does not verify`);
  }
  return qr;
}

// ---------------------------------------------------------------- building messages

export function newNonce(): Hex {
  return toHex(crypto.getRandomValues(new Uint8Array(NONCE_LEN)));
}

/** A fresh 30-second offer window starting now. */
export function offerWindow(now: number): { issuedAt: number; expiresAt: number } {
  return { issuedAt: now, expiresAt: now + OFFER_TTL_MS };
}

export type OfferScanError = 'offer_expired' | 'offer_not_yet_valid' | 'offer_ttl_too_long';

/**
 * Whether the giver may still accept a scanned offer. The receiver's clock set
 * the window, so an offer issued up to CLOCK_SKEW_MS "in the future" is
 * accepted; expiry is never extended.
 */
export function checkOfferWindow(offer: { issuedAt: number; expiresAt: number }, now: number): OfferScanError | null {
  if (!(offer.expiresAt > offer.issuedAt) || offer.expiresAt - offer.issuedAt > OFFER_TTL_MS) return 'offer_ttl_too_long';
  if (now < offer.issuedAt - CLOCK_SKEW_MS) return 'offer_not_yet_valid';
  if (now > offer.expiresAt) return 'offer_expired';
  return null;
}

/**
 * The capture time the giver signs. A giver clock slightly behind the
 * receiver's is moved up to the issue time, so the pair still verifies.
 * Only call after checkOfferWindow returned null.
 */
export function captureTime(offer: { issuedAt: number; expiresAt: number }, now: number): number {
  return Math.min(Math.max(now, offer.issuedAt), offer.expiresAt);
}

export function stopReturnFor(offer: StopOffer, giverKey: Hex, now: number): StopReturn {
  return {
    offerDigest: signedDigest(DOMAINS.stopOffer, encodeStopOffer(offer)),
    giverKey,
    capturedAt: captureTime(offer, now),
  };
}

export function gateReturnFor(
  offer: GateOffer,
  giverKey: Hex,
  giverSet: ObservedSet,
  parents: { parentCount: number; parentMapRoot: Hex },
  now: number,
): GateReturn {
  return {
    offerDigest: signedDigest(DOMAINS.gateOffer, encodeGateOffer(offer)),
    giverKey,
    capturedAt: captureTime(offer, now),
    ...giverSet,
    ...parents,
  };
}

// ---------------------------------------------------------------- checking a scanned pair

/** The receiver's check after scanning a stop return. Same rules the coordinator applies. */
export function checkStopPair(offer: StopOffer, receiverSignature: Hex, ret: StopReturn, giverSignature: Hex): StopVerdict {
  return verifyStopEvidence({ offer, receiverSignature, ret, giverSignature });
}

export interface GatePairVerdict {
  ok: boolean;
  errors: EvidenceError[];
  receipt: Hex | null;
  /** Both sides signed the same observed set, so every observed child matched. */
  sameSet: boolean;
}

function checkSig(domain: string, message: Uint8Array, sig: Hex, key: Hex): boolean {
  try {
    return verify(domain, message, fromHex(sig, SIG_LEN), fromHex(key, KEY_LEN));
  } catch {
    return false;
  }
}

/**
 * The receiver's check after scanning a gate return, before sync. It checks
 * roles, keys, window, roster size, the offer digest and both signatures. Which
 * children differ, and the giver's parent map, need the giver's lists, so the
 * coordinator checks those with verifyGateEvidence.
 */
export function checkGatePair(offer: GateOffer, receiverSignature: Hex, ret: GateReturn, giverSignature: Hex): GatePairVerdict {
  const errors: EvidenceError[] = [];
  let offerBytes: Uint8Array;
  let returnBytes: Uint8Array;
  try {
    offerBytes = encodeGateOffer(offer);
    returnBytes = encodeGateReturn(ret);
  } catch {
    return { ok: false, errors: ['malformed'], receipt: null, sameSet: false };
  }
  const rule = EVENT_RULES[offer.scope.phase];
  if (!rule.giver.includes(offer.giverRole)) errors.push('giver_role_not_allowed');
  if (!rule.receiver.includes(offer.receiverRole)) errors.push('receiver_role_not_allowed');
  if (offer.receiverKey === ret.giverKey) errors.push('same_key_both_sides');
  if (!(offer.expiresAt > offer.issuedAt) || offer.expiresAt - offer.issuedAt > OFFER_TTL_MS) errors.push('offer_ttl_too_long');
  if (ret.capturedAt < offer.issuedAt || ret.capturedAt > offer.expiresAt) errors.push('capture_outside_offer_window');
  if (offer.rosterSize !== ret.rosterSize) errors.push('roster_mismatch');
  const offerDigest = signedDigest(DOMAINS.gateOffer, offerBytes);
  if (ret.offerDigest !== offerDigest) errors.push('offer_digest_mismatch');
  if (!checkSig(DOMAINS.gateOffer, offerBytes, receiverSignature, offer.receiverKey)) errors.push('receiver_signature_invalid');
  if (!checkSig(DOMAINS.gateReturn, returnBytes, giverSignature, ret.giverKey)) errors.push('giver_signature_invalid');

  const ok = errors.length === 0;
  return {
    ok,
    errors,
    receipt: ok ? gateReceipt(offerDigest, signedDigest(DOMAINS.gateReturn, returnBytes)) : null,
    sameSet: ok && offer.observedRoot === ret.observedRoot && offer.observedCount === ret.observedCount,
  };
}
