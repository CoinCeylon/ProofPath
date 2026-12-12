import { useText } from '../ui/language.js';
import { useCallback, useEffect, useState } from 'react';
import { fetchTrips, type Actor, type ScopedTripSummary } from '../api.js';
import { explainCommitError, fetchPlans, type ChildPlan } from '../handover/coordinator.js';
import { IconButton, Button, StatusBadge } from '../ui/primitives.js';
import { addSnapshot, clearSnapshots, listSnapshots, rowsFrom, toMarkdown, type Snapshot } from './walkthroughLog.js';

export function WalkthroughPage({ actor }: { actor: Actor | null }) {
  const t = useText();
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
        <p className="state-box">{t("Select an account in the Dev bar above to capture stop snapshots.")}</p>
      </section>
    );
  }

  async function snapshot() {
    if (!actor || !tripId) return;
    try {
      const fresh = (await fetchPlans(actor, tripId)).plans;
      setPlans(fresh);
      addSnapshot({ actorId: actor.id, tripId, label: label.trim() || `Stop ${log.length + 1}`, rows: rowsFrom(fresh) });
      setLog(listSnapshots(actor.id));
      setLabel('');
      setNote(t('Snapshot saved.'));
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
      () => setNote('Downloaded & copied Markdown.'),
      () => setNote('Downloaded Markdown.'),
    );
  }

  function clearLog() {
    if (!actor) return;
    clearSnapshots(actor.id);
    setLog([]);
    setNote(t('Log cleared.'));
  }

  return (
    <section className="card">
      <div className="trip-header">
        <div className="trip-title-block">
          <h2>Walkthrough Log</h2>
          <p className="muted">Live coordinator state for {actor.displayName}.</p>
        </div>
        <div className="trip-actions">
          {trips && trips.length > 1 && (
            <select aria-label={t("Trip")} value={tripId ?? ''} onChange={(e) => setTripId(e.target.value)}>
              {trips.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.vanLabel} · {t.date}
                </option>
              ))}
            </select>
          )}
          <IconButton icon="refresh" label={t("Refresh")} onClick={() => void load()} />
        </div>
      </div>

      {error && <p className="state-box state-error">{t(error)}</p>}
      {trips !== null && trips.length === 0 && <p className="state-box">{t("No trips in scope.")}</p>}

      {plans && (
        <div className="table-scroll">
          <table className="audit-table">
            <thead>
              <tr>
                <th>{t("Child")}</th>
                <th>{t("Holder")}</th>
                <th>{t("Last Event")}</th>
                <th>Receipt</th>
                <th>{t("Plan")}</th>
              </tr>
            </thead>
            <tbody>
              {rowsFrom(plans).map((r, i) => (
                <tr key={`${r.child}-${i}`}>
                  <td>{r.child}</td>
                  <td>{r.holder}</td>
                  <td>{r.lastEvent}</td>
                  <td>{r.receipt ? <code>{r.receipt.slice(0, 12)}…</code> : '—'}</td>
                  <td>
                    v{r.planVersion}
                    {r.openCases ? ` · ${r.openCases} case` : ''}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="check-row">
        <label className="field">
          <span>{t("Stop Label")}</span>
          <input
            placeholder="e.g. After H1 at home stop"
            value={label}
            maxLength={120}
            onChange={(e) => setLabel(e.target.value)}
          />
        </label>
        <div className="btn-grid-3">
          <Button size="grid" variant="primary" disabled={!tripId} onClick={() => void snapshot()}>
            Snapshot
          </Button>
          <Button size="grid" variant="secondary" disabled={log.length === 0} onClick={exportLog}>
            Export .md
          </Button>
          <Button size="grid" variant="danger" disabled={log.length === 0} onClick={clearLog}>
            {t("Clear")}
          </Button>
        </div>
        {note && <p className="muted">{note}</p>}
      </div>

      {log.length > 0 && (
        <div className="check-list">
          <div className="check-top">
            <h3>{t("Saved Snapshots")}</h3>
            <StatusBadge tone="idle">{log.length}</StatusBadge>
          </div>
          <ol className="phase-list">
            {log.map((s) => (
              <li key={s.id}>
                <strong>{s.label}</strong> · {new Date(s.takenAt).toLocaleTimeString()} ·{' '}
                {s.rows.map((r) => `${r.child}: ${r.holder}`).join(' · ')}
              </li>
            ))}
          </ol>
        </div>
      )}
    </section>
  );
}
