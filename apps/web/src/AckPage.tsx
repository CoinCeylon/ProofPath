import { useState } from 'react';
import { ackAlertBySmsLink, explainIncidentError, type AckResult } from './incidents/incidentApi.js';

// The page an alert SMS links to: /ack?alertId=...&token=...
// Opening the link does nothing by itself (a phone may preview links in the
// background); only an explicit Confirm tap posts the one-use acknowledgement,
// which stops the alert escalating. The token is read once and removed from
// the address bar, so it does not stay in the browser's history.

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
      <h2>Acknowledge alert</h2>
      {!link && (
        <p className="state-box state-error">
          This link is incomplete. Open the whole link from the SMS, or acknowledge the alert in the app.
        </p>
      )}
      {link && !done && (
        <>
          <p>
            ProofPath sent you alert <strong>{link.alertId}</strong>. Confirm that you have seen it and are dealing with it.
            This stops it being escalated to the next contact. The link works once.
          </p>
          <button type="button" disabled={busy} onClick={() => void confirm()}>
            {busy ? 'Confirming…' : 'Confirm I have seen this alert'}
          </button>
        </>
      )}
      {done && (
        <p className="state-box">
          Acknowledged at {new Date(done.acknowledgedAt).toLocaleTimeString()} by {done.acknowledgedBy}. The escalation has
          stopped.
        </p>
      )}
      {error && <p className="state-box state-error">{error}</p>}
      <p>
        <a href="/">Open ProofPath</a>
      </p>
    </section>
  );
}