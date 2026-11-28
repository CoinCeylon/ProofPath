import { changeDevicePin, unlockDeviceKey, WrongPinError, type DeviceSigner } from './deviceKey.js';

// Limits PIN guessing on this phone, for every place a PIN is checked
// (unlock and change PIN). The count is kept in IndexedDB next to the key, so
// reloading the page or closing the app does not reset it.
//
// Each attempt is counted BEFORE the PIN is checked and cleared only when the
// PIN is right, so closing the tab mid-check cannot skip the count. After
// FREE_ATTEMPTS wrong PINs in a row, each further wrong PIN locks the PIN for
// twice as long as the last (30 s, 1 min, 2 min …, at most 1 hour).
//
// Limits: this stops someone guessing through the app. It cannot stop an
// attacker who copies the browser storage off the phone and guesses offline;
// that is why device keys are short-lived and revocable.

const DB_NAME = 'proofpath-device';
const STORE = 'keys';
const GUARD_SLOT = 'pin-guard';

export const FREE_ATTEMPTS = 5;
export const BASE_LOCKOUT_MS = 30_000;
export const MAX_LOCKOUT_MS = 60 * 60 * 1000;

export interface PinGuardState {
  /** Wrong (or unfinished) PIN attempts in a row. */
  failures: number;
  /** No PIN may be tried before this time (ms). 0 when not locked. */
  lockedUntil: number;
}

const CLEAR: PinGuardState = { failures: 0, lockedUntil: 0 };

export class PinLockedError extends Error {
  constructor(readonly lockedUntil: number) {
    super(`Too many wrong PINs. Try again in ${Math.max(1, Math.ceil((lockedUntil - Date.now()) / 1000))} seconds.`);
    this.name = 'PinLockedError';
  }
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Could not open device storage'));
    req.onblocked = () => reject(new Error('Device storage is blocked by another open tab'));
  });
}

async function readGuard(): Promise<PinGuardState> {
  const db = await openDb();
  try {
    const value = await new Promise<unknown>((resolve, reject) => {
      const req = db.transaction(STORE, 'readonly').objectStore(STORE).get(GUARD_SLOT);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error ?? new Error('Could not read the PIN guard'));
    });
    const s = value as Partial<PinGuardState> | undefined;
    return {
      failures: typeof s?.failures === 'number' ? s.failures : 0,
      lockedUntil: typeof s?.lockedUntil === 'number' ? s.lockedUntil : 0,
    };
  } finally {
    db.close();
  }
}

async function writeGuard(state: PinGuardState): Promise<void> {
  const db = await openDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).put(state, GUARD_SLOT);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('Could not save the PIN guard'));
    });
  } finally {
    db.close();
  }
}

/** How long the next wrong PIN locks for, given the failures so far including it. */
function lockoutFor(failures: number): number {
  if (failures < FREE_ATTEMPTS) return 0;
  return Math.min(MAX_LOCKOUT_MS, BASE_LOCKOUT_MS * 2 ** (failures - FREE_ATTEMPTS));
}

/** Current state, for showing a countdown. */
export function pinGuardStatus(): Promise<PinGuardState> {
  return readGuard();
}

/** Clears the count. Only for a brand-new key (new PIN), never after a wrong PIN. */
export function resetPinGuard(): Promise<void> {
  return writeGuard(CLEAR);
}

/**
 * Runs one PIN check under the guard. Throws PinLockedError while locked,
 * WrongPinError for a wrong PIN, and counts it either way.
 */
export async function withPinAttempt<T>(check: () => Promise<T>): Promise<T> {
  const before = await readGuard();
  const now = Date.now();
  if (before.lockedUntil > now) throw new PinLockedError(before.lockedUntil);

  const failures = before.failures + 1;
  const lock = lockoutFor(failures);
  await writeGuard({ failures, lockedUntil: lock > 0 ? now + lock : 0 });

  try {
    const result = await check();
    await writeGuard(CLEAR);
    return result;
  } catch (e) {
    // Only a wrong PIN counts. Anything else (bad new PIN format, storage
    // error) puts the count back as it was.
    if (!(e instanceof WrongPinError)) await writeGuard(before);
    throw e;
  }
}

/** Unlock, counted against the PIN limit. */
export function guardedUnlock(pin: string): Promise<DeviceSigner> {
  return withPinAttempt(() => unlockDeviceKey(pin));
}

/** Change PIN, counted against the same PIN limit as unlock. */
export function guardedChangePin(currentPin: string, newPin: string): Promise<void> {
  return withPinAttempt(() => changeDevicePin(currentPin, newPin));
}