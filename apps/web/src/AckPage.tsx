import { useText } from './ui/language.js';
import { useState } from 'react';
import { ackAlertBySmsLink, explainIncidentError, type AckResult } from './incidents/incidentApi.js';
import { AppIcon } from './ui/icons.js';
import { Button, StatusBadge } from './ui/primitives.js';

export function isAckPath(): boolean {
  return window.location.pathname.replace(/\/+$/, '') === '/ack';
}

function readLink(): { alertId: string; token: string } | null {
  const q = new URLSearchParams(window.location.search);
  const alertId = q.get('alertId');
  const token = q.get('token');
  return alertId && token ? { alertId, token } : null;
}

export function AckPage() {
  const t = useText();
  const [link] = useState(() => {
    const found = readLink();
    window.history.replaceState(null, '', '/ack');
    return found;
  });
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<AckResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function confirm() {
    if (!link) return;
    setBusy(true);
    setError(null);
    try {
      setDone(await ackAlertBySmsLink(link.alertId, link.token));
    } catch (e) {
      setError(explainIncidentError(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card">
      <div className="trip-header">
        <div className="session-id">
          <AppIcon name="alerts" size={26} />
          <h2>{t("Acknowledge Alert")}</h2>
        </div>
        {done && <StatusBadge tone="pass">{t("Confirmed")}</StatusBadge>}
      </div>
      {!link && (
        <p className="state-box state-error">
          {t("Incomplete alert link. Open the full link from the SMS or acknowledge inside ProofPath.")}
        </p>
      )}
      {link && !done && (
        <div className="check-list">
          <p>
            {t`Confirm that you have seen alert ${link.alertId} and are handling it.`}
          </p>
          <Button size="full" variant="accent" disabled={busy} onClick={() => void confirm()}>
            {busy ? t('Confirming…') : t('Confirm Alert Seen')}
          </Button>
        </div>
      )}
      {done && (
        <p className="state-box">
          {t("Acknowledged at")} {new Date(done.acknowledgedAt).toLocaleTimeString()} {t("by")} {done.acknowledgedBy}{t(". Escalation stopped.")}
        </p>
      )}
      {error && <p className="state-box state-error">{t(error)}</p>}
      <p>
        <a href="/">{t("Open ProofPath →")}</a>
      </p>
    </section>
  );
}
