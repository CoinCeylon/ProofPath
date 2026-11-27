import { useEffect, useMemo, useState } from 'react';
import {
  checkGatePair,
  checkOfferWindow,
  checkStopPair,
  decodeHandoverQr,
  encodeHandoverQr,
  fromHex,
  gateReturnFor,
  newNonce,
  observedSet,
  offerWindow,
  parentMap,
  QrError,
  signGateOffer,
  signGateReturn,
  signStopOffer,
  signStopReturn,
  stopReturnFor,
  type GateEvidence,
  type GateOffer,
  type GatePairVerdict,
  type GateReturn,
  type Hex,
  type StopEvidence,
  type StopOffer,
  type StopReturn,
  type StopVerdict,
} from '@proofpath/protocol';
import examplesJson from '@proofpath/fixtures/examples.json';
import keysJson from '@proofpath/fixtures/keys.json';
import { QrCode } from './qr/QrCode.js';
import { QrScanner } from './qr/QrScanner.js';

// Two-device test of the offer and return QR codes, using the signed fixture
// examples as templates and the fixture TEST keys to sign. Each run makes a
// fresh nonce and 30-second window, so the codes are live, not replayed.
// Real duty pages sign with the phone's PIN-locked device key instead.

interface Example {
  name: string;
  description: string;
  chain: boolean;
  kind: 'stop' | 'gate' | 'release';
  evidence: StopEvidence | GateEvidence;
}
interface FixtureKey {
  actorId: string;
  role: string;
  publicKeyHex: Hex;
  secretKeyHex: Hex;
}

const EXAMPLES = (examplesJson as unknown as { examples: Example[] }).examples.filter(
  (e) => e.chain && (e.kind === 'stop' || e.kind === 'gate'),
);
const CHILD_LABELS = new Map(
  Object.entries((examplesJson as unknown as { children: Record<string, Hex> }).children).map(([id, ref]) => [ref, id]),
);
const KEYS = (keysJson as unknown as { actors: FixtureKey[] }).actors;

const keyFor = (publicKey: Hex) => KEYS.find((k) => k.publicKeyHex === publicKey);
const childLabel = (ref: Hex) => CHILD_LABELS.get(ref) ?? `${ref.slice(0, 8)}…`;
const keyLabel = (publicKey: Hex) => keyFor(publicKey)?.actorId ?? `unknown key ${publicKey.slice(0, 8)}…`;

function secretFor(publicKey: Hex): Uint8Array {
  const k = keyFor(publicKey);
  if (!k) throw new Error(`No fixture key for ${publicKey.slice(0, 8)}…`);
  return fromHex(k.secretKeyHex);
}

type Side = 'receiver' | 'giver';

type Shown =
  | { kind: 'stop'; offer: StopOffer; signature: Hex; text: string }
  | { kind: 'gate'; offer: GateOffer; signature: Hex; text: string };

type Result =
  | { kind: 'stop'; verdict: StopVerdict }
  | { kind: 'gate'; verdict: GatePairVerdict };

type Scanned =
  | { kind: 'stop'; offer: StopOffer; signature: Hex }
  | { kind: 'gate'; offer: GateOffer; signature: Hex };

function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const t = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(t);
  }, [active]);
  return now;
}

function describeQrError(e: unknown): string {
  if (e instanceof QrError) return e.message;
  return e instanceof Error ? e.message : String(e);
}

export function HandoverTest() {
  const [exampleName, setExampleName] = useState(EXAMPLES[0]?.name ?? '');
  const [side, setSide] = useState<Side | null>(null);
  const example = EXAMPLES.find((e) => e.name === exampleName);

  if (!example) return <section className="card">No fixture examples found.</section>;

  const ev = example.evidence;
  const receiverKey = ev.offer.receiverKey;
  const giverKey = ev.ret.giverKey;
  const offer = ev.offer as StopOffer | GateOffer;

  return (
    <section className="card">
      <h2>QR Handover Test</h2>
      <p className="muted">
        Two devices, one handover. Pick the same example on both, then choose one side on each. Signs with the
        fixture <strong>test keys</strong>, never real ones.
      </p>

      {side === null ? (
        <>
          <label className="field">
            <span>Example</span>
            <select value={exampleName} onChange={(e) => setExampleName(e.target.value)}>
              {EXAMPLES.map((e) => (
                <option key={e.name} value={e.name}>
                  {e.name}
                </option>
              ))}
            </select>
          </label>
          <p className="muted">{example.description}</p>
          <div className="actor-grid">
            <button type="button" className="actor-btn" onClick={() => setSide('receiver')}>
              <strong>This device receives</strong>
              <span className="muted">
                {offer.receiverRole} · {keyLabel(receiverKey)} · shows the offer
              </span>
            </button>
            <button type="button" className="actor-btn" onClick={() => setSide('giver')}>
              <strong>This device gives</strong>
              <span className="muted">
                {offer.giverRole} · {keyLabel(giverKey)} · scans the offer
              </span>
            </button>
          </div>
        </>
      ) : (
        <>
          <p>
            <strong>{example.name}</strong> · this device is the <strong>{side}</strong> (
            {side === 'receiver' ? keyLabel(receiverKey) : keyLabel(giverKey)}){' '}
            <button type="button" onClick={() => setSide(null)}>
              Start over
            </button>
          </p>
          {side === 'receiver' ? (
            <ReceiverSide key={example.name} example={example} />
          ) : (
            <GiverSide key={example.name} example={example} />
          )}
        </>
      )}
    </section>
  );
}

// ---------------------------------------------------------------- receiver

function ReceiverSide({ example }: { example: Example }) {
  const isGate = example.kind === 'gate';
  const roster = isGate ? (example.evidence as GateEvidence).roster : [];
  const [ticked, setTicked] = useState<Set<Hex>>(() => new Set(roster));
  const [shown, setShown] = useState<Shown | null>(null);
  const [scanning, setScanning] = useState(false);
  const [scanNote, setScanNote] = useState<string | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const now = useNow(shown !== null && result === null);

  function showOffer() {
    const t = Date.now();
    const template = example.evidence.offer;
    setResult(null);
    setScanNote(null);
    if (isGate) {
      const g = template as GateOffer;
      const offer: GateOffer = { ...g, ...observedSet(roster, [...ticked]), nonce: newNonce(), ...offerWindow(t) };
      const signature = signGateOffer(offer, secretFor(offer.receiverKey));
      setShown({ kind: 'gate', offer, signature, text: encodeHandoverQr({ kind: 'gate-offer', offer, signature }) });
    } else {
      const offer: StopOffer = { ...(template as StopOffer), nonce: newNonce(), ...offerWindow(t) };
      const signature = signStopOffer(offer, secretFor(offer.receiverKey));
      setShown({ kind: 'stop', offer, signature, text: encodeHandoverQr({ kind: 'stop-offer', offer, signature }) });
    }
  }

  function onScan(text: string): boolean {
    if (!shown) return false;
    let qr;
    try {
      qr = decodeHandoverQr(text);
    } catch (e) {
      setScanNote(describeQrError(e));
      return false;
    }
    if (shown.kind === 'stop' && qr.kind === 'stop-return') {
      const verdict = checkStopPair(shown.offer, shown.signature, qr.ret, qr.signature);
      if (verdict.errors.includes('offer_digest_mismatch')) {
        setScanNote('That return answers a different offer. Scan the return for the offer shown here.');
        return false;
      }
      setResult({ kind: 'stop', verdict });
    } else if (shown.kind === 'gate' && qr.kind === 'gate-return') {
      const verdict = checkGatePair(shown.offer, shown.signature, qr.ret, qr.signature);
      if (verdict.errors.includes('offer_digest_mismatch')) {
        setScanNote('That return answers a different offer. Scan the return for the offer shown here.');
        return false;
      }
      setResult({ kind: 'gate', verdict });
    } else {
      setScanNote(`That is a ${qr.kind} code; waiting for the ${shown.kind}-return.`);
      return false;
    }
    setScanning(false);
    return true;
  }

  const secondsLeft = shown ? Math.max(0, Math.ceil((shown.offer.expiresAt - now) / 1000)) : 0;

  return (
    <div className="check-list">
      {isGate && !shown && (
        <RiderChecklist
          title="Riders this device observed"
          roster={roster}
          ticked={ticked}
          onChange={setTicked}
        />
      )}

      {!shown && (
        <button type="button" onClick={showOffer}>
          Show signed offer
        </button>
      )}

      {shown && !result && (
        <div className="check-row">
          <div className="check-top">
            <strong>1. Offer for the giver to scan</strong>
            <span className={`badge ${secondsLeft > 0 ? 'badge-running' : 'badge-fail'}`}>
              {secondsLeft > 0 ? `${secondsLeft}s left` : 'EXPIRED'}
            </span>
          </div>
          {secondsLeft > 0 ? (
            <QrCode text={shown.text} label="Signed handover offer" />
          ) : (
            <p className="muted">
              The offer expired. A giver who scanned it in time can still show you the return; otherwise show a new one.
            </p>
          )}
          <p className="muted">
            {shown.text.length} characters · nonce {shown.offer.nonce.slice(0, 8)}…
            {shown.kind === 'gate' && ` · observed ${shown.offer.observedCount} of ${shown.offer.rosterSize}`}
          </p>
          <div className="trip-actions">
            <button type="button" onClick={() => setScanning(true)} disabled={scanning}>
              2. Scan the giver&apos;s return
            </button>
            <button type="button" onClick={showOffer}>
              New offer
            </button>
          </div>
          {scanning && (
            <QrScanner prompt="Scan the return code on the giver's screen" onScan={onScan} onCancel={() => setScanning(false)} />
          )}
          {scanNote && <p className="state-box state-error">{scanNote}</p>}
        </div>
      )}

      {result && <ResultBox result={result} onAgain={showOffer} />}
    </div>
  );
}

// ---------------------------------------------------------------- giver

function GiverSide({ example }: { example: Example }) {
  const isGate = example.kind === 'gate';
  const giverKey = example.evidence.ret.giverKey;
  const roster = isGate ? (example.evidence as GateEvidence).roster : [];
  const [ticked, setTicked] = useState<Set<Hex>>(() => new Set(roster));
  const [scanning, setScanning] = useState(true);
  const [scanNote, setScanNote] = useState<string | null>(null);
  const [scanned, setScanned] = useState<Scanned | null>(null);
  const [ret, setRet] = useState<{ text: string; result: Result } | null>(null);
  const [confirmError, setConfirmError] = useState<string | null>(null);
  const now = useNow(scanned !== null && ret === null);

  function onScan(text: string): boolean {
    let qr;
    try {
      qr = decodeHandoverQr(text);
    } catch (e) {
      setScanNote(describeQrError(e));
      return false;
    }
    const want = isGate ? 'gate-offer' : 'stop-offer';
    if (qr.kind !== want) {
      setScanNote(`That is a ${qr.kind} code; this side scans a ${want}.`);
      return false;
    }
    const windowError = checkOfferWindow(qr.offer, Date.now());
    if (windowError) {
      setScanNote(
        windowError === 'offer_expired'
          ? 'That offer has expired. Ask the receiver to show a new one.'
          : `Offer rejected: ${windowError} (check both devices' clocks).`,
      );
      return false;
    }
    setScanned(qr.kind === 'stop-offer' ? { kind: 'stop', offer: qr.offer, signature: qr.signature } : { kind: 'gate', offer: qr.offer, signature: qr.signature });
    setScanNote(null);
    setScanning(false);
    return true;
  }

  function confirm() {
    if (!scanned) return;
    const t = Date.now();
    if (checkOfferWindow(scanned.offer, t)) {
      setConfirmError('The offer expired before you confirmed. Scan a new offer.');
      return;
    }
    const secret = secretFor(giverKey);
    if (scanned.kind === 'stop') {
      const r: StopReturn = stopReturnFor(scanned.offer, giverKey, t);
      const signature = signStopReturn(r, secret);
      setRet({
        text: encodeHandoverQr({ kind: 'stop-return', ret: r, signature }),
        result: { kind: 'stop', verdict: checkStopPair(scanned.offer, scanned.signature, r, signature) },
      });
    } else {
      const template = example.evidence as GateEvidence;
      const parents = template.parents.filter((p) => ticked.has(p.childRef));
      const r: GateReturn = gateReturnFor(scanned.offer, giverKey, observedSet(roster, [...ticked]), parentMap(parents), t);
      const signature = signGateReturn(r, secret);
      setRet({
        text: encodeHandoverQr({ kind: 'gate-return', ret: r, signature }),
        result: { kind: 'gate', verdict: checkGatePair(scanned.offer, scanned.signature, r, signature) },
      });
    }
  }

  function again() {
    setScanned(null);
    setRet(null);
    setConfirmError(null);
    setScanNote(null);
    setScanning(true);
  }

  const secondsLeft = scanned ? Math.max(0, Math.ceil((scanned.offer.expiresAt - now) / 1000)) : 0;

  return (
    <div className="check-list">
      {scanning && (
        <div className="check-row">
          <QrScanner prompt="1. Scan the offer on the receiver's screen" onScan={onScan} onCancel={() => setScanning(false)} />
          {scanNote && <p className="state-box state-error">{scanNote}</p>}
        </div>
      )}
      {!scanning && !scanned && (
        <button type="button" onClick={again}>
          Scan offer
        </button>
      )}

      {scanned && !ret && (
        <div className="check-row">
          <div className="check-top">
            <strong>2. Check the offer, then confirm</strong>
            <span className={`badge ${secondsLeft > 0 ? 'badge-running' : 'badge-fail'}`}>
              {secondsLeft > 0 ? `${secondsLeft}s left` : 'EXPIRED'}
            </span>
          </div>
          <OfferDetails scanned={scanned} />
          {scanned.kind === 'gate' && (
            <RiderChecklist title="Riders this device observed" roster={roster} ticked={ticked} onChange={setTicked} />
          )}
          {scanned.kind === 'gate' && scanned.offer.rosterSize !== roster.length && (
            <p className="state-box state-error">
              The receiver's roster has {scanned.offer.rosterSize} riders; this device has {roster.length}.
            </p>
          )}
          <div className="trip-actions">
            <button type="button" onClick={confirm} disabled={secondsLeft === 0}>
              Confirm handover and sign
            </button>
            <button type="button" onClick={again}>
              Scan again
            </button>
          </div>
          {confirmError && <p className="state-box state-error">{confirmError}</p>}
        </div>
      )}

      {ret && (
        <>
          <div className="check-row">
            <strong>3. Return for the receiver to scan</strong>
            <QrCode text={ret.text} label="Signed handover return" />
            <p className="muted">
              {ret.text.length} characters. Keep this on screen until the receiver has scanned it; it doesn't expire.
            </p>
          </div>
          <ResultBox result={ret.result} onAgain={again} againLabel="Scan the next offer" />
        </>
      )}
    </div>
  );
}

function OfferDetails({ scanned }: { scanned: Scanned }) {
  const o = scanned.offer;
  return (
    <ul className="phase-list">
      {scanned.kind === 'stop' ? (
        <>
          <li>
            <strong>{scanned.offer.event}</strong> at {scanned.offer.stopId} · trip {scanned.offer.tripId} · plan v
            {scanned.offer.planVersion}
          </li>
          <li>
            Children: {scanned.offer.children.map((c) => childLabel(c.childRef)).join(', ')}
            {scanned.offer.children.some((c) => c.priorReceipt) && ' (each bound to its prior receipt)'}
          </li>
        </>
      ) : (
        <>
          <li>
            <strong>{scanned.offer.scope.phase}</strong> at {scanned.offer.scope.schoolId} · batch{' '}
            {scanned.offer.scope.batchId} · trip {scanned.offer.scope.tripId} · plan v{scanned.offer.scope.planVersion}
          </li>
          <li>
            Receiver observed {scanned.offer.observedCount} of {scanned.offer.rosterSize} riders
          </li>
        </>
      )}
      <li>
        Signed by {o.receiverRole} · {keyLabel(o.receiverKey)} · signature verified
      </li>
    </ul>
  );
}

function RiderChecklist({
  title,
  roster,
  ticked,
  onChange,
}: {
  title: string;
  roster: Hex[];
  ticked: Set<Hex>;
  onChange: (next: Set<Hex>) => void;
}) {
  const sorted = useMemo(() => [...roster].sort((a, b) => childLabel(a).localeCompare(childLabel(b))), [roster]);
  return (
    <fieldset className="rider-checklist">
      <legend>{title}</legend>
      {sorted.map((ref) => (
        <label key={ref}>
          <input
            type="checkbox"
            checked={ticked.has(ref)}
            onChange={(e) => {
              const next = new Set(ticked);
              if (e.target.checked) next.add(ref);
              else next.delete(ref);
              onChange(next);
            }}
          />{' '}
          {childLabel(ref)}
        </label>
      ))}
    </fieldset>
  );
}

function ResultBox({ result, onAgain, againLabel = 'Run again' }: { result: Result; onAgain: () => void; againLabel?: string }) {
  const v = result.verdict;
  return (
    <div className="check-row">
      <div className="check-top">
        <strong>Handover pair</strong>
        <span className={`badge ${v.ok ? 'badge-pass' : 'badge-fail'}`}>{v.ok ? 'VERIFIED' : 'REJECTED'}</span>
      </div>
      {v.ok ? (
        <p className="muted">
          Receipt {v.receipt?.slice(0, 16)}… Both devices now hold the same offer and return.
          {result.kind === 'gate' &&
            (result.verdict.sameSet
              ? ' Both sides observed the same riders.'
              : ' The observed sets differ: matched riders move, the rest keep their holder and the coordinator opens a mismatch case.')}
        </p>
      ) : (
        <p className="state-box state-error">{v.errors.join(', ')}</p>
      )}
      <button type="button" onClick={onAgain}>
        {againLabel}
      </button>
    </div>
  );
}
