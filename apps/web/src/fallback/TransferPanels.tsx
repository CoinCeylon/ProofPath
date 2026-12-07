import { useState } from 'react';
import type { Hex } from '@proofpath/protocol';
import type { Actor } from '../api.js';
import type { DeviceSigner } from '../device/deviceKey.js';
import { RiderTicks } from '../gate/RiderTicks.js';
import type { ChildPlan, CommitResult } from '../handover/coordinator.js';
import { DevCopyCode, DevPasteCode } from '../handover/DevCodeTools.js';
import { ScanOfferPanel } from '../handover/ScanOfferPanel.js';
import { ShowOfferPanel } from '../handover/ShowOfferPanel.js';
import { makeStopOffer } from '../handover/stopSigning.js';
import { useHold } from '../handover/useHold.js';
import { QrCode } from '../qr/QrCode.js';
import { QrScanner } from '../qr/QrScanner.js';
import {
  decodeTransferSetup,
  encodeTransferSetup,
  makeTransferSetup,
  setupLinks,
  type TransferSetup,
} from './driverTransfer.js';

// The two sides of a driver transfer (see driverTransfer.ts).
//
// GIVING driver (on the trip): tick the children on the van, show the
// transfer setup code, then scan the receiving driver's signed offer and
// show the signed return, exactly like H4.
//
// RECEIVING driver (the substitute, not on the trip yet): scan the setup
// code, check the children, show a signed offer, then scan the return. The
// receiving phone keeps the pair like any handover; if the coordinator does
// not take it from this phone yet, the outbox sends it later.

export function GiveTransferPanel({
  actor,
  signer,
  tripId,
  kids,
  onCommitted,
  onHold,
}: {
  actor: Actor;
  signer: DeviceSigner;
  tripId: string;
  /** Children on the van with this driver now. */
  kids: ChildPlan[];
  onCommitted: (result: CommitResult) => void;
  onHold?: (on: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const [ticked, setTicked] = useState<Set<Hex>>(() => new Set());
  const [setup, setSetup] = useState<{ code: string; kids: ChildPlan[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  useHold(onHold, setup !== null);

  if (kids.length === 0) return null;
  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)}>
        Hand the children over to another driver
      </button>
    );
  }

  function showSetup() {
    const chosen = kids.filter((k) => ticked.has(k.saltedRef));
    try {
      setSetup({ code: encodeTransferSetup(makeTransferSetup(tripId, chosen)), kids: chosen });
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  return (
    <div className="check-row">
      <div className="check-top">
        <strong>Driver transfer · giving</strong>
      </div>
      {!setup && (
        <>
          <RiderTicks
            title="Children to hand over"
            riders={kids.map((k) => ({ ref: k.saltedRef, name: k.displayName, note: `plan v${k.planVersion}` }))}
            ticked={ticked}
            onChange={setTicked}
          />
          <div className="trip-actions">
            <button type="button" disabled={ticked.size === 0} onClick={showSetup}>
              1. Show the transfer setup code
            </button>
            <button type="button" onClick={() => setOpen(false)}>
              Cancel
            </button>
          </div>
        </>
      )}
      {setup && (
        <>
          <p className="muted">
            1. Let the other driver scan this setup code. It only tells their phone which children to offer for; nothing
            moves until both phones sign.
          </p>
          <QrCode text={setup.code} label="Driver transfer setup code" />
          <DevCopyCode text={setup.code} />
          <ScanOfferPanel
            actor={actor}
            signer={signer}
            title="2. Scan the other driver's signed offer"
            expect={{ event: 'driver_transfer', tripId, giverRole: 'driver' }}
            childName={(ref) => setup.kids.find((k) => k.saltedRef === ref)?.displayName ?? null}
            onCommitted={onCommitted}
          />
          <button
            type="button"
            onClick={() => {
              setSetup(null);
              setTicked(new Set());
            }}
          >
            Close the transfer
          </button>
        </>
      )}
      {error && <p className="state-box state-error">{error}</p>}
    </div>
  );
}

export function ReceiveTransferCard({
  actor,
  signer,
  onCommitted,
}: {
  actor: Actor;
  signer: DeviceSigner | null;
  onCommitted: (result: CommitResult) => void;
}) {
  const [scanning, setScanning] = useState(false);
  const [setup, setSetup] = useState<TransferSetup | null>(null);
  const [note, setNote] = useState<string | null>(null);

  function onScan(text: string): boolean {
    try {
      setSetup(decodeTransferSetup(text.trim()));
      setNote(null);
      setScanning(false);
      return true;
    } catch (e) {
      setNote(e instanceof Error ? e.message : String(e));
      return false;
    }
  }

  return (
    <div className="check-row">
      <div className="check-top">
        <strong>Driver transfer · receiving</strong>
      </div>
      <p className="muted">
        Taking over children from another driver? Scan their transfer setup code, then show your signed offer.
      </p>
      {!signer && <p className="state-box">Unlock this phone&apos;s key in Device Setup to take over children.</p>}
      {signer && !setup && !scanning && (
        <button type="button" onClick={() => setScanning(true)}>
          Scan the transfer setup code
        </button>
      )}
      {signer && scanning && (
        <QrScanner prompt="Scan the other driver's transfer setup code" onScan={onScan} onCancel={() => setScanning(false)} />
      )}
      {signer && !setup && <DevPasteCode onCode={onScan} />}
      {note && <p className="state-box state-error">{note}</p>}
      {signer && setup && (
        <>
          <p className="muted">
            Trip <code>{setup.tripId}</code> · plan v{setup.planVersion} · children:{' '}
            {setup.children.map((c) => c.name).join(', ')}. Check they are on the van before you show the offer.
          </p>
          <ShowOfferPanel
            actor={actor}
            signer={signer}
            title="Show this signed offer to the giving driver"
            makeOffer={(s) =>
              makeStopOffer(s, {
                event: 'driver_transfer',
                tripId: setup.tripId,
                stopId: setup.stopId,
                planVersion: setup.planVersion,
                giverRole: 'driver',
                receiverRole: 'driver',
                children: setupLinks(setup),
              })
            }
            childName={(ref) => setup.children.find((c) => c.childRef === ref)?.name ?? `${ref.slice(0, 8)}…`}
            onCommitted={onCommitted}
          />
          <button type="button" onClick={() => setSetup(null)}>
            Start again
          </button>
        </>
      )}
    </div>
  );
}