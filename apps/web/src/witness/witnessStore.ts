import type { EventKind, GateEvidence, ReleaseStatement, StopEvidence } from '@proofpath/protocol';

// This phone's own copy of every handover pair it completed (both signatures),
// kept in IndexedDB whether or not the coordinator received it. The plan:
// "each phone keeps the pair". It is also the phone's persistent OUTBOX: a
// pair the coordinator has not confirmed stays "not_sent" until the outbox
// (sync/outbox.ts) delivers it, on reconnect or when the app is reopened.
// After the coordinator confirms a pair, the copy is KEPT here as the
// witness record; it is never deleted.
//
// Sync states of a pair that is not committed yet:
//   (none)          not sent yet, or the last try could not reach the coordinator
//   waiting_parent  the coordinator holds it until the earlier handover it
//                   depends on arrives (from this phone or another one)
//   disputed        the coordinator refused it or opened a review case; the
//                   outbox stops sending it, a person can still send it again
//
// A driver's self-release has no second phone: it is kept here too, as the
// driver's single signed statement, and goes through the same outbox.
//
// Records hold salted child references and public keys only: no names.

const DB_NAME = 'proofpath-witness';
const STORE = 'pairs';
export const WITNESS_CHANGED = 'proofpath-witness-changed';

export type SyncState = 'waiting_parent' | 'disputed';

/** A driver's signed self-release statement (one signature, no receiving adult). */
export interface ReleaseEvidence {
  statement: ReleaseStatement;
  driverSignature: string;
}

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
  sync?: SyncState;
  /** Review case ids the coordinator opened for this pair (disputed or flagged timing). */
  reviewCaseIds?: string[];
  /** A collector pickup is sent as a pass redemption, which needs the pass and its one-time tag. */
  redeem?: { passId: string; tagHex: string };
} & (
  | { kind: 'stop'; evidence: StopEvidence }
  | { kind: 'gate'; evidence: GateEvidence }
  | { kind: 'release'; evidence: ReleaseEvidence }
);

export type NewWitness = Omit<
  WitnessRecord,
  'status' | 'savedAt' | 'committedAt' | 'lastError' | 'sync' | 'reviewCaseIds'
>;

/** When the record was signed: the giver's capture time, or the release statement's. */
export function capturedAtOf(r: WitnessRecord): number {
  return r.kind === 'release' ? r.evidence.statement.capturedAt : r.evidence.ret.capturedAt;
}

/** The children a record moved (for a gate batch: those either phone ticked). */
export function childRefsOf(r: WitnessRecord): string[] {
  if (r.kind === 'stop') return r.evidence.offer.children.map((c) => c.childRef);
  if (r.kind === 'release') return r.evidence.statement.children.map((c) => c.childRef);
  return [...new Set([...r.evidence.receiverObserved, ...r.evidence.giverObserved])];
}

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
 * A committed pair stays committed whatever happens later.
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
    delete next.sync;
    delete next.lastError;
    if (outcome.committedAt !== null) next.committedAt = outcome.committedAt;
  } else {
    next = rec.status === 'committed' ? rec : { ...rec, lastError: outcome.error };
  }
  await run('readwrite', (s) => s.put(next));
  changed();
}

/** Records that the coordinator is holding a pair for its parent, or disputes it. Never touches a committed pair. */
export async function markSync(
  id: string,
  outcome: { sync: SyncState; note: string; reviewCaseIds?: string[] },
): Promise<void> {
  const rec = await getWitness(id);
  if (!rec || rec.status === 'committed') return;
  const next: WitnessRecord = { ...rec, sync: outcome.sync, lastError: outcome.note };
  if (outcome.reviewCaseIds && outcome.reviewCaseIds.length > 0) next.reviewCaseIds = outcome.reviewCaseIds;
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

/** The outbox for one account: pairs not committed yet and not disputed. */
export async function listOutbox(actorId: string): Promise<WitnessRecord[]> {
  return (await listWitnesses(actorId)).filter((r) => r.status === 'not_sent' && r.sync !== 'disputed');
}