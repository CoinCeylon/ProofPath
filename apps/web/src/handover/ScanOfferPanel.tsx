import { useState } from 'react';
import { checkOfferWindow, decodeHandoverQr, QrError, type Role, type StopOffer } from '@proofpath/protocol';
import type { Actor } from '../api.js';
import type { DeviceSigner } from '../device/deviceKey.js';
import { fingerprint } from '../device/session.js';
import { useSecondsUntil } from '../enrol/KeySteps.js';
import { QrCode } from '../qr/QrCode.js';
import { QrScanner } from '../qr/QrScanner.js';
import { commitStopHandover, explainCommitError, type CommitResult } from './coordinator.js';
import { DevCopyCode, DevPasteCode } from './DevCodeTools.js';
import { makeStopReturn, type SignedReturn, type StopEvent } from './stopSigning.js';

// The GIVER's side of a stop handover (guardian at H1, driver at H4):
// 1. scan the receiver's signed offer QR and check it is the expected
//    handover, still live, and only for children this phone knows;
// 2. after the giver checks the children and taps Confirm, sign a return;
// 3. show the return as a QR for the receiver to scan, and send the pair to
//    the coordinator (the same pair sent by both phones gives one receipt).

type Scanned = { offer: StopOffer; signature: string };

type Status =
  | { kind: 'idle' }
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
}: {
  actor: Actor;
  signer: DeviceSigner;
  title: string;
  /** What this phone expects to give: the event, the trip, and its own role as giver. */
  expect: { event: StopEvent; tripId: string; giverRole: Role };
  /** The child's name if this phone may hand that child over, otherwise null. */
  childName: (childRef: string) => string | null;
  onCommitted: (result: CommitResult) => void;
}) {
  const [scanning, setScanning] = useState(false);
  const [scanNote, setScanNote] = useState<string | null>(null);
  const [scanned, setScanned] = useState<Scanned | null>(null);
  const [ret, setRet] = useState<SignedReturn | null>(null);
  const [status, setStatus] = useState<Status>({ kind: 'idle' });
  const secondsLeft = useSecondsUntil(scanned && !ret ? scanned.offer.expiresAt : 0);

  function reset() {
    setScanned(null);
    setRet(null);
    setStatus({ kind: 'idle' });
    setScanNote(null);
    setScanning(true);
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
      setScanNote(`That is a ${qr.kind} code. Scan the offer on the other phone.`);
      return false;
    }
    const o = qr.offer;
    if (o.event !== expect.event || o.tripId !== expect.tripId || o.giverRole !== expect.giverRole) {
      setScanNote(`That offer is for ${o.event} on ${o.tripId} with a ${o.giverRole} giving; this step is ${expect.event}.`);
      return false;
    }
    if (o.receiverKey === signer.publicKey) {
      setScanNote('That offer was made by this phone. Scan the other phone.');
      return false;
    }
    const windowError = checkOfferWindow(o, Date.now());
    if (windowError) {
      setScanNote(
        windowError === 'offer_expired'
          ? 'That offer has expired. Ask for a new one.'
          : `Offer rejected: ${windowError} (check both phones' clocks).`,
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
      setStatus({ kind: 'error', message: 'The offer expired before you confirmed. Scan a new offer.' });
      return;
    }
    const signed = makeStopReturn(signer, scanned.offer);
    setRet(signed);
    setStatus({ kind: 'committing' });
    try {
      const result = await commitStopHandover(actor, {
        offer: scanned.offer,
        receiverSignature: scanned.signature,
        ret: signed.ret,
        giverSignature: signed.signature,
      });
      setStatus({ kind: 'done', result });
      onCommitted(result);
    } catch (e) {
      setStatus({ kind: 'error', message: explainCommitError(e) });
    }
  }

  const names = scanned ? scanned.offer.children.map((c) => ({ ref: c.childRef, name: childName(c.childRef) })) : [];
  const unknown = names.filter((n) => n.name === null);

  return (
    <div className="check-row">
      <div className="check-top">
        <strong>{title}</strong>
        {scanned && !ret && (
          <span className={`badge ${secondsLeft > 0 ? 'badge-running' : 'badge-fail'}`}>
            {secondsLeft > 0 ? `${secondsLeft}s left` : 'EXPIRED'}
          </span>
        )}
        {status.kind === 'done' && <span className="badge badge-pass">CUSTODY MOVED</span>}
      </div>

      {!scanned && !scanning && (
        <button type="button" onClick={reset}>
          Scan the other phone&apos;s offer
        </button>
      )}
      {scanning && (
        <QrScanner prompt="Scan the offer on the other phone" onScan={onScan} onCancel={() => setScanning(false)} />
      )}
      {!scanned && <DevPasteCode onCode={onScan} />}
      {scanNote && <p className="state-box state-error">{scanNote}</p>}

      {scanned && !ret && (
        <>
          <ul className="phase-list">
            <li>
              <strong>{scanned.offer.event}</strong> at {scanned.offer.stopId} · plan v{scanned.offer.planVersion}
            </li>
            <li>
              Receiving: {scanned.offer.receiverRole} · key <code>{fingerprint(scanned.offer.receiverKey)}</code> ·
              signature verified
            </li>
            <li>Children: {names.map((n) => n.name ?? `unknown child ${n.ref.slice(0, 8)}…`).join(', ')}</li>
          </ul>
          {unknown.length > 0 ? (
            <p className="state-box state-error">
              The offer includes a child this phone cannot hand over. Do not confirm; ask for a new offer.
            </p>
          ) : (
            <p className="muted">Check these are exactly the children you are handing over, then confirm.</p>
          )}
          <div className="trip-actions">
            <button type="button" onClick={() => void confirm()} disabled={secondsLeft === 0 || unknown.length > 0}>
              Confirm handover and sign
            </button>
            <button type="button" onClick={reset}>
              Scan again
            </button>
          </div>
        </>
      )}

      {ret && (
        <>
          <p className="muted">Show this return to the other phone. It does not expire.</p>
          <QrCode text={ret.qr} label="Signed handover return" />
          <DevCopyCode text={ret.qr} />
        </>
      )}

      {status.kind === 'committing' && <p className="state-box">Sending the signed pair to the coordinator…</p>}
      {status.kind === 'done' && (
        <p className="state-box">
          Receipt <code>{status.result.receiptHash.slice(0, 16)}…</code>.{' '}
          {status.result.updatedRiders.map((r) => `${r.riderId} → ${r.currentHolder}`).join(', ')}
        </p>
      )}
      {status.kind === 'error' && (
        <>
          <p className="state-box state-error">{status.message}</p>
          <button type="button" onClick={reset}>
            Scan a new offer
          </button>
        </>
      )}
    </div>
  );
}