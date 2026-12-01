import { useCallback, useEffect, useState } from 'react';
import { WrongPinError } from '../device/pinEnvelope.js';
import { PinLockedError } from '../device/pinGuard.js';
import { useSecondsUntil } from '../enrol/KeySteps.js';
import { PinField } from '../enrol/PinField.js';
import { CoordinatorError } from '../registryApi.js';
import { removeCollectorEntry, unlockCollectorEntry, updateCollectorEntry, type CollectorEntry } from './collectorWallet.js';
import { explainPassError, fetchProofView, uploadWitness, type ProofView } from './passApi.js';

// One pass on the collector's phone (pass delivery, step 4, and the pass
// status for the pickup page). It checks the proof service every 15 seconds:
//
//   waiting for approval  the guardian has not approved yet
//   pending               approved; the plan is being confirmed on chain, or the
//                         pass secret still has to be sent (once, over HTTPS)
//   ready                 the pickup can happen
//   stale                 the children's plan changed; this pass will not work
//   used                  the pickup happened
//
// The pass secret is sent only when the collector enters the PIN and taps
// Send, and it is wiped from memory straight after.

const POLL_MS = 15_000;

type Live = { kind: 'checking' } | { kind: 'not_approved' } | { kind: 'view'; view: ProofView } | { kind: 'error'; message: string };

export function CollectorPassCard({ entry, onChange }: { entry: CollectorEntry; onChange: () => void }) {
  const [live, setLive] = useState<Live>({ kind: 'checking' });
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [lockedUntil, setLockedUntil] = useState(0);
  const lockSeconds = useSecondsUntil(lockedUntil);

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

  async function sendSecret() {
    setBusy(true);
    setNote(null);
    try {
      const open = await unlockCollectorEntry(entry.token, pin);
      try {
        const view = await uploadWitness(entry.bindingDigest, open.secret, open.secretKey);
        updateCollectorEntry(entry.token, { witnessSentAt: Date.now(), lastStatus: view.status });
        setLive({ kind: 'view', view });
        setNote(view.status === 'ready' ? 'The pass is ready for the pickup.' : 'Sent. The pass is being prepared.');
        onChange();
      } finally {
        open.lock();
      }
      setPin('');
    } catch (e) {
      if (e instanceof PinLockedError) setLockedUntil(e.lockedUntil);
      setNote(e instanceof WrongPinError ? 'Wrong PIN.' : explainPassError(e));
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    await removeCollectorEntry(entry.token);
    onChange();
  }

  const status = live.kind === 'view' ? live.view.status : null;
  const needsSecret = status === 'pending' && entry.witnessSentAt === undefined;
  const badge =
    status === 'ready'
      ? ['badge-pass', 'READY']
      : status === 'stale'
        ? ['badge-fail', 'STALE']
        : status === 'used'
          ? ['badge-idle', 'USED']
          : status === 'pending'
            ? ['badge-running', 'PENDING']
            : live.kind === 'not_approved'
              ? ['badge-idle', 'WAITING FOR GUARDIAN']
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
        {live.kind === 'view' && live.view.mode === 'local_adapter' && ' · proof service: local test mode'}
      </p>

      {live.kind === 'not_approved' && (
        <p className="muted">Waiting for the guardian to check you and approve the pass. This page checks again by itself.</p>
      )}
      {live.kind === 'error' && <p className="state-box state-error">{live.message}</p>}

      {needsSecret && (
        <>
          <p className="muted">
            The guardian approved this pass. Enter your PIN to send the pass secret to the proof service, once, over a
            secure connection. If the plan is still being confirmed, try again in a minute.
          </p>
          <PinField label="PIN" value={pin} onChange={setPin} autoComplete="current-password" />
          {lockSeconds > 0 && <p className="muted">Too many wrong PINs. Try again in {lockSeconds}s.</p>}
          <button type="button" disabled={busy || pin.length < 6 || lockSeconds > 0} onClick={() => void sendSecret()}>
            {busy ? 'Sending…' : 'Send pass secret'}
          </button>
        </>
      )}
      {status === 'pending' && !needsSecret && <p className="muted">Pass secret sent. The pass is being prepared.</p>}
      {status === 'ready' && <p className="muted">Ready. At the pickup, open this pass and show your pickup code.</p>}
      {(status === 'stale' || status === 'used') && (
        <>
          <p className="muted">
            {status === 'stale'
              ? "This pass no longer works because the children's plan changed. Ask the guardian for a new invite."
              : 'This pass has been used.'}
          </p>
          <button type="button" onClick={() => void remove()}>
            Remove from this phone
          </button>
        </>
      )}

      {note && <p className="state-box">{note}</p>}
    </div>
  );
}