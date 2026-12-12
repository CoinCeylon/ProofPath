import { useText } from '../ui/language.js';
import { useState } from 'react';
import { DAY_CREDENTIAL_MAX_MS, ROLE_ISSUER, type IssuerKind } from '@proofpath/protocol';
import { fingerprint } from '../device/session.js';
import { HEX_KEY } from './issuers.js';

// Issue a credential to a device key: operators issue drivers (standing or a
// day key for a substitute), schools issue their gate staff. The driver or
// gate staff then registers that key on their own phone.

export function IssueSection({
  kind,
  phoneKey,
  pendingKey,
  disabled,
  onIssue,
}: {
  kind: IssuerKind;
  phoneKey: string | null;
  /** This phone's new key waiting in a key replacement, if any. */
  pendingKey: string | null;
  disabled: boolean;
  onIssue: (publicKey: string, dayKeyHours: number | null) => void;
}) {
  const t = useText();
  const [key, setKey] = useState('');
  const [dayKey, setDayKey] = useState(false);
  const [hours, setHours] = useState(12);
  const clean = key.trim().toLowerCase();
  const validKey = HEX_KEY.test(clean);
  const maxHours = DAY_CREDENTIAL_MAX_MS / (60 * 60 * 1000);
  const role = kind === 'operator' ? 'driver' : 'gate_staff';

  return (
    <div className="check-row">
      <strong>Issue a {role === 'driver' ? t('Driver') : t('Gate Staff')} Credential</strong>
      <p className="muted">
        {ROLE_ISSUER[role] === 'operator'
          ? 'Van operators issue driver credentials. Use a day key for a substitute driver.'
          : 'Schools issue credentials to their own gate staff.'}{' '}
        Check the fingerprint matches the one on the holder&apos;s phone before you sign.
      </p>
      <label className="field">
        <span>Device Public Key (64 Hex Characters)</span>
        <input type="text" spellCheck={false} value={key} onChange={(e) => setKey(e.target.value)} />
      </label>
      {validKey && (
        <p className="muted">
          Fingerprint <code>{fingerprint(clean)}</code>
        </p>
      )}
      {phoneKey && (
        <button type="button" onClick={() => setKey(phoneKey)}>
          Use This Phone&apos;s Key ({fingerprint(phoneKey)})
        </button>
      )}
      {pendingKey && (
        <button type="button" onClick={() => setKey(pendingKey)}>
          Use This Phone&apos;s New Waiting Key ({fingerprint(pendingKey)})
        </button>
      )}
      {kind === 'operator' && (
        <>
          <label>
            <input type="checkbox" checked={dayKey} onChange={(e) => setDayKey(e.target.checked)} /> Day key (substitute
            driver)
          </label>
          {dayKey && (
            <label className="field">
              <span>Valid for (hours, at most {maxHours})</span>
              <input
                type="number"
                min={1}
                max={maxHours}
                value={hours}
                onChange={(e) => setHours(Math.max(1, Math.min(maxHours, Number(e.target.value) || 1)))}
              />
            </label>
          )}
        </>
      )}
      {key.length > 0 && !validKey && <p className="state-box state-error">That is not a 64-character hex key.</p>}
      <button
        type="button"
        disabled={disabled || !validKey}
        onClick={() => {
          onIssue(clean, kind === 'operator' && dayKey ? hours : null);
          setKey('');
        }}
      >
        {t("Sign and Issue")}
      </button>
    </div>
  );
}