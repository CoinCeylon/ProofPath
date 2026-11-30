import { useEffect, useState } from 'react';
import type { Actor } from './api.js';
import { fingerprint } from './device/session.js';
import { explainGateError, submitGateClaim } from './gate/gateApi.js';
import { commitStopHandover, explainCommitError } from './handover/coordinator.js';
import { listWitnesses, WITNESS_CHANGED, type WitnessRecord } from './witness/witnessStore.js';

// "My Records": every handover pair the SIGNED-IN account took part in on
// this phone, with both signatures, kept whether or not the coordinator
// received it. A shared phone may hold other accounts' pairs; those are never
// listed here. A pair the coordinator has not confirmed can be sent again;
// once a live offer has expired, it waits for the offline outbox.

function summary(r: WitnessRecord): string {
  if (r.kind === 'stop') {
    const o = r.evidence.offer;
    return `${o.children.length} child(ren) at ${o.stopId} · ${o.giverRole} → ${o.receiverRole}`;
  }
  const e = r.evidence;
  return `${e.offer.scope.schoolId} batch · receiver ticked ${e.receiverObserved.length}, giver ticked ${e.giverObserved.length} of ${e.roster.length}`;
}

function capturedAt(r: WitnessRecord): number {
  return r.evidence.ret.capturedAt;
}

export function RecordsPage({ actor }: { actor: Actor | null }) {
  const actorId = actor?.id ?? null;
  const [records, setRecords] = useState<WitnessRecord[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState<string | null>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});

  useEffect(() => {
    // Start empty for every account, so one account never sees another's list.
    setRecords(null);
    setError(null);
    setNotes({});
    if (!actorId) return;
    let current = true;
    const load = () => {
      listWitnesses(actorId).then(
        (list) => {
          if (current) setRecords(list);
        },
        (e: unknown) => {
          if (current) setError(e instanceof Error ? e.message : String(e));
        },
      );
    };
    load();
    window.addEventListener(WITNESS_CHANGED, load);
    return () => {
      current = false;
      window.removeEventListener(WITNESS_CHANGED, load);
    };
  }, [actorId]);

  async function sendAgain(r: WitnessRecord) {
    if (!actor || actor.id !== r.actorId) return;
    setSending(r.id);
    try {
      if (r.kind === 'stop') await commitStopHandover(actor, r.evidence);
      else await submitGateClaim(actor, r.evidence);
      setNotes((n) => ({ ...n, [r.id]: 'Sent. The coordinator has it now.' }));
    } catch (e) {
      const message = r.kind === 'stop' ? explainCommitError(e) : explainGateError(e);
      setNotes((n) => ({ ...n, [r.id]: message }));
    } finally {
      setSending(null);
    }
  }

  if (!actor) {
    return (
      <section className="card">
        <h2>My Records</h2>
        <p className="state-box">Sign in to see the handovers your account signed on this phone.</p>
      </section>
    );
  }

  return (
    <section className="card">
      <h2>My Records</h2>
      <p className="muted">
        Every handover <strong>{actor.displayName}</strong> signed on this phone, with both phones&apos; signatures. They
        stay on this phone even if the coordinator never received them. Other accounts&apos; handovers on this phone are
        not shown.
      </p>
      {error && <p className="state-box state-error">Could not read this phone&apos;s records: {error}</p>}
      {records === null && !error && <p className="state-box">Reading records…</p>}
      {records !== null && records.length === 0 && (
        <p className="state-box">No handovers signed by this account on this phone yet.</p>
      )}

      {records !== null && records.length > 0 && (
        <ul className="roster-list">
          {records.map((r) => (
            <li key={r.id} className="roster-row">
              <div>
                <strong>
                  {r.event} · {new Date(capturedAt(r)).toLocaleString()}
                </strong>
                <div className="muted">
                  {summary(r)} · I was the {r.myRole} · trip {r.tripId}
                </div>
                <div className="muted">
                  Receipt <code>{r.id.slice(0, 16)}…</code> · other phone{' '}
                  <code>{fingerprint(r.myRole === 'giver' ? r.evidence.offer.receiverKey : r.evidence.ret.giverKey)}</code>
                </div>
                {r.status === 'committed' && r.committedAt && (
                  <div className="muted">Coordinator recorded it at {new Date(r.committedAt).toLocaleString()}</div>
                )}
                {r.status === 'not_sent' && r.lastError && <div className="muted">Last try: {r.lastError}</div>}
                {notes[r.id] && <div className="muted">{notes[r.id]}</div>}
              </div>
              <div className="trip-actions">
                <span className={`badge ${r.status === 'committed' ? 'badge-pass' : 'badge-running'}`}>
                  {r.status === 'committed' ? 'COORDINATOR HAS IT' : 'ONLY ON THIS PHONE'}
                </span>
                {r.status === 'not_sent' && (
                  <button type="button" disabled={sending !== null} onClick={() => void sendAgain(r)}>
                    {sending === r.id ? 'Sending…' : 'Send again'}
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}