import { useText } from '../ui/language.js';
import type { Actor } from '../api.js';
import type { ChildPlan } from '../handover/coordinator.js';
import { StatusBadge, type BadgeTone } from '../ui/primitives.js';
import { riderSyncStates, useTripRecords, type RiderSyncState } from './riderSync.js';

const BADGE: Readonly<Record<RiderSyncState, { tone: BadgeTone; text: string }>> = {
  committed: { tone: 'pass', text: 'Sent' },
  pending: { tone: 'warn', text: 'Waiting' },
  disputed: { tone: 'danger', text: 'Needs Checking' },
  not_started: { tone: 'idle', text: 'Not Started' },
};

export function RiderSyncCard({ actor, tripId, plans }: { actor: Actor; tripId: string; plans: ChildPlan[] }) {
  const t = useText();
  const records = useTripRecords(actor.id, tripId);
  const states = riderSyncStates(plans, records);
  const count = (s: RiderSyncState) => [...states.values()].filter((r) => r.state === s).length;

  return (
    <div className="check-list">
      <p className="muted">
        {count('committed')} {t("sent ·")} {count('pending')} {t("waiting ·")} {count('disputed')} {t("need checking")}
      </p>
      <ul className="roster-list">
        {plans.map((p) => {
          const s = states.get(p.riderId);
          const b = BADGE[s?.state ?? 'not_started'];
          return (
            <li key={p.riderId} className="roster-row">
              <div className="roster-row-info">
                <strong>{p.displayName}</strong>
                {s && s.reasons.length > 0 && <span className="muted">{s.reasons.join(' · ')}</span>}
              </div>
              <StatusBadge tone={b.tone}>{t(b.text)}</StatusBadge>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
