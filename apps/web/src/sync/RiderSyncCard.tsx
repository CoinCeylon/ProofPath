import type { Actor } from '../api.js';
import type { ChildPlan } from '../handover/coordinator.js';
import { riderSyncStates, useTripRecords, type RiderSyncState } from './riderSync.js';

// One line per child in this account's scope: committed, pending or
// disputed, with the reason (see riderSync.ts). Shown on the driver, gate and
// guardian pages, so everyone can see what is still waiting to sync.

const BADGE: Readonly<Record<RiderSyncState, { cls: string; text: string }>> = {
  committed: { cls: 'badge-pass', text: 'Committed' },
  pending: { cls: 'badge-running', text: 'Pending' },
  disputed: { cls: 'badge-fail', text: 'Disputed' },
  not_started: { cls: 'badge-idle', text: 'No Handover Yet' },
};

export function RiderSyncCard({ actor, tripId, plans }: { actor: Actor; tripId: string; plans: ChildPlan[] }) {
  const records = useTripRecords(actor.id, tripId);
  const states = riderSyncStates(plans, records);
  const count = (s: RiderSyncState) => [...states.values()].filter((r) => r.state === s).length;

  return (
    <div className="check-row">
      <div className="check-top">
        <strong>Sync Status</strong>
        <span className="muted">
          {count('committed')} committed · {count('pending')} pending · {count('disputed')} disputed
        </span>
      </div>
      <ul className="roster-list">
        {plans.map((p) => {
          const s = states.get(p.riderId);
          const b = BADGE[s?.state ?? 'not_started'];
          return (
            <li key={p.riderId} className="roster-row">
              <div>
                <strong>{p.displayName}</strong>{' '}
                <span className="muted">
                  · plan v{p.planVersion} · last {p.lastEventKind ?? 'none'}
                </span>
                {s && s.reasons.length > 0 && <div className="muted">{s.reasons.join(' · ')}</div>}
              </div>
              <span className={`badge ${b.cls}`}>{b.text}</span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}