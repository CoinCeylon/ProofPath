import { useEffect, useState } from 'react';
import { REGISTRY_ROLES } from '@proofpath/protocol';
import type { Actor } from '../api.js';
import { checkCredential, checkEnrolment } from '../registryApi.js';
import { useText } from '../ui/language.js';
import { Button } from '../ui/primitives.js';

// A warning before any handover, for the two refusals a phone can see coming:
//   - the key is not registered (or no longer active) for the signed-in
//     account, as after a reset with a new store (GET /api/keys);
//   - for a driver or gate staff, the key has no live credential from its
//     operator or school: missing, revoked or expired (GET /api/registry).
// Both answers come from the coordinator, never from the phone. If it cannot
// be reached (offline), nothing is shown.

type Problem =
  | { kind: 'not_registered' }
  | { kind: 'key_inactive'; status: string }
  | { kind: 'no_credential' }
  | { kind: 'credential_inactive'; status: string };

export function KeyRegistrationNotice({
  actor,
  publicKey,
  recheckToken,
  onOpenSetup,
}: {
  actor: Actor;
  publicKey: string;
  /** Changes when the page changes, so the check runs again after Device Setup or Issuer Controls. */
  recheckToken: string;
  onOpenSetup: () => void;
}) {
  const t = useText();
  const [problem, setProblem] = useState<Problem | null>(null);

  useEffect(() => {
    let current = true;
    setProblem(null);
    const needsCredential = (REGISTRY_ROLES as readonly string[]).includes(actor.role);
    void Promise.all([
      checkEnrolment(actor, publicKey),
      needsCredential ? checkCredential(actor, publicKey) : Promise.resolve(null),
    ]).then(([key, cred]) => {
      if (!current) return;
      if (key.state === 'missing') return setProblem({ kind: 'not_registered' });
      if (key.state === 'found' && key.value.status !== 'active') {
        return setProblem({ kind: 'key_inactive', status: key.value.status });
      }
      if (!cred) return;
      if (cred.state === 'missing') return setProblem({ kind: 'no_credential' });
      if (cred.state === 'found') {
        const expired = cred.value.expiresAt !== undefined && Date.parse(cred.value.expiresAt) <= Date.now();
        if (cred.value.status !== 'active' || expired) {
          setProblem({ kind: 'credential_inactive', status: expired ? 'expired' : cred.value.status });
        }
      }
    });
    return () => {
      current = false;
    };
  }, [actor, publicKey, recheckToken]);

  if (!problem) return null;
  const message =
    problem.kind === 'not_registered'
      ? t`This phone's key is not registered to ${actor.displayName}, so handovers it signs will be refused. Register it in Device Setup.`
      : problem.kind === 'key_inactive'
        ? t`This phone's key is ${problem.status}, so handovers it signs will be refused. Set up a new key in Device Setup.`
        : problem.kind === 'no_credential'
          ? t`This phone's key has no credential yet, so handovers it signs will be refused. Ask your operator or school to issue one.`
          : t`This phone's credential is ${problem.status}, so handovers it signs will be refused. Ask your operator or school for a new one.`;
  return (
    <div className="banner banner-error" role="alert">
      <span>{message}</span>
      <Button size="compact" variant="secondary" onClick={onOpenSetup}>
        {t('Device Setup')}
      </Button>
    </div>
  );
}