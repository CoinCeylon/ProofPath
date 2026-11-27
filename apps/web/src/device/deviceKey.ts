import { generateKeyPair, keyPairFromSeed, sign, toHex } from '@proofpath/protocol';
import { checkPinFormat, openSeed, sealSeed, WrongPinError, type KeyEnvelope } from './pinEnvelope.js';

// The phone's own signing key. One per device, kept in IndexedDB encrypted
// under the user's PIN (see pinEnvelope.ts), and unlocked into memory only
// while the user is on duty.
//
// Registering the public key with the coordinator, issuer approval and
// revoking a replaced device happen elsewhere; this module only creates,
// stores, unlocks and signs.

const DB_NAME = 'proofpath-device';
const STORE = 'keys';
export const DEVICE_SLOT = 'device';

export interface DeviceSigner {
  readonly publicKey: string;
  readonly locked: boolean;
  /** Ed25519 over domain ‖ 0x0A ‖ message, the same as the protocol's sign(). */
  sign(domain: string, message: Uint8Array): Uint8Array;
  /** Wipes the secret from memory. Further sign() calls throw. */
  lock(): void;
}

// ------------------------------------------------------------ IndexedDB

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (!('indexedDB' in globalThis)) {
      reject(new Error('IndexedDB is not available in this browser'));
      return;
    }
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Could not open device key storage'));
    req.onblocked = () => reject(new Error('Device key storage is blocked by another open tab'));
  });
}

async function withStore<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest): Promise<T> {
  const db = await openDb();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const req = run(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(req.result as T);
      tx.onerror = () => reject(tx.error ?? new Error('Device key storage failed'));
      tx.onabort = () => reject(tx.error ?? new Error('Device key storage was aborted'));
    });
  } finally {
    db.close();
  }
}

export async function readSlot(slot: string): Promise<KeyEnvelope | null> {
  return (await withStore<KeyEnvelope | undefined>('readonly', (s) => s.get(slot))) ?? null;
}

export async function writeSlot(slot: string, envelope: KeyEnvelope): Promise<void> {
  await withStore('readwrite', (s) => s.put(envelope, slot));
}

export async function deleteSlot(slot: string): Promise<void> {
  await withStore('readwrite', (s) => s.delete(slot));
}

/** Asks the browser not to evict our storage under pressure. Returns whether it agreed. */
export async function requestPersistentStorage(): Promise<boolean> {
  if (!navigator.storage?.persist) return false;
  if (await navigator.storage.persisted()) return true;
  return navigator.storage.persist();
}

// ------------------------------------------------------------ signer

function signerFor(seed: Uint8Array, publicKey: string): DeviceSigner {
  let secret: Uint8Array | null = seed;
  return {
    publicKey,
    get locked() {
      return secret === null;
    },
    sign(domain, message) {
      if (!secret) throw new Error('Device key is locked');
      return sign(domain, message, secret);
    },
    lock() {
      secret?.fill(0);
      secret = null;
    },
  };
}

/** Opens an envelope and checks the seed still produces the stored public key. */
export async function unlockEnvelope(envelope: KeyEnvelope, pin: string): Promise<DeviceSigner> {
  const seed = await openSeed(envelope, pin);
  const derived = toHex(keyPairFromSeed(seed).publicKey);
  if (derived !== envelope.publicKey) {
    seed.fill(0);
    throw new Error('Stored device key is corrupt: public key does not match');
  }
  return signerFor(seed, envelope.publicKey);
}

// ------------------------------------------------------------ device key

/** The stored key's public half, without needing the PIN. */
export async function deviceKeyStatus(): Promise<{ publicKey: string; createdAt: number } | null> {
  const env = await readSlot(DEVICE_SLOT);
  return env ? { publicKey: env.publicKey, createdAt: env.createdAt } : null;
}

/** Creates this phone's key under a new PIN. Refuses if one exists: remove it first to replace it. */
export async function createDeviceKey(pin: string): Promise<DeviceSigner> {
  checkPinFormat(pin);
  if (await readSlot(DEVICE_SLOT)) throw new Error('This phone already has a device key');
  const { secretKey, publicKey } = generateKeyPair();
  const publicHex = toHex(publicKey);
  await writeSlot(DEVICE_SLOT, await sealSeed(secretKey, publicHex, pin));
  await requestPersistentStorage();
  return signerFor(secretKey, publicHex);
}

/** Throws WrongPinError on a wrong PIN. */
export async function unlockDeviceKey(pin: string): Promise<DeviceSigner> {
  const env = await readSlot(DEVICE_SLOT);
  if (!env) throw new Error('This phone has no device key yet');
  return unlockEnvelope(env, pin);
}

/** Re-encrypts the same key under a new PIN. The public key does not change. */
export async function changeDevicePin(currentPin: string, newPin: string): Promise<void> {
  checkPinFormat(newPin);
  const env = await readSlot(DEVICE_SLOT);
  if (!env) throw new Error('This phone has no device key yet');
  const seed = await openSeed(env, currentPin);
  try {
    await writeSlot(DEVICE_SLOT, { ...(await sealSeed(seed, env.publicKey, newPin)), createdAt: env.createdAt });
  } finally {
    seed.fill(0);
  }
}

/**
 * Deletes this phone's key for good. Use when replacing the device or after a
 * forgotten PIN; the old public key must also be revoked with the coordinator.
 */
export async function removeDeviceKey(): Promise<void> {
  await deleteSlot(DEVICE_SLOT);
}

export { WrongPinError };
