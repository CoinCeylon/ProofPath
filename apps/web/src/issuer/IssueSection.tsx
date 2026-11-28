import { useState } from 'react';
import { DAY_CREDENTIAL_MAX_MS, ROLE_ISSUER, type IssuerKind } from '@proofpath/protocol';
import { fingerprint } from '../device/session.js';
import { HEX_KEY } from './issuers.js';

// Issue a credential to a device key: operators issue drivers (standing or a
// day key for a substitute), schools issue their gate staff.

export function IssueSection({
  kind,
  phoneKey,
  disabled,
  onIssue,
}: {
  kind: IssuerKind;
  phoneKey: string | null;
  disabled: boolean;
  onIssue: (publicKey: string, label: string, dayKeyHours: number | null) => void;
}) {
  const [key, setKey] = useState('');
  const [label, setLabel] = useState('');
  const [dayKey, setDayKey] = useState(false);
  const [hours, setHours] = useState(12);
  const clean = key.trim().toLowerCase();
  const validKey = HEX_KEY.test(clean);
  const maxHours = DAY_CREDENTIAL_MAX_MS / (60 * 60 * 1000);
  const role = kind === 'operator' ? 'driver' : 'gate_staff';

  return (
    <div className="check-row">
      <strong>Issue a {role === 'driver' ? 'driver' : 'gate staff'} credential</strong>
      <p className="muted">
        {ROLE_ISSUER[role] === 'operator'
          ? 'Van operators issue driver credentials. Use a day key for a substitute driver.'
          : 'Schools issue credentials to their own gate staff.'}
      </p>
      <label className="field">
        <span>Device public key (64 hex characters)</span>
        <input type="text" spellCheck={false} value={key} onChange={(e) => setKey(e.target.value)} />
      </label>
      {phoneKey && (
        <button type="button" onClick={() => setKey(phoneKey)}>
          Use this phone&apos;s key ({fingerprint(phoneKey)})
        </button>
      )}
      <label className="field">
        <span>Who holds it (label)</span>
        <input type="text" maxLength={60} value={label} onChange={(e) => setLabel(e.target.value)} />
      </label>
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
          onIssue(clean, label, kind === 'operator' && dayKey ? hours : null);
          setKey('');
          setLabel('');
        }}
      >
        Sign and issue
      </button>
    </div>
  );
}