import { useText } from './ui/language.js';
import { useCallback, useEffect, useRef, useState } from 'react';
import { fromHex, newNonce, signRegistryAction, type RegistryAction } from '@proofpath/protocol';
import type { Actor } from './api.js';
import { deviceKeyStatus } from './device/deviceKey.js';
import { pendingReplacement } from './device/replaceKey.js';
import { fingerprint } from './device/session.js';
import { ApprovalsSection } from './issuer/ApprovalsSection.js';
import { CredentialsSection } from './issuer/CredentialsSection.js';
import { DEV_CODE_TOOLS } from './handover/DevCodeTools.js';
import { IssueSection } from './issuer/IssueSection.js';
import { explain, issuerPublicKeyFor } from './issuer/issuers.js';
import {
  CoordinatorError,
  fetchRegistry,
  submitRegistryAction,
  type RegistryIssuer,
  type RegistrySnapshot,
} from './registryApi.js';
import { DetailHelp, Button, StatusBadge } from './ui/primitives.js';

export function IssuerPage({ actor = null }: { actor?: Actor | null }) {
  const t = useText();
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

  useEffect(() => () => forgetKey(), []);

  /** Development builds only: signs as one of the made-up issuers in fixtures/keys.json. */
  async function applyTestIssuer(issuerId: string) {
    // Checked here too, so a production build never includes the test keys.
    if (import.meta.env.DEV) {
      const { default: keys } = await import('@proofpath/fixtures/keys.json');
      const secret = keys.issuers.find((i) => i.issuerId === issuerId)?.secretKeyHex;
      if (secret) applyKey(secret);
    }
  }

  function applyKey(input = keyInput) {
    setError(null);
    setNotice(null);
    const clean = input.trim().toLowerCase();
    setKeyInput('');
    const pub = issuerPublicKeyFor(clean);
    if (!pub) {
      setError('An issuer key must be 64 hex characters.');
      return;
    }
    const match = reg?.issuers.find((i) => i.publicKey === pub);
    if (!match) {
      setError('Key not found in coordinator registry.');
      return;
    }
    forgetKey();
    secretRef.current = fromHex(clean);
    setIssuer(match);
    setNotice(`Signing as ${match.id}. Key stays in memory only.`);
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
      setNotice(`${done} (${actionId.slice(0, 12)}…)`);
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
      <div className="trip-header">
        <div className="trip-title-block">
          <div className="inline-heading">
            <h2>Issuer Controls</h2>
            <DetailHelp label={t("About Issuer Controls")}>Van operator &amp; school registry signing (key kept in memory only).</DetailHelp>
          </div>
        </div>
        <StatusBadge tone={issuer ? 'pass' : 'idle'}>
          {issuer ? t('Key loaded') : t('No key')}
        </StatusBadge>
      </div>

      {!actor && <p className="state-box">{t("Choose an account from the session bar to read the registry.")}</p>}
      {loadError && <p className="state-box state-error">Registry error: {loadError}</p>}
      {busy && <p className="state-box">{t("Submitting signed action…")}</p>}
      {notice && <p className="state-box">{notice}</p>}
      {error && <p className="state-box state-error">{t(error)}</p>}

      {reg && (
        <div className="check-list">
          <div className="check-row">
            <div className="check-top">
              <strong>Issuer Secret Key</strong>
              {issuer && (
                <Button size="compact" variant="danger" onClick={forgetKey}>
                  {t("Forget")}
                </Button>
              )}
            </div>
            {issuer ? (
              <DetailHelp label={t("Issuer Key Details")}>
                {issuer.id} ({issuer.kind}) · <code>{fingerprint(issuer.publicKey)}</code>
              </DetailHelp>
            ) : (
              <div className="check-list">
                <label className="field">
                  <span>64-Hex Issuer Secret Key</span>
                  <input
                    type="password"
                    autoComplete="off"
                    spellCheck={false}
                    value={keyInput}
                    onChange={(e) => setKeyInput(e.target.value)}
                  />
                </label>
                <Button size="action" variant="primary" disabled={keyInput.trim().length === 0} onClick={() => applyKey()}>
                  {t("Use Key")}
                </Button>
                {DEV_CODE_TOOLS && (
                  <div className="trip-actions">
                    {[
                      ['operator-1', 'Van Company Test Key'],
                      ['school-a', 'School A Test Key'],
                      ['school-b', 'School B Test Key'],
                    ].map(([id, label]) => (
                      <Button key={id} size="action" variant="dev" onClick={() => void applyTestIssuer(id!)}>
                        {label}
                      </Button>
                    ))}
                  </div>
                )}
              </div>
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
                      ? `Issued ${hours}h day key to ${fingerprint(publicKey)}`
                      : `Issued ${role} credential to ${fingerprint(publicKey)}`,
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
