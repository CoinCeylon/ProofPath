import { useCallback, useEffect, useRef, useState } from 'react';
import type { Actor } from '../api.js';
import { ackAlertInApp, explainIncidentError, fetchAlerts, type CustodyAlert } from './incidentApi.js';

// Alerts for the signed-in account (alert acknowledgement). The coordinator's
// watchdog raises an alert when a handover window is missed, two phones'
// headcounts differ, receipts conflict or the end-of-route sweep fails, and
// escalates it if nobody acknowledges. This card checks every 20 seconds,
// sounds an alarm for a new critical alert (once alarm sound is turned on by
// a tap), and lets an eligible person tap "I've seen this", which posts the
// same one-use acknowledgement as the SMS link and stops the escalation.

const POLL_MS = 20_000;

const KIND_TEXT: Readonly<Record<CustodyAlert['kind'], string>> = {
  routine_handover: 'Handover',
  missed_window: 'Missed handover window',
  gate_mismatch: 'Gate headcount mismatch',
  parent_conflict: 'Receipt conflict',
  sweep_failure: 'Child still on the van',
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
      // Sound the alarm only for critical alerts that appeared since the last check.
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
      <section className="card compact">
        <div className="check-top">
          <strong>Alerts</strong>
          <span className="badge badge-pass">NONE OPEN</span>
          {!soundOn && (
            <button type="button" onClick={turnOnSound}>
              Turn on alarm sound
            </button>
          )}
        </div>
      </section>
    );
  }

  return (
    <section className="card">
      <div className="check-top">
        <strong>Alerts</strong>
        {alerts && alerts.length > 0 && <span className="badge badge-fail">{alerts.length} OPEN</span>}
        {!soundOn && (
          <button type="button" onClick={turnOnSound}>
            Turn on alarm sound
          </button>
        )}
      </div>
      {error && <p className="state-box state-error">{error}</p>}
      <ul className="roster-list">
        {(alerts ?? []).map((a) => (
          <li key={a.id} className="roster-row">
            <div>
              <strong>
                {KIND_TEXT[a.kind]}
                {a.event ? ` · ${a.event}` : ''}
              </strong>
              <div>{a.summary}</div>
              <div className="muted">
                {new Date(a.createdAt).toLocaleTimeString()} · trip {a.tripId}
                {a.status === 'escalated' && ' · escalated to the next contact'}
              </div>
            </div>
            <div className="trip-actions">
              <span className={`badge ${a.status === 'escalated' ? 'badge-fail' : 'badge-running'}`}>
                {a.status === 'escalated' ? 'ESCALATED' : 'TIER 2'}
              </span>
              {canAck(a) && (
                <button type="button" disabled={busy !== null} onClick={() => void ack(a)}>
                  {busy === a.id ? 'Sending…' : "I've seen this"}
                </button>
              )}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}