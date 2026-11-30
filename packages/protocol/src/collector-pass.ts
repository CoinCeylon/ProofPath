import { fromHex, hash, HASH_LEN, KEY_LEN, SIG_LEN, toHex, utf8 } from './bytes.js';
import { ByteWriter } from './encoding.js';
import type { Hex } from './evidence.js';
import { sign, verify } from './signing.js';

// Collector key binding for a one-time pickup pass (27 Nov).
//
// The collector's phone makes two things that never leave it: a device-only
// Ed25519 signing key and a pass secret. It shares only the public key and the
// pass commitment. A binding ties those two to one trip, one signed plan
// version, one pickup location and an exact set of children:
//
//   1. the collector signs the binding with the device key (proof that the
//      phone holding the key made this binding);
//   2. the guardian checks the collector in person, compares the fingerprint
//      shown on both phones, and signs the same binding.
//
// The coordinator accepts a pass only with both signatures. Later the
// collector's phone signs each witness upload with the same device key.

export const COLLECTOR_DOMAINS = {
  binding: 'proofpath/collector-binding/v1',
  approval: 'proofpath/collector-approval/v1',
  witness: 'proofpath/pass-witness/v1',
} as const;

export interface CollectorBinding {
  tripId: string;
  /** The signed plan version this pass is for. A newer version makes it stale. */
  planVersion: number;
  /** Where the pickup happens: `gate:<schoolId>` or `home:<familyId>`. */
  stopId: string;
  /** Salted child refs (hex). Order doesn't matter; the encoding sorts them. */
  childRefs: Hex[];
  /** The collector's device-only Ed25519 public key (hex). */
  collectorKey: Hex;
  /** The pass commitment from the collector's phone (hex, 32 bytes). */
  passCommitment: Hex;
}

function checkStopId(stopId: string): void {
  if (!/^(gate|home):[A-Za-z0-9._-]+$/.test(stopId)) {
    throw new Error(`stopId must be gate:<schoolId> or home:<familyId>, got "${stopId}"`);
  }
}

/** The binding's canonical bytes. Child refs are sorted and must be distinct. */
export function encodeCollectorBinding(b: CollectorBinding): Uint8Array {
  checkStopId(b.stopId);
  const refs = [...b.childRefs].sort();
  if (refs.length === 0) throw new Error('a pass must cover at least one child');
  if (new Set(refs).size !== refs.length) throw new Error('a child appears twice in the pass');
  return new ByteWriter()
    .text(b.tripId, 'tripId')
    .u32(b.planVersion)
    .text(b.stopId, 'stopId')
    .list(refs, (w, ref) => w.fixed(fromHex(ref, HASH_LEN), HASH_LEN, 'childRef'), 'childRefs')
    .fixed(fromHex(b.collectorKey, KEY_LEN), KEY_LEN, 'collectorKey')
    .fixed(fromHex(b.passCommitment, HASH_LEN), HASH_LEN, 'passCommitment')
    .finish();
}

/** A short id for the binding, used as the pass id between services. */
export function collectorBindingDigest(b: CollectorBinding): Hex {
  return toHex(hash(utf8(`${COLLECTOR_DOMAINS.binding}\n`), encodeCollectorBinding(b)));
}

/**
 * What the guardian compares on both phones: 16 hex characters in four groups,
 * over the collector key and the pass commitment together, so swapping either
 * one changes what the guardian sees.
 */
export function collectorFingerprint(collectorKey: Hex, passCommitment: Hex): string {
  const digest = hash(
    utf8('proofpath/collector-fingerprint/v1\n'),
    fromHex(collectorKey, KEY_LEN),
    fromHex(passCommitment, HASH_LEN),
  );
  const short = toHex(digest).slice(0, 16).toUpperCase();
  return `${short.slice(0, 4)}-${short.slice(4, 8)}-${short.slice(8, 12)}-${short.slice(12, 16)}`;
}

/** The collector's own signature over the binding, made with the device key. */
export function signCollectorBinding(b: CollectorBinding, collectorSecretKey: Uint8Array): Hex {
  return toHex(sign(COLLECTOR_DOMAINS.binding, encodeCollectorBinding(b), collectorSecretKey));
}

/** The guardian's approval of the same binding, after checking the collector and fingerprint. */
export function signCollectorApproval(b: CollectorBinding, guardianSecretKey: Uint8Array): Hex {
  return toHex(sign(COLLECTOR_DOMAINS.approval, encodeCollectorBinding(b), guardianSecretKey));
}

function verifyHex(domain: string, message: () => Uint8Array, signature: Hex, key: Hex): boolean {
  try {
    return verify(domain, message(), fromHex(signature, SIG_LEN), fromHex(key, KEY_LEN));
  } catch {
    return false;
  }
}

export type BindingError = 'malformed_binding' | 'collector_signature_invalid' | 'guardian_signature_invalid';

/**
 * Checks a binding and both signatures. The caller still checks that
 * `guardianKey` is an active key of a guardian of every child.
 */
export function checkCollectorBinding(
  b: CollectorBinding,
  collectorSignature: Hex,
  guardianKey: Hex,
  guardianSignature: Hex,
): BindingError[] {
  try {
    encodeCollectorBinding(b);
  } catch {
    return ['malformed_binding'];
  }
  const errors: BindingError[] = [];
  if (!verifyHex(COLLECTOR_DOMAINS.binding, () => encodeCollectorBinding(b), collectorSignature, b.collectorKey)) {
    errors.push('collector_signature_invalid');
  }
  if (!verifyHex(COLLECTOR_DOMAINS.approval, () => encodeCollectorBinding(b), guardianSignature, guardianKey)) {
    errors.push('guardian_signature_invalid');
  }
  return errors;
}

// ---------------------------------------------------------------- witness upload

/**
 * The collector's phone sends its pass secret once, over HTTPS, so the
 * coordinator can prove the pickup in advance. The upload is signed with the
 * collector's device key over the binding, a fresh nonce, the time, and a
 * digest of the secret, so a captured signature can't carry another secret
 * and a captured request can't be replayed.
 */
export interface WitnessUploadAuth {
  bindingDigest: Hex;
  issuedAt: number;
  /** 16 random bytes, hex. */
  nonce: Hex;
  signature: Hex;
}

function secretDigest(secret: Uint8Array): Uint8Array {
  return hash(utf8('proofpath/pass-witness-secret/v1\n'), secret);
}

function encodeWitnessUpload(bindingDigest: Hex, issuedAt: number, nonce: Hex, secret: Uint8Array): Uint8Array {
  return new ByteWriter()
    .fixed(fromHex(bindingDigest, HASH_LEN), HASH_LEN, 'bindingDigest')
    .u64(issuedAt)
    .fixed(fromHex(nonce, 16), 16, 'nonce')
    .fixed(secretDigest(secret), HASH_LEN, 'secretDigest')
    .finish();
}

export function signWitnessUpload(
  bindingDigest: Hex,
  secret: Uint8Array,
  collectorSecretKey: Uint8Array,
  issuedAt: number,
  nonce: Hex,
): WitnessUploadAuth {
  const signature = toHex(sign(COLLECTOR_DOMAINS.witness, encodeWitnessUpload(bindingDigest, issuedAt, nonce, secret), collectorSecretKey));
  return { bindingDigest, issuedAt, nonce, signature };
}

export function verifyWitnessUpload(auth: WitnessUploadAuth, secret: Uint8Array, collectorKey: Hex): boolean {
  return verifyHex(
    COLLECTOR_DOMAINS.witness,
    () => encodeWitnessUpload(auth.bindingDigest, auth.issuedAt, auth.nonce, secret),
    auth.signature,
    collectorKey,
  );
}
