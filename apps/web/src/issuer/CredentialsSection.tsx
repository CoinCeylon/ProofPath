import type { Registry } from '@proofpath/protocol';
import { fingerprint } from '../device/session.js';
import { credentialStatus } from './issuers.js';

// Every credential in the registry with its status now, and a Revoke button.
// The registry refuses a revoke signed by any issuer but the one that issued it.

export function CredentialsSection({
  reg,
  issuerId,
  labelFor,
  disabled,
  onRevoke,
}: {
  reg: Registry;
  issuerId: string;
  labelFor: (key: string) => string;
  disabled: boolean;
  onRevoke: (publicKey: string) => void;
}) {
  const now = Date.now();
  return (
    <div className="check-row">
      <strong>Credentials in the registry ({reg.credentials.length})</strong>
      <p className="muted">
        Anyone can see the list. Only the issuer of a credential can revoke it; trying another issuer&apos;s is refused.
      </p>
      <ul className="roster-list">
        {reg.credentials.map((c) => {
          const status = credentialStatus(reg, c, now);
          return (
            <li key={c.publicKey} className="roster-row">
              <div>
                <strong>{labelFor(c.publicKey)}</strong>
                <div className="muted">
                  {c.role} · issued by {c.issuerId}
                  {c.issuerId === issuerId ? ' (you)' : ''} · <code>{fingerprint(c.publicKey)}</code>
                  {c.expiresAt !== undefined && ` · day key until ${new Date(c.expiresAt).toLocaleString()}`}
                </div>
              </div>
              <div className="trip-actions">
                <span className={`badge ${status.ok ? 'badge-pass' : 'badge-fail'}`}>{status.text}</span>
                <button type="button" disabled={disabled} onClick={() => onRevoke(c.publicKey)}>
                  Revoke
                </button>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}