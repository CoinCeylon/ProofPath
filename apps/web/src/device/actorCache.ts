import type { Actor } from '../api.js';

// The demo accounts this phone last saw from the coordinator, so the app
// still knows the signed-in account with no network: its kept pairs (My
// Records), the outbox and the walkthrough log open offline. Only the public
// account list is kept (ids, names, roles), never keys or custody data.

const KEY = 'proofpath.actors.v1';

export function saveActors(actors: Actor[]): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(actors));
  } catch {
    // A full or blocked storage only loses the offline copy.
  }
}

export function cachedActors(): Actor[] | null {
  try {
    const raw = localStorage.getItem(KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    return Array.isArray(parsed) && parsed.length > 0 ? (parsed as Actor[]) : null;
  } catch {
    return null;
  }
}