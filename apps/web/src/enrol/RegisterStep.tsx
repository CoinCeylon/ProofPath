import { useEffect, useState } from 'react';
import { checkKey, REGISTRY_ROLES, type RegistryRole } from '@proofpath/protocol';
import type { Actor } from '../api.js';
import { enrolmentFor, guessDeviceLabel, type EnrolmentRecord } from '../device/enrolment.js';
import { localRegistry } from '../issuer/localRegistry.js';

// Step 2 of device setup: register the public key to the signed-in account,
// and for drivers and gate staff, show whether their issuer has given the key
// a credential yet.

export function RegisterStep({
  actor,
  publicKey,
  disabled,
  onRegister,
  onOpenIssuer,
}: {
  actor: Actor | null;
  publicKey: string;
  disabled: boolean;
  onRegister: (label: string) => void;
  onOpenIssuer: () => void;
}) {
  const [label, setLabel] = useState(guessDeviceLabel);
  const record: EnrolmentRecord | null = enrolmentFor(publicKey);
  const needsCredential = actor !== null && (REGISTRY_ROLES as readonly string[]).includes(actor.role);
  const [credential, setCredential] = useState<string | null>(null);

  useEffect(() => {
    if (!needsCredential || !actor) return;
    let cancelled = false;
    void (async () => {
      const reg = await localRegistry().snapshot();
      const schools = reg.issuers.filter((i) => i.kind === 'school').map((i) => i.id);
      const res = checkKey(reg, {
        publicKey,
        role: actor.role as RegistryRole,
        at: Date.now(),
        schoolIds: actor.schoolId ? [actor.schoolId] : schools,
      });
      if (!cancelled) setCredential(res.ok ? `valid, issued by ${res.issuer.id}` : res.error);
    })();
    return () => {
      cancelled = true;
    };
  }, [actor, publicKey, needsCredential]);

  return (
    <div className="check-row">
      <div className="check-top">
        <strong>2. Register with the coordinator</strong>
        {record ? (
          <span className={`badge ${record.source === 'local' ? 'badge-running' : 'badge-pass'}`}>
            {record.source === 'local' ? 'LOCAL ONLY' : 'REGISTERED'}
          </span>
        ) : (
          <span className="badge badge-idle">NOT REGISTERED</span>
        )}
      </div>

      {!actor && <p className="state-box">Pick your account above first, then register this key to it.</p>}

      {actor && record && (
        <ul className="phase-list">
          <li>
            {record.keyId} · {record.actorId} ({record.role}) · {record.deviceLabel}
          </li>
          <li>Registered {new Date(record.enrolledAt).toLocaleString()}</li>
          {record.source === 'local' && (
            <li>Kept on this phone only until the coordinator&apos;s enrolment endpoint is live.</li>
          )}
          {record.actorId !== actor.id && (
            <li>
              <strong>This key is registered to {record.actorId}, not {actor.id}.</strong>
            </li>
          )}
        </ul>
      )}

      {actor && (!record || record.actorId !== actor.id) && (
        <>
          <label className="field">
            <span>Device name</span>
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
            {actor?.role === 'driver' ? 'van operator' : 'school'}. Credential check (LOCAL registry):{' '}
            <strong>{credential ?? 'checking…'}</strong>
          </p>
          <button type="button" onClick={onOpenIssuer}>
            Open issuer controls
          </button>
        </div>
      )}
    </div>
  );
}