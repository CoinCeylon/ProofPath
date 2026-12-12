import { useText } from '../ui/language.js';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Actor } from '../api.js';
import { AppIcon } from '../ui/icons.js';
import { Button, StatusBadge } from '../ui/primitives.js';
import { ackAlertInApp, explainIncidentError, fetchAlerts, type CustodyAlert } from './incidentApi.js';

const POLL_MS = 20_000;

const KIND_TEXT: Readonly<Record<CustodyAlert['kind'], string>> = {
  routine_handover: 'Handover',
  missed_window: 'Handover Missed',
  gate_mismatch: 'Gate Count Does Not Match',
  parent_conflict: 'Records Do Not Match',
  sweep_failure: 'Child Still on Van',
};

function playAlarm(ctx: AudioContext): void {
  const now = ctx.currentTime;
  [880, 660, 880, 660].forEach((freq, i) => {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.frequency.setValueAtTime(freq, now + i * 0.25);
    gain.gain.setValueAtTime(0.3, now + i * 0.25);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now + i * 0.25);
    osc.stop(now + i * 0.25 + 0.2);
  });
  navigator.vibrate?.([300, 150, 300]);
}

export function AlertsCard({ actor }: { actor: Actor }) {
  const t = useText();
  const [alerts, setAlerts] = useState<CustodyAlert[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [soundOn, setSoundOn] = useState(false);
  const audioRef = useRef<AudioContext | null>(null);
  const seenRef = useRef<Set<string> | null>(null);

  const load = useCallback(async () => {
    try {
      const all = await fetchAlerts(actor);
      const active = all.filter((a) => a.tier >= 2 && (a.status === 'open' || a.status === 'escalated'));
      if (seenRef.current !== null && audioRef.current) {
        const fresh = active.some((a) => a.dutyAlarm && !seenRef.current!.has(a.id));
        if (fresh) playAlarm(audioRef.current);
      }
      seenRef.current = new Set(active.map((a) => a.id));
      setAlerts(active);
      setError(null);
    } catch (e) {
      setError(explainIncidentError(e));
    }
  }, [actor]);

  useEffect(() => {
    seenRef.current = null;
    void load();
    const timer = window.setInterval(() => void load(), POLL_MS);
    return () => window.clearInterval(timer);
  }, [load]);

  useEffect(() => () => void audioRef.current?.close(), []);

  function turnOnSound() {
    if (!audioRef.current) audioRef.current = new AudioContext();
    void audioRef.current.resume();
    playAlarm(audioRef.current);
    setSoundOn(true);
  }

  async function ack(alert: CustodyAlert) {
    setBusy(alert.id);
    setError(null);
    try {
      await ackAlertInApp(actor, alert.id);
      await load();
    } catch (e) {
      setError(explainIncidentError(e));
    } finally {
      setBusy(null);
    }
  }

  const canAck = (a: CustodyAlert) =>
    actor.role === 'reviewer' || (a.ackEligibleActorIds ?? []).includes(actor.id);

  if (alerts !== null && alerts.length === 0 && !error) {
    return (
      <section className="alerts-strip" aria-label={t("Alerts")}>
        <div className="check-top">
          <div className="check-top-left">
            <AppIcon name="alerts" size={18} className="result-pass" />
            <span className="alerts-strip-quiet-text">{t("No Active Alerts")}</span>
          </div>
          {!soundOn ? (
            <Button size="compact" variant="secondary" className="alerts-strip-btn" onClick={turnOnSound}>
              {t("Enable Alarm")}
            </Button>
          ) : (
            <StatusBadge tone="pass">{t("Alarm Ready")}</StatusBadge>
          )}
        </div>
      </section>
    );
  }

  return (
    <section className="alerts-strip alerts-strip-active" aria-label={t("Alerts")}>
      <div className="check-top">
        <div className="check-top-left">
          <AppIcon name="alerts" size={18} className="result-fail" />
          <strong>{t("Alerts")}</strong>
          {alerts && alerts.length > 0 && (
            <StatusBadge tone="danger">{alerts.length} {t("Open")}</StatusBadge>
          )}
        </div>
        {!soundOn ? (
          <Button size="compact" variant="secondary" className="alerts-strip-btn" onClick={turnOnSound}>
            {t("Enable Alarm")}
          </Button>
        ) : (
          <StatusBadge tone="pass">{t("Alarm Ready")}</StatusBadge>
        )}
      </div>
      {error && <p className="state-box state-error">{t(error)}</p>}
      <ul className="roster-list">
        {(alerts ?? []).map((a) => (
          <li key={a.id} className="roster-row tone-danger">
            <div className="roster-row-info">
              <strong>
                {t(KIND_TEXT[a.kind])}
                {a.event ? ` · ${a.event}` : ''}
              </strong>
              <span>{a.summary}</span>
              <span className="muted">
                {new Date(a.createdAt).toLocaleTimeString()}
                {a.status === 'escalated' ? t(' · Escalated') : ''}
              </span>
            </div>
            <div className="session-actions">
              <StatusBadge tone={a.status === 'escalated' ? 'danger' : 'warn'}>
                {a.status === 'escalated' ? t('Escalated') : t('Active')}
              </StatusBadge>
              {canAck(a) && (
                <Button size="compact" variant="primary" disabled={busy !== null} onClick={() => void ack(a)}>
                  {busy === a.id ? t('Sending…') : t('Acknowledge')}
                </Button>
              )}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
