import { useSyncExternalStore } from 'react';
import type { DeviceSigner } from './deviceKey.js';

// Holds the one unlocked device signer for this tab, so every page (enrol,
// driver, gate, guardian) signs with the same key without asking for the PIN
// again. The secret lives only in memory: closing or reloading the tab, or
// pressing Lock, wipes it and the PIN is needed again.

let active: DeviceSigner | null = null;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Makes `next` the unlocked signer. Any previous signer is locked (its secret wiped) first. */
export function setActiveSigner(next: DeviceSigner | null): void {
  if (active && active !== next) active.lock();
  active = next;
  emit();
}

/** The unlocked signer, or null when the phone is locked. */
export function getActiveSigner(): DeviceSigner | null {
  return active && !active.locked ? active : null;
}

/** Wipes the secret from memory. The PIN is needed to sign again. */
export function lockActiveSigner(): void {
  setActiveSigner(null);
}

/** React hook: re-renders when the phone is unlocked or locked. */
export function useActiveSigner(): DeviceSigner | null {
  return useSyncExternalStore(subscribe, getActiveSigner, getActiveSigner);
}

/** Short, readable form of a public key for people to compare, e.g. "359b 31b2 0358 1c2c". */
export function fingerprint(publicKeyHex: string): string {
  return (publicKeyHex.slice(0, 16).match(/.{1,4}/g) ?? []).join(' ');
}