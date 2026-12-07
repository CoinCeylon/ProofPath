import type { EventKind } from '@proofpath/protocol';
import type { Actor } from '../api.js';
import { explainPassError, redeemPass } from '../collector/passApi.js';
import { CoordinatorError } from '../registryApi.js';
import {
  capturedAtOf,
  getWitness,
  listOutbox,
  markSync,
  markWitness,
  type WitnessRecord,
} from '../witness/witnessStore.js';
import { describeOutcome, postSync, type SyncItem, type SyncResult } from './syncApi.js';

// The persistent outbox: sends every signed pair this account kept on this
// phone that the coordinator has not confirmed yet (witness/witnessStore.ts).
//
//   - Parents first: pairs go in custody order (H1 and direct drop-off, then
//     H2, H3, and the home stop or release last), so the coordinator usually
//     already holds each pair's parent. A driver transfer goes right after the
//     handover captured before it. If a parent still has not arrived (it may
//     be on another phone), the coordinator holds the pair and lets it
//     through later; the same pair sent again never moves a child twice.
//   - Collector pickups are sent one by one as pass redemptions, because the
//     coordinator only accepts them with the pass's one-time tag. A driver's
//     self-release goes in the same batch as its single signed statement.
//   - What the coordinator answers is kept on each pair; the pair itself is
//     never deleted (it is this phone's witness copy).
//   - Only one send runs at a time.

export interface FlushSummary {
  attempted: number;
  committed: number;
  waiting: number;
  disputed: number;
  /** True if the coordinator could not be reached; nothing was changed. */
  offline: boolean;
  error: string | null;
  /** How far this phone's clock is from the coordinator's, in ms (null if unknown). */
  clockSkewMs: number | null;
  /** The coordinator flagged at least one pair for review (e.g. suspect timing). */
  flagged: boolean;
}

const STAGE: Readonly<Record<EventKind, number>> = {
  H1: 1,
  direct_dropoff: 1,
  H2: 2,
  H3: 3,
  H4: 4,
  gate_pickup: 4,
  self_release: 4,
  driver_transfer: 0,
};

/** Custody order: by stage, and by capture time within a stage. */
export function parentsFirst(records: WitnessRecord[]): WitnessRecord[] {
  const byTime = [...records].sort((a, b) => capturedAtOf(a) - capturedAtOf(b));
  const rank = new Map<string, number>();
  let reached = 0;
  for (const r of byTime) {
    if (r.event === 'driver_transfer') {
      rank.set(r.id, reached + 0.5);
    } else {
      reached = Math.max(reached, STAGE[r.event]);
      rank.set(r.id, STAGE[r.event]);
    }
  }
  // Array sort is stable, so capture order is kept within a rank.
  return byTime.sort((a, b) => (rank.get(a.id) ?? 0) - (rank.get(b.id) ?? 0));
}

function toItem(r: WitnessRecord): SyncItem {
  if (r.kind === 'stop') return { clientItemId: r.id, kind: 'stop', evidence: r.evidence };
  if (r.kind === 'gate') return { clientItemId: r.id, kind: 'gate', evidence: r.evidence };
  return {
    clientItemId: r.id,
    kind: 'release',
    statement: r.evidence.statement,
    driverSignature: r.evidence.driverSignature,
  };
}

function emptySummary(attempted: number): FlushSummary {
  return { attempted, committed: 0, waiting: 0, disputed: 0, offline: false, error: null, clockSkewMs: null, flagged: false };
}

async function recordResult(res: SyncResult, summary: FlushSummary): Promise<void> {
  summary.clockSkewMs = res.deviceClockSkewMs;
  summary.flagged = res.flaggedForReview;
  // The coordinator's clock at this sync: the commit time of pairs committed now.
  const syncTime = new Date(res.syncTimeMs).toISOString();
  for (const o of res.results) {
    if (o.status === 'committed') {
      summary.committed += 1;
      await markWitness(o.clientItemId, { committedAt: syncTime });
    } else if (o.status === 'idempotent_replay') {
      // Committed earlier, at a time this reply does not give: none is recorded.
      summary.committed += 1;
      await markWitness(o.clientItemId, { committedAt: null });
    } else if (o.status === 'buffered') {
      summary.waiting += 1;
      await markSync(o.clientItemId, { sync: 'waiting_parent', note: describeOutcome(o) });
    } else {
      summary.disputed += 1;
      await markSync(o.clientItemId, { sync: 'disputed', note: describeOutcome(o), reviewCaseIds: o.reviewCaseIds });
    }
  }
  // Pairs held earlier (from any sync) that went through now that their parent arrived.
  for (const p of res.promotedFromBuffer) {
    if (await getWitness(p.receipt)) await markWitness(p.receipt, { committedAt: syncTime });
  }
}

async function sendRedeems(actor: Actor, redeems: WitnessRecord[], summary: FlushSummary): Promise<void> {
  for (const r of redeems) {
    if (r.kind !== 'stop' || !r.redeem) continue;
    try {
      await redeemPass(actor, r.redeem.passId, r.redeem.tagHex, r.evidence);
      summary.committed += 1;
      await markWitness(r.id, { committedAt: null });
    } catch (e) {
      if (e instanceof CoordinatorError && e.code === 'offline') {
        summary.offline = true;
        return;
      }
      summary.disputed += 1;
      await markSync(r.id, { sync: 'disputed', note: explainPassError(e) });
    }
  }
}

async function flush(actor: Actor, onlyId: string | undefined): Promise<FlushSummary> {
  let records: WitnessRecord[];
  if (onlyId) {
    const one = await getWitness(onlyId);
    records = one && one.actorId === actor.id && one.status === 'not_sent' ? [one] : [];
  } else {
    records = await listOutbox(actor.id);
  }
  const summary = emptySummary(records.length);
  if (records.length === 0) return summary;

  const ordered = parentsFirst(records);
  const batch = ordered.filter((r) => !r.redeem);
  const redeems = ordered.filter((r) => r.redeem);

  if (batch.length > 0) {
    try {
      await recordResult(await postSync(actor, batch.map(toItem)), summary);
    } catch (e) {
      if (e instanceof CoordinatorError && e.code === 'offline') {
        summary.offline = true;
        return summary;
      }
      summary.error = e instanceof Error ? e.message : String(e);
      for (const r of batch) await markWitness(r.id, { error: summary.error });
    }
  }
  await sendRedeems(actor, redeems, summary);
  return summary;
}

let running: Promise<FlushSummary> | null = null;

/**
 * Sends this account's outbox now (or just one pair, for "Send again").
 * If a send is already running, waits for it instead of starting another.
 */
export function flushOutbox(actor: Actor, onlyId?: string): Promise<FlushSummary> {
  if (running) return running;
  running = flush(actor, onlyId).finally(() => {
    running = null;
  });
  return running;
}