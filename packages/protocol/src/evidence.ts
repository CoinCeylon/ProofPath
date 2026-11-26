import { compareBytes, fromHex, HASH_LEN, hash, KEY_LEN, NONCE_LEN, SIG_LEN, toHex, utf8 } from './bytes.js';
import { ROLE_CODES, type Role } from './custody.js';
import { ByteWriter } from './encoding.js';
import { ATTESTATION_CODES, EVENT_RULES, OFFER_TTL_MS, type Attestation, type EventKind } from './events.js';
import { merkleRoot } from './merkle.js';
import { domainSeparated, sign, verify } from './signing.js';

// The evidence schema: exactly which bytes each witness signs.
// Byte layouts are documented field by field in ../EVIDENCE.md.
//
// All values in these types are JSON-friendly: keys, hashes, nonces and
// signatures are lowercase hex, times are Unix milliseconds. The encoders
// validate every field before producing bytes.

export const DOMAINS = {
  stopOffer: 'proofpath/stop-offer/v1',
  stopReturn: 'proofpath/stop-return/v1',
  gateOffer: 'proofpath/gate-offer/v1',
  gateReturn: 'proofpath/gate-return/v1',
  release: 'proofpath/release/v1',
  childRef: 'proofpath/child-ref/v1',
  stopReceipt: 'proofpath/stop-receipt/v1',
  gateReceipt: 'proofpath/gate-receipt/v1',
  gateRiderReceipt: 'proofpath/gate-rider-receipt/v1',
  releaseReceipt: 'proofpath/release-receipt/v1',
} as const;

export type Hex = string;

// ---------------------------------------------------------------- refs

/** BLAKE2b-256 of a tagged preimage, for hashes that are never signed directly. */
function tagged(domain: string, ...parts: Uint8Array[]): Uint8Array {
  return hash(utf8(`${domain}\n`), ...parts);
}

/** Digest of exactly the bytes a signer signed (domain tag included). */
export function signedDigest(domain: string, message: Uint8Array): Hex {
  return toHex(hash(domainSeparated(domain, message)));
}

/**
 * A child's reference for one trip. The trip salt is 32 fresh random bytes per
 * trip, so the same child has unlinkable references on different days.
 */
export function childRef(tripSaltHex: Hex, childId: string): Hex {
  const body = new ByteWriter().fixed(fromHex(tripSaltHex), HASH_LEN, 'tripSalt').text(childId, 'childId').finish();
  return toHex(tagged(DOMAINS.childRef, body));
}

/** Salted roster order: child refs sorted by their bytes. Throws on duplicates or malformed refs. */
export function saltedOrder(refs: readonly Hex[]): Hex[] {
  const sorted = refs.map((r) => fromHex(r, HASH_LEN)).sort(compareBytes);
  for (let i = 1; i < sorted.length; i++) {
    if (compareBytes(sorted[i - 1] as Uint8Array, sorted[i] as Uint8Array) === 0) throw new Error('duplicate child ref');
  }
  return sorted.map(toHex);
}

export interface ObservedSet {
  rosterSize: number;
  observedCount: number;
  /** Merkle root over every roster child in salted order: leaf = childRef ‖ (1 if observed else 0). */
  observedRoot: Hex;
}

/**
 * The root each side of a gate batch signs. Both sides use the same roster
 * and salt, so the roots are equal exactly when the observed sets are equal.
 */
export function observedSet(roster: readonly Hex[], observed: readonly Hex[]): ObservedSet {
  const order = saltedOrder(roster);
  const seen = new Set(saltedOrder(observed));
  for (const ref of seen) {
    if (!order.includes(ref)) throw new Error(`observed child ${ref.slice(0, 12)}… is not on the roster`);
  }
  const leaves = order.map((ref) => new ByteWriter().fixed(fromHex(ref), HASH_LEN).u8(seen.has(ref) ? 1 : 0).finish());
  return { rosterSize: order.length, observedCount: seen.size, observedRoot: toHex(merkleRoot(leaves)) };
}

export interface ParentLink {
  childRef: Hex;
  /** The receipt (stop receipt or gate rider receipt) that made the giver this child's holder. */
  parentReceipt: Hex;
}

/** Merkle root over the giver's parent map in salted order: leaf = childRef ‖ parentReceipt. */
export function parentMap(links: readonly ParentLink[]): { parentCount: number; parentMapRoot: Hex } {
  const byRef = new Map(links.map((l) => [l.childRef, l.parentReceipt]));
  if (byRef.size !== links.length) throw new Error('duplicate child ref in parent map');
  const leaves = saltedOrder([...byRef.keys()]).map((ref) =>
    new ByteWriter()
      .fixed(fromHex(ref), HASH_LEN)
      .fixed(fromHex(byRef.get(ref) as Hex), HASH_LEN, 'parentReceipt')
      .finish(),
  );
  return { parentCount: links.length, parentMapRoot: toHex(merkleRoot(leaves)) };
}

// ---------------------------------------------------------------- stop handovers

export interface ChildLink {
  childRef: Hex;
  /** The receipt that made the giver this child's holder, or null for an event that starts a chain (H1, direct drop-off). */
  priorReceipt: Hex | null;
}

/** Signed by the receiver and shown as a QR code. Valid for at most 30 seconds. */
export interface StopOffer {
  event: EventKind;
  attestation: Attestation;
  tripId: string;
  /** Where the handover happens, for example `home:family-7` or `gate:school-a`. Pickups are bound to it. */
  stopId: string;
  planVersion: number;
  giverRole: Role;
  receiverRole: Role;
  receiverKey: Hex;
  /** One family. Any order; encoded in salted order. */
  children: ChildLink[];
  nonce: Hex;
  issuedAt: number;
  expiresAt: number;
}

/** Signed by the giver after scanning the offer, and shown back as the return QR. */
export interface StopReturn {
  offerDigest: Hex;
  giverKey: Hex;
  capturedAt: number;
}

function writeChildren(w: ByteWriter, children: readonly ChildLink[]): void {
  const byRef = new Map(children.map((c) => [c.childRef, c.priorReceipt]));
  if (byRef.size !== children.length) throw new Error('duplicate child ref');
  w.list(saltedOrder([...byRef.keys()]), (w2, ref) => {
    w2.fixed(fromHex(ref), HASH_LEN, 'childRef');
    const prior = byRef.get(ref) ?? null;
    if (prior === null) w2.u8(0);
    else w2.u8(1).fixed(fromHex(prior), HASH_LEN, 'priorReceipt');
  });
}

export function encodeStopOffer(o: StopOffer): Uint8Array {
  const rule = EVENT_RULES[o.event];
  if (rule.shape !== 'stop') throw new Error(`${o.event} is not a stop event`);
  const w = new ByteWriter()
    .u8(rule.code)
    .u8(ATTESTATION_CODES[o.attestation])
    .text(o.tripId, 'tripId')
    .text(o.stopId, 'stopId')
    .u32(o.planVersion)
    .u8(ROLE_CODES[o.giverRole])
    .u8(ROLE_CODES[o.receiverRole])
    .fixed(fromHex(o.receiverKey), KEY_LEN, 'receiverKey');
  writeChildren(w, o.children);
  return w.fixed(fromHex(o.nonce), NONCE_LEN, 'nonce').u64(o.issuedAt).u64(o.expiresAt).finish();
}

export function encodeStopReturn(r: StopReturn): Uint8Array {
  return new ByteWriter()
    .fixed(fromHex(r.offerDigest), HASH_LEN, 'offerDigest')
    .fixed(fromHex(r.giverKey), KEY_LEN, 'giverKey')
    .u64(r.capturedAt)
    .finish();
}

export const stopOfferDigest = (o: StopOffer): Hex => signedDigest(DOMAINS.stopOffer, encodeStopOffer(o));
export const stopReturnDigest = (r: StopReturn): Hex => signedDigest(DOMAINS.stopReturn, encodeStopReturn(r));

export function signStopOffer(o: StopOffer, receiverSecretKey: Uint8Array): Hex {
  return toHex(sign(DOMAINS.stopOffer, encodeStopOffer(o), receiverSecretKey));
}

export function signStopReturn(r: StopReturn, giverSecretKey: Uint8Array): Hex {
  return toHex(sign(DOMAINS.stopReturn, encodeStopReturn(r), giverSecretKey));
}

/** The receipt for a stop handover. It becomes each child's prior receipt at the next event. */
export function stopReceipt(offerDigest: Hex, returnDigest: Hex): Hex {
  return toHex(tagged(DOMAINS.stopReceipt, fromHex(offerDigest, HASH_LEN), fromHex(returnDigest, HASH_LEN)));
}

// ---------------------------------------------------------------- gate batches

export interface GateScope {
  tripId: string;
  schoolId: string;
  phase: 'H2' | 'H3';
  batchId: string;
  planVersion: number;
}

/** Signed by the gate receiver: the batch scope plus the receiver's own observed set. */
export interface GateOffer extends ObservedSet {
  scope: GateScope;
  giverRole: Role;
  receiverRole: Role;
  receiverKey: Hex;
  nonce: Hex;
  issuedAt: number;
  expiresAt: number;
}

/** Signed by the gate giver: the offer, the capture time, the giver's own observed set and its parent map. */
export interface GateReturn extends ObservedSet {
  offerDigest: Hex;
  giverKey: Hex;
  capturedAt: number;
  parentCount: number;
  parentMapRoot: Hex;
}

export function encodeGateOffer(o: GateOffer): Uint8Array {
  const s = o.scope;
  return new ByteWriter()
    .u8(EVENT_RULES[s.phase].code)
    .text(s.tripId, 'tripId')
    .text(s.schoolId, 'schoolId')
    .text(s.batchId, 'batchId')
    .u32(s.planVersion)
    .u8(ROLE_CODES[o.giverRole])
    .u8(ROLE_CODES[o.receiverRole])
    .fixed(fromHex(o.receiverKey), KEY_LEN, 'receiverKey')
    .u16(o.rosterSize)
    .u16(o.observedCount)
    .fixed(fromHex(o.observedRoot), HASH_LEN, 'observedRoot')
    .fixed(fromHex(o.nonce), NONCE_LEN, 'nonce')
    .u64(o.issuedAt)
    .u64(o.expiresAt)
    .finish();
}

export function encodeGateReturn(r: GateReturn): Uint8Array {
  return new ByteWriter()
    .fixed(fromHex(r.offerDigest), HASH_LEN, 'offerDigest')
    .fixed(fromHex(r.giverKey), KEY_LEN, 'giverKey')
    .u64(r.capturedAt)
    .u16(r.rosterSize)
    .u16(r.observedCount)
    .fixed(fromHex(r.observedRoot), HASH_LEN, 'observedRoot')
    .u16(r.parentCount)
    .fixed(fromHex(r.parentMapRoot), HASH_LEN, 'parentMapRoot')
    .finish();
}

export const gateOfferDigest = (o: GateOffer): Hex => signedDigest(DOMAINS.gateOffer, encodeGateOffer(o));
export const gateReturnDigest = (r: GateReturn): Hex => signedDigest(DOMAINS.gateReturn, encodeGateReturn(r));

export function signGateOffer(o: GateOffer, receiverSecretKey: Uint8Array): Hex {
  return toHex(sign(DOMAINS.gateOffer, encodeGateOffer(o), receiverSecretKey));
}

export function signGateReturn(r: GateReturn, giverSecretKey: Uint8Array): Hex {
  return toHex(sign(DOMAINS.gateReturn, encodeGateReturn(r), giverSecretKey));
}

export function gateReceipt(offerDigest: Hex, returnDigest: Hex): Hex {
  return toHex(tagged(DOMAINS.gateReceipt, fromHex(offerDigest, HASH_LEN), fromHex(returnDigest, HASH_LEN)));
}

/** Per-child receipt inside a gate batch. Only matched children get one; it is their prior receipt at the next event. */
export function gateRiderReceipt(gateReceiptHex: Hex, childRefHex: Hex): Hex {
  return toHex(tagged(DOMAINS.gateRiderReceipt, fromHex(gateReceiptHex, HASH_LEN), fromHex(childRefHex, HASH_LEN)));
}

// ---------------------------------------------------------------- self-release

/** Signed by the driver alone, under a guardian-signed self-release permission in this plan version. */
export interface ReleaseStatement {
  tripId: string;
  stopId: string;
  planVersion: number;
  driverKey: Hex;
  children: ChildLink[];
  capturedAt: number;
}

export function encodeRelease(r: ReleaseStatement): Uint8Array {
  const w = new ByteWriter()
    .u8(EVENT_RULES.self_release.code)
    .text(r.tripId, 'tripId')
    .text(r.stopId, 'stopId')
    .u32(r.planVersion)
    .fixed(fromHex(r.driverKey), KEY_LEN, 'driverKey');
  writeChildren(w, r.children);
  return w.u64(r.capturedAt).finish();
}

export const releaseDigest = (r: ReleaseStatement): Hex => signedDigest(DOMAINS.release, encodeRelease(r));

export function signRelease(r: ReleaseStatement, driverSecretKey: Uint8Array): Hex {
  return toHex(sign(DOMAINS.release, encodeRelease(r), driverSecretKey));
}

export function releaseReceipt(digest: Hex): Hex {
  return toHex(tagged(DOMAINS.releaseReceipt, fromHex(digest, HASH_LEN)));
}

// ---------------------------------------------------------------- verification

/** Stable error codes, so the coordinator can map them to API failures. */
export type EvidenceError =
  | 'malformed'
  | 'wrong_shape'
  | 'giver_role_not_allowed'
  | 'receiver_role_not_allowed'
  | 'same_key_both_sides'
  | 'no_children'
  | 'prior_receipt_missing'
  | 'prior_receipt_unexpected'
  | 'offer_ttl_too_long'
  | 'capture_outside_offer_window'
  | 'offer_digest_mismatch'
  | 'receiver_signature_invalid'
  | 'giver_signature_invalid'
  | 'attestation_not_supported'
  | 'receiver_set_mismatch'
  | 'giver_set_mismatch'
  | 'roster_mismatch'
  | 'parent_map_mismatch'
  | 'parent_map_not_observed_set';

function checkSig(domain: string, message: Uint8Array, sigHex: Hex, keyHex: Hex): boolean {
  try {
    return verify(domain, message, fromHex(sigHex, SIG_LEN), fromHex(keyHex, KEY_LEN));
  } catch {
    return false;
  }
}

function checkWindow(issuedAt: number, expiresAt: number, capturedAt: number, errors: EvidenceError[]): void {
  if (!(expiresAt > issuedAt) || expiresAt - issuedAt > OFFER_TTL_MS) errors.push('offer_ttl_too_long');
  if (capturedAt < issuedAt || capturedAt > expiresAt) errors.push('capture_outside_offer_window');
}

/** True while an offer can still be accepted live. Queued offline pairs are checked separately on sync (28 Nov). */
export function isOfferLive(offer: { issuedAt: number; expiresAt: number }, now: number): boolean {
  return now >= offer.issuedAt && now <= offer.expiresAt;
}

export interface StopEvidence {
  offer: StopOffer;
  receiverSignature: Hex;
  ret: StopReturn;
  giverSignature: Hex;
}

export interface StopVerdict {
  ok: boolean;
  errors: EvidenceError[];
  receipt: Hex | null;
}

/**
 * Checks a stop handover on its own: signer roles, keys, parent rule shape,
 * offer window and both signatures. It does not check registry credentials,
 * live expiry or that each prior receipt is the child's current one — the
 * coordinator does that against its state.
 */
export function verifyStopEvidence(e: StopEvidence): StopVerdict {
  const errors: EvidenceError[] = [];
  const { offer, ret } = e;
  let offerBytes: Uint8Array;
  let returnBytes: Uint8Array;
  try {
    offerBytes = encodeStopOffer(offer);
    returnBytes = encodeStopReturn(ret);
  } catch {
    const rule = EVENT_RULES[offer.event];
    return { ok: false, errors: [rule && rule.shape !== 'stop' ? 'wrong_shape' : 'malformed'], receipt: null };
  }

  const rule = EVENT_RULES[offer.event];
  if (offer.attestation !== 'two_device') errors.push('attestation_not_supported');
  if (!rule.giver.includes(offer.giverRole)) errors.push('giver_role_not_allowed');
  if (!rule.receiver.includes(offer.receiverRole)) errors.push('receiver_role_not_allowed');
  if (offer.receiverKey === ret.giverKey) errors.push('same_key_both_sides');
  if (offer.children.length === 0) errors.push('no_children');
  const startsChain = rule.parents.length === 0;
  if (offer.children.some((c) => (c.priorReceipt === null) !== startsChain)) {
    errors.push(startsChain ? 'prior_receipt_unexpected' : 'prior_receipt_missing');
  }
  checkWindow(offer.issuedAt, offer.expiresAt, ret.capturedAt, errors);

  const offerDigest = signedDigest(DOMAINS.stopOffer, offerBytes);
  if (ret.offerDigest !== offerDigest) errors.push('offer_digest_mismatch');
  if (!checkSig(DOMAINS.stopOffer, offerBytes, e.receiverSignature, offer.receiverKey)) errors.push('receiver_signature_invalid');
  if (!checkSig(DOMAINS.stopReturn, returnBytes, e.giverSignature, ret.giverKey)) errors.push('giver_signature_invalid');

  const ok = errors.length === 0;
  return { ok, errors, receipt: ok ? stopReceipt(offerDigest, signedDigest(DOMAINS.stopReturn, returnBytes)) : null };
}

export interface GateEvidence {
  offer: GateOffer;
  receiverSignature: Hex;
  ret: GateReturn;
  giverSignature: Hex;
  /** Every child expected in this batch (same trip, school and phase). */
  roster: Hex[];
  receiverObserved: Hex[];
  giverObserved: Hex[];
  /** The giver's parent receipt for each child it hands over. */
  parents: ParentLink[];
}

export interface GateVerdict {
  ok: boolean;
  errors: EvidenceError[];
  receipt: Hex | null;
  /** Children both sides observed. Only these may move, once their exact parent receipt has committed. */
  matched: Hex[];
  /** Children only one side observed. They keep their holder and get a mismatch case. */
  receiverOnly: Hex[];
  giverOnly: Hex[];
  /** Per-child receipts for matched children. */
  riderReceipts: Record<Hex, Hex>;
}

/**
 * Checks a gate batch: roles, distinct keys, offer window, both signatures,
 * that each side's signed root matches the set it submitted, and that the
 * giver's parent map covers exactly the children it observed.
 */
export function verifyGateEvidence(e: GateEvidence): GateVerdict {
  const errors: EvidenceError[] = [];
  const empty = { matched: [], receiverOnly: [], giverOnly: [], riderReceipts: {} };
  const { offer, ret } = e;
  let offerBytes: Uint8Array;
  let returnBytes: Uint8Array;
  let receiverSet: ObservedSet;
  let giverSet: ObservedSet;
  let parents: { parentCount: number; parentMapRoot: Hex };
  try {
    offerBytes = encodeGateOffer(offer);
    returnBytes = encodeGateReturn(ret);
    receiverSet = observedSet(e.roster, e.receiverObserved);
    giverSet = observedSet(e.roster, e.giverObserved);
    parents = parentMap(e.parents);
  } catch {
    return { ok: false, errors: ['malformed'], receipt: null, ...empty };
  }

  const rule = EVENT_RULES[offer.scope.phase];
  if (!rule.giver.includes(offer.giverRole)) errors.push('giver_role_not_allowed');
  if (!rule.receiver.includes(offer.receiverRole)) errors.push('receiver_role_not_allowed');
  if (offer.receiverKey === ret.giverKey) errors.push('same_key_both_sides');
  checkWindow(offer.issuedAt, offer.expiresAt, ret.capturedAt, errors);

  if (offer.rosterSize !== ret.rosterSize || offer.rosterSize !== receiverSet.rosterSize) errors.push('roster_mismatch');
  if (offer.observedRoot !== receiverSet.observedRoot || offer.observedCount !== receiverSet.observedCount) {
    errors.push('receiver_set_mismatch');
  }
  if (ret.observedRoot !== giverSet.observedRoot || ret.observedCount !== giverSet.observedCount) {
    errors.push('giver_set_mismatch');
  }
  if (ret.parentMapRoot !== parents.parentMapRoot || ret.parentCount !== parents.parentCount) {
    errors.push('parent_map_mismatch');
  }
  const giverRefs = new Set(e.giverObserved);
  if (e.parents.length !== giverRefs.size || e.parents.some((p) => !giverRefs.has(p.childRef))) {
    errors.push('parent_map_not_observed_set');
  }

  const offerDigest = signedDigest(DOMAINS.gateOffer, offerBytes);
  if (ret.offerDigest !== offerDigest) errors.push('offer_digest_mismatch');
  if (!checkSig(DOMAINS.gateOffer, offerBytes, e.receiverSignature, offer.receiverKey)) errors.push('receiver_signature_invalid');
  if (!checkSig(DOMAINS.gateReturn, returnBytes, e.giverSignature, ret.giverKey)) errors.push('giver_signature_invalid');

  if (errors.length > 0) return { ok: false, errors, receipt: null, ...empty };

  const receiverRefs = new Set(e.receiverObserved);
  const order = saltedOrder(e.roster);
  const matched = order.filter((r) => receiverRefs.has(r) && giverRefs.has(r));
  const receipt = gateReceipt(offerDigest, signedDigest(DOMAINS.gateReturn, returnBytes));
  return {
    ok: true,
    errors,
    receipt,
    matched,
    receiverOnly: order.filter((r) => receiverRefs.has(r) && !giverRefs.has(r)),
    giverOnly: order.filter((r) => giverRefs.has(r) && !receiverRefs.has(r)),
    riderReceipts: Object.fromEntries(matched.map((r) => [r, gateRiderReceipt(receipt, r)])),
  };
}

/**
 * Checks a self-release statement: shape, parent rule and the driver's
 * signature. The coordinator must also check that this plan version carries
 * a guardian-signed self-release permission for every child.
 */
export function verifyReleaseEvidence(r: ReleaseStatement, driverSignature: Hex): StopVerdict {
  let bytes: Uint8Array;
  try {
    bytes = encodeRelease(r);
  } catch {
    return { ok: false, errors: ['malformed'], receipt: null };
  }
  const errors: EvidenceError[] = [];
  if (r.children.length === 0) errors.push('no_children');
  if (r.children.some((c) => c.priorReceipt === null)) errors.push('prior_receipt_missing');
  if (!checkSig(DOMAINS.release, bytes, driverSignature, r.driverKey)) errors.push('giver_signature_invalid');
  const ok = errors.length === 0;
  return { ok, errors, receipt: ok ? releaseReceipt(signedDigest(DOMAINS.release, bytes)) : null };
}
