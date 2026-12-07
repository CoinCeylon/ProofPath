import type { ChildPlan } from '../handover/coordinator.js';

// The 29 Nov walkthrough log: at every stop of a rehearsal route, the tester
// takes a SNAPSHOT of what the coordinator says each child's holder and last
// receipt are, with a label ("after H1 at home:guardian-1"). The snapshots
// are kept on this phone (per account) and exported as Markdown for the
// walkthrough record. The snapshot time is this phone's clock: it only orders
// the log; custody times always come from the coordinator.

const KEY = 'proofpath.walkthrough.v1';

export interface SnapshotRow {
  child: string;
  holder: string;
  lastEvent: string;
  receipt: string | null;
  planVersion: number;
  openCases: number;
}

export interface Snapshot {
  id: string;
  actorId: string;
  tripId: string;
  label: string;
  takenAt: string;
  rows: SnapshotRow[];
}

export function rowsFrom(plans: ChildPlan[]): SnapshotRow[] {
  return plans.map((p) => ({
    child: p.displayName,
    holder: p.lastHolderActorId ? `${p.currentHolder} (${p.lastHolderActorId})` : p.currentHolder,
    lastEvent: p.lastEventKind ?? 'none',
    receipt: p.lastReceiptHash,
    planVersion: p.planVersion,
    openCases: p.openCases.length,
  }));
}

function readAll(): Snapshot[] {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as Snapshot[]) : [];
  } catch {
    return [];
  }
}

function writeAll(list: Snapshot[]): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(list));
  } catch {
    // A full or blocked storage only loses the log, never custody data.
  }
}

/** This account's snapshots, oldest first. */
export function listSnapshots(actorId: string): Snapshot[] {
  return readAll().filter((s) => s.actorId === actorId);
}

export function addSnapshot(s: Omit<Snapshot, 'id' | 'takenAt'>): Snapshot {
  const full: Snapshot = { ...s, id: crypto.randomUUID(), takenAt: new Date().toISOString() };
  writeAll([...readAll(), full]);
  return full;
}

/** Clears only this account's snapshots. */
export function clearSnapshots(actorId: string): void {
  writeAll(readAll().filter((s) => s.actorId !== actorId));
}

/** The log as Markdown: one table per snapshot. */
export function toMarkdown(actorName: string, snapshots: Snapshot[]): string {
  const lines = [`# ProofPath walkthrough log · ${actorName}`, ''];
  for (const s of snapshots) {
    lines.push(`## ${s.label}`, '', `Trip \`${s.tripId}\` · taken ${s.takenAt} (phone clock)`, '');
    lines.push('| Child | Holder | Last event | Last receipt | Plan | Open cases |', '|---|---|---|---|---|---|');
    for (const r of s.rows) {
      lines.push(
        `| ${r.child} | ${r.holder} | ${r.lastEvent} | ${r.receipt ? `\`${r.receipt.slice(0, 16)}…\`` : '—'} | v${r.planVersion} | ${r.openCases} |`,
      );
    }
    lines.push('');
  }
  return lines.join('\n');
}