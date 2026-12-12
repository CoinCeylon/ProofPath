import { useText } from '../ui/language.js';
import { useCallback, useEffect, useState } from 'react';
import type { Actor } from '../api.js';
import type { DeviceSigner } from '../device/deviceKey.js';
import { CoordinatorError } from '../registryApi.js';
import { IconButton, Button, StatusBadge } from '../ui/primitives.js';
import { closeRoute, explainIncidentError, fetchSweep, type SweepStatus } from './incidentApi.js';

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
  refreshKey: string;
  onClosed: (message: string) => void;
}) {
  const t = useText();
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
      onClosed(t`Route finished at ${new Date(res.closedAt).toLocaleTimeString()}.`);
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
    <div className="check-list">
      <div className="check-top">
        <strong>{t("Is The Van Empty?")}</strong>
        {sweep && (
          <StatusBadge tone={closed ? 'idle' : blocked.length > 0 ? 'danger' : 'pass'}>
            {closed ? t('Closed') : blocked.length > 0 ? t`${blocked.length} Still on Van` : t('Van Empty')}
          </StatusBadge>
        )}
      </div>

      {sweep === null && !error && <p className="muted">{t("Checking…")}</p>}
      {closed && (
        <p className="muted">
          {t("Route closed")}{sweep.closedAt ? ` at ${new Date(sweep.closedAt).toLocaleTimeString()}` : ''}.
        </p>
      )}

      {sweep && !closed && blocked.length > 0 && (
        <>
          <p className="state-box state-error">
            {t("You can finish the route once every child has been handed over.")}
          </p>
          <ul className="roster-list">
            {blocked.map((r) => (
              <li key={r.riderId} className="roster-row">
                <div className="roster-row-info">
                  <strong>{r.displayName}</strong>
                  <span className="muted">{r.grade}</span>
                </div>
                <StatusBadge tone="danger">{t("On Van")}</StatusBadge>
              </li>
            ))}
          </ul>
        </>
      )}
      {sweep && !closed && blocked.length === 0 && (
        <p className="muted">{t("No children left on the van. You can finish the route.")}</p>
      )}

      {sweep && !closed && (
        <div className="trip-actions">
          <IconButton icon="refresh" label={t("Check Again")} onClick={() => void load()} />
          <Button size="action" variant="primary" disabled={!signer || busy} onClick={() => void close()}>
            {busy ? t('Finishing…') : t('Finish Route')}
          </Button>
        </div>
      )}
      {sweep && !closed && !signer && <p className="muted">{t("Enter your PIN in My Phone first.")}</p>}
      {error && <p className="state-box state-error">{t(error)}</p>}
    </div>
  );
}
