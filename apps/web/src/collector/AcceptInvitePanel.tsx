import { useText } from '../ui/language.js';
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
  if (res.fingerprint !== mine) throw new Error('Something does not match on this pass. Do not use it. Ask the parent for a new invite.');
  return (
    updateCollectorEntry(entry.token, {
      passId: res.pass.passId,
      fingerprint: mine,
      claimedAt,
      lastStatus: res.pass.status,
    }) ?? entry
  );
}

export function AcceptInvitePanel({ link, onAccepted }: { link: InviteLink; onAccepted: (entry: CollectorEntry) => void }) {
  const t = useText();
  const place = link.location === 'school_gate' ? t`at the school gate (${link.stopId.slice(5)})` : t('at the family home stop');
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
      setError(e instanceof WrongPinError ? t('Wrong PIN.') : explainPassError(e));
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
        <strong>{t("Pickup Invite")}</strong>
        <span className={`badge ${claimed ? 'badge-pass' : 'badge-running'}`}>{claimed ? t('Accepted') : t('New')}</span>
      </div>
      <p className="muted">
        <strong>{link.collectorName}</strong>{t`, you have been asked to collect ${link.childRefs.length} ${link.childRefs.length === 1 ? 'child' : 'children'} ${place}.`}
      </p>

      {!entry && (
        <>
          <p className="muted">
            {t("Choose a 6 to 12 digit PIN for this pass. You will need it again at the pickup.")}
          </p>
          <PinField label={t("New PIN")} value={pin} onChange={setPin} autoComplete="new-password" />
          <PinField label={t("Repeat PIN")} value={pin2} onChange={setPin2} autoComplete="new-password" />
          {pin2.length > 0 && pin !== pin2 && <p className="muted">{t("The PINs do not match.")}</p>}
          <button type="button" disabled={busy || !pinOk} onClick={() => void run(() => createCollectorEntry(link, pin))}>
            {busy ? t('Accepting…') : t('Accept Invite')}
          </button>
        </>
      )}

      {entry && !claimed && (
        <>
          <p className="state-box">{t("The invite was not accepted yet. Enter your PIN to try again.")}</p>
          <PinField label="PIN" value={pin} onChange={setPin} autoComplete="current-password" />
          {lockSeconds > 0 && <p className="muted">{t("Too many wrong PINs. Try Again in")} {lockSeconds}{t("s.")}</p>}
          <button
            type="button"
            disabled={busy || !pinOk || lockSeconds > 0}
            onClick={() => void run(() => unlockCollectorEntry(link.token, pin))}
          >
            {busy ? t('Trying…') : t('Try Again')}
          </button>
        </>
      )}

      {entry && claimed && (
        <>
          <p className="muted">{t("Show this match code to the parent. It must be the same on both phones.")}</p>
          <p className="fingerprint">
            <strong>{entry.fingerprint}</strong>
          </p>
          <p className="muted">
            {t("Keep this page. When the parent approves, your pass will get ready by itself.")}
          </p>
        </>
      )}

      {error && <p className="state-box state-error">{t(error)}</p>}
    </div>
  );
}
