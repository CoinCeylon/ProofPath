import { useText } from '../ui/language.js';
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
import { useAppMode } from '../ui/mode.js';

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
  const t = useText();
  const { isDev } = useAppMode();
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
      setNote(view.status === 'ready' ? t('The pass is ready for the pickup.') : t('Getting your pass ready.'));
      onChange();
    } catch (e) {
      if (e instanceof CoordinatorError && e.code === 'pass_pending' && n < MAX_TRIES) {
        setRetrying(true);
        setNote(t('Still getting ready. Trying again by itself. Keep this page open.'));
        timerRef.current = window.setTimeout(() => void attempt(open, n + 1), RETRY_MS);
        return;
      }
      stopSending();
      if (e instanceof CoordinatorError && (e.code === 'pass_proving' || e.code === 'pass_ready')) {
        // An earlier send got through; nothing more to send.
        updateCollectorEntry(entry.token, { witnessSentAt: Date.now() });
        setNote(t('Getting your pass ready.'));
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
      setNote(e instanceof WrongPinError ? t('Wrong PIN.') : explainPassError(e));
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
      ? ['badge-pass', t('Ready')]
      : status === 'stale'
        ? ['badge-fail', t('Out Of Date')]
        : status === 'used'
          ? ['badge-idle', t('Used')]
          : status === 'pending'
            ? ['badge-running', t('Getting Ready')]
            : live.kind === 'not_approved'
              ? ['badge-idle', t('Waiting For Parent')]
              : ['badge-idle', '…'];

  return (
    <div className="check-row">
      <div className="check-top">
        <strong>
          {t("Pickup ·")} {entry.link.childRefs.length === 1 ? t`${entry.link.childRefs.length} Child` : t`${entry.link.childRefs.length} Children`} ·{' '}
          {entry.link.location === 'school_gate' ? t`School Gate ${entry.link.stopId.slice(5)}` : t('Home Stop')}
        </strong>
        <span className={`badge ${badge[0]}`}>{badge[1]}</span>
      </div>
      <p className="muted">
        Match code <strong>{entry.fingerprint ?? '—'}</strong>
        {isDev && ` · Trip ${entry.link.tripId} · plan v${entry.link.planVersion}`}
        {isDev && view?.mode === 'local_adapter' && ' · proof service: local test mode'}
      </p>

      {fingerprintMismatch && (
        <p className="state-box state-error">
          {t("Something does not match on this pass. Do not use it. Ask the parent for a new invite.")}
        </p>
      )}
      {live.kind === 'not_approved' && (
        <p className="muted">{t("Waiting for the parent to approve. This page checks by itself.")}</p>
      )}
      {live.kind === 'error' && <p className="state-box state-error">{live.message}</p>}

      {planConfirming && (
        <p className="muted">
          {t("Approved. Getting your pass ready. This can take a little while. You will be asked for your PIN.")}
        </p>
      )}
      {takesSecret && !fingerprintMismatch && !retrying && (
        <>
          <p className="muted">
            {t("Almost ready. Enter your PIN to finish your pass.")}
          </p>
          <PinField label="PIN" value={pin} onChange={setPin} autoComplete="current-password" />
          {lockSeconds > 0 && <p className="muted">{t("Too many wrong PINs. Try again in")} {lockSeconds} {t("seconds.")}</p>}
          <button type="button" disabled={busy || pin.length < 6 || lockSeconds > 0} onClick={() => void sendSecret()}>
            {busy ? t('Finishing…') : t('Finish Pass')}
          </button>
        </>
      )}
      {retrying && (
        <button type="button" onClick={stopSending}>
          {t("Stop Sending")}
        </button>
      )}
      {view?.stage === 'proving' && <p className="muted">{t("Getting your pass ready.")}</p>}
      {status === 'ready' && <p className="muted">{t("Ready. At the pickup, open this pass and show your code.")}</p>}
      {(status === 'stale' || status === 'used') && (
        <>
          <p className="muted">
            {status === 'stale'
              ? t("This pass no longer works because the children's plan changed. Ask the guardian for a new invite.")
              : t('This pass has been used.')}
          </p>
          <button type="button" onClick={() => void remove()}>
            {t("Remove from This Phone")}
          </button>
        </>
      )}

      {note && <p className="state-box">{t(note)}</p>}
    </div>
  );
}