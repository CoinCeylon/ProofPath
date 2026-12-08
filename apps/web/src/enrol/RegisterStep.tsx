import { useCallback, useEffect, useState } from 'react';
import { REGISTRY_ROLES } from '@proofpath/protocol';
import type { Actor } from '../api.js';
import { guessDeviceLabel } from '../device/enrolment.js';
import { fingerprint } from '../device/session.js';
import {
  checkCredential,
  checkEnrolment,
  type EnrolledKey,
  type KeyCheck,
  type RegistryCredential,
} from '../registryApi.js';

// Step 2 of device setup: register the public key to the signed-in account.
// Both badges show the COORDINATOR's answer (GET /api/keys and GET
// /api/registry), never a copy kept in the browser. If the coordinator cannot
// be reached, the page says so instead of guessing.

function enrolmentBadge(check: KeyCheck<EnrolledKey> | null): { text: string; css: string } {
  if (!check) return { text: 'CHECKING…', css: 'badge-idle' };
  if (check.state === 'unavailable') return { text: 'Cannot Check', css: 'badge-fail' };
  if (check.state === 'missing') return { text: 'Not Registered', css: 'badge-idle' };
  return check.value.status === 'active'
    ? { text: 'Registered', css: 'badge-pass' }
    : { text: check.value.status.toUpperCase(), css: 'badge-fail' };
}

function credentialText(check: KeyCheck<RegistryCredential> | null): { text: string; ok: boolean } {
  if (!check) return { text: 'checking with the coordinator…', ok: false };
  if (check.state === 'unavailable') return { text: `could not check: ${check.message}`, ok: false };
  if (check.state === 'missing') return { text: 'no credential yet', ok: false };
  const c = check.value;
  if (c.status === 'active') {
    return {
      text: `valid, issued by ${c.issuerId}${c.expiresAt ? ` until ${new Date(c.expiresAt).toLocaleString()}` : ''}`,
      ok: true,
    };
  }
  return { text: `${c.status} (issued by ${c.issuerId})`, ok: false };
}

export function RegisterStep({
  actor,
  publicKey,
  disabled,
  refreshToken,
  onRegister,
  onOpenIssuer,
}: {
  actor: Actor | null;
  publicKey: string;
  disabled: boolean;
  /** Changes after every action on the page, so the badges are re-checked. */
  refreshToken: number;
  onRegister: (label: string) => void;
  onOpenIssuer: () => void;
}) {
  const [label, setLabel] = useState(guessDeviceLabel);
  const needsCredential = actor !== null && (REGISTRY_ROLES as readonly string[]).includes(actor.role);
  const [enrolment, setEnrolment] = useState<KeyCheck<EnrolledKey> | null>(null);
  const [credential, setCredential] = useState<KeyCheck<RegistryCredential> | null>(null);

  const recheck = useCallback(async () => {
    if (!actor) return;
    setEnrolment(null);
    setCredential(null);
    const [e, c] = await Promise.all([
      checkEnrolment(actor, publicKey),
      needsCredential ? checkCredential(actor, publicKey) : Promise.resolve(null),
    ]);
    setEnrolment(e);
    setCredential(c);
  }, [actor, publicKey, needsCredential]);

  useEffect(() => {
    void recheck();
  }, [recheck, refreshToken]);

  const badge = enrolmentBadge(actor ? enrolment : null);
  const registered = enrolment?.state === 'found' && enrolment.value.status === 'active';
  const cred = credentialText(credential);

  return (
    <div className="check-row">
      <div className="check-top">
        <strong>2. Register with the Coordinator</strong>
        <span className={`badge ${badge.css}`}>{badge.text}</span>
      </div>

      {!actor && <p className="state-box">Pick your account above first, then register this key to it.</p>}

      {actor && enrolment?.state === 'unavailable' && (
        <p className="state-box state-error">Could not check with the coordinator: {enrolment.message}</p>
      )}

      {actor && enrolment?.state === 'found' && (
        <ul className="phase-list">
          <li>
            {enrolment.value.keyId} · {enrolment.value.actorId} ({enrolment.value.role}) · {enrolment.value.deviceLabel}
          </li>
          <li>
            Registered {new Date(enrolment.value.enrolledAt).toLocaleString()} · status {enrolment.value.status}
          </li>
        </ul>
      )}

      {actor && !registered && (
        <>
          <label className="field">
            <span>Device Name</span>
            <input type="text" maxLength={60} value={label} onChange={(e) => setLabel(e.target.value)} />
          </label>
          <button type="button" disabled={disabled} onClick={() => onRegister(label)}>
            Register key as {actor.displayName}
          </button>
        </>
      )}

      {needsCredential && (
        <div className="staging-box">
          <p className="muted">
            As {actor?.role === 'driver' ? 'a driver' : 'gate staff'}, your key also needs a credential from your{' '}
            {actor?.role === 'driver' ? 'van operator' : 'school'} before it can be registered. Show them this
            fingerprint: <code>{fingerprint(publicKey)}</code>
          </p>
          <p className="muted">
            Full key for the issuer: <code style={{ wordBreak: 'break-all' }}>{publicKey}</code>
          </p>
          <p>
            Coordinator credential check:{' '}
            <span className={`badge ${cred.ok ? 'badge-pass' : 'badge-fail'}`}>{cred.text}</span>
          </p>
          <div className="trip-actions">
            <button type="button" disabled={disabled} onClick={() => void recheck()}>
              Check Again
            </button>
            <button type="button" onClick={onOpenIssuer}>
              Open Issuer Controls
            </button>
          </div>
        </div>
      )}
    </div>
  );
}