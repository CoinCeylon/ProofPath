import { useText } from '../ui/language.js';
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
import { AppIcon } from '../ui/icons.js';
import { useAppMode } from '../ui/mode.js';
import { Button, CountdownStrip, HandoverStepBar } from '../ui/primitives.js';
import { describeGateResult, explainGateError, submitGateClaim, type GateClaimResult } from './gateApi.js';
import { decodeGateList, isGateListCode, listMatchesSigned } from './gateLists.js';
import { gateRoles, makeGateReturn, type GatePhase, type SignedGateReturn } from './gateSigning.js';
import { RiderTicks, type TickRider } from './RiderTicks.js';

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
  planVersion: number;
  riders: TickRider[];
  parentFor: (childRef: Hex) => Hex | null;
  defaultTicked: Hex[];
  riderName: (riderId: string) => string;
  onDone: (result: GateClaimResult) => void;
  onHold?: (on: boolean) => void;
}) {
  const t = useText();
  const { isDev } = useAppMode();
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
          setNote(t('That is the wrong code. Scan the code on their phone.'));
          return false;
        }
        nextList = list.observed;
        setReceiverObserved(list.observed);
      } else {
        const qr = decodeHandoverQr(text);
        if (qr.kind !== 'gate-offer') {
          setNote(t('That is the wrong code. Scan the code on their phone.'));
          return false;
        }
        const o = qr.offer;
        if (o.scope.tripId !== tripId || o.scope.schoolId !== schoolId || o.scope.phase !== phase) {
          setNote(t('That code is for a different school or time of day.'));
          return false;
        }
        if (o.scope.planVersion !== planVersion) {
          setNote(t('That code is for a different group of children. Scan it in the other group.'));
          return false;
        }
        if (o.giverRole !== gateRoles(phase).giverRole || o.receiverKey === signer.publicKey) {
          setNote(t('That code is meant for a different phone.'));
          return false;
        }
        if (o.rosterSize !== roster.length) {
          setNote(t('The two phones have different lists of children. Refresh both phones.'));
          return false;
        }
        const windowError = checkOfferWindow(o, Date.now());
        if (windowError) {
          setNote(
            windowError === 'offer_expired'
              ? t('That code ran out of time. Ask them to show a new one.')
              : t('That code is not valid right now. Check both phones show the right time.'),
          );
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
        setNote(t('That list does not match. Scan their second code again.'));
        return false;
      }
      setNote(null);
      setScanning(false);
      return true;
    }
    setNote(nextOffer ? t('Got the first code. Now scan the second one.') : t('Got the second code. Now scan the first one.'));
    return false;
  }

  async function confirm() {
    if (!offer || !receiverObserved) return;
    if (checkOfferWindow(offer.offer, Date.now())) {
      setStatus({ kind: 'error', message: t('The code ran out of time. Ask them to show a new one.') });
      return;
    }
    const observed = roster.filter((r) => ticked.has(r));
    const parents: ParentLink[] = [];
    for (const ref of observed) {
      const parent = parentFor(ref);
      if (!parent) {
        setStatus({ kind: 'error', message: t`${nameOf(ref)} is not with you, so you cannot hand them over.` });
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
    const verdict = verifyGateEvidence(evidence);
    if (!verdict.ok) {
      setStatus({
        kind: 'error',
        message: t('Something did not match, so nothing was handed over. Ask them to show a new code.'),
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
  const isOpen = scanning || ready || signed !== null || status.kind !== 'idle';
  const stepState: 1 | 2 | 'done' = signed ? (status.kind === 'done' ? 'done' : 2) : ready ? 2 : 1;

  return (
    <div className="handover-card">
      <div className="check-top">
        <strong>{title}</strong>
        {isOpen && !signed && (
          <Button size="compact" variant="secondary" onClick={finish}>
            {t("Close")}
          </Button>
        )}
      </div>

      {isOpen && <HandoverStepBar step1={t("Scan Their Codes")} step2={t("Confirm & Show Back")} current={stepState} />}

      {!ready && !scanning && (
        <Button size="full" variant="primary" onClick={startOver}>
          <AppIcon name="camera" size={18} />
          {t("Scan Their Codes")}
        </Button>
      )}
      {scanning && (
        <QrScanner prompt={t("Scan Their First Code, Then The Second")} onScan={onScan} onCancel={() => setScanning(false)} />
      )}
      {!ready && <DevPasteCode onCode={onScan} />}
      {note && <p className="state-box">{t(note)}</p>}

      {ready && !signed && (
        <>
          <div className="handover-who">
            <span className="handover-who-label">{t("Other Phone Ticked")}</span>
            <span className="handover-who-names">
              {offer.offer.observedCount} {t("Of")} {offer.offer.rosterSize} {t("Children")}
            </span>
          </div>

          {isDev && (
            <p className="muted">
              Batch {offer.offer.scope.batchId} · signed by {offer.offer.receiverRole}{' '}
              <code>{fingerprint(offer.offer.receiverKey)}</code>
            </p>
          )}

          <CountdownStrip secondsLeft={secondsLeft} totalSeconds={30} />

          <RiderTicks title={t("Children I Am Handing Over")} riders={riders} ticked={ticked} onChange={setTicked} />

          {(onlyTheirs.length > 0 || onlyMine.length > 0) && (
            <p className="state-box state-error">
              {t("The lists differ.")} {onlyMine.length > 0 && t`Only you ticked: ${onlyMine.join(', ')}. `}
              {onlyTheirs.length > 0 && t`Only they ticked: ${onlyTheirs.join(', ')}. `}
              {t("If you confirm, those children stay where they are and the safeguarding team is told. Check again first.")}
            </p>
          )}

          <div className="btn-grid-2">
            <Button size="grid" variant="primary" onClick={() => void confirm()} disabled={secondsLeft === 0}>
              {t("Confirm Handover")}
            </Button>
            <Button size="grid" variant="secondary" onClick={startOver}>
              {t("Scan Again")}
            </Button>
          </div>
        </>
      )}

      {signed && (
        <>
          <p className="muted">{t("Now let them scan both codes. They stay here until you tap Done.")}</p>
          <div className="qr-stage">
            <strong>{t("1 · First Code")}</strong>
            <QrCode text={signed.qr} label={t("Code 1")} reveal />
            <DevCopyCode text={signed.qr} />
          </div>
          <div className="qr-stage">
            <strong>{t("2 · Second Code")}</strong>
            <QrCode text={signed.listQr} label={t("Code 2")} />
            <DevCopyCode text={signed.listQr} />
          </div>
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
            <span>{describeGateResult(status.result, riderName)}</span>
          </div>
        </div>
      )}
      {status.kind === 'error' && (
        <>
          <p className="state-box state-error">{t(status.message)}</p>
          {!signed && (
            <Button size="full" variant="primary" onClick={startOver}>
              {t("Scan A New Code")}
            </Button>
          )}
        </>
      )}
      {signed && status.kind !== 'committing' && (
        <Button size="full" variant="primary" onClick={finish}>
          {t("Done")}
        </Button>
      )}
    </div>
  );
}
