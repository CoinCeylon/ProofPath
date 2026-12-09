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
import { useAppMode } from '../ui/mode.js';
import { IconButton, DetailHelp, Button, StatusBadge, type BadgeTone } from '../ui/primitives.js';

function enrolmentBadge(check: KeyCheck<EnrolledKey> | null): { text: string; tone: BadgeTone } {
  if (!check) return { text: 'Checking…', tone: 'idle' };
  if (check.state === 'unavailable') return { text: 'Unavailable', tone: 'danger' };
  if (check.state === 'missing') return { text: 'Not Registered', tone: 'idle' };
  return check.value.status === 'active'
    ? { text: 'Registered', tone: 'pass' }
    : { text: check.value.status, tone: 'danger' };
}

function credentialText(check: KeyCheck<RegistryCredential> | null): { text: string; ok: boolean } {
  if (!check) return { text: 'Checking…', ok: false };
  if (check.state === 'unavailable') return { text: `Error: ${check.message}`, ok: false };
  if (check.state === 'missing') return { text: 'No credential yet', ok: false };
  const c = check.value;
  if (c.status === 'active') {
    return {
      text: `Valid (${c.issuerId})${c.expiresAt ? ` until ${new Date(c.expiresAt).toLocaleTimeString()}` : ''}`,
      ok: true,
    };
  }
  return { text: `${c.status} (${c.issuerId})`, ok: false };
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
  refreshToken: number;
  onRegister: (label: string) => void;
  onOpenIssuer: () => void;
}) {
  const { isDev } = useAppMode();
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
        <strong>2. Account Registration</strong>
        <StatusBadge tone={badge.tone}>{badge.text}</StatusBadge>
      </div>

      {!actor && <p className="state-box">Sign in to register this device key.</p>}

      {actor && enrolment?.state === 'unavailable' && (
        <p className="state-box state-error">Could not check registration: {enrolment.message}</p>
      )}

      {actor && enrolment?.state === 'found' && (
        <DetailHelp label="Registration Details">
          {enrolment.value.deviceLabel} · Registered {new Date(enrolment.value.enrolledAt).toLocaleDateString()}
          {isDev && ` · ${enrolment.value.keyId}`}
        </DetailHelp>
      )}

      {actor && !registered && (
        <div className="check-list">
          <label className="field">
            <span>Device Name</span>
            <input type="text" maxLength={60} value={label} onChange={(e) => setLabel(e.target.value)} />
          </label>
          <Button size="full" variant="primary" disabled={disabled} onClick={() => onRegister(label)}>
            Register as {actor.displayName}
          </Button>
        </div>
      )}

      {needsCredential && (
        <div className="check-list">
          <div className="check-top">
            <span className="muted">Staff Credential</span>
            <StatusBadge tone={cred.ok ? 'pass' : 'danger'}>{cred.text}</StatusBadge>
          </div>
          <div className="inline-heading">
            Key Details
            <DetailHelp label="Staff Credential Key Details">
              <p>
                Share fingerprint <code>{fingerprint(publicKey)}</code> with your{' '}
                {actor?.role === 'driver' ? 'van operator' : 'school'}.
              </p>
              <code>{publicKey}</code>
            </DetailHelp>
          </div>
          <div className="trip-actions">
            <IconButton icon="refresh" label="Re-Check" disabled={disabled} onClick={() => void recheck()} />
            {isDev && (
              <Button size="action" variant="dev" onClick={onOpenIssuer}>
                Issuer Controls
              </Button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
