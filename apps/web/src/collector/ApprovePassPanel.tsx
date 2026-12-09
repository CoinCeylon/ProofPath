import { IconButton } from '../ui/primitives.js';
import { useCallback, useEffect, useState } from 'react';
import { collectorFingerprint } from '@proofpath/protocol';
import type { Actor } from '../api.js';
import type { DeviceSigner } from '../device/deviceKey.js';
import type { ChildPlan } from '../handover/coordinator.js';
import { approvePass, explainPassError, listTripPasses, type CollectorPass, type PassStatus } from './passApi.js';

// The guardian approves a collector's pass (pass delivery, step 3). Each pass
// the collector's phone accepted is listed with its fingerprint. The guardian
// checks the collector in person, compares the fingerprint shown on both
// phones, and signs the binding with this phone's key. Approval moves the
// children to a new plan version; any older pass for them becomes stale.
//
// This phone works the fingerprint out itself, from the exact collector key
// and pass commitment it is about to sign. It never shows the fingerprint the
// coordinator sends, so a swapped key can't come with a matching fingerprint;
// if the coordinator's differs, approval is blocked.

const STATUS_TEXT: Readonly<Record<PassStatus, string>> = {
  awaiting_guardian_approval: 'Waiting for You',
  pending: 'Pending',
  ready: 'Ready',
  stale: 'Stale',
  used: 'Used',
};

const STATUS_BADGE: Readonly<Record<PassStatus, string>> = {
  awaiting_guardian_approval: 'badge-running',
  pending: 'badge-idle',
  ready: 'badge-pass',
  stale: 'badge-fail',
  used: 'badge-idle',
};

export function ApprovePassPanel({
  actor,
  signer,
  tripId,
  kids,
  onApproved,
}: {
  actor: Actor;
  signer: DeviceSigner | null;
  tripId: string;
  kids: ChildPlan[];
  onApproved: () => void;
}) {
  const [passes, setPasses] = useState<CollectorPass[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [checked, setChecked] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setPasses(await listTripPasses(actor, tripId));
      setError(null);
    } catch (e) {
      setError(explainPassError(e));
    }
  }, [actor, tripId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function approve(pass: CollectorPass) {
    if (!signer) return;
    const passKids = pass.riderIds.map((id) => kids.find((k) => k.riderId === id));
    const versions = new Set(passKids.map((k) => k?.planVersion));
    const first = passKids[0];
    if (!first || passKids.some((k) => !k) || versions.size !== 1) {
      setError("These children's plans no longer match the pass. Refresh, and make a new invite if needed.");
      return;
    }
    setBusy(pass.passId);
    setError(null);
    try {
      await approvePass(
        actor,
        signer,
        pass,
        first.planVersion,
        passKids.map((k) => k!.saltedRef),
      );
      await load();
      onApproved();
    } catch (e) {
      setError(explainPassError(e));
    } finally {
      setBusy(null);
    }
  }

  const nameOf = (riderId: string) => kids.find((k) => k.riderId === riderId)?.displayName ?? riderId;

  return (
    <div className="check-row">
      <div className="check-top">
        <strong>Collector Passes</strong>
        <IconButton icon="refresh" label="Refresh" onClick={() => void load()} />
      </div>
      {passes === null && !error && <p className="muted">Loading passes…</p>}
      {passes !== null && passes.length === 0 && <p className="muted">No collector has accepted an invite yet.</p>}

      {passes !== null && passes.length > 0 && (
        <ul className="roster-list">
          {[...passes].reverse().map((p) => {
            // From the very key and commitment that approve() signs below.
            const fp = collectorFingerprint(p.collectorKeyHex, p.passCommitmentHex);
            const coordinatorDisagrees = p.collectorKeyFingerprint !== fp;
            return (
              <li key={p.passId} className="roster-row">
                <div>
                  <strong>{p.collectorName}</strong>{' '}
                  <span className="muted">
                    · {p.riderIds.map(nameOf).join(', ')} · {p.location === 'school_gate' ? 'school gate' : 'home stop'}
                    {p.status !== 'awaiting_guardian_approval' && ` · plan v${p.planVersion}`}
                  </span>
                  {p.status === 'awaiting_guardian_approval' && (
                    <>
                      <p className="muted">
                        Fingerprint on their phone must be exactly: <strong>{fp}</strong>
                      </p>
                      {coordinatorDisagrees && (
                        <p className="state-box state-error">
                          The coordinator&apos;s record for this pass does not match its key. Do not approve; make a new
                          invite.
                        </p>
                      )}
                      <label>
                        <input
                          type="checkbox"
                          checked={checked[p.passId] === true}
                          onChange={(e) => setChecked((c) => ({ ...c, [p.passId]: e.target.checked }))}
                        />{' '}
                        I checked {p.collectorName} in person, and the fingerprint on their phone matches.
                      </label>
                      <div className="trip-actions">
                        <button
                          type="button"
                          disabled={!signer || checked[p.passId] !== true || coordinatorDisagrees || busy !== null}
                          onClick={() => void approve(p)}
                        >
                          {busy === p.passId ? 'Approving…' : 'Approve and Sign'}
                        </button>
                      </div>
                      {!signer && <p className="muted">Unlock this phone&apos;s key in Device Setup to approve.</p>}
                    </>
                  )}
                </div>
                <span className={`badge ${STATUS_BADGE[p.status]}`}>{STATUS_TEXT[p.status]}</span>
              </li>
            );
          })}
        </ul>
      )}

      {error && <p className="state-box state-error">{error}</p>}
    </div>
  );
}