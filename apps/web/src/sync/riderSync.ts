import { useEffect, useState } from 'react';
import type { ChildPlan } from '../handover/coordinator.js';
import { listWitnesses, WITNESS_CHANGED, type WitnessRecord } from '../witness/witnessStore.js';

// Each child's sync state, worked out from two independent sources:
//   - this phone's own signed pairs (witness/witnessStore.ts) that the
//     coordinator has not confirmed yet, and
//   - the coordinator's plan view: pairs it is holding until their parent
//     arrives (from any phone), and open review cases.
//
//   committed    every handover for the child is recorded; nothing waiting
//   pending      a signed handover is waiting: still on this phone, or held
//                by the coordinator for an earlier handover
//   disputed     the coordinator refused a pair, or a review case is open
//   not_started  no handover recorded for the child yet today

export type RiderSyncState = 'committed' | 'pending' | 'disputed' | 'not_started';

export interface RiderSync {
  riderId: string;
  state: RiderSyncState;
  /** Why the child is pending or disputed, in plain words. */
  reasons: string[];
}

/** The children a kept pair moved (for a gate batch: those either phone ticked). */
function refsOf(r: WitnessRecord): string[] {
  if (r.kind === 'stop') return r.evidence.offer.children.map((c) => c.childRef);
  return [...new Set([...r.evidence.receiverObserved, ...r.evidence.giverObserved])];
}

export function riderSyncStates(plans: ChildPlan[], records: WitnessRecord[]): Map<string, RiderSync> {
  const out = new Map<string, RiderSync>();
  const unsent = records.filter((r) => r.status === 'not_sent');
  for (const p of plans) {
    const disputed: string[] = [];
    const pending: string[] = [];

    if (p.openCases.length > 0) disputed.push(`${p.openCases.length} open review case(s)`);
    for (const r of unsent) {
      if (!refsOf(r).includes(p.saltedRef)) continue;
      if (r.sync === 'disputed') disputed.push(`${r.event} refused: ${r.lastError ?? 'see My Records'}`);
      else if (r.sync === 'waiting_parent') pending.push(`${r.event} held for an earlier handover`);
      else pending.push(`${r.event} signed but only on this phone`);
    }
    for (const g of p.pendingGateBatches ?? []) pending.push(`${g.phase} batch held until its parent arrives`);
    for (const s of p.pendingStopHandovers ?? []) pending.push(`${s.event} held until its parent arrives`);

    const state: RiderSyncState =
      disputed.length > 0 ? 'disputed' : pending.length > 0 ? 'pending' : p.lastReceiptHash ? 'committed' : 'not_started';
    out.set(p.riderId, { riderId: p.riderId, state, reasons: [...disputed, ...pending] });
  }
  return out;
}

/** This account's kept pairs for one trip, refreshed whenever the store changes. */
export function useTripRecords(actorId: string, tripId: string): WitnessRecord[] {
  const [records, setRecords] = useState<WitnessRecord[]>([]);
  useEffect(() => {
    let current = true;
    const load = () => {
      listWitnesses(actorId).then(
        (list) => {
          if (current) setRecords(list.filter((r) => r.tripId === tripId));
        },
        () => undefined,
      );
    };
    load();
    window.addEventListener(WITNESS_CHANGED, load);
    return () => {
      current = false;
      window.removeEventListener(WITNESS_CHANGED, load);
    };
  }, [actorId, tripId]);
  return records;
}