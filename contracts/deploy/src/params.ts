import { blake2b } from '@noble/hashes/blake2.js';
import { fromHex, toHex, type IssuerKind } from '@proofpath/protocol';

// Plutus Data (CBOR hex) for the `credential` policy's parameters:
// credential(issuer: VerificationKeyHash, kind: IssuerKind, registry: ScriptHash).

/** Cardano verification key hash: BLAKE2b-224 of the 32-byte Ed25519 public key. */
export function keyHash(publicKeyHex: string): string {
  return toHex(blake2b(fromHex(publicKeyHex, 32), { dkLen: 28 }));
}

/** A byte string of up to 255 bytes, as CBOR. */
export function cborBytes(hex: string): string {
  const n = hex.length / 2;
  if (!Number.isInteger(n) || n > 255) throw new Error('cborBytes: 0–255 bytes of hex');
  const head = n < 24 ? (0x40 + n).toString(16) : `58${n.toString(16).padStart(2, '0')}`;
  return head + hex;
}

/** IssuerKind as Plutus Data: Operator = constructor 0, School = constructor 1, no fields. */
export function cborIssuerKind(kind: IssuerKind): string {
  return kind === 'operator' ? 'd87980' : 'd87a80';
}

export function credentialParams(issuerPublicKeyHex: string, kind: IssuerKind, registryScriptHash: string): string[] {
  return [cborBytes(keyHash(issuerPublicKeyHex)), cborIssuerKind(kind), cborBytes(registryScriptHash)];
}
