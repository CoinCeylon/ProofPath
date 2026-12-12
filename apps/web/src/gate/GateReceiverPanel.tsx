import { useState } from 'react';
import { checkGatePair, decodeHandoverQr, verifyGateEvidence, type GateReturn, type Hex } from '@proofpath/protocol';
import type { Actor } from '../api.js';
import type { DeviceSigner } from '../device/deviceKey.js';
import { useSecondsUntil } from '../enrol/KeySteps.js';
import { DevCopyCode, DevPasteCode } from '../handover/DevCodeTools.js';
import { useHold } from '../handover/useHold.js';
import { QrCode } from '../qr/QrCode.js';
import { QrScanner } from '../qr/QrScanner.js';
import { AppIcon } from '../ui/icons.js';
import { useAppMode } from '../ui/mode.js';
import { Button, CountdownStrip, HandoverStepBar } from '../ui/primitives.js';
import { describeGateResult, explainGateError, submitGateClaim, type GateClaimResult } from './gateApi.js';
import { decodeGateList, isGateListCode, type GateList } from './gateLists.js';
import { makeGateOffer, newBatchId, type GatePhase, type SignedGateOffer } from './gateSigning.js';
import { RiderTicks, type TickRider } from './RiderTicks.js';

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
  riders: TickRider[];
  defaultTicked: Hex[];
  riderName: (riderId: string) => string;
  onDone: (result: GateClaimResult) => void;
  onHold?: (on: boolean) => void;
}) {
  const { isDev } = useAppMode();
  const roster = riders.map((r) => r.ref);
  const [ticked, setTicked] = useState<Set<Hex>>(() => new Set(defaultTicked));
  const [shown, setShown] = useState<Shown | null>(null);
  const [totalSeconds, setTotalSeconds] = useState(30);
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
    const signed = makeGateOffer(
      signer,
      { tripId, schoolId, phase, batchId: newBatchId(phase, schoolId), planVersion },
      roster,
      observed,
    );
    setTotalSeconds(Math.max(10, Math.ceil((signed.offer.expiresAt - Date.now()) / 1000)));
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
      setStatus({ kind: 'error', message: 'Something did not match, so nothing was handed over. Start again.' });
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
          setNote('That is the wrong code. Scan the code on their phone.');
          return false;
        }
        nextList = list;
        setGiverList(list);
      } else {
        const qr = decodeHandoverQr(text);
        if (qr.kind !== 'gate-return') {
          setNote('That is the wrong code. Scan the code on their phone.');
          return false;
        }
        const verdict = checkGatePair(shown.signed.offer, shown.signed.signature, qr.ret, qr.signature);
        if (verdict.errors.includes('offer_digest_mismatch')) {
          setNote('That code is for a different handover. Scan the code on their phone.');
          return false;
        }
        if (!verdict.ok) {
          setNote('That code did not check out. Ask them to show it again.');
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
    setNote(nextRet ? 'Got the first code. Now scan the second one.' : 'Got the second code. Now scan the first one.');
    return false;
  }

  const stepState: 1 | 2 | 'done' = status.kind === 'done' ? 'done' : scanning ? 2 : 1;

  return (
    <div className="handover-card">
      <div className="check-top">
        <strong>{title}</strong>
      </div>

      {!shown && (
        <>
          <RiderTicks title="Children I Can See Now" riders={riders} ticked={ticked} onChange={setTicked} />
          <Button size="full" variant="primary" onClick={showOffer}>
            <AppIcon name="handover" size={18} />
            Confirm Count And Show Code
          </Button>
        </>
      )}

      {shown && status.kind === 'idle' && (
        <>
          <HandoverStepBar step1="Show My Codes" step2="Scan Their Codes" current={stepState} />

          <div className="handover-who">
            <span className="handover-who-label">Count Confirmed</span>
            <span className="handover-who-names">
              {shown.observed.length} Of {roster.length} Children Ticked
            </span>
          </div>

          {isDev && <p className="muted">Batch {shown.signed.offer.scope.batchId}</p>}

          <CountdownStrip secondsLeft={secondsLeft} totalSeconds={totalSeconds} />

          {secondsLeft > 0 && !scanning ? (
            <>
              <div className="qr-stage">
                <strong>1 · First Code</strong>
                <QrCode text={shown.signed.qr} label="Code 1" reveal />
                <DevCopyCode text={shown.signed.qr} />
              </div>
              <div className="qr-stage">
                <strong>2 · Second Code</strong>
                <QrCode text={shown.signed.listQr} label="Code 2" />
                <DevCopyCode text={shown.signed.listQr} />
              </div>
            </>
          ) : !scanning ? (
            <p className="state-box">
              The codes ran out of time, so nothing was handed over. If they already scanned them, scan their codes below.
              If not, start again.
            </p>
          ) : null}

          {!scanning ? (
            <div className="btn-grid-2">
              <Button size="grid" variant="primary" onClick={() => setScanning(true)}>
                Scan Their Codes
              </Button>
              <Button size="grid" variant="secondary" onClick={startOver}>
                Change Ticks
              </Button>
            </div>
          ) : (
            <QrScanner
              prompt="Scan Their First Code, Then The Second"
              onScan={onScan}
              onCancel={() => setScanning(false)}
            />
          )}

          <DevPasteCode onCode={onScan} />
          {note && <p className="state-box">{note}</p>}
        </>
      )}

      {status.kind === 'committing' && <p className="state-box">Saving…</p>}
      {status.kind === 'done' && (
        <div className="handover-success" role="status">
          <span className="handover-success-icon">
            <AppIcon name="check" size={18} />
          </span>
          <div className="handover-success-copy">
            <strong>Handed Over</strong>
            <span>{describeGateResult(status.result, riderName)}</span>
          </div>
        </div>
      )}
      {status.kind === 'error' && (
        <>
          <p className="state-box state-error">{status.message}</p>
          <Button size="full" variant="primary" onClick={startOver}>
            Start Again
          </Button>
        </>
      )}
    </div>
  );
}
