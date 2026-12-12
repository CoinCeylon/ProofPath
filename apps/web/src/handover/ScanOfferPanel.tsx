import { useText } from '../ui/language.js';
import { useState } from 'react';
import {
  checkOfferWindow,
  checkStopPair,
  decodeHandoverQr,
  DOMAINS,
  encodeStopOffer,
  fromHex,
  QrError,
  verify,
  type Role,
  type StopEvidence,
  type StopOffer,
} from '@proofpath/protocol';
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
import { makeStopReturn, type SignedReturn, type StopEvent } from './stopSigning.js';
import { useHold } from './useHold.js';

type Scanned = { offer: StopOffer; signature: string };

export interface Prepared {
  commit: (actor: Actor, evidence: StopEvidence) => Promise<CommitResult>;
  note: string;
}

function offerSignatureOk(offer: StopOffer, signature: string): boolean {
  try {
    return verify(DOMAINS.stopOffer, encodeStopOffer(offer), fromHex(signature), fromHex(offer.receiverKey));
  } catch {
    return false;
  }
}

type Status =
  | { kind: 'idle' }
  | { kind: 'checking' }
  | { kind: 'committing' }
  | { kind: 'done'; result: CommitResult }
  | { kind: 'error'; message: string };

export function ScanOfferPanel({
  actor,
  signer,
  title,
  expect,
  childName,
  onCommitted,
  onHold,
  prepare,
  explainError = explainCommitError,
}: {
  actor: Actor;
  signer: DeviceSigner;
  title: string;
  expect: { event: StopEvent; tripId: string; giverRole: Role };
  childName: (childRef: string) => string | null;
  onCommitted: (result: CommitResult) => void;
  onHold?: (on: boolean) => void;
  prepare?: (offer: StopOffer) => Promise<Prepared>;
  explainError?: (e: unknown) => string;
}) {
  const t = useText();
  const { isDev } = useAppMode();
  const [scanning, setScanning] = useState(false);
  const [scanNote, setScanNote] = useState<string | null>(null);
  const [scanned, setScanned] = useState<Scanned | null>(null);
  const [ret, setRet] = useState<SignedReturn | null>(null);
  const [status, setStatus] = useState<Status>({ kind: 'idle' });
  const [prepNote, setPrepNote] = useState<string | null>(null);
  const secondsLeft = useSecondsUntil(scanned && !ret ? scanned.offer.expiresAt : 0);
  useHold(onHold, ret !== null);

  function reset() {
    setScanned(null);
    setRet(null);
    setStatus({ kind: 'idle' });
    setScanNote(null);
    setPrepNote(null);
    setScanning(true);
  }

  function finish() {
    setScanned(null);
    setRet(null);
    setStatus({ kind: 'idle' });
    setScanNote(null);
    setPrepNote(null);
    setScanning(false);
  }

  function onScan(text: string): boolean {
    let qr;
    try {
      qr = decodeHandoverQr(text);
    } catch (e) {
      setScanNote(e instanceof QrError || e instanceof Error ? e.message : String(e));
      return false;
    }
    if (qr.kind !== 'stop-offer') {
      setScanNote(t('That is the wrong code. Scan the code on the other phone.'));
      return false;
    }
    const o = qr.offer;
    if (o.event !== expect.event || o.tripId !== expect.tripId || o.giverRole !== expect.giverRole) {
      setScanNote(t('That code is for a different handover. Ask them to check their screen.'));
      return false;
    }
    if (o.receiverRole === 'collector' && !prepare) {
      setScanNote(t("That is a collector's pickup code. Use the collector pickup section instead."));
      return false;
    }
    if (o.receiverKey === signer.publicKey) {
      setScanNote(t('That code was made by this phone. Scan the other phone.'));
      return false;
    }
    if (!offerSignatureOk(o, qr.signature)) {
      setScanNote(t('That code did not check out. Do not hand over; ask for a new code.'));
      return false;
    }
    const windowError = checkOfferWindow(o, Date.now());
    if (windowError) {
      setScanNote(
        windowError === 'offer_expired'
          ? t('That code ran out of time. Ask them to show a new one.')
          : t('That code is not valid right now. Check both phones show the right time.'),
      );
      return false;
    }
    setScanned({ offer: o, signature: qr.signature });
    setScanNote(null);
    setScanning(false);
    return true;
  }

  async function confirm() {
    if (!scanned) return;
    if (checkOfferWindow(scanned.offer, Date.now())) {
      setStatus({ kind: 'error', message: t('The code ran out of time. Scan a new one.') });
      return;
    }
    let send: Prepared['commit'] = commitStopHandover;
    if (prepare) {
      setStatus({ kind: 'checking' });
      try {
        const prepared = await prepare(scanned.offer);
        send = prepared.commit;
        setPrepNote(prepared.note);
      } catch (e) {
        setStatus({ kind: 'error', message: explainError(e) });
        return;
      }
      if (checkOfferWindow(scanned.offer, Date.now())) {
        setStatus({ kind: 'error', message: t('The code ran out of time. Scan a new one.') });
        return;
      }
    }
    const signed = makeStopReturn(signer, scanned.offer);
    const verdict = checkStopPair(scanned.offer, scanned.signature, signed.ret, signed.signature);
    if (!verdict.ok) {
      setStatus({
        kind: 'error',
        message: t('Something did not match, so nothing was handed over. Ask them to show a new code.'),
      });
      return;
    }
    setRet(signed);
    setStatus({ kind: 'committing' });
    try {
      const result = await send(actor, {
        offer: scanned.offer,
        receiverSignature: scanned.signature,
        ret: signed.ret,
        giverSignature: signed.signature,
      });
      setStatus({ kind: 'done', result });
      onCommitted(result);
    } catch (e) {
      setStatus({ kind: 'error', message: explainError(e) });
    }
  }

  const names = scanned ? scanned.offer.children.map((c) => ({ ref: c.childRef, name: childName(c.childRef) })) : [];
  const unknown = names.filter((n) => n.name === null);
  const isOpen = scanning || scanned !== null || ret !== null || status.kind !== 'idle';
  const stepState: 1 | 2 | 'done' = ret ? (status.kind === 'done' ? 'done' : 2) : scanned ? 2 : 1;

  return (
    <div className={`handover-card ${isOpen ? 'handover-card-open' : ''}`.trim()}>
      {!isOpen && (
        <>
          <span className="eyebrow">{title}</span>
          <Button size="full" variant="primary" onClick={reset}>
            <AppIcon name="camera" size={18} />
            {t("Scan Their Code")}
          </Button>
        </>
      )}

      {isOpen && (
        <>
          <div className="check-top">
            <strong>{title}</strong>
            {!ret && (
              <Button size="compact" variant="secondary" onClick={finish}>
                {t("Close")}
              </Button>
            )}
          </div>
          <HandoverStepBar step1={t("Scan Their Code")} step2={t("Show Code Back")} current={stepState} />
        </>
      )}

      {scanning && (
        <QrScanner prompt={t("Point At The Code On Their Phone")} onScan={onScan} onCancel={() => setScanning(false)} />
      )}
      {!scanned && <DevPasteCode onCode={onScan} />}
      {scanNote && <p className="state-box state-error">{t(scanNote)}</p>}

      {scanned && !ret && (
        <>
          <div className="handover-who">
            <span className="handover-who-label">{t("Check Children")}</span>
            <span className="handover-who-names">{names.map((n) => n.name ?? t('Unknown Child')).join(', ')}</span>
          </div>

          {isDev && (
            <p className="muted">
              {scanned.offer.event} at {scanned.offer.stopId} · plan v{scanned.offer.planVersion} · receiver{' '}
              {scanned.offer.receiverRole} · key <code>{fingerprint(scanned.offer.receiverKey)}</code> {t("· verified")}
            </p>
          )}

          <CountdownStrip secondsLeft={secondsLeft} totalSeconds={30} />

          {unknown.length > 0 ? (
            <p className="state-box state-error">
              {t("This code has a child who is not with you. Do not confirm. Ask for a new code.")}
            </p>
          ) : (
            <p className="muted">{t("Check these are the right children, then confirm.")}</p>
          )}

          <div className="btn-grid-2">
            <Button
              size="grid"
              variant="primary"
              onClick={() => void confirm()}
              disabled={secondsLeft === 0 || unknown.length > 0 || status.kind === 'checking'}
            >
              {t("Confirm Handover")}
            </Button>
            <Button size="grid" variant="secondary" onClick={reset}>
              {t("Scan Again")}
            </Button>
          </div>
        </>
      )}

      {ret && (
        <>
          <p className="muted">{t("Now let them scan this code. It stays here until you tap Done.")}</p>
          <div className="qr-stage">
            <QrCode text={ret.qr} label={t("Handover Code")} reveal />
            <DevCopyCode text={ret.qr} />
          </div>
        </>
      )}

      {status.kind === 'checking' && <p className="state-box">{t("Checking the pass…")}</p>}
      {prepNote && ret && <p className="state-box">{prepNote}</p>}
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
                  {' '}Receipt <code>{status.result.receiptHash.slice(0, 16)}…</code>.{' '}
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
          {!ret && (
            <Button size="full" variant="primary" onClick={reset}>
              {t("Scan A New Code")}
            </Button>
          )}
        </>
      )}

      {ret && status.kind !== 'committing' && (
        <Button size="full" variant="primary" onClick={finish}>
          {t("Done")}
        </Button>
      )}
    </div>
  );
}
