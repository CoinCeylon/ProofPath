import { useEffect, useState } from 'react';
import type { Actor } from '../api.js';
import { checkEnrolment } from '../registryApi.js';

// A warning before any handover: the coordinator only accepts a pair signed
// by a key registered to the signed-in account. After a reset (a new trip
// and a new store) the key is still on this phone but no longer registered,
// so every handover it signs would be refused. The answer comes from the
// coordinator (GET /api/keys), never from the phone; if the coordinator
// cannot be reached (offline), nothing is shown.

type Check = { kind: 'unknown' } | { kind: 'ok' } | { kind: 'missing' } | { kind: 'inactive'; status: string };

export function KeyRegistrationNotice({
  actor,
  publicKey,
  recheckToken,
  onOpenSetup,
}: {
  actor: Actor;
  publicKey: string;
  /** Changes when the page changes, so the check runs again after Device Setup. */
  recheckToken: string;
  onOpenSetup: () => void;
}) {
  const [check, setCheck] = useState<Check>({ kind: 'unknown' });

  useEffect(() => {
    let current = true;
    setCheck({ kind: 'unknown' });
    void checkEnrolment(actor, publicKey).then((c) => {
      if (!current) return;
      if (c.state === 'missing') setCheck({ kind: 'missing' });
      else if (c.state === 'found') setCheck(c.value.status === 'active' ? { kind: 'ok' } : { kind: 'inactive', status: c.value.status });
      else setCheck({ kind: 'unknown' });
    });
    return () => {
      current = false;
    };
  }, [actor, publicKey, recheckToken]);

  if (check.kind !== 'missing' && check.kind !== 'inactive') return null;
  return (
    <div className="state-box state-error" role="alert">
      <p>
        {check.kind === 'missing'
          ? `This phone's key is not registered to ${actor.displayName} on the coordinator, so any handover it signs will be refused.`
          : `This phone's key is ${check.status} on the coordinator, so any handover it signs will be refused.`}{' '}
        Register it in Device Setup before the next handover.
      </p>
      <button type="button" onClick={onOpenSetup}>
        Open Device Setup
      </button>
    </div>
  );
}