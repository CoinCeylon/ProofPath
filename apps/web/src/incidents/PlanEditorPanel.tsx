import { useState } from 'react';
import type { Hex } from '@proofpath/protocol';
import type { PlanChangeKind } from '../actions/signedActions.js';
import type { Actor } from '../api.js';
import type { DeviceSigner } from '../device/deviceKey.js';
import { RiderTicks } from '../gate/RiderTicks.js';
import type { ChildPlan } from '../handover/coordinator.js';
import { explainIncidentError, submitPlanEdit } from './incidentApi.js';

// The signed plan editor. Every change to a child's day is signed with this
// phone's key and moves the child to a new plan version; any collector pass
// for that child on an older version becomes stale.
//
//   guardian     direct drop-off, self-release, confirmed absence
//                (a collector is named with "Invite a collector" instead)
//   school staff schedule edit, confirmed absence only
//
// Self-release needs the guardian's explicit signature: the guardian must
// tick a statement before this phone will sign it.

const CHANGE_TEXT: Readonly<Record<PlanChangeKind, { label: string; effect: string }>> = {
  direct_dropoff: {
    label: 'Direct drop-off at school',
    effect: 'I take the child to school myself today. No morning van (H1, H2).',
  },
  self_release: {
    label: 'Self-release at the home stop',
    effect: 'The driver lets the child walk home alone from the home stop. No adult receives them (no H4).',
  },
  confirmed_absence: {
    label: 'Confirmed absence',
    effect: 'The child is not travelling today. No handovers are expected.',
  },
  schedule_edit: {
    label: 'Schedule edit',
    effect: 'An authorised change to the school schedule for these children (explain it in the note).',
  },
  gate_pickup: { label: 'Gate pickup by a collector', effect: '' },
  home_collector: { label: 'Home stop collector', effect: '' },
};

const GUARDIAN_CHANGES: PlanChangeKind[] = ['direct_dropoff', 'self_release', 'confirmed_absence'];
const SCHOOL_CHANGES: PlanChangeKind[] = ['schedule_edit', 'confirmed_absence'];

export function PlanEditorPanel({
  actor,
  signer,
  tripId,
  kids,
  onSaved,
}: {
  actor: Actor;
  signer: DeviceSigner | null;
  tripId: string;
  kids: ChildPlan[];
  onSaved: (message: string) => void;
}) {
  const options = actor.role === 'guardian' ? GUARDIAN_CHANGES : SCHOOL_CHANGES;
  const [ticked, setTicked] = useState<Set<Hex>>(() => new Set());
  const [kind, setKind] = useState<PlanChangeKind>(options[0]!);
  const [note, setNote] = useState('');
  const [explicit, setExplicit] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const chosen = kids.filter((k) => ticked.has(k.saltedRef));
  const versions = new Set(chosen.map((k) => k.planVersion));
  const names = chosen.map((k) => k.displayName).join(', ');
  const problem = !signer
    ? "Unlock this phone's key in Device Setup to sign a plan change."
    : chosen.length === 0
      ? 'Tick at least one child.'
      : versions.size > 1
        ? 'These children are on different plan versions. Change them one at a time.'
        : kind === 'self_release' && !explicit
          ? 'Tick the self-release statement to sign it.'
          : kind === 'schedule_edit' && note.trim().length === 0
            ? 'Explain the schedule edit in the note.'
            : null;

  async function save() {
    const first = chosen[0];
    if (!signer || problem || !first) return;
    setBusy(true);
    setError(null);
    try {
      await submitPlanEdit(actor, signer, {
        tripId,
        riderIds: chosen.map((k) => k.riderId),
        expectedVersion: first.planVersion,
        changeKind: kind,
        ...(note.trim() ? { note: note.trim() } : {}),
      });
      onSaved(`${CHANGE_TEXT[kind].label} signed for ${names} (now plan v${first.planVersion + 1}).`);
      setTicked(new Set());
      setNote('');
      setExplicit(false);
    } catch (e) {
      setError(explainIncidentError(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="check-row">
      <div className="check-top">
        <strong>Change today&apos;s plan</strong>
      </div>
      <RiderTicks
        title="Children"
        riders={kids.map((k) => ({ ref: k.saltedRef, name: k.displayName, note: `plan v${k.planVersion} · ${k.expectedStages.join(' → ') || 'no travel'}` }))}
        ticked={ticked}
        onChange={setTicked}
      />
      <label className="field">
        <span>Change</span>
        <select
          value={kind}
          onChange={(e) => {
            setKind(e.target.value as PlanChangeKind);
            setExplicit(false);
          }}
        >
          {options.map((k) => (
            <option key={k} value={k}>
              {CHANGE_TEXT[k].label}
            </option>
          ))}
        </select>
      </label>
      <p className="muted">{CHANGE_TEXT[kind].effect}</p>
      {kind === 'self_release' && (
        <label>
          <input type="checkbox" checked={explicit} onChange={(e) => setExplicit(e.target.checked)} /> As their guardian, I
          allow {names || 'these children'} to leave the van alone at the home stop today. I am signing this myself.
        </label>
      )}
      <label className="field">
        <span>Note {kind === 'schedule_edit' ? '(required)' : '(optional)'}</span>
        <input value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} />
      </label>
      {actor.role === 'guardian' && (
        <p className="muted">To name someone else to collect a child, use Invite a collector instead.</p>
      )}
      <p className="muted">Signing moves these children to a new plan version. Any collector pass for them stops working.</p>
      {problem && <p className="muted">{problem}</p>}
      <button type="button" disabled={busy || problem !== null} onClick={() => void save()}>
        {busy ? 'Signing…' : 'Sign and save the change'}
      </button>
      {error && <p className="state-box state-error">{error}</p>}
    </div>
  );
}