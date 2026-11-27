import { fromHex, toHex, utf8 } from '@proofpath/protocol';

// Encrypts a device's 32-byte Ed25519 seed under the user's PIN, so the copy
// kept in IndexedDB is useless without it.
//
// PIN → PBKDF2-SHA256 (600 000 rounds, random 16-byte salt) → AES-256-GCM key.
// The public key and envelope version are authenticated data, so an envelope
// can't be paired with another key's ciphertext without the PIN check failing.
//
// Limits: a PIN has few possible values. This stops someone who picks up the
// phone from signing in the app; it does not stop an attacker who copies the
// browser's storage off the device and brute-forces the PIN offline. Device
// keys are short-lived and revocable (registry, day credentials) for that reason.

export const PIN_PATTERN = /^\d{6,12}$/;
export const PBKDF2_ROUNDS = 600_000;

export interface KeyEnvelope {
  version: 1;
  publicKey: string;
  salt: string;
  iv: string;
  rounds: number;
  ciphertext: string;
  createdAt: number;
}

export class WrongPinError extends Error {
  constructor() {
    super('Wrong PIN');
    this.name = 'WrongPinError';
  }
}

export function checkPinFormat(pin: string): void {
  if (!PIN_PATTERN.test(pin)) throw new Error('PIN must be 6 to 12 digits');
}

function aad(publicKey: string): Uint8Array<ArrayBuffer> {
  return utf8(`proofpath/device-key/v1\n${publicKey}`) as Uint8Array<ArrayBuffer>;
}

async function pinKey(pin: string, salt: Uint8Array<ArrayBuffer>, rounds: number): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey('raw', utf8(pin) as Uint8Array<ArrayBuffer>, 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations: rounds },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

export async function sealSeed(
  seed: Uint8Array,
  publicKey: string,
  pin: string,
  rounds: number = PBKDF2_ROUNDS,
): Promise<KeyEnvelope> {
  checkPinFormat(pin);
  if (seed.length !== 32) throw new Error('seed must be 32 bytes');
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await pinKey(pin, salt, rounds);
  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: aad(publicKey) },
    key,
    seed as Uint8Array<ArrayBuffer>,
  );
  return {
    version: 1,
    publicKey,
    salt: toHex(salt),
    iv: toHex(iv),
    rounds,
    ciphertext: toHex(new Uint8Array(ciphertext)),
    createdAt: Date.now(),
  };
}

/** Returns the 32-byte seed, or throws WrongPinError. The caller should zero the seed when done. */
export async function openSeed(envelope: KeyEnvelope, pin: string): Promise<Uint8Array> {
  if (envelope.version !== 1) throw new Error(`unsupported key envelope version ${envelope.version}`);
  if (!PIN_PATTERN.test(pin)) throw new WrongPinError();
  const key = await pinKey(pin, fromHex(envelope.salt) as Uint8Array<ArrayBuffer>, envelope.rounds);
  try {
    const seed = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: fromHex(envelope.iv) as Uint8Array<ArrayBuffer>, additionalData: aad(envelope.publicKey) },
      key,
      fromHex(envelope.ciphertext) as Uint8Array<ArrayBuffer>,
    );
    return new Uint8Array(seed);
  } catch {
    throw new WrongPinError();
  }
}
