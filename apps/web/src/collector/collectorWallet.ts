import {
  collectorBindingDigest,
  generateKeyPair,
  keyPairFromSeed,
  randomBytes,
  sign,
  toHex,
  type Hex,
} from '@proofpath/protocol';
import type { DeviceSigner } from '../device/deviceKey.js';
import { deleteSlot, readSlot, requestPersistentStorage, writeSlot } from '../device/deviceKey.js';
import { checkPinFormat, openSeed, sealSeed } from '../device/pinEnvelope.js';
import { withPinAttempt } from '../device/pinGuard.js';
import { bindingFor, passCommitment, type CollectorPass, type InviteLink } from './passApi.js';

// The collector's phone keeps one entry per invite it accepted:
//   - a device-only Ed25519 key, made here, sealed under the collector's PIN;
//   - the pass secret (32 random bytes), sealed under the same PIN;
//   - what the phone learned along the way (pass id, fingerprint, status).
// Both sealed values live in IndexedDB in their own slots, apart from any
// device key already on the phone, so the same phone can also be a guardian's.
// The list itself (localStorage) holds no secrets.

const LIST_KEY = 'proofpath.collectorPasses.v1';
const keySlot = (token: string) => `collector-key:${token}`;
const secretSlot = (token: string) => `collector-secret:${token}`;

export interface CollectorEntry {
  token: string;
  link: InviteLink;
  publicKey: Hex;
  commitment: Hex;
  /** collectorBindingDigest of this pass's binding: the proof service's id for it. */
  bindingDigest: Hex;
  createdAt: number;
  passId?: string;
  fingerprint?: string;
  claimedAt?: number;
  witnessSentAt?: number;
  lastStatus?: CollectorPass['status'];
}

/** An entry with its key and secret open in memory. Call lock() as soon as you are done. */
export interface UnlockedPass {
  entry: CollectorEntry;
  /** Signs like a device key (for the pickup offer and the invite claim). */
  signer: DeviceSigner;
  /** The Ed25519 secret key, for the binding and witness upload signatures. */
  secretKey: Uint8Array;
  secret: Uint8Array;
  lock(): void;
}

function readList(): CollectorEntry[] {
  try {
    const raw = localStorage.getItem(LIST_KEY);
    return raw ? (JSON.parse(raw) as CollectorEntry[]) : [];
  } catch {
    return [];
  }
}

function writeList(list: CollectorEntry[]): void {
  localStorage.setItem(LIST_KEY, JSON.stringify(list));
}

export function listCollectorEntries(): CollectorEntry[] {
  return readList().sort((a, b) => b.createdAt - a.createdAt);
}

export function getCollectorEntry(token: string): CollectorEntry | null {
  return readList().find((e) => e.token === token) ?? null;
}

export function updateCollectorEntry(token: string, changes: Partial<Omit<CollectorEntry, 'token'>>): CollectorEntry | null {
  const list = readList();
  const i = list.findIndex((e) => e.token === token);
  const current = list[i];
  if (!current) return null;
  const next = { ...current, ...changes };
  list[i] = next;
  writeList(list);
  return next;
}

function unlocked(entry: CollectorEntry, seed: Uint8Array, secret: Uint8Array): UnlockedPass {
  let open = true;
  const signer: DeviceSigner = {
    publicKey: entry.publicKey,
    get locked() {
      return !open;
    },
    sign(domain, message) {
      if (!open) throw new Error('The pass key is locked');
      return sign(domain, message, seed);
    },
    lock() {
      lockAll();
    },
  };
  function lockAll() {
    if (!open) return;
    open = false;
    seed.fill(0);
    secret.fill(0);
  }
  return { entry, signer, secretKey: seed, secret, lock: lockAll };
}

/** Makes the key and pass secret for an invite on this phone, sealed under a new PIN. */
export async function createCollectorEntry(link: InviteLink, pin: string): Promise<UnlockedPass> {
  checkPinFormat(pin);
  if (getCollectorEntry(link.token)) throw new Error('This phone already accepted this invite.');
  const { secretKey, publicKey } = generateKeyPair();
  const publicHex = toHex(publicKey);
  const secret = randomBytes(32);
  const commitment = await passCommitment(secret);
  await writeSlot(keySlot(link.token), await sealSeed(secretKey, publicHex, pin));
  await writeSlot(secretSlot(link.token), await sealSeed(secret, publicHex, pin));
  await requestPersistentStorage();
  const entry: CollectorEntry = {
    token: link.token,
    link,
    publicKey: publicHex,
    commitment,
    bindingDigest: collectorBindingDigest(bindingFor(link, publicHex, commitment)),
    createdAt: Date.now(),
  };
  writeList([...readList(), entry]);
  return unlocked(entry, secretKey, secret);
}

/** Opens an entry's key and secret with the PIN (counted against the phone's PIN limit). */
export function unlockCollectorEntry(token: string, pin: string): Promise<UnlockedPass> {
  return withPinAttempt(async () => {
    const entry = getCollectorEntry(token);
    const keyEnv = await readSlot(keySlot(token));
    const secretEnv = await readSlot(secretSlot(token));
    if (!entry || !keyEnv || !secretEnv) throw new Error('This pass is not on this phone.');
    const seed = await openSeed(keyEnv, pin);
    let secret: Uint8Array;
    try {
      secret = await openSeed(secretEnv, pin);
    } catch (e) {
      seed.fill(0);
      throw e;
    }
    if (toHex(keyPairFromSeed(seed).publicKey) !== entry.publicKey) {
      seed.fill(0);
      secret.fill(0);
      throw new Error('The stored pass key is corrupt.');
    }
    return unlocked(entry, seed, secret);
  });
}

/** Removes a pass from this phone for good (after it is used, stale or no longer wanted). */
export async function removeCollectorEntry(token: string): Promise<void> {
  await deleteSlot(keySlot(token));
  await deleteSlot(secretSlot(token));
  writeList(readList().filter((e) => e.token !== token));
}