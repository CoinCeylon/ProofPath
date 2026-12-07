import { useEffect, useState } from 'react';
import type { Actor } from './api.js';
import { fingerprint } from './device/session.js';
import { flushOutbox } from './sync/outbox.js';
import { capturedAtOf, getWitness, listWitnesses, WITNESS_CHANGED, type WitnessRecord } from './witness/witnessStore.js';

// "My Records": every handover pair the SIGNED-IN account took part in on
// this phone, with both signatures, kept whether or not the coordinator
// received it. A shared phone may hold other accounts' pairs; those are never
// listed here. The records are also the outbox: a pair the coordinator has
// not confirmed is sent automatically (sync/OutboxBar.tsx), and can be sent
// again by hand here, through the same outbox, so a collector pickup goes as
// a pass redemption and a gate batch as a gate claim. A confirmed pair stays
// here as this phone's witness copy.

function summary(r: WitnessRecord): string {
  if (r.kind === 'release') {
    const st = r.evidence.statement;
    return `${st.children.length} child(ren) walked home alone from ${st.stopId} · self-release, driver's signature only`;
  }
  if (r.kind === 'stop') {
    const o = r.evidence.offer;
    const how = o.attestation === 'sms_otp' ? ' · SMS code (weaker)' : '';
    return `${o.children.length} child(ren) at ${o.stopId} · ${o.giverRole} → ${o.receiverRole}${how}`;
  }
  const e = r.evidence;
  return `${e.offer.scope.schoolId} batch · receiver ticked ${e.receiverObserved.length}, giver ticked ${e.giverObserved.length} of ${e.roster.length}`;
}

/** The other phone's key, or for a self-release the driver's own key (there is no other phone). */
function otherKey(r: WitnessRecord): { label: string; key: string } {
  if (r.kind === 'release') return { label: 'signed by', key: r.evidence.statement.driverKey };
  return {
    label: 'other phone',
    key: r.myRole === 'giver' ? r.evidence.offer.receiverKey : r.evidence.ret.giverKey,
  };
}

function badge(r: WitnessRecord): { cls: string; text: string } {
  if (r.status === 'committed') return { cls: 'badge-pass', text: 'COORDINATOR HAS IT' };
  if (r.sync === 'waiting_parent') return { cls: 'badge-running', text: 'HELD FOR AN EARLIER HANDOVER' };
  if (r.sync === 'disputed') return { cls: 'badge-fail', text: 'DISPUTED' };
  return { cls: 'badge-running', text: 'ONLY ON THIS PHONE' };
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
      const result = await flushOutbox(actor, r.id);
      const after = await getWitness(r.id);
      const note = result.offline
        ? 'Could not reach the coordinator. It stays on this phone and will be sent automatically.'
        : after?.status === 'committed'
          ? 'Sent. The coordinator has it now.'
          : (after?.lastError ?? 'Sent; see the state above.');
      setNotes((n) => ({ ...n, [r.id]: note }));
    } catch (e) {
      setNotes((n) => ({ ...n, [r.id]: e instanceof Error ? e.message : String(e) }));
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
        stay on this phone even after the coordinator has them; any it does not have yet are sent automatically when the
        phone is online. Other accounts&apos; handovers on this phone are not shown.
      </p>
      {error && <p className="state-box state-error">Could not read this phone&apos;s records: {error}</p>}
      {records === null && !error && <p className="state-box">Reading records…</p>}
      {records !== null && records.length === 0 && (
        <p className="state-box">No handovers signed by this account on this phone yet.</p>
      )}

      {records !== null && records.length > 0 && (
        <ul className="roster-list">
          {records.map((r) => {
            const b = badge(r);
            return (
              <li key={r.id} className="roster-row">
                <div>
                  <strong>
                    {r.event} · {new Date(capturedAtOf(r)).toLocaleString()}
                  </strong>
                  <div className="muted">
                    {summary(r)} · I was the {r.myRole} · trip {r.tripId}
                    {r.redeem ? ' · collector pass' : ''}
                  </div>
                  <div className="muted">
                    Receipt <code>{r.id.slice(0, 16)}…</code> · {otherKey(r).label}{' '}
                    <code>{fingerprint(otherKey(r).key)}</code>
                  </div>
                  {r.status === 'committed' && r.committedAt && (
                    <div className="muted">Coordinator recorded it at {new Date(r.committedAt).toLocaleString()}</div>
                  )}
                  {r.status === 'not_sent' && r.lastError && <div className="muted">Last answer: {r.lastError}</div>}
                  {r.reviewCaseIds && r.reviewCaseIds.length > 0 && (
                    <div className="muted">Review case(s): {r.reviewCaseIds.join(', ')}</div>
                  )}
                  {notes[r.id] && <div className="muted">{notes[r.id]}</div>}
                </div>
                <div className="trip-actions">
                  <span className={`badge ${b.cls}`}>{b.text}</span>
                  {r.status === 'not_sent' && (
                    <button type="button" disabled={sending !== null} onClick={() => void sendAgain(r)}>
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