import { useCallback, useEffect, useState } from 'react';
import type { Actor } from '../api.js';
import type { DeviceSigner } from '../device/deviceKey.js';
import { CoordinatorError } from '../registryApi.js';
import { closeRoute, explainIncidentError, fetchSweep, type SweepStatus } from './incidentApi.js';

// End of route (sweep and review). Silence is never success: the route can
// only close when the coordinator shows no child still with the driver.
// This card lists any child still on the van, and the driver signs the close
// with this phone's key. If a child is still on the van the coordinator
// refuses, opens a case for each such child and raises an alarm.

export function SweepCard({
  actor,
  signer,
  tripId,
  refreshKey,
  onClosed,
}: {
  actor: Actor;
  signer: DeviceSigner | null;
  tripId: string;
  /** Changes whenever the page's custody data changes, so the sweep is read again. */
  refreshKey: string;
  onClosed: (message: string) => void;
}) {
  const [sweep, setSweep] = useState<SweepStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setSweep(await fetchSweep(actor, tripId));
      setError(null);
    } catch (e) {
      setError(explainIncidentError(e));
    }
  }, [actor, tripId]);

  useEffect(() => {
    void load();
  }, [load, refreshKey]);

  async function close() {
    if (!signer) return;
    setBusy(true);
    setError(null);
    try {
      const res = await closeRoute(actor, signer, tripId);
      onClosed(`Route closed at ${new Date(res.closedAt).toLocaleTimeString()}.`);
      await load();
    } catch (e) {
      setError(explainIncidentError(e));
      if (e instanceof CoordinatorError && e.code === 'end_of_route_sweep_blocked') await load();
    } finally {
      setBusy(false);
    }
  }

  const closed = sweep?.status === 'closed';
  const blocked = sweep?.blockedRiders ?? [];

  return (
    <div className="check-row">
      <div className="check-top">
        <strong>End of Route</strong>
        {sweep && (
          <span className={`badge ${closed ? 'badge-idle' : blocked.length > 0 ? 'badge-fail' : 'badge-pass'}`}>
            {closed ? 'Closed' : blocked.length > 0 ? `${blocked.length} Still on Van` : 'Van Empty'}
          </span>
        )}
      </div>

      {sweep === null && !error && <p className="muted">Checking who is still on the van…</p>}
      {closed && <p className="muted">This route was closed{sweep.closedAt ? ` at ${new Date(sweep.closedAt).toLocaleString()}` : ''}.</p>}

      {sweep && !closed && blocked.length > 0 && (
        <>
          <p className="state-box state-error">
            These children are still with you. The route cannot close until each one is handed over, or a reviewer resolves
            the case.
          </p>
          <ul className="roster-list">
            {blocked.map((r) => (
              <li key={r.riderId} className="roster-row">
                <span>
                  <strong>{r.displayName}</strong> <span className="muted">({r.grade}, {r.schoolId})</span>
                </span>
                <span className="holder-pill holder-driver">Holder: driver</span>
              </li>
            ))}
          </ul>
        </>
      )}
      {sweep && !closed && blocked.length === 0 && <p className="muted">No child is on the van. You can close the route.</p>}

      {sweep && !closed && (
        <div className="trip-actions">
          <button type="button" onClick={() => void load()}>
            Check Again
          </button>
          <button type="button" disabled={!signer || busy} onClick={() => void close()}>
            {busy ? 'Closing…' : 'Sign and close the route'}
          </button>
        </div>
      )}
      {sweep && !closed && !signer && <p className="muted">Unlock this phone&apos;s key to sign the route close.</p>}
      {error && <p className="state-box state-error">{error}</p>}
    </div>
  );
}