import { useState } from 'react';
import type { Actor } from '../api.js';
import type { DeviceSigner } from '../device/deviceKey.js';
import type { ChildPlan } from '../handover/coordinator.js';
import { useHold } from '../handover/useHold.js';
import { confirmSmsCode, explainFallbackError, requestSmsCode, type FallbackCommit, type SmsChallenge } from './fallbackApi.js';

// SMS fallback (driver), for H1 or H4 when the guardian cannot scan (no
// phone, flat battery, broken camera). The driver signs a request; the
// coordinator sends a one-time code by SMS straight to the guardian's
// registered phone (the code never comes back to this phone). The guardian
// reads the code out, the driver types it in and signs the confirmation.
// The handover is recorded as the WEAKER `sms_otp` attestation, counted
// separately in the day's seal and shown to the reviewer.
// While a code is waiting to be typed in, the page does not refresh.

export function SmsFallbackPanel({
  actor,
  signer,
  tripId,
  event,
  stopId,
  kids,
  onCommitted,
  onHold,
}: {
  actor: Actor;
  signer: DeviceSigner;
  tripId: string;
  event: 'H1' | 'H4';
  stopId: string;
  /** One family on one plan version. */
  kids: ChildPlan[];
  onCommitted: (result: FallbackCommit) => void;
  onHold?: (on: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const [challenge, setChallenge] = useState<SmsChallenge | null>(null);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<FallbackCommit | null>(null);
  useHold(onHold, challenge !== null && done === null);

  const first = kids[0];
  if (!first) return null;
  const names = kids.map((k) => k.displayName).join(', ');

  async function send() {
    if (!first) return;
    setBusy(true);
    setError(null);
    try {
      setChallenge(
        await requestSmsCode(actor, signer, {
          tripId,
          event,
          stopId,
          planVersion: first.planVersion,
          riderIds: kids.map((k) => k.riderId),
        }),
      );
      setCode('');
    } catch (e) {
      setError(explainFallbackError(e));
    } finally {
      setBusy(false);
    }
  }

  async function confirm() {
    if (!challenge) return;
    setBusy(true);
    setError(null);
    try {
      const result = await confirmSmsCode(actor, signer, challenge.challengeId, code);
      setDone(result);
      onCommitted(result);
    } catch (e) {
      setError(explainFallbackError(e));
    } finally {
      setBusy(false);
    }
  }

  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)}>
        Guardian can&apos;t scan? Use an SMS code ({event})
      </button>
    );
  }

  return (
    <div className="check-row">
      <div className="check-top">
        <strong>
          {event} by SMS code · {names}
        </strong>
        <span className="badge badge-running">WEAKER</span>
      </div>
      <p className="muted">
        Use this only when the guardian cannot scan. It is recorded as a weaker SMS-code handover, and the reviewer sees
        it.
      </p>

      {!challenge && !done && (
        <div className="trip-actions">
          <button type="button" disabled={busy} onClick={() => void send()}>
            {busy ? 'Sending…' : "Send a code to the guardian's phone"}
          </button>
          <button type="button" onClick={() => setOpen(false)}>
            Cancel
          </button>
        </div>
      )}

      {challenge && !done && (
        <>
          <p className="state-box">
            Code sent by SMS to {challenge.maskedPhone ?? "the guardian's registered phone"}. It expires at{' '}
            {new Date(challenge.expiresAt).toLocaleTimeString()}. Ask the guardian to read it to you.
          </p>
          <label className="field">
            <span>Code the guardian reads out</span>
            <input
              value={code}
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
            />
          </label>
          <div className="trip-actions">
            <button type="button" disabled={busy || code.length !== 6} onClick={() => void confirm()}>
              {busy ? 'Signing…' : 'Confirm the handover'}
            </button>
            <button type="button" disabled={busy} onClick={() => void send()}>
              Send a new code
            </button>
          </div>
        </>
      )}

      {done && (
        <p className="state-box">
          Recorded as an SMS-code handover · receipt <code>{done.receiptHash.slice(0, 16)}…</code> ·{' '}
          {done.updatedRiders.map((u) => `${u.riderId} → ${u.currentHolder}`).join(', ')}
        </p>
      )}
      {error && <p className="state-box state-error">{error}</p>}
    </div>
  );
}