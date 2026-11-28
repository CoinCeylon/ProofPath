import { useCallback, useEffect, useState } from 'react';
import { fromHex, newNonce, signRegistryAction, type Registry, type RegistryAction } from '@proofpath/protocol';
import { deviceKeyStatus } from './device/deviceKey.js';
import { fingerprint } from './device/session.js';
import { ApprovalsSection } from './issuer/ApprovalsSection.js';
import { CredentialsSection } from './issuer/CredentialsSection.js';
import { IssueSection } from './issuer/IssueSection.js';
import { explain, ISSUERS } from './issuer/issuers.js';
import { keyLabels, localRegistry, resetLocalRegistry, setKeyLabel, submitLocalAction } from './issuer/localRegistry.js';

// Issuer-only controls. A van operator issues driver credentials (standing or
// a one-day key for a substitute driver); a school issues gate-staff
// credentials and approves the van operators it works with. Only the issuer
// that issued a credential can revoke it.
//
// Every action is signed with the issuer's key and checked by the protocol's
// LocalRegistryAdapter with the same rules as the Cardano registry. Issuers
// sign here with the fixture TEST keys, never real ones.

export function IssuerPage() {
  const [issuerId, setIssuerId] = useState(ISSUERS[0]?.issuerId ?? '');
  const [reg, setReg] = useState<Registry | null>(null);
  const [labels, setLabels] = useState<Record<string, string>>(() => keyLabels());
  const [phoneKey, setPhoneKey] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const issuer = ISSUERS.find((i) => i.issuerId === issuerId);

  const reload = useCallback(async () => {
    setReg(await localRegistry().snapshot());
    setLabels(keyLabels());
  }, []);

  useEffect(() => {
    void reload();
    void deviceKeyStatus()
      .then((s) => setPhoneKey(s?.publicKey ?? null))
      .catch(() => setPhoneKey(null));
  }, [reload]);

  async function act(build: (base: { issuerId: string; nonce: string; at: number }) => RegistryAction, done: string) {
    if (!issuer) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const action = build({ issuerId: issuer.issuerId, nonce: newNonce(), at: Date.now() });
      const signed = signRegistryAction(action, fromHex(issuer.secretKeyHex));
      const result = await submitLocalAction(signed);
      if (result.ok) setNotice(`${done} (action ${result.actionId.slice(0, 12)}…)`);
      else setError(explain(result.error));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
      await reload();
    }
  }

  const labelFor = (key: string) =>
    key === phoneKey ? `This phone (${labels[key] ?? fingerprint(key)})` : labels[key] ?? fingerprint(key);

  if (!issuer) return <section className="card">No fixture issuers found.</section>;

  return (
    <section className="card">
      <h2>Issuer Controls</h2>
      <p className="muted">
        For van operators and schools only. Actions are signed with the issuer&apos;s <strong>fixture test key</strong> and
        applied to the <strong>LOCAL</strong> registry in this browser, using the same rules as the Cardano registry.
      </p>

      <label className="field">
        <span>Acting as issuer</span>
        <select value={issuerId} onChange={(e) => setIssuerId(e.target.value)}>
          {ISSUERS.map((i) => (
            <option key={i.issuerId} value={i.issuerId}>
              {i.issuerId} ({i.kind === 'operator' ? 'van operator' : 'school'})
            </option>
          ))}
        </select>
      </label>

      {busy && <p className="state-box">Signing and applying…</p>}
      {notice && <p className="state-box">{notice}</p>}
      {error && <p className="state-box state-error">{error}</p>}

      {reg && (
        <div className="check-list">
          <ApprovalsSection reg={reg} issuerId={issuer.issuerId} kind={issuer.kind} disabled={busy} act={act} />
          <IssueSection
            kind={issuer.kind}
            phoneKey={phoneKey}
            disabled={busy}
            onIssue={(publicKey, label, hours) => {
              setKeyLabel(publicKey, label);
              const role = issuer.kind === 'operator' ? 'driver' : 'gate_staff';
              void act(
                (base) => ({
                  type: 'mint',
                  ...base,
                  role,
                  publicKey,
                  ...(hours !== null ? { expiresAt: base.at + hours * 60 * 60 * 1000 } : {}),
                }),
                hours !== null ? `Day key issued for ${hours} hours` : `${role === 'driver' ? 'Driver' : 'Gate staff'} credential issued`,
              );
            }}
          />
          <CredentialsSection
            reg={reg}
            issuerId={issuer.issuerId}
            labelFor={labelFor}
            disabled={busy}
            onRevoke={(publicKey) =>
              void act((base) => ({ type: 'burn', ...base, publicKey }), `Revoked ${fingerprint(publicKey)}`)
            }
          />
        </div>
      )}

      <button
        type="button"
        onClick={() => {
          resetLocalRegistry();
          setNotice('Local registry reset to the shared fixture.');
          setError(null);
          void reload();
        }}
      >
        Reset local registry
      </button>
    </section>
  );
}