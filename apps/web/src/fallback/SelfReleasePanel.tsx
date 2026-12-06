import { useState } from 'react';
import { verifyReleaseEvidence } from '@proofpath/protocol';
import type { Actor } from '../api.js';
import type { DeviceSigner } from '../device/deviceKey.js';
import type { ChildPlan } from '../handover/coordinator.js';
import { childLinks } from '../handover/stopSigning.js';
import { CoordinatorError } from '../registryApi.js';
import { keepWitness, markWitness } from '../witness/witnessStore.js';
import { commitSelfRelease, explainFallbackError } from './fallbackApi.js';
import { makeRelease } from './fallbackSigning.js';

// Self-release (driver), at the home stop, for children whose guardian
// SIGNED a self-release for today's plan version (the plan editor on the
// guardian's page). No adult receives the child, so only the driver signs:
// a statement that these children left the van alone at this stop.
// The coordinator accepts it only under the guardian's signed permission on
// the same plan version; otherwise it refuses and the child stays with the
// driver. Like every handover, the phone first keeps the signed statement
// (My Records); with no network it stays in the outbox and is sent later.

export function SelfReleasePanel({
  actor,
  signer,
  tripId,
  stopId,
  kids,
  onDone,
}: {
  actor: Actor;
  signer: DeviceSigner;
  tripId: string;
  stopId: string;
  /** One family on one plan version, on the van after H3, with no H4 on the plan. */
  kids: ChildPlan[];
  onDone: (message: string) => void;
}) {
  const [seen, setSeen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const first = kids[0];
  if (!first) return null;
  const names = kids.map((k) => k.displayName).join(', ');

  async function release() {
    if (!first) return;
    setBusy(true);
    setError(null);
    const signed = makeRelease(signer, {
      tripId,
      stopId,
      planVersion: first.planVersion,
      children: childLinks('H4', kids),
    });
    const id = verifyReleaseEvidence(signed.statement, signed.driverSignature).receipt;
    if (id) {
      // Storage problems must never block the release itself.
      await keepWitness({ id, kind: 'release', event: 'self_release', tripId, myRole: 'giver', actorId: actor.id, evidence: signed }).catch(
        () => undefined,
      );
    }
    try {
      const result = await commitSelfRelease(actor, signed);
      if (id) await markWitness(id, { committedAt: result.committedAt }).catch(() => undefined);
      setSeen(false);
      onDone(`Self-release recorded: ${result.updatedRiders.map((u) => `${u.riderId} → ${u.currentHolder}`).join(', ')}`);
    } catch (e) {
      const message =
        e instanceof CoordinatorError && e.code === 'offline'
          ? 'No connection. The signed self-release is kept on this phone and the outbox sends it when the phone is back online.'
          : explainFallbackError(e);
      if (id) await markWitness(id, { error: message }).catch(() => undefined);
      setError(message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="check-row">
      <div className="check-top">
        <strong>Self-release · {names}</strong>
        <span className="badge badge-running">GUARDIAN PERMISSION</span>
      </div>
      <p className="muted">
        The guardian signed that {names} may leave the van alone at {stopId} today. No adult receives them; only this
        phone signs.
      </p>
      <label>
        <input type="checkbox" checked={seen} onChange={(e) => setSeen(e.target.checked)} /> I have watched {names}{' '}
        leave the van at this stop by themselves.
      </label>
      <button type="button" disabled={busy || !seen} onClick={() => void release()}>
        {busy ? 'Signing…' : 'Sign the self-release'}
      </button>
      {error && <p className="state-box state-error">{error}</p>}
    </div>
  );
}