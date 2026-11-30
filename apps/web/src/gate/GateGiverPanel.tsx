import { useState } from 'react';
import {
  checkOfferWindow,
  decodeHandoverQr,
  verifyGateEvidence,
  type GateOffer,
  type Hex,
  type ParentLink,
} from '@proofpath/protocol';
import type { Actor } from '../api.js';
import type { DeviceSigner } from '../device/deviceKey.js';
import { fingerprint } from '../device/session.js';
import { useSecondsUntil } from '../enrol/KeySteps.js';
import { DevCopyCode, DevPasteCode } from '../handover/DevCodeTools.js';
import { useHold } from '../handover/useHold.js';
import { QrCode } from '../qr/QrCode.js';
import { QrScanner } from '../qr/QrScanner.js';
import { describeGateResult, explainGateError, submitGateClaim, type GateClaimResult } from './gateApi.js';
import { decodeGateList, isGateListCode, listMatchesSigned } from './gateLists.js';
import { gateRoles, makeGateReturn, type GatePhase, type SignedGateReturn } from './gateSigning.js';
import { RiderTicks, type TickRider } from './RiderTicks.js';

// The GIVER's side of a gate batch (the driver at H2, gate staff at H3):
// 1. scan the receiver's offer code and list code; check the scope (including
//    the plan version of this batch), the window, and that the list is exactly
//    what the receiver signed;
// 2. tick the children this phone actually hands over (only children it holds
//    on this plan version can be ticked) and sign, binding each child's exact
//    parent receipt; then check the whole batch on this phone, and if it
//    fails, show no codes at all;
// 3. show the return code and list code, and send the batch to the coordinator.
//    The codes stay on screen, and the page does not refresh, until the giver
//    taps Finish, so the receiver can always scan them and keep the batch.
// Only children BOTH phones ticked move. The rest keep their holder.

type Status =
  | { kind: 'idle' }
  | { kind: 'committing' }
  | { kind: 'done'; result: GateClaimResult }
  | { kind: 'error'; message: string };

export function GateGiverPanel({
  actor,
  signer,
  title,
  phase,
  tripId,
  schoolId,
  planVersion,
  riders,
  parentFor,
  defaultTicked,
  riderName,
  onDone,
  onHold,
}: {
  actor: Actor;
  signer: DeviceSigner;
  title: string;
  phase: GatePhase;
  tripId: string;
  schoolId: string;
  /** The plan version this batch is for; the receiver's offer must be signed for the same version. */
  planVersion: number;
  /** Every child at this school on this trip; children this phone does not hold are disabled. */
  riders: TickRider[];
  /** The receipt that made this phone's side the child's holder, or null. */
  parentFor: (childRef: Hex) => Hex | null;
  defaultTicked: Hex[];
  riderName: (riderId: string) => string;
  onDone: (result: GateClaimResult) => void;
  /** Called with true while the return codes are on screen, and false when they are finished. */
  onHold?: (on: boolean) => void;
}) {
  const roster = riders.map((r) => r.ref);
  const nameOf = (ref: Hex) => riders.find((r) => r.ref === ref)?.name ?? `${ref.slice(0, 8)}…`;
  const [scanning, setScanning] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [offer, setOffer] = useState<{ offer: GateOffer; signature: Hex } | null>(null);
  const [receiverObserved, setReceiverObserved] = useState<Hex[] | null>(null);
  const [ticked, setTicked] = useState<Set<Hex>>(() => new Set(defaultTicked));
  const [signed, setSigned] = useState<SignedGateReturn | null>(null);
  const [status, setStatus] = useState<Status>({ kind: 'idle' });
  const ready = offer !== null && receiverObserved !== null;
  const secondsLeft = useSecondsUntil(ready && !signed ? offer.offer.expiresAt : 0);
  useHold(onHold, signed !== null);

  function startOver() {
    setOffer(null);
    setReceiverObserved(null);
    setSigned(null);
    setNote(null);
    setStatus({ kind: 'idle' });
    setScanning(true);
  }

  /** The other phone has scanned both codes: close them and let the page refresh. */
  function finish() {
    setOffer(null);
    setReceiverObserved(null);
    setSigned(null);
    setNote(null);
    setStatus({ kind: 'idle' });
    setScanning(false);
  }

  function onScan(text: string): boolean {
    let nextOffer = offer;
    let nextList = receiverObserved;
    try {
      if (isGateListCode(text)) {
        const list = decodeGateList(text);
        if (list.kind !== 'receiver') {
          setNote('That is a giver list. Scan the list code on the other phone.');
          return false;
        }
        nextList = list.observed;
        setReceiverObserved(list.observed);
      } else {
        const qr = decodeHandoverQr(text);
        if (qr.kind !== 'gate-offer') {
          setNote(`That is a ${qr.kind} code. Scan the offer code on the other phone.`);
          return false;
        }
        const o = qr.offer;
        if (o.scope.tripId !== tripId || o.scope.schoolId !== schoolId || o.scope.phase !== phase) {
          setNote(`That offer is for ${o.scope.phase} at ${o.scope.schoolId}; this step is ${phase} at ${schoolId}.`);
          return false;
        }
        if (o.scope.planVersion !== planVersion) {
          setNote(
            `That offer is for plan v${o.scope.planVersion}, but this batch is plan v${planVersion}. Scan it into the plan v${o.scope.planVersion} batch.`,
          );
          return false;
        }
        if (o.giverRole !== gateRoles(phase).giverRole || o.receiverKey === signer.publicKey) {
          setNote('That offer was not made for this phone to answer.');
          return false;
        }
        if (o.rosterSize !== roster.length) {
          setNote(`The other phone's roster has ${o.rosterSize} children; this phone has ${roster.length}. Refresh both.`);
          return false;
        }
        const windowError = checkOfferWindow(o, Date.now());
        if (windowError) {
          setNote(windowError === 'offer_expired' ? 'That offer has expired. Ask for a new one.' : `Offer rejected: ${windowError}.`);
          return false;
        }
        nextOffer = { offer: o, signature: qr.signature };
        setOffer(nextOffer);
      }
    } catch (e) {
      setNote(e instanceof Error ? e.message : String(e));
      return false;
    }
    if (nextOffer && nextList) {
      if (!listMatchesSigned(roster, nextList, nextOffer.offer)) {
        setReceiverObserved(null);
        setNote('That list is not the one the other phone signed. Scan its list code again.');
        return false;
      }
      setNote(null);
      setScanning(false);
      return true;
    }
    setNote(nextOffer ? 'Offer code read. Now scan the list code.' : 'List code read. Now scan the offer code.');
    return false;
  }

  async function confirm() {
    if (!offer || !receiverObserved) return;
    if (checkOfferWindow(offer.offer, Date.now())) {
      setStatus({ kind: 'error', message: 'The offer expired before you confirmed. Ask for a new one.' });
      return;
    }
    const observed = roster.filter((r) => ticked.has(r));
    const parents: ParentLink[] = [];
    for (const ref of observed) {
      const parent = parentFor(ref);
      if (!parent) {
        setStatus({ kind: 'error', message: `This phone does not hold ${nameOf(ref)}, so cannot hand them over.` });
        return;
      }
      parents.push({ childRef: ref, parentReceipt: parent });
    }
    const ret = makeGateReturn(signer, offer.offer, roster, observed, parents);
    const evidence = {
      offer: offer.offer,
      receiverSignature: offer.signature,
      ret: ret.ret,
      giverSignature: ret.signature,
      roster,
      receiverObserved,
      giverObserved: observed,
      parents,
    };
    // Check the whole signed batch on this phone BEFORE showing any code.
    const verdict = verifyGateEvidence(evidence);
    if (!verdict.ok) {
      setStatus({
        kind: 'error',
        message: `The batch did not check out on this phone (${verdict.errors.join(', ')}), so no codes were made. Ask for a new offer.`,
      });
      return;
    }
    setSigned(ret);
    setStatus({ kind: 'committing' });
    try {
      const result = await submitGateClaim(actor, evidence);
      setStatus({ kind: 'done', result });
      onDone(result);
    } catch (e) {
      setStatus({ kind: 'error', message: explainGateError(e) });
    }
  }

  const theirs = new Set(receiverObserved ?? []);
  const onlyTheirs = roster.filter((r) => theirs.has(r) && !ticked.has(r)).map(nameOf);
  const onlyMine = roster.filter((r) => ticked.has(r) && !theirs.has(r)).map(nameOf);

  return (
    <div className="check-row">
      <div className="check-top">
        <strong>{title}</strong>
        {ready && !signed && (
          <span className={`badge ${secondsLeft > 0 ? 'badge-running' : 'badge-fail'}`}>
            {secondsLeft > 0 ? `${secondsLeft}s left` : 'EXPIRED'}
          </span>
        )}
        {status.kind === 'done' && <span className="badge badge-pass">BATCH RECORDED</span>}
      </div>

      {!ready && !scanning && (
        <button type="button" onClick={startOver}>
          Scan the other phone&apos;s offer and list
        </button>
      )}
      {scanning && (
        <QrScanner prompt="Scan the offer code, then the list code" onScan={onScan} onCancel={() => setScanning(false)} />
      )}
      {!ready && <DevPasteCode onCode={onScan} />}
      {note && <p className="state-box">{note}</p>}

      {ready && !signed && (
        <>
          <p className="muted">
            Batch {offer.offer.scope.batchId} · signed by {offer.offer.receiverRole}{' '}
            <code>{fingerprint(offer.offer.receiverKey)}</code>, who ticked {offer.offer.observedCount} of{' '}
            {offer.offer.rosterSize}.
          </p>
          <RiderTicks title="Children I am handing over" riders={riders} ticked={ticked} onChange={setTicked} />
          {(onlyTheirs.length > 0 || onlyMine.length > 0) && (
            <p className="state-box">
              The lists differ. {onlyMine.length > 0 && `Only you ticked: ${onlyMine.join(', ')}. `}
              {onlyTheirs.length > 0 && `Only they ticked: ${onlyTheirs.join(', ')}. `}
              Those children will keep their current holder and a case will be opened. Check again before you sign.
            </p>
          )}
          <div className="trip-actions">
            <button type="button" onClick={() => void confirm()} disabled={secondsLeft === 0}>
              Sign my headcount and hand over
            </button>
            <button type="button" onClick={startOver}>
              Scan again
            </button>
          </div>
        </>
      )}

      {signed && (
        <>
          <p className="muted">
            Show both codes to the other phone. They do not expire, and they stay here until you tap Finish.
          </p>
          <p>
            <strong>1. Return code</strong>
          </p>
          <QrCode text={signed.qr} label="Signed gate return" />
          <DevCopyCode text={signed.qr} />
          <p>
            <strong>2. List code</strong>
          </p>
          <QrCode text={signed.listQr} label="Gate handover list" />
          <DevCopyCode text={signed.listQr} />
        </>
      )}

      {status.kind === 'committing' && <p className="state-box">Sending the batch to the coordinator…</p>}
      {status.kind === 'done' && <p className="state-box">{describeGateResult(status.result, riderName)}</p>}
      {status.kind === 'error' && (
        <>
          <p className="state-box state-error">{status.message}</p>
          {!signed && (
            <button type="button" onClick={startOver}>
              Scan a new offer
            </button>
          )}
        </>
      )}
      {signed && status.kind !== 'committing' && (
        <button type="button" onClick={finish}>
          Finish: the other phone has scanned both codes
        </button>
      )}
    </div>
  );
}