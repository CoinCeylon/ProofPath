import { useText } from '../ui/language.js';
import { useState } from 'react';
import { checkStopPair, decodeHandoverQr, QrError, type StopEvidence, type StopReturn } from '@proofpath/protocol';
import type { Actor } from '../api.js';
import type { DeviceSigner } from '../device/deviceKey.js';
import { fingerprint } from '../device/session.js';
import { useSecondsUntil } from '../enrol/KeySteps.js';
import { QrCode } from '../qr/QrCode.js';
import { QrScanner } from '../qr/QrScanner.js';
import { AppIcon } from '../ui/icons.js';
import { useAppMode } from '../ui/mode.js';
import { Button, CountdownStrip, HandoverStepBar } from '../ui/primitives.js';
import { commitStopHandover, explainCommitError, type CommitResult } from './coordinator.js';
import { DevCopyCode, DevPasteCode } from './DevCodeTools.js';
import type { SignedOffer } from './stopSigning.js';
import { useHold } from './useHold.js';

type Status =
  | { kind: 'idle' }
  | { kind: 'committing' }
  | { kind: 'done'; result: CommitResult }
  | { kind: 'error'; message: string };

export function ShowOfferPanel({
  actor,
  signer,
  title,
  makeOffer,
  childName,
  onCommitted,
  onHold,
  commit: commitPair = commitStopHandover,
  explainError = explainCommitError,
}: {
  actor: Actor;
  signer: DeviceSigner;
  title: string;
  makeOffer: (signer: DeviceSigner) => SignedOffer;
  childName: (childRef: string) => string;
  onCommitted: (result: CommitResult) => void;
  /** Called with true while an offer is open here, and false once it is done or closed. */
  onHold?: (on: boolean) => void;
  /** Sends the completed pair. Defaults to the normal handover commit. */
  commit?: (actor: Actor, evidence: StopEvidence) => Promise<CommitResult>;
  explainError?: (e: unknown) => string;
}) {
  const t = useText();
  const { isDev } = useAppMode();
  const [shown, setShown] = useState<SignedOffer | null>(null);
  const [totalSeconds, setTotalSeconds] = useState(30);
  const [scanning, setScanning] = useState(false);
  const [scanNote, setScanNote] = useState<string | null>(null);
  const [status, setStatus] = useState<Status>({ kind: 'idle' });
  const secondsLeft = useSecondsUntil(shown && status.kind === 'idle' ? shown.offer.expiresAt : 0);
  useHold(onHold, shown !== null && status.kind !== 'done');

  function close() {
    setShown(null);
    setScanning(false);
    setScanNote(null);
    setStatus({ kind: 'idle' });
  }

  function newOffer() {
    setScanNote(null);
    setStatus({ kind: 'idle' });
    setScanning(false);
    try {
      const next = makeOffer(signer);
      setTotalSeconds(Math.max(10, Math.ceil((next.offer.expiresAt - Date.now()) / 1000)));
      setShown(next);
    } catch (e) {
      setStatus({ kind: 'error', message: e instanceof Error ? e.message : String(e) });
    }
  }

  async function commit(offerSig: SignedOffer, ret: StopReturn, giverSignature: string) {
    setStatus({ kind: 'committing' });
    try {
      const result = await commitPair(actor, {
        offer: offerSig.offer,
        receiverSignature: offerSig.signature,
        ret,
        giverSignature,
      });
      setStatus({ kind: 'done', result });
      onCommitted(result);
    } catch (e) {
      setStatus({ kind: 'error', message: explainError(e) });
    }
  }

  function onScan(text: string): boolean {
    if (!shown) return false;
    let qr;
    try {
      qr = decodeHandoverQr(text);
    } catch (e) {
      setScanNote(e instanceof QrError || e instanceof Error ? e.message : String(e));
      return false;
    }
    if (qr.kind !== 'stop-return') {
      setScanNote(t('That is the wrong code. Scan the code on their phone.'));
      return false;
    }
    const verdict = checkStopPair(shown.offer, shown.signature, qr.ret, qr.signature);
    if (verdict.errors.includes('offer_digest_mismatch')) {
      setScanNote(t('That code is for a different handover. Scan the code on their phone.'));
      return false;
    }
    setScanning(false);
    if (!verdict.ok) {
      setStatus({ kind: 'error', message: t('Something did not match, so nothing was handed over. Show a new code.') });
      return true;
    }
    void commit(shown, qr.ret, qr.signature);
    return true;
  }

  const isOpen = shown !== null || status.kind !== 'idle';
  const stepState: 1 | 2 | 'done' = status.kind === 'done' ? 'done' : scanning ? 2 : 1;

  return (
    <div className={`handover-card ${isOpen ? 'handover-card-open' : ''}`.trim()}>
      {!shown && status.kind === 'idle' && (
        <>
          <span className="eyebrow">{title}</span>
          <Button size="full" variant="primary" onClick={newOffer}>
            <AppIcon name="handover" size={18} />
            {t("Show My Code")}
          </Button>
        </>
      )}

      {isOpen && (
        <>
          <div className="check-top">
            <strong>{title}</strong>
            {status.kind === 'idle' && (
              <Button size="compact" variant="secondary" onClick={close}>
                {t("Close")}
              </Button>
            )}
          </div>
          <HandoverStepBar step1={t("Show My Code")} step2={t("Scan Back")} current={stepState} />
        </>
      )}

      {shown && status.kind === 'idle' && (
        <>
          {secondsLeft > 0 && !scanning ? (
            <div className="qr-stage">
              <QrCode text={shown.qr} label={t("My Code")} reveal />
              <DevCopyCode text={shown.qr} />
            </div>
          ) : !scanning ? (
            <p className="state-box">
              {t("This code ran out of time, so nothing was handed over. If they already scanned it, scan their code below. If not, show a new code.")}
            </p>
          ) : null}

          <div className="handover-who">
            <span className="handover-who-label">{t("Handing Over")}</span>
            <span className="handover-who-names">
              {shown.offer.children.map((c) => childName(c.childRef)).join(', ')}
            </span>
          </div>

          {isDev && (
            <p className="muted">
              {shown.offer.event} at {shown.offer.stopId} · signed by <code>{fingerprint(signer.publicKey)}</code>
            </p>
          )}

          <CountdownStrip secondsLeft={secondsLeft} totalSeconds={totalSeconds} />

          {!scanning ? (
            <div className="btn-grid-2">
              <Button size="grid" variant="primary" onClick={() => setScanning(true)}>
                {t("Scan Their Code")}
              </Button>
              <Button size="grid" variant="secondary" onClick={newOffer}>
                {t("New Code")}
              </Button>
            </div>
          ) : (
            <QrScanner
              prompt={t("Point At The Code On Their Phone")}
              onScan={onScan}
              onCancel={() => setScanning(false)}
            />
          )}

          <DevPasteCode onCode={onScan} />
          {scanNote && <p className="state-box state-error">{t(scanNote)}</p>}
        </>
      )}

      {status.kind === 'committing' && <p className="state-box">{t("Saving…")}</p>}

      {status.kind === 'done' && (
        <div className="handover-success" role="status">
          <span className="handover-success-icon">
            <AppIcon name="check" size={18} />
          </span>
          <div className="handover-success-copy">
            <strong>{t("Handed Over")}</strong>
            <span>
              {t("Saved safely on this phone.")}
              {isDev && (
                <>
                  {' '}Receipt <code>{status.result.receiptHash.slice(0, 16)}…</code>
                  {status.result.idempotentReplay ? t(' (already sent by other phone)') : ''}.{' '}
                  {status.result.updatedRiders.map((r) => `${r.riderId} → ${r.currentHolder}`).join(', ')}
                </>
              )}
            </span>
          </div>
        </div>
      )}

      {status.kind === 'error' && (
        <>
          <p className="state-box state-error">{t(status.message)}</p>
          <div className="btn-grid-2">
            <Button size="grid" variant="primary" onClick={newOffer}>
              {t("Show A New Code")}
            </Button>
            <Button size="grid" variant="secondary" onClick={close}>
              {t("Close")}
            </Button>
          </div>
        </>
      )}
    </div>
  );
}
