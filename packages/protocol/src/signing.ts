import { ed25519 } from '@noble/curves/ed25519.js';

// Ed25519 over raw bytes. Every signed message is prefixed with a domain tag
// so a signature made for one purpose (for example a gate root) can never be
// replayed as another (for example a stop handover).

export interface KeyPair {
  secretKey: Uint8Array;
  publicKey: Uint8Array;
}

const encoder = new TextEncoder();

export function generateKeyPair(): KeyPair {
  const { secretKey, publicKey } = ed25519.keygen();
  return { secretKey, publicKey };
}

export function domainSeparated(domain: string, message: Uint8Array): Uint8Array {
  if (!/^proofpath\/[a-z0-9-]+\/v\d+$/.test(domain)) {
    throw new Error(`invalid signing domain: ${domain}`);
  }
  const tag = encoder.encode(`${domain}\n`);
  const out = new Uint8Array(tag.length + message.length);
  out.set(tag, 0);
  out.set(message, tag.length);
  return out;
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

export function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function fromHex(hex: string): Uint8Array {
  if (hex.length % 2 !== 0 || !/^[0-9a-f]*$/i.test(hex)) throw new Error('invalid hex');
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}
