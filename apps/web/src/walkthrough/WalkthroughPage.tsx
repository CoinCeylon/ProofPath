import { useCallback, useEffect, useState } from 'react';
import { fetchTrips, type Actor, type ScopedTripSummary } from '../api.js';
import { explainCommitError, fetchPlans, type ChildPlan } from '../handover/coordinator.js';
import { addSnapshot, clearSnapshots, listSnapshots, rowsFrom, toMarkdown, type Snapshot } from './walkthroughLog.js';

// The walkthrough page (29 Nov end-to-end walkthrough): what the coordinator
// says NOW about every child this account can see (holder and last receipt),
// and a log of snapshots taken at each stop of a rehearsal route, exported as
// Markdown for the walkthrough record. Each account sees only its own scope,
// so a gate staff account shows only its own school's riders.

export function WalkthroughPage({ actor }: { actor: Actor | null }) {
  const [trips, setTrips] = useState<ScopedTripSummary[] | null>(null);
  const [tripId, setTripId] = useState<string | null>(null);
  const [plans, setPlans] = useState<ChildPlan[] | null>(null);
  const [label, setLabel] = useState('');
  const [log, setLog] = useState<Snapshot[]>([]);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setTrips(null);
    setTripId(null);
    setLog(actor ? listSnapshots(actor.id) : []);
    if (!actor) return;
    fetchTrips(actor).then(
      ({ trips: list }) => {
        setTrips(list);
        setTripId((list.find((t) => t.status === 'open') ?? list[0])?.id ?? null);
      },
      (e: unknown) => setError(explainCommitError(e)),
    );
  }, [actor]);

  const load = useCallback(async () => {
    if (!actor || !tripId) return;
    try {
      setPlans((await fetchPlans(actor, tripId)).plans);
      setError(null);
    } catch (e) {
      setError(explainCommitError(e));
    }
  }, [actor, tripId]);

  useEffect(() => {
    setPlans(null);
    void load();
  }, [load]);

  if (!actor) {
    return (
      <section className="card">
        <h2>Walkthrough Log</h2>
        <p className="state-box">Sign in to see the holder and receipt of each child in your scope.</p>
      </section>
    );
  }

  async function snapshot() {
    if (!actor || !tripId) return;
    try {
      // Always read fresh, so the snapshot is what the coordinator says at this stop.
      const fresh = (await fetchPlans(actor, tripId)).plans;
      setPlans(fresh);
      addSnapshot({ actorId: actor.id, tripId, label: label.trim() || `Stop ${log.length + 1}`, rows: rowsFrom(fresh) });
      setLog(listSnapshots(actor.id));
      setLabel('');
      setNote('Snapshot saved.');
    } catch (e) {
      setError(explainCommitError(e));
    }
  }

  function exportLog() {
    if (!actor) return;
    const md = toMarkdown(actor.displayName, log);
    const blob = new Blob([md], { type: 'text/markdown' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `walkthrough-${actor.id}.md`;
    a.click();
    URL.revokeObjectURL(url);
    void navigator.clipboard?.writeText(md).then(
      () => setNote('Downloaded, and copied to the clipboard.'),
      () => setNote('Downloaded.'),
    );
  }

  function clearLog() {
    if (!actor) return;
    clearSnapshots(actor.id);
    setLog([]);
    setNote('Log cleared for this account.');
  }

  return (
    <section className="card">
      <div className="trip-header">
        <div>
          <h2>Walkthrough Log</h2>
          <p className="muted">
            Save each rider’s holder and latest receipt at every rehearsal stop.
          </p>
        </div>
        <div className="trip-actions">
          {trips && trips.length > 1 && (
            <select aria-label="Trip" value={tripId ?? ''} onChange={(e) => setTripId(e.target.value)}>
              {trips.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.vanLabel} · {t.date} · {t.status}
                </option>
              ))}
            </select>
          )}
          <button type="button" onClick={() => void load()}>
            Refresh
          </button>
        </div>
      </div>

      {error && <p className="state-box state-error">{error}</p>}
      {trips !== null && trips.length === 0 && <p className="state-box">No trips in this account&apos;s scope.</p>}

      {plans && (
        <div className="table-scroll" role="region" aria-label="Rider Snapshot" tabIndex={0}>
          <table className="audit-table">
            <thead>
              <tr>
                <th>Child</th>
                <th>Holder Now</th>
                <th>Last Event</th>
                <th>Last Receipt</th>
                <th>Plan</th>
              </tr>
            </thead>
            <tbody>
              {rowsFrom(plans).map((r, i) => (
                <tr key={`${r.child}-${i}`}>
                  <td>{r.child}</td>
                  <td>{r.holder}</td>
                  <td>{r.lastEvent}</td>
                  <td>{r.receipt ? <code>{r.receipt.slice(0, 16)}…</code> : '—'}</td>
                  <td>
                    v{r.planVersion}
                    {r.openCases ? ` · ${r.openCases} open case(s)` : ''}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="check-row">
        <label className="field">
          <span>Stop Label</span>
          <input value={label} maxLength={120} onChange={(e) => setLabel(e.target.value)} />
        </label>
        <div className="trip-actions">
          <button type="button" disabled={!tripId} onClick={() => void snapshot()}>
            Take Snapshot
          </button>
          <button type="button" disabled={log.length === 0} onClick={exportLog}>
            Export Log (.md)
          </button>
          <button type="button" disabled={log.length === 0} onClick={clearLog}>
            Clear Log
          </button>
        </div>
        {note && <p className="muted">{note}</p>}
      </div>

      {log.length > 0 && (
        <ol className="phase-list">
          {log.map((s) => (
            <li key={s.id}>
              <strong>{s.label}</strong> · {new Date(s.takenAt).toLocaleTimeString()} ·{' '}
              {s.rows.map((r) => `${r.child}: ${r.holder}`).join(' · ')}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}