import { useCallback, useEffect, useRef, useState } from 'react';
import { WrongPinError } from '../device/pinEnvelope.js';
import { PinLockedError } from '../device/pinGuard.js';
import { useSecondsUntil } from '../enrol/KeySteps.js';
import { PinField } from '../enrol/PinField.js';
import { CoordinatorError } from '../registryApi.js';
import {
  removeCollectorEntry,
  unlockCollectorEntry,
  updateCollectorEntry,
  type CollectorEntry,
  type UnlockedPass,
} from './collectorWallet.js';
import { explainPassError, fetchProofView, uploadWitness, type ProofView } from './passApi.js';

// One pass on the collector's phone (pass delivery, step 4, and the pass
// status for the pickup page). It checks the proof service every 15 seconds:
//
//   waiting for approval  the guardian has not approved yet
//   pending               approved; first the plan is confirmed on chain, then
//                         the pass secret is sent (once, over HTTPS) and proved
//   ready                 the pickup can happen
//   stale                 the children's plan changed; this pass will not work
//   used                  the pickup happened
//
// The PIN box for the secret appears only when the proof service is actually
// waiting for it (stage awaiting_witness), not as soon as the pass is
// approved. If the service still answers "not confirmed yet", the card keeps
// the opened secret in memory and sends it again by itself every 10 seconds
// for up to 2 minutes, so the collector does not have to enter the PIN again.
// The secret is wiped as soon as it is accepted, refused, or the card closes.

const POLL_MS = 15_000;
const RETRY_MS = 10_000;
const MAX_TRIES = 12;

type Live = { kind: 'checking' } | { kind: 'not_approved' } | { kind: 'view'; view: ProofView } | { kind: 'error'; message: string };

export function CollectorPassCard({ entry, onChange }: { entry: CollectorEntry; onChange: () => void }) {
  const [live, setLive] = useState<Live>({ kind: 'checking' });
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [lockedUntil, setLockedUntil] = useState(0);
  const lockSeconds = useSecondsUntil(lockedUntil);
  const openRef = useRef<UnlockedPass | null>(null);
  const timerRef = useRef<number | null>(null);

  const check = useCallback(async () => {
    try {
      const view = await fetchProofView(entry.bindingDigest);
      setLive({ kind: 'view', view });
      if (view.status !== entry.lastStatus) {
        updateCollectorEntry(entry.token, { lastStatus: view.status });
        onChange();
      }
    } catch (e) {
      if (e instanceof CoordinatorError && e.code === 'pass_not_found') setLive({ kind: 'not_approved' });
      else setLive({ kind: 'error', message: explainPassError(e) });
    }
  }, [entry.bindingDigest, entry.lastStatus, entry.token, onChange]);

  useEffect(() => {
    void check();
    const timer = window.setInterval(() => void check(), POLL_MS);
    return () => window.clearInterval(timer);
  }, [check]);

  /** Stops any automatic resend and wipes the opened key and secret. */
  const stopSending = useCallback(() => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = null;
    openRef.current?.lock();
    openRef.current = null;
    setRetrying(false);
  }, []);

  useEffect(() => stopSending, [stopSending]);

  async function attempt(open: UnlockedPass, n: number) {
    try {
      const view = await uploadWitness(entry.bindingDigest, open.secret, open.secretKey);
      stopSending();
      updateCollectorEntry(entry.token, { witnessSentAt: Date.now(), lastStatus: view.status });
      setLive({ kind: 'view', view });
      setNote(view.status === 'ready' ? 'The pass is ready for the pickup.' : 'Sent. The pass is being prepared.');
      onChange();
    } catch (e) {
      if (e instanceof CoordinatorError && e.code === 'pass_pending' && n < MAX_TRIES) {
        setRetrying(true);
        setNote(`The plan is not confirmed on chain yet. Sending again by itself in 10 seconds (try ${n} of ${MAX_TRIES}). Keep this page open.`);
        timerRef.current = window.setTimeout(() => void attempt(open, n + 1), RETRY_MS);
        return;
      }
      stopSending();
      if (e instanceof CoordinatorError && (e.code === 'pass_proving' || e.code === 'pass_ready')) {
        // An earlier send got through; nothing more to send.
        updateCollectorEntry(entry.token, { witnessSentAt: Date.now() });
        setNote('Sent. The pass is being prepared.');
        void check();
        return;
      }
      setNote(explainPassError(e));
    }
  }

  async function sendSecret() {
    setBusy(true);
    setNote(null);
    try {
      const open = await unlockCollectorEntry(entry.token, pin);
      setPin('');
      openRef.current = open;
      await attempt(open, 1);
    } catch (e) {
      if (e instanceof PinLockedError) setLockedUntil(e.lockedUntil);
      setNote(e instanceof WrongPinError ? 'Wrong PIN.' : explainPassError(e));
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    stopSending();
    await removeCollectorEntry(entry.token);
    onChange();
  }

  const view = live.kind === 'view' ? live.view : null;
  const status = view?.status ?? null;
  // Older proof services report no stage: fall back to "pending and not sent yet".
  const takesSecret = view?.stage !== undefined ? view.stage === 'awaiting_witness' : status === 'pending' && entry.witnessSentAt === undefined;
  const planConfirming = view?.stage === 'plan_queued' || view?.stage === 'plan_submitted';
  const fingerprintMismatch = view?.fingerprint !== undefined && entry.fingerprint !== undefined && view.fingerprint !== entry.fingerprint;
  const badge =
    status === 'ready'
      ? ['badge-pass', 'Ready']
      : status === 'stale'
        ? ['badge-fail', 'Stale']
        : status === 'used'
          ? ['badge-idle', 'Used']
          : status === 'pending'
            ? ['badge-running', 'Pending']
            : live.kind === 'not_approved'
              ? ['badge-idle', 'Waiting for Guardian']
              : ['badge-idle', '…'];

  return (
    <div className="check-row">
      <div className="check-top">
        <strong>
          Pass for {entry.link.childRefs.length} child(ren) ·{' '}
          {entry.link.location === 'school_gate' ? `school gate ${entry.link.stopId.slice(5)}` : 'home stop'}
        </strong>
        <span className={`badge ${badge[0]}`}>{badge[1]}</span>
      </div>
      <p className="muted">
        Trip {entry.link.tripId} · plan v{entry.link.planVersion} · fingerprint <strong>{entry.fingerprint ?? '—'}</strong>
        {view?.mode === 'local_adapter' && ' · proof service: local test mode'}
      </p>

      {fingerprintMismatch && (
        <p className="state-box state-error">
          The proof service holds a different key for this pass than this phone. Do not use it; ask the guardian for a new
          invite.
        </p>
      )}
      {live.kind === 'not_approved' && (
        <p className="muted">Waiting for the guardian to check you and approve the pass. This page checks again by itself.</p>
      )}
      {live.kind === 'error' && <p className="state-box state-error">{live.message}</p>}

      {planConfirming && (
        <p className="muted">
          Approved. The plan is being confirmed on chain; this can take a little while. When it is, this card asks for your
          PIN to send the pass secret.
        </p>
      )}
      {takesSecret && !fingerprintMismatch && !retrying && (
        <>
          <p className="muted">
            The plan is confirmed. Enter your PIN to send the pass secret to the proof service, once, over a secure
            connection.
          </p>
          <PinField label="PIN" value={pin} onChange={setPin} autoComplete="current-password" />
          {lockSeconds > 0 && <p className="muted">Too many wrong PINs. Try again in {lockSeconds}s.</p>}
          <button type="button" disabled={busy || pin.length < 6 || lockSeconds > 0} onClick={() => void sendSecret()}>
            {busy ? 'Sending…' : 'Send pass secret'}
          </button>
        </>
      )}
      {retrying && (
        <button type="button" onClick={stopSending}>
          Stop Sending
        </button>
      )}
      {view?.stage === 'proving' && <p className="muted">Pass secret received. The pass is being prepared.</p>}
      {status === 'ready' && <p className="muted">Ready. At the pickup, open this pass and show your pickup code.</p>}
      {(status === 'stale' || status === 'used') && (
        <>
          <p className="muted">
            {status === 'stale'
              ? "This pass no longer works because the children's plan changed. Ask the guardian for a new invite."
              : 'This pass has been used.'}
          </p>
          <button type="button" onClick={() => void remove()}>
            Remove from This Phone
          </button>
        </>
      )}

      {note && <p className="state-box">{note}</p>}
    </div>
  );
}