import { useState } from 'react';
import { checkGatePair, decodeHandoverQr, verifyGateEvidence, type GateReturn, type Hex } from '@proofpath/protocol';
import type { Actor } from '../api.js';
import type { DeviceSigner } from '../device/deviceKey.js';
import { useSecondsUntil } from '../enrol/KeySteps.js';
import { DevCopyCode, DevPasteCode } from '../handover/DevCodeTools.js';
import { useHold } from '../handover/useHold.js';
import { QrCode } from '../qr/QrCode.js';
import { QrScanner } from '../qr/QrScanner.js';
import { describeGateResult, explainGateError, submitGateClaim, type GateClaimResult } from './gateApi.js';
import { decodeGateList, isGateListCode, type GateList } from './gateLists.js';
import { makeGateOffer, newBatchId, type GatePhase, type SignedGateOffer } from './gateSigning.js';
import { RiderTicks, type TickRider } from './RiderTicks.js';

// The RECEIVER's side of a gate batch (gate staff at H2, the driver at H3):
// 1. tick the children this phone actually sees, and sign that headcount as
//    a gate offer (live for 30 seconds), shown as an offer code and a list code;
// 2. scan the giver's return code and list code, and check them;
// 3. send the whole batch to the coordinator.
// While an offer is open the page does not refresh, so this panel cannot
// vanish before this phone has scanned the giver's codes and kept the batch.

type Shown = { signed: SignedGateOffer; observed: Hex[] };
type GiverList = Extract<GateList, { kind: 'giver' }>;

type Status =
  | { kind: 'idle' }
  | { kind: 'committing' }
  | { kind: 'done'; result: GateClaimResult }
  | { kind: 'error'; message: string };

export function GateReceiverPanel({
  actor,
  signer,
  title,
  phase,
  tripId,
  schoolId,
  planVersion,
  riders,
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
  planVersion: number;
  /** Every child at this school on this trip: the batch roster. */
  riders: TickRider[];
  defaultTicked: Hex[];
  riderName: (riderId: string) => string;
  onDone: (result: GateClaimResult) => void;
  /** Called with true while an offer is open here, and false once it is done or closed. */
  onHold?: (on: boolean) => void;
}) {
  const roster = riders.map((r) => r.ref);
  const [ticked, setTicked] = useState<Set<Hex>>(() => new Set(defaultTicked));
  const [shown, setShown] = useState<Shown | null>(null);
  const [ret, setRet] = useState<{ ret: GateReturn; signature: Hex } | null>(null);
  const [giverList, setGiverList] = useState<GiverList | null>(null);
  const [scanning, setScanning] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [status, setStatus] = useState<Status>({ kind: 'idle' });
  const secondsLeft = useSecondsUntil(shown && status.kind === 'idle' ? shown.signed.offer.expiresAt : 0);
  useHold(onHold, shown !== null && status.kind !== 'done');

  function showOffer() {
    setNote(null);
    setRet(null);
    setGiverList(null);
    setStatus({ kind: 'idle' });
    const observed = roster.filter((r) => ticked.has(r));
    const signed = makeGateOffer(signer, { tripId, schoolId, phase, batchId: newBatchId(phase, schoolId), planVersion }, roster, observed);
    setShown({ signed, observed });
  }

  function startOver() {
    setShown(null);
    setRet(null);
    setGiverList(null);
    setNote(null);
    setScanning(false);
    setStatus({ kind: 'idle' });
  }

  async function finish(s: Shown, r: { ret: GateReturn; signature: Hex }, list: GiverList) {
    const evidence = {
      offer: s.signed.offer,
      receiverSignature: s.signed.signature,
      ret: r.ret,
      giverSignature: r.signature,
      roster,
      receiverObserved: s.observed,
      giverObserved: list.observed,
      parents: list.parents,
    };
    const verdict = verifyGateEvidence(evidence);
    if (!verdict.ok) {
      setStatus({ kind: 'error', message: `The other phone's batch did not check out: ${verdict.errors.join(', ')}` });
      return;
    }
    setStatus({ kind: 'committing' });
    try {
      const result = await submitGateClaim(actor, evidence);
      setStatus({ kind: 'done', result });
      onDone(result);
    } catch (e) {
      setStatus({ kind: 'error', message: explainGateError(e) });
    }
  }

  function onScan(text: string): boolean {
    if (!shown) return false;
    let nextRet = ret;
    let nextList = giverList;
    try {
      if (isGateListCode(text)) {
        const list = decodeGateList(text);
        if (list.kind !== 'giver') {
          setNote('That is a receiver list. Scan the list code on the other phone.');
          return false;
        }
        nextList = list;
        setGiverList(list);
      } else {
        const qr = decodeHandoverQr(text);
        if (qr.kind !== 'gate-return') {
          setNote(`That is a ${qr.kind} code. Scan the return code on the other phone.`);
          return false;
        }
        const verdict = checkGatePair(shown.signed.offer, shown.signed.signature, qr.ret, qr.signature);
        if (verdict.errors.includes('offer_digest_mismatch')) {
          setNote('That return answers a different offer. Scan the return for the offer shown here.');
          return false;
        }
        if (!verdict.ok) {
          setNote(`The return did not verify: ${verdict.errors.join(', ')}`);
          return false;
        }
        nextRet = { ret: qr.ret, signature: qr.signature };
        setRet(nextRet);
      }
    } catch (e) {
      setNote(e instanceof Error ? e.message : String(e));
      return false;
    }
    if (nextRet && nextList) {
      setNote(null);
      setScanning(false);
      void finish(shown, nextRet, nextList);
      return true;
    }
    setNote(nextRet ? 'Return code read. Now scan the list code.' : 'List code read. Now scan the return code.');
    return false;
  }

  return (
    <div className="check-row">
      <div className="check-top">
        <strong>{title}</strong>
        {shown && status.kind === 'idle' && (
          <span className={`badge ${secondsLeft > 0 ? 'badge-running' : 'badge-fail'}`}>
            {secondsLeft > 0 ? `${secondsLeft}s left` : 'Expired'}
          </span>
        )}
        {status.kind === 'done' && <span className="badge badge-pass">Batch Recorded</span>}
      </div>

      {!shown && (
        <>
          <RiderTicks title="Children I Can See Now" riders={riders} ticked={ticked} onChange={setTicked} />
          <button type="button" onClick={showOffer}>
            Sign My Headcount and Show Offer
          </button>
        </>
      )}

      {shown && status.kind === 'idle' && (
        <>
          <p className="muted">
            Batch {shown.signed.offer.scope.batchId} · I ticked {shown.observed.length} of {roster.length}. Let the other
            phone scan both codes.
          </p>
          {secondsLeft > 0 ? (
            <>
              <p>
                <strong>1. Offer Code</strong>
              </p>
              <QrCode text={shown.signed.qr} label="Signed Gate Offer" />
              <DevCopyCode text={shown.signed.qr} />
              <p>
                <strong>2. List Code</strong>
              </p>
              <QrCode text={shown.signed.listQr} label="Gate Headcount List" />
              <DevCopyCode text={shown.signed.listQr} />
            </>
          ) : (
            <p className="state-box">
              The offer expired. Nobody moves. If the other phone already confirmed, scan its codes below; otherwise make
              a new offer.
            </p>
          )}
          <div className="trip-actions">
            <button type="button" onClick={() => setScanning(true)} disabled={scanning}>
              Scan the Other Phone&apos;s Return and List
            </button>
            <button type="button" onClick={startOver}>
              Change Ticks / New Offer
            </button>
          </div>
          {scanning && (
            <QrScanner prompt="Scan the Return Code, Then the List Code" onScan={onScan} onCancel={() => setScanning(false)} />
          )}
          <DevPasteCode onCode={onScan} />
          {note && <p className="state-box">{note}</p>}
        </>
      )}

      {status.kind === 'committing' && <p className="state-box">Sending the batch to the coordinator…</p>}
      {status.kind === 'done' && <p className="state-box">{describeGateResult(status.result, riderName)}</p>}
      {status.kind === 'error' && (
        <>
          <p className="state-box state-error">{status.message}</p>
          <button type="button" onClick={startOver}>
            Start Again
          </button>
        </>
      )}
    </div>
  );
}