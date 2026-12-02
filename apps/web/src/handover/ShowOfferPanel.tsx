import { useState } from 'react';
import { checkStopPair, decodeHandoverQr, QrError, type StopEvidence, type StopReturn } from '@proofpath/protocol';
import type { Actor } from '../api.js';
import type { DeviceSigner } from '../device/deviceKey.js';
import { fingerprint } from '../device/session.js';
import { useSecondsUntil } from '../enrol/KeySteps.js';
import { QrCode } from '../qr/QrCode.js';
import { QrScanner } from '../qr/QrScanner.js';
import { commitStopHandover, explainCommitError, type CommitResult } from './coordinator.js';
import { DevCopyCode, DevPasteCode } from './DevCodeTools.js';
import type { SignedOffer } from './stopSigning.js';
import { useHold } from './useHold.js';

// The RECEIVER's side of a stop handover (driver at H1, guardian at H4):
// 1. show a signed offer QR, live for 30 seconds;
// 2. scan the giver's signed return QR and check the pair;
// 3. send the pair to the coordinator, which moves custody.
// If nobody answers in time the offer simply expires and custody does not move.
// A collector's pickup passes its own `commit` (the pass redemption) instead
// of the normal handover commit.
// While an offer is open the page does not refresh, so this panel (and the
// way to scan the giver's return) cannot vanish before the pair is complete.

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
  const [shown, setShown] = useState<SignedOffer | null>(null);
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
      setShown(makeOffer(signer));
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
      setScanNote(`That is a ${qr.kind} code. Scan the return code on the other phone.`);
      return false;
    }
    const verdict = checkStopPair(shown.offer, shown.signature, qr.ret, qr.signature);
    if (verdict.errors.includes('offer_digest_mismatch')) {
      setScanNote('That return answers a different offer. Scan the return for the offer shown here.');
      return false;
    }
    setScanning(false);
    if (!verdict.ok) {
      setStatus({ kind: 'error', message: `The pair did not verify: ${verdict.errors.join(', ')}` });
      return true;
    }
    void commit(shown, qr.ret, qr.signature);
    return true;
  }

  return (
    <div className="check-row">
      <div className="check-top">
        <strong>{title}</strong>
        {shown && status.kind === 'idle' && (
          <span className={`badge ${secondsLeft > 0 ? 'badge-running' : 'badge-fail'}`}>
            {secondsLeft > 0 ? `${secondsLeft}s left` : 'EXPIRED'}
          </span>
        )}
        {status.kind === 'done' && <span className="badge badge-pass">CUSTODY MOVED</span>}
      </div>

      {!shown && (
        <button type="button" onClick={newOffer}>
          Show signed offer
        </button>
      )}

      {shown && status.kind === 'idle' && (
        <>
          <p className="muted">
            {shown.offer.event} at {shown.offer.stopId} · children:{' '}
            {shown.offer.children.map((c) => childName(c.childRef)).join(', ')} · signed by this phone{' '}
            <code>{fingerprint(signer.publicKey)}</code>
          </p>
          {secondsLeft > 0 ? (
            <>
              <QrCode text={shown.qr} label="Signed handover offer" />
              <DevCopyCode text={shown.qr} />
            </>
          ) : (
            <p className="state-box">
              The offer expired without an answer, so custody did not move. If the other phone already scanned it, scan
              its return code below; otherwise show a new offer.
            </p>
          )}
          <div className="trip-actions">
            <button type="button" onClick={() => setScanning(true)} disabled={scanning}>
              Scan the other phone&apos;s return
            </button>
            <button type="button" onClick={newOffer}>
              New offer
            </button>
            <button type="button" onClick={close}>
              Close
            </button>
          </div>
          {scanning && (
            <QrScanner
              prompt="Scan the return code on the other phone"
              onScan={onScan}
              onCancel={() => setScanning(false)}
            />
          )}
          <DevPasteCode onCode={onScan} />
          {scanNote && <p className="state-box state-error">{scanNote}</p>}
        </>
      )}

      {status.kind === 'committing' && <p className="state-box">Sending the signed pair to the coordinator…</p>}
      {status.kind === 'done' && (
        <p className="state-box">
          Receipt <code>{status.result.receiptHash.slice(0, 16)}…</code>
          {status.result.idempotentReplay ? ' (the other phone had already sent it)' : ''}.{' '}
          {status.result.updatedRiders.map((r) => `${r.riderId} → ${r.currentHolder}`).join(', ')}
        </p>
      )}
      {status.kind === 'error' && (
        <>
          <p className="state-box state-error">{status.message}</p>
          <div className="trip-actions">
            <button type="button" onClick={newOffer}>
              Show a new offer
            </button>
            <button type="button" onClick={close}>
              Close
            </button>
          </div>
        </>
      )}
    </div>
  );
}