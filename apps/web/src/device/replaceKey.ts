import { generateKeyPair, toHex } from '@proofpath/protocol';
import { DEVICE_SLOT, deleteSlot, readSlot, requestPersistentStorage, writeSlot } from './deviceKey.js';
import { checkPinFormat, sealSeed } from './pinEnvelope.js';
import { resetPinGuard } from './pinGuard.js';

// Replaces this phone's key without ever leaving it with no working key.
//
// 1. start:  make the new key and keep it in a separate "pending" slot. The
//            old key keeps working. The new key's fingerprint can be shown to
//            the issuer (van operator or school) for approval.
// 2. finish: register the new key with the coordinator. Only if it accepts
//            does the new key become the phone's key and the old one get
//            deleted. If it refuses (not approved yet, offline), nothing
//            changes and finish can be tried again later.
// 3. cancel: throw the pending key away. The old key stays.

const PENDING_SLOT = 'device-pending';

/** The pending replacement's public key, if one has been started. */
export async function pendingReplacement(): Promise<string | null> {
  return (await readSlot(PENDING_SLOT))?.publicKey ?? null;
}

/** Makes the new key under `newPin` and keeps it pending. Returns its public key. */
export async function startReplacement(newPin: string): Promise<string> {
  checkPinFormat(newPin);
  if (!(await readSlot(DEVICE_SLOT))) throw new Error('This phone has no key to replace. Create one instead.');
  const existing = await readSlot(PENDING_SLOT);
  if (existing) return existing.publicKey;

  const { secretKey, publicKey } = generateKeyPair();
  const publicHex = toHex(publicKey);
  try {
    await writeSlot(PENDING_SLOT, await sealSeed(secretKey, publicHex, newPin));
  } finally {
    secretKey.fill(0);
  }
  return publicHex;
}

/**
 * Registers the pending key with `register`. On success the pending key
 * becomes the phone's key (locked: unlock it with the new PIN) and the old key
 * is deleted. On failure the error is thrown and both keys stay as they were.
 */
export async function finishReplacement(register: (newPublicKeyHex: string) => Promise<void>): Promise<string> {
  const pending = await readSlot(PENDING_SLOT);
  if (!pending) throw new Error('No replacement has been started.');

  await register(pending.publicKey);

  await writeSlot(DEVICE_SLOT, pending);
  await deleteSlot(PENDING_SLOT);
  await resetPinGuard();
  await requestPersistentStorage();
  return pending.publicKey;
}

/** Throws the pending key away. The current key is not touched. */
export async function cancelReplacement(): Promise<void> {
  await deleteSlot(PENDING_SLOT);
}