import { useText } from '../ui/language.js';
import { useEffect, useRef, useState } from 'react';
import type { Actor } from '../api.js';
import { WrongPinError } from '../device/pinEnvelope.js';
import { PinLockedError } from '../device/pinGuard.js';
import { useSecondsUntil } from '../enrol/KeySteps.js';
import { PinField } from '../enrol/PinField.js';
import { fetchPlans, type ChildPlan } from '../handover/coordinator.js';
import { ShowOfferPanel } from '../handover/ShowOfferPanel.js';
import { childLinks, makeStopOffer } from '../handover/stopSigning.js';
import { unlockCollectorEntry, updateCollectorEntry, type CollectorEntry, type UnlockedPass } from './collectorWallet.js';
import { explainPassError, fetchProofView } from './passApi.js';
import { redeemPickup } from './pickupCommit.js';

// The pickup on the collector's phone (pickup page). The collector RECEIVES:
//   - at the school gate (gate pickup), from the gate staff;
//   - at the home stop (H4), from the driver.
// After the PIN, this phone loads the children it may collect, signs the
// pickup offer with the pass key and shows it as a QR. The releasing adult
// checks the pass live, signs the return and shows it; this phone scans it,
// checks the pair, keeps a copy and sends it as the pass redemption.

export function CollectorPickupPanel({ entry, onUsed }: { entry: CollectorEntry; onUsed: () => void }) {
  const t = useText();
  const { link } = entry;
  const actor: Actor = { id: link.collectorActorId, role: 'collector', displayName: link.collectorName };
  const event = link.location === 'school_gate' ? 'gate_pickup' : 'H4';
  const giverRole = link.location === 'school_gate' ? 'gate_staff' : 'driver';
  const expectedHolder = link.location === 'school_gate' ? 'school' : 'driver';

  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lockedUntil, setLockedUntil] = useState(0);
  const lockSeconds = useSecondsUntil(lockedUntil);
  const [open, setOpen] = useState<{ pass: UnlockedPass; kids: ChildPlan[] } | null>(null);
  const openRef = useRef<UnlockedPass | null>(null);

  // Lock the pass key when this panel goes away.
  useEffect(() => () => openRef.current?.lock(), []);

  async function start() {
    setBusy(true);
    setError(null);
    let unlocked: UnlockedPass | null = null;
    try {
      unlocked = await unlockCollectorEntry(entry.token, pin);
      const { plans } = await fetchPlans(actor, link.tripId);
      const kids = plans.filter((p) => link.childRefs.includes(p.saltedRef));
      if (kids.length !== link.childRefs.length) throw new Error(t('Not every child on this pass is listed for you. Call the parent.'));
      openRef.current = unlocked;
      setOpen({ pass: unlocked, kids });
      setPin('');
      unlocked = null;
    } catch (e) {
      if (e instanceof PinLockedError) setLockedUntil(e.lockedUntil);
      setError(e instanceof WrongPinError ? t('Wrong PIN.') : explainPassError(e));
    } finally {
      unlocked?.lock();
      setBusy(false);
    }
  }

  function end() {
    openRef.current?.lock();
    openRef.current = null;
    setOpen(null);
  }

  if (!open) {
    return (
      <div className="check-row">
        <div className="check-top">
          <strong>{t("Pickup")}</strong>
        </div>
        <p className="muted">
          {t`At the ${link.location === 'school_gate' ? t('school gate') : t('home stop')}, enter your PIN to show your signed pickup code to the ${giverRole === 'gate_staff' ? t('gate staff') : t('driver')}.`}
        </p>
        <PinField label="PIN" value={pin} onChange={setPin} autoComplete="current-password" />
        {lockSeconds > 0 && <p className="muted">{t("Too many wrong PINs. Try again in")} {lockSeconds}{t("s.")}</p>}
        <button type="button" disabled={busy || pin.length < 6 || lockSeconds > 0} onClick={() => void start()}>
          {busy ? t('Opening…') : t('Start Pickup')}
        </button>
        {error && <p className="state-box state-error">{t(error)}</p>}
      </div>
    );
  }

  const { kids } = open;
  const notHere = kids.filter((k) => k.currentHolder !== expectedHolder);
  const first = kids[0]!;

  return (
    <div className="check-list">
      {notHere.length > 0 && (
        <p className="state-box">
          {t`The coordinator shows ${notHere.map((k) => `${k.displayName} with ${k.currentHolder}`).join(', ')}, not with the ${expectedHolder}. The pickup will be refused until that is right.`}
        </p>
      )}
      <ShowOfferPanel
        actor={actor}
        signer={open.pass.signer}
        title={t`${event === 'gate_pickup' ? t('School Gate Pickup') : t('Home Stop Pickup')} · Show This To The ${giverRole === 'gate_staff' ? t('Gate Staff') : t('Driver')}`}
        makeOffer={(s) =>
          makeStopOffer(s, {
            event,
            tripId: link.tripId,
            stopId: link.stopId,
            planVersion: first.planVersion,
            giverRole,
            receiverRole: 'collector',
            children: childLinks(event, kids),
          })
        }
        childName={(ref) => kids.find((k) => k.saltedRef === ref)?.displayName ?? `${ref.slice(0, 8)}…`}
        commit={async (a, evidence) => {
          const view = await fetchProofView(entry.bindingDigest);
          if (view.status !== 'ready' || !view.tag) throw new Error(t('The pass is not ready yet.'));
          return redeemPickup(a, entry.passId ?? entry.bindingDigest, view.tag, evidence);
        }}
        explainError={explainPassError}
        onCommitted={() => {
          updateCollectorEntry(entry.token, { lastStatus: 'used' });
          onUsed();
        }}
      />
      <button type="button" onClick={end}>
        {t("Lock the Pass")}
      </button>
    </div>
  );
}
