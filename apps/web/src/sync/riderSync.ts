import { useEffect, useState } from 'react';
import type { ChildPlan } from '../handover/coordinator.js';
import { capturedAtOf, childRefsOf, listWitnesses, WITNESS_CHANGED, type WitnessRecord } from '../witness/witnessStore.js';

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
//
// A refused pair stops counting once the same account has redone it: the
// coordinator recorded the same handover for the child, captured at the same
// time or later, with this pair's key or this account on the same side (for
// example after the key was registered, or replaced because it was revoked).
// A refused pair that lost to another account's pair stays disputed. Either
// way it stays in My Records as refused.

export type RiderSyncState = 'committed' | 'pending' | 'disputed' | 'not_started';

export interface RiderSync {
  riderId: string;
  state: RiderSyncState;
  /** Why the child is pending or disputed, in plain words. */
  reasons: string[];
}

/** This phone's key in a kept pair: the side it signed. A self-release has no other side to redo it with. */
function myKey(r: WitnessRecord): string | null {
  if (r.kind === 'release') return null;
  return r.myRole === 'receiver' ? r.evidence.offer.receiverKey : r.evidence.ret.giverKey;
}

/** The coordinator has since recorded this handover for the child from a pair this account signed, at or after this one. */
function redoneByThisAccount(p: ChildPlan, r: WitnessRecord): boolean {
  const key = myKey(r);
  if (!key) return false;
  const at = capturedAtOf(r);
  return p.witnessAccounts.some((w) => {
    if (w.event !== r.event || Date.parse(w.capturedAt) < at) return false;
    return r.myRole === 'receiver'
      ? w.receiverKey === key || w.receiverActorId === r.actorId
      : w.giverKey === key || w.giverActorId === r.actorId;
  });
}

export function riderSyncStates(plans: ChildPlan[], records: WitnessRecord[]): Map<string, RiderSync> {
  const out = new Map<string, RiderSync>();
  const unsent = records.filter((r) => r.status === 'not_sent');
  for (const p of plans) {
    const disputed: string[] = [];
    const pending: string[] = [];

    if (p.openCases.length > 0) disputed.push(`${p.openCases.length} open review case(s)`);
    for (const r of unsent) {
      if (!childRefsOf(r).includes(p.saltedRef)) continue;
      if (r.sync === 'disputed') {
        if (!redoneByThisAccount(p, r)) disputed.push(`${r.event} refused: ${r.lastError ?? 'see My Records'}`);
      } else if (r.sync === 'waiting_parent') {
        pending.push(`${r.event} held for an earlier handover`);
      } else {
        pending.push(`${r.event} signed but only on this phone`);
      }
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