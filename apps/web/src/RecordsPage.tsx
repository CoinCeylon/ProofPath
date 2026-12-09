import { useEffect, useState } from 'react';
import type { Actor } from './api.js';
import { fingerprint } from './device/session.js';
import { flushOutbox } from './sync/outbox.js';
import { AppIcon } from './ui/icons.js';
import { useAppMode } from './ui/mode.js';
import { DetailHelp, Button, StatusBadge, type BadgeTone } from './ui/primitives.js';
import { capturedAtOf, getWitness, listWitnesses, WITNESS_CHANGED, type WitnessRecord } from './witness/witnessStore.js';

const EVENT_NAMES: Readonly<Record<string, string>> = {
  H1: 'Morning Boarding',
  H2: 'School Arrival',
  H3: 'Afternoon Boarding',
  H4: 'Home Pickup',
  direct_dropoff: 'Direct Drop-Off',
  gate_pickup: 'Gate Pickup',
  self_release: 'Self-Release',
  driver_transfer: 'Driver Transfer',
};

function summary(r: WitnessRecord): string {
  if (r.kind === 'release') {
    const st = r.evidence.statement;
    return `${st.children.length} child(ren) · Self-release`;
  }
  if (r.kind === 'stop') {
    const o = r.evidence.offer;
    const how = o.attestation === 'sms_otp' ? ' · SMS code' : '';
    return `${o.children.length} child(ren) · ${o.giverRole} → ${o.receiverRole}${how}`;
  }
  const e = r.evidence;
  return `Gate batch · ${e.receiverObserved.length}/${e.roster.length} confirmed`;
}

function otherKey(r: WitnessRecord): { label: string; key: string } {
  if (r.kind === 'release') return { label: 'signed by', key: r.evidence.statement.driverKey };
  return {
    label: 'other phone',
    key: r.myRole === 'giver' ? r.evidence.offer.receiverKey : r.evidence.ret.giverKey,
  };
}

function badge(r: WitnessRecord): { tone: BadgeTone; text: string } {
  if (r.status === 'committed') return { tone: 'pass', text: 'Synced' };
  if (r.sync === 'waiting_parent') return { tone: 'warn', text: 'Waiting' };
  if (r.sync === 'disputed') return { tone: 'danger', text: 'Disputed' };
  return { tone: 'warn', text: 'On Phone' };
}

export function RecordsPage({ actor }: { actor: Actor | null }) {
  const { isDev } = useAppMode();
  const actorId = actor?.id ?? null;
  const [records, setRecords] = useState<WitnessRecord[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState<string | null>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});

  useEffect(() => {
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
        ? 'Offline — saved on this phone and will sync automatically.'
        : after?.status === 'committed'
          ? 'Synced.'
          : (after?.lastError ?? 'Updated.');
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
        <p className="state-box">Sign in to view handovers signed on this phone.</p>
      </section>
    );
  }

  return (
    <section className="card">
      <div className="trip-header">
        <div className="session-id">
          <AppIcon name="records" size={26} />
          <div className="trip-title-block">
            <div className="inline-heading">
              <h2>My Records</h2>
              <DetailHelp label="About My Records">Signed handovers stored on this phone for {actor.displayName}.</DetailHelp>
            </div>
          </div>
        </div>
        {records && <StatusBadge tone="idle">{records.length} Saved</StatusBadge>}
      </div>

      {error && <p className="state-box state-error">Could not read records: {error}</p>}
      {records === null && !error && <p className="state-box">Loading records…</p>}
      {records !== null && records.length === 0 && (
        <p className="state-box">No handovers signed on this phone yet.</p>
      )}

      {records !== null && records.length > 0 && (
        <ul className="roster-list">
          {records.map((r) => {
            const b = badge(r);
            return (
              <li key={r.id} className="check-row">
                <div className="check-top">
                  <div className="roster-row-info">
                    <strong>{EVENT_NAMES[r.event] ?? r.event}</strong>
                    <span className="muted">
                      {new Date(capturedAtOf(r)).toLocaleString()} · {summary(r)}
                    </span>
                  </div>
                  <StatusBadge tone={b.tone}>{b.text}</StatusBadge>
                </div>

                {isDev && (
                  <DetailHelp label="Receipt Details">
                    Receipt <code>{r.id.slice(0, 16)}…</code> · {otherKey(r).label}{' '}
                    <code>{fingerprint(otherKey(r).key)}</code> · trip {r.tripId}
                  </DetailHelp>
                )}

                {r.status === 'not_sent' && r.lastError && <p className="muted">{r.lastError}</p>}
                {r.reviewCaseIds && r.reviewCaseIds.length > 0 && (
                  <div className="inline-heading">Review Case <DetailHelp label="Review Case Details">{r.reviewCaseIds.join(', ')}</DetailHelp></div>
                )}
                {notes[r.id] && <p className="muted">{notes[r.id]}</p>}

                {r.status === 'not_sent' && (
                  <div className="trip-actions">
                    <Button
                      size="action"
                      variant="primary"
                      disabled={sending !== null}
                      onClick={() => void sendAgain(r)}
                    >
                      {sending === r.id ? 'Sending…' : 'Send Again'}
                    </Button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
