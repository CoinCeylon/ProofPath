import { concat, ED25519_VECTOR as V, fromHex, keyPairFromSeed, sign, toHex, verify } from '@proofpath/protocol';
import { sealSeed } from './pinEnvelope.js';
import { deleteSlot, deviceKeyStatus, readSlot, unlockEnvelope, writeSlot } from './deviceKey.js';

// The phone check for the device signer. Runs the shared Ed25519 vector
// through every path a phone signs with, and checks key storage works,
// without touching this phone's real device key.

const CHECK_SLOT = 'capability-check';
const CHECK_PIN = '482913';

// PKCS#8 header for a raw 32-byte Ed25519 seed (RFC 8410).
const PKCS8_ED25519 = fromHex('302e020100300506032b657004220420');

async function nativeEd25519(): Promise<string> {
  try {
    const key = await crypto.subtle.importKey('pkcs8', concat(PKCS8_ED25519, fromHex(V.secretKey)) as Uint8Array<ArrayBuffer>, 'Ed25519', false, ['sign']);
    const sig = await crypto.subtle.sign('Ed25519', key, fromHex(V.signedBytes) as Uint8Array<ArrayBuffer>);
    if (toHex(new Uint8Array(sig)) !== V.signature) throw new Error('Native WebCrypto Ed25519 produced a different signature for the shared vector');
    return 'native Ed25519 matches';
  } catch (e) {
    if (e instanceof Error && e.message.startsWith('Native')) throw e;
    return 'native Ed25519 not supported (protocol signer used)';
  }
}

export async function runDeviceSignerCheck(): Promise<string> {
  // 1. Protocol signer reproduces the vector.
  const k = keyPairFromSeed(fromHex(V.secretKey));
  if (toHex(k.publicKey) !== V.publicKey) throw new Error('Vector seed gives the wrong public key');
  if (toHex(sign(V.domain, fromHex(V.message), k.secretKey)) !== V.signature) throw new Error('Protocol signer does not reproduce the vector signature');
  if (!verify(V.domain, fromHex(V.message), fromHex(V.signature), fromHex(V.publicKey))) throw new Error('Vector signature does not verify');

  // 2. The browser's own Ed25519, where it has one, agrees.
  const native = await nativeEd25519();

  // 3. PIN envelope → IndexedDB → back → unlock → sign the vector.
  const started = performance.now();
  const env = await sealSeed(fromHex(V.secretKey), V.publicKey, CHECK_PIN);
  try {
    await writeSlot(CHECK_SLOT, env);
    const stored = await readSlot(CHECK_SLOT);
    if (!stored || stored.ciphertext !== env.ciphertext) throw new Error('IndexedDB did not return the stored key');
    const signer = await unlockEnvelope(stored, CHECK_PIN);
    const sig = toHex(signer.sign(V.domain, fromHex(V.message)));
    signer.lock();
    if (sig !== V.signature) throw new Error('PIN-unlocked key does not reproduce the vector signature');
  } finally {
    await deleteSlot(CHECK_SLOT);
  }
  const pinMs = Math.round(performance.now() - started);

  const persisted = navigator.storage?.persisted ? await navigator.storage.persisted() : false;
  const own = await deviceKeyStatus();
  return [
    'Shared vector OK',
    native,
    `PIN lock + IndexedDB OK (${pinMs} ms to seal and unlock)`,
    `storage ${persisted ? 'persistent' : 'not yet persistent'}`,
    own ? `device key ${own.publicKey.slice(0, 8)}…` : 'no device key on this phone yet',
  ].join(' · ');
}
