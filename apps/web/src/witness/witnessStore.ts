import type { EventKind, GateEvidence, StopEvidence } from '@proofpath/protocol';

// This phone's own copy of every handover pair it completed (both signatures),
// kept in IndexedDB whether or not the coordinator received it. The plan:
// "each phone keeps the pair". If the coordinator is unreachable, or the
// offer expired before it arrived, the pair is still here as evidence and can
// be sent again (the offline outbox on 28 Nov will send these automatically).
//
// Records hold salted child references and public keys only: no names.

const DB_NAME = 'proofpath-witness';
const STORE = 'pairs';
export const WITNESS_CHANGED = 'proofpath-witness-changed';

export type WitnessRecord = {
  /** The handover receipt: the same on both phones for the same pair. */
  id: string;
  event: EventKind;
  tripId: string;
  myRole: 'giver' | 'receiver';
  actorId: string;
  savedAt: number;
  status: 'committed' | 'not_sent';
  committedAt?: string;
  lastError?: string;
} & ({ kind: 'stop'; evidence: StopEvidence } | { kind: 'gate'; evidence: GateEvidence });

export type NewWitness = Omit<WitnessRecord, 'status' | 'savedAt' | 'committedAt' | 'lastError'>;

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (!('indexedDB' in globalThis)) {
      reject(new Error('IndexedDB is not available in this browser'));
      return;
    }
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'id' });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Could not open the witness store'));
  });
}

async function run<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest | null): Promise<T> {
  const db = await openDb();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const req = work(tx.objectStore(STORE));
      tx.oncomplete = () => resolve((req ? req.result : undefined) as T);
      tx.onerror = () => reject(tx.error ?? new Error('Witness store failed'));
      tx.onabort = () => reject(tx.error ?? new Error('Witness store was aborted'));
    });
  } finally {
    db.close();
  }
}

function changed(): void {
  window.dispatchEvent(new Event(WITNESS_CHANGED));
}

export async function getWitness(id: string): Promise<WitnessRecord | null> {
  return (await run<WitnessRecord | undefined>('readonly', (s) => s.get(id))) ?? null;
}

/** Keeps a completed pair. A pair already kept is left as it is (never downgraded). */
export async function keepWitness(record: NewWitness): Promise<void> {
  if (await getWitness(record.id)) return;
  const full = { ...record, status: 'not_sent', savedAt: Date.now() } as WitnessRecord;
  await run('readwrite', (s) => s.put(full));
  changed();
}

/**
 * Records what the coordinator said about a kept pair. committedAt is the
 * coordinator's own time for the commit, or null when it could not be read
 * (the pair is still marked committed; the phone's clock is never used).
 */
export async function markWitness(
  id: string,
  outcome: { committedAt: string | null } | { error: string },
): Promise<void> {
  const rec = await getWitness(id);
  if (!rec) return;
  let next: WitnessRecord;
  if ('committedAt' in outcome) {
    next = { ...rec, status: 'committed' };
    if (outcome.committedAt !== null) next.committedAt = outcome.committedAt;
  } else {
    next = rec.status === 'committed' ? rec : { ...rec, lastError: outcome.error };
  }
  await run('readwrite', (s) => s.put(next));
  changed();
}

/**
 * The kept pairs signed by ONE account on this phone, newest first. A shared
 * phone can hold pairs for several accounts; each account sees only its own.
 */
export async function listWitnesses(actorId: string): Promise<WitnessRecord[]> {
  const all = (await run<WitnessRecord[]>('readonly', (s) => s.getAll())) ?? [];
  return all.filter((r) => r.actorId === actorId).sort((a, b) => b.savedAt - a.savedAt);
}