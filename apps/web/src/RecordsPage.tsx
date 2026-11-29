import { useCallback, useEffect, useState } from 'react';
import type { Actor } from './api.js';
import { fingerprint } from './device/session.js';
import { explainGateError, submitGateClaim } from './gate/gateApi.js';
import { commitStopHandover, explainCommitError } from './handover/coordinator.js';
import { listWitnesses, WITNESS_CHANGED, type WitnessRecord } from './witness/witnessStore.js';

// "My Records": every handover pair this phone took part in, with both
// signatures, kept on the phone whether or not the coordinator received it.
// A pair the coordinator has not confirmed can be sent again by the same
// account; once a live offer has expired, it waits for the offline outbox.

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
  const [records, setRecords] = useState<WitnessRecord[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState<string | null>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    try {
      setRecords(await listWitnesses());
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  useEffect(() => {
    void load();
    const onChange = () => void load();
    window.addEventListener(WITNESS_CHANGED, onChange);
    return () => window.removeEventListener(WITNESS_CHANGED, onChange);
  }, [load]);

  async function sendAgain(r: WitnessRecord) {
    if (!actor) return;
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

  return (
    <section className="card">
      <h2>My Records</h2>
      <p className="muted">
        Every handover this phone signed, with both phones&apos; signatures. They stay on this phone even if the
        coordinator never received them.
      </p>
      {error && <p className="state-box state-error">Could not read this phone&apos;s records: {error}</p>}
      {records === null && !error && <p className="state-box">Reading records…</p>}
      {records !== null && records.length === 0 && <p className="state-box">No handovers on this phone yet.</p>}

      {records !== null && records.length > 0 && (
        <ul className="roster-list">
          {records.map((r) => {
            const mine = actor?.id === r.actorId;
            return (
              <li key={r.id} className="roster-row">
                <div>
                  <strong>
                    {r.event} · {new Date(capturedAt(r)).toLocaleString()}
                  </strong>
                  <div className="muted">
                    {summary(r)} · I was the {r.myRole} ({r.actorId}) · trip {r.tripId}
                  </div>
                  <div className="muted">
                    Receipt <code>{r.id.slice(0, 16)}…</code> · other phone{' '}
                    <code>{fingerprint(r.myRole === 'giver' ? r.evidence.offer.receiverKey : r.evidence.ret.giverKey)}</code>
                  </div>
                  {r.status === 'not_sent' && r.lastError && <div className="muted">Last try: {r.lastError}</div>}
                  {notes[r.id] && <div className="muted">{notes[r.id]}</div>}
                </div>
                <div className="trip-actions">
                  <span className={`badge ${r.status === 'committed' ? 'badge-pass' : 'badge-running'}`}>
                    {r.status === 'committed' ? 'COORDINATOR HAS IT' : 'ONLY ON THIS PHONE'}
                  </span>
                  {r.status === 'not_sent' && (
                    <button
                      type="button"
                      disabled={!mine || sending !== null}
                      title={mine ? undefined : `Sign in as ${r.actorId} to send this`}
                      onClick={() => void sendAgain(r)}
                    >
                      {sending === r.id ? 'Sending…' : 'Send again'}
                    </button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}