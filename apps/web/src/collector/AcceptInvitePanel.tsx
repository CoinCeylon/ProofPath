import { useState } from 'react';
import { collectorFingerprint, signCollectorBinding } from '@proofpath/protocol';
import { signInviteClaim } from '../actions/signedActions.js';
import { useSecondsUntil } from '../enrol/KeySteps.js';
import { PinField } from '../enrol/PinField.js';
import { PinLockedError } from '../device/pinGuard.js';
import { WrongPinError } from '../device/pinEnvelope.js';
import {
  createCollectorEntry,
  getCollectorEntry,
  unlockCollectorEntry,
  updateCollectorEntry,
  type CollectorEntry,
  type UnlockedPass,
} from './collectorWallet.js';
import { bindingFor, claimInvite, explainPassError, type InviteLink } from './passApi.js';

// On the collector's phone (pass delivery, step 2): open the guardian's link,
// choose a PIN, and this phone makes its own signing key and pass secret.
// It then signs two things with the new key and claims the invite:
//   - the invite claim (proof that this phone holds the key), and
//   - the pass binding (this key and secret, for these children, at this
//     place, on this plan version).
// Finally it shows a fingerprint of the key and secret. The guardian compares
// it with the one on their own phone before approving.

async function claimWith(open: UnlockedPass): Promise<CollectorEntry> {
  const { entry } = open;
  const { link } = entry;
  const claimedAt = Date.now();
  const signatureHex = signInviteClaim(open.signer, {
    inviteToken: link.token,
    tripId: link.tripId,
    collectorActorId: link.collectorActorId,
    collectorKeyHex: entry.publicKey,
    passCommitmentHex: entry.commitment,
    claimedAt,
  });
  const collectorBindingSignature = signCollectorBinding(bindingFor(link, entry.publicKey, entry.commitment), open.secretKey);
  const res = await claimInvite(link, {
    collectorKeyHex: entry.publicKey,
    passCommitmentHex: entry.commitment,
    claimedAt,
    signatureHex,
    collectorBindingSignature,
  });
  // This phone works out the fingerprint itself; it must match the coordinator's.
  const mine = collectorFingerprint(entry.publicKey, entry.commitment);
  if (res.fingerprint !== mine) throw new Error('The coordinator reported a different fingerprint. Do not use this pass.');
  return (
    updateCollectorEntry(entry.token, {
      passId: res.pass.passId,
      fingerprint: mine,
      claimedAt,
      lastStatus: res.pass.status,
    }) ?? entry
  );
}

const placeText = (link: InviteLink) =>
  link.location === 'school_gate' ? `at the school gate (${link.stopId.slice(5)})` : 'at the family home stop';

export function AcceptInvitePanel({ link, onAccepted }: { link: InviteLink; onAccepted: (entry: CollectorEntry) => void }) {
  const [entry, setEntry] = useState<CollectorEntry | null>(() => getCollectorEntry(link.token));
  const [pin, setPin] = useState('');
  const [pin2, setPin2] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lockedUntil, setLockedUntil] = useState(0);
  const lockSeconds = useSecondsUntil(lockedUntil);

  async function run(open: () => Promise<UnlockedPass>) {
    setBusy(true);
    setError(null);
    let unlocked: UnlockedPass | null = null;
    try {
      unlocked = await open();
      setEntry(unlocked.entry);
      const done = await claimWith(unlocked);
      setEntry(done);
      setPin('');
      setPin2('');
      onAccepted(done);
    } catch (e) {
      if (e instanceof PinLockedError) setLockedUntil(e.lockedUntil);
      setError(e instanceof WrongPinError ? 'Wrong PIN.' : explainPassError(e));
      setEntry(getCollectorEntry(link.token));
    } finally {
      unlocked?.lock();
      setBusy(false);
    }
  }

  const claimed = entry?.passId !== undefined;
  const pinOk = /^\d{6,12}$/.test(pin) && (entry !== null || pin === pin2);

  return (
    <div className="check-row">
      <div className="check-top">
        <strong>Collector Invite</strong>
        <span className={`badge ${claimed ? 'badge-pass' : 'badge-running'}`}>{claimed ? 'Accepted' : 'New'}</span>
      </div>
      <p className="muted">
        <strong>{link.collectorName}</strong>, you have been asked to collect {link.childRefs.length} child(ren){' '}
        {placeText(link)} on trip {link.tripId}.
      </p>

      {!entry && (
        <>
          <p className="muted">
            Choose a PIN for this pass (6 to 12 digits). This phone makes its own key and secret, locked under the PIN.
            You need the PIN again at the pickup.
          </p>
          <PinField label="New PIN" value={pin} onChange={setPin} autoComplete="new-password" />
          <PinField label="Repeat PIN" value={pin2} onChange={setPin2} autoComplete="new-password" />
          {pin2.length > 0 && pin !== pin2 && <p className="muted">The PINs do not match.</p>}
          <button type="button" disabled={busy || !pinOk} onClick={() => void run(() => createCollectorEntry(link, pin))}>
            {busy ? 'Accepting…' : 'Accept Invite'}
          </button>
        </>
      )}

      {entry && !claimed && (
        <>
          <p className="state-box">This phone has the pass key, but the invite was not accepted yet. Enter the PIN to try again.</p>
          <PinField label="PIN" value={pin} onChange={setPin} autoComplete="current-password" />
          {lockSeconds > 0 && <p className="muted">Too many wrong PINs. Try Again in {lockSeconds}s.</p>}
          <button
            type="button"
            disabled={busy || !pinOk || lockSeconds > 0}
            onClick={() => void run(() => unlockCollectorEntry(link.token, pin))}
          >
            {busy ? 'Trying…' : 'Try Again'}
          </button>
        </>
      )}

      {entry && claimed && (
        <>
          <p className="muted">Show this fingerprint to the guardian. It must match the one on their phone exactly.</p>
          <p className="fingerprint">
            <strong>{entry.fingerprint}</strong>
          </p>
          <p className="muted">
            After the guardian approves, keep this page: the pass shows <em>pending</em> until it is ready for the pickup.
          </p>
        </>
      )}

      {error && <p className="state-box state-error">{error}</p>}
    </div>
  );
}