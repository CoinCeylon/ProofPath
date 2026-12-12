import { useText } from '../ui/language.js';
import { fingerprint } from '../device/session.js';
import type { RegistrySnapshot } from '../registryApi.js';

// Every credential in the coordinator's registry with the coordinator's own
// status, and a Revoke button. The coordinator refuses a revoke signed by any
// issuer but the one that issued the credential.

export function CredentialsSection({
  reg,
  issuerId,
  phoneKey,
  disabled,
  onRevoke,
}: {
  reg: RegistrySnapshot;
  issuerId: string;
  phoneKey: string | null;
  disabled: boolean;
  onRevoke: (publicKey: string) => void;
}) {
  const t = useText();
  return (
    <div className="check-row">
      <strong>Credentials in the Coordinator&apos;s Registry ({reg.credentials.length})</strong>
      <p className="muted">Only the issuer of a credential can revoke it; trying another issuer&apos;s is refused.</p>
      <ul className="roster-list">
        {reg.credentials.map((c) => (
          <li key={`${c.keyId}-${c.publicKeyHex}`} className="roster-row">
            <div>
              <strong>
                {c.actorId}
                {c.publicKeyHex === phoneKey ? t(' (this phone)') : ''}
              </strong>
              <div className="muted">
                {c.role} · issued by {c.issuerId}
                {c.issuerId === issuerId ? ' (you)' : ''} · <code>{fingerprint(c.publicKeyHex)}</code>
                {c.expiresAt !== undefined && ` · day key until ${new Date(c.expiresAt).toLocaleString()}`}
              </div>
            </div>
            <div className="trip-actions">
              <span className={`badge ${c.status === 'active' ? 'badge-pass' : 'badge-fail'}`}>
                {c.status.toUpperCase()}
              </span>
              <button
                type="button"
                disabled={disabled || c.status !== 'active'}
                onClick={() => onRevoke(c.publicKeyHex)}
              >
                {t("Revoke")}
              </button>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}