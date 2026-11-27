import { ed25519 } from '@noble/curves/ed25519.js';
import { concat, utf8 } from './bytes.js';

// Ed25519 over raw bytes. Every signed message is prefixed with a domain tag
// so a signature made for one purpose (for example a gate root) can never be
// replayed as another (for example a stop handover).

export interface KeyPair {
  secretKey: Uint8Array;
  publicKey: Uint8Array;
}

export function generateKeyPair(): KeyPair {
  const { secretKey, publicKey } = ed25519.keygen();
  return { secretKey, publicKey };
}

/** Key pair from a 32-byte seed: a stored device seed, or a fixed seed in fixtures and tests. */
export function keyPairFromSeed(seed: Uint8Array): KeyPair {
  const { secretKey, publicKey } = ed25519.keygen(seed.slice());
  return { secretKey, publicKey };
}

export function domainSeparated(domain: string, message: Uint8Array): Uint8Array {
  if (!/^proofpath\/[a-z0-9-]+\/v\d+$/.test(domain)) {
    throw new Error(`invalid signing domain: ${domain}`);
  }
  return concat(utf8(`${domain}\n`), message);
}

export function sign(domain: string, message: Uint8Array, secretKey: Uint8Array): Uint8Array {
  return ed25519.sign(domainSeparated(domain, message), secretKey);
}

export function verify(domain: string, message: Uint8Array, signature: Uint8Array, publicKey: Uint8Array): boolean {
  try {
    return ed25519.verify(signature, domainSeparated(domain, message), publicKey);
  } catch {
    return false;
  }
}
