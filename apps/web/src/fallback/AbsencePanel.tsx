import { useState } from 'react';
import type { Hex } from '@proofpath/protocol';
import type { Actor } from '../api.js';
import type { DeviceSigner } from '../device/deviceKey.js';
import { RiderTicks } from '../gate/RiderTicks.js';
import type { ChildPlan } from '../handover/coordinator.js';
import { explainFallbackError, submitBulkSchedule } from './fallbackApi.js';

// School absence (gate staff): one signed statement that several children of
// this school are absent today. Unlike the plan editor, the children may be
// on DIFFERENT plan versions: each one moves from its own version to the
// next, and the coordinator refuses the whole statement if any child's plan
// changed in the meantime. Only children who have not travelled yet (still
// with their guardian, nothing signed) can be marked absent. Any collector
// pass for them stops working.

const canBeAbsent = (c: ChildPlan) => c.currentHolder === 'guardian' && c.lastReceiptHash === null && c.expectedStages.length > 0;

export function AbsencePanel({
  actor,
  signer,
  tripId,
  schoolId,
  kids,
  onSaved,
}: {
  actor: Actor;
  signer: DeviceSigner | null;
  tripId: string;
  schoolId: string;
  kids: ChildPlan[];
  onSaved: (message: string) => void;
}) {
  const candidates = kids.filter((k) => k.schoolId === schoolId && canBeAbsent(k));
  const [ticked, setTicked] = useState<Set<Hex>>(() => new Set());
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (candidates.length === 0) return null;
  const chosen = candidates.filter((k) => ticked.has(k.saltedRef));
  const problem = !signer
    ? "Unlock this phone's key in Device Setup to sign an absence."
    : chosen.length === 0
      ? 'Tick the children who are absent.'
      : note.trim().length === 0
        ? 'Say how the school knows (for example: parent phoned the office).'
        : null;

  async function save() {
    if (!signer || problem) return;
    setBusy(true);
    setError(null);
    try {
      await submitBulkSchedule(actor, signer, { tripId, schoolId, changeKind: 'confirmed_absence', kids: chosen, note });
      onSaved(`Absence signed by the school for ${chosen.map((k) => k.displayName).join(', ')}. No handovers are expected for them today.`);
      setTicked(new Set());
      setNote('');
    } catch (e) {
      setError(explainFallbackError(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="check-row">
      <div className="check-top">
        <strong>Mark Absent (School)</strong>
      </div>
      <RiderTicks
        title="Absent Today"
        riders={candidates.map((k) => ({ ref: k.saltedRef, name: k.displayName, note: `plan v${k.planVersion}` }))}
        ticked={ticked}
        onChange={setTicked}
      />
      <label className="field">
        <span>How the School Knows (Required)</span>
        <input value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} />
      </label>
      <p className="muted">
        One signature covers every ticked child, even on different plan versions. Each moves to its next plan version
        with no handovers expected.
      </p>
      {problem && <p className="muted">{problem}</p>}
      <button type="button" disabled={busy || problem !== null} onClick={() => void save()}>
        {busy ? 'Signing…' : 'Sign the absence'}
      </button>
      {error && <p className="state-box state-error">{error}</p>}
    </div>
  );
}