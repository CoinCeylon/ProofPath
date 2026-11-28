import { useCallback, useEffect, useRef, useState } from 'react';
import { fromHex, newNonce, signRegistryAction, type RegistryAction } from '@proofpath/protocol';
import type { Actor } from './api.js';
import { deviceKeyStatus } from './device/deviceKey.js';
import { pendingReplacement } from './device/replaceKey.js';
import { fingerprint } from './device/session.js';
import { ApprovalsSection } from './issuer/ApprovalsSection.js';
import { CredentialsSection } from './issuer/CredentialsSection.js';
import { IssueSection } from './issuer/IssueSection.js';
import { explain, issuerPublicKeyFor } from './issuer/issuers.js';
import {
  CoordinatorError,
  fetchRegistry,
  submitRegistryAction,
  type RegistryIssuer,
  type RegistrySnapshot,
} from './registryApi.js';

// Issuer-only controls. A van operator issues driver credentials (standing or
// a one-day key for a substitute driver); a school issues gate-staff
// credentials and approves the van operators it works with.
//
// The issuer key is NOT part of the app. The issuer pastes their own key; it
// is kept in this page's memory only and wiped when they press Forget or
// leave the page. Every action is signed here and sent to the coordinator
// (POST /api/registry/actions), which checks the signature, freshness, replay
// and the registry rules. Everything shown comes from the coordinator.

export function IssuerPage({ actor = null }: { actor?: Actor | null }) {
  const [reg, setReg] = useState<RegistrySnapshot | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [phoneKey, setPhoneKey] = useState<string | null>(null);
  const [pendingKey, setPendingKey] = useState<string | null>(null);
  const [keyInput, setKeyInput] = useState('');
  const [issuer, setIssuer] = useState<RegistryIssuer | null>(null);
  const secretRef = useRef<Uint8Array | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    if (!actor) return;
    try {
      setReg(await fetchRegistry(actor));
      setLoadError(null);
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : String(e));
    }
  }, [actor]);

  function forgetKey() {
    secretRef.current?.fill(0);
    secretRef.current = null;
    setIssuer(null);
  }

  useEffect(() => {
    void reload();
    void deviceKeyStatus()
      .then((s) => setPhoneKey(s?.publicKey ?? null))
      .catch(() => setPhoneKey(null));
    void pendingReplacement()
      .then(setPendingKey)
      .catch(() => setPendingKey(null));
  }, [reload]);

  // Wipe the issuer key from memory when leaving the page.
  useEffect(() => () => forgetKey(), []);

  function applyKey() {
    setError(null);
    setNotice(null);
    const clean = keyInput.trim().toLowerCase();
    setKeyInput('');
    const pub = issuerPublicKeyFor(clean);
    if (!pub) {
      setError('An issuer key is 64 hex characters.');
      return;
    }
    const match = reg?.issuers.find((i) => i.publicKey === pub);
    if (!match) {
      setError('That key is not an issuer in the coordinator’s registry.');
      return;
    }
    forgetKey();
    secretRef.current = fromHex(clean);
    setIssuer(match);
    setNotice(`Signing as ${match.id}. The key is kept in this page's memory only.`);
  }

  async function act(build: (base: { issuerId: string; nonce: string; at: number }) => RegistryAction, done: string) {
    const secret = secretRef.current;
    if (!issuer || !secret) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const action = build({ issuerId: issuer.id, nonce: newNonce(), at: Date.now() });
      const actionId = await submitRegistryAction(signRegistryAction(action, secret));
      setNotice(`${done} (coordinator action ${actionId.slice(0, 12)}…)`);
    } catch (e) {
      setError(
        e instanceof CoordinatorError ? explain(e.code, e.message) : e instanceof Error ? e.message : String(e),
      );
    } finally {
      setBusy(false);
      await reload();
    }
  }

  return (
    <section className="card">
      <h2>Issuer Controls</h2>
      <p className="muted">
        For van operators and schools only. Your issuer key is never stored in this app: paste it to sign, and it is
        wiped when you press Forget or leave this page. Every action goes to the coordinator, which checks it.
      </p>

      {!actor && <p className="state-box">Pick any account first so the app can read the coordinator&apos;s registry.</p>}
      {loadError && <p className="state-box state-error">Could not read the coordinator&apos;s registry: {loadError}</p>}
      {busy && <p className="state-box">Signing and sending to the coordinator…</p>}
      {notice && <p className="state-box">{notice}</p>}
      {error && <p className="state-box state-error">{error}</p>}

      {reg && (
        <div className="check-list">
          <div className="check-row">
            <div className="check-top">
              <strong>Issuer key</strong>
              <span className={`badge ${issuer ? 'badge-pass' : 'badge-idle'}`}>
                {issuer ? `SIGNING AS ${issuer.id.toUpperCase()}` : 'NO KEY'}
              </span>
            </div>
            {issuer ? (
              <>
                <p className="muted">
                  {issuer.id} ({issuer.kind === 'operator' ? 'van operator' : 'school'}) · key{' '}
                  <code>{fingerprint(issuer.publicKey)}</code>
                </p>
                <button type="button" onClick={forgetKey}>
                  Forget key
                </button>
              </>
            ) : (
              <>
                <label className="field">
                  <span>Paste your issuer secret key (64 hex characters)</span>
                  <input
                    type="password"
                    autoComplete="off"
                    spellCheck={false}
                    value={keyInput}
                    onChange={(e) => setKeyInput(e.target.value)}
                  />
                </label>
                <button type="button" disabled={keyInput.trim().length === 0} onClick={applyKey}>
                  Use this key
                </button>
              </>
            )}
          </div>

          {issuer && (
            <>
              <ApprovalsSection reg={reg} issuerId={issuer.id} kind={issuer.kind} disabled={busy} act={act} />
              <IssueSection
                kind={issuer.kind}
                phoneKey={phoneKey}
                pendingKey={pendingKey}
                disabled={busy}
                onIssue={(publicKey, hours) => {
                  const role = issuer.kind === 'operator' ? 'driver' : 'gate_staff';
                  void act(
                    (base) => ({
                      type: 'mint',
                      ...base,
                      role,
                      publicKey,
                      ...(hours !== null ? { expiresAt: base.at + hours * 60 * 60 * 1000 } : {}),
                    }),
                    hours !== null
                      ? `Day key issued for ${hours} hours to ${fingerprint(publicKey)}`
                      : `${role === 'driver' ? 'Driver' : 'Gate staff'} credential issued to ${fingerprint(publicKey)}`,
                  );
                }}
              />
            </>
          )}

          <CredentialsSection
            reg={reg}
            issuerId={issuer?.id ?? ''}
            phoneKey={phoneKey}
            disabled={busy || !issuer}
            onRevoke={(publicKey) =>
              void act((base) => ({ type: 'burn', ...base, publicKey }), `Revoked ${fingerprint(publicKey)}`)
            }
          />
        </div>
      )}
    </section>
  );
}