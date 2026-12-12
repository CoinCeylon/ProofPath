import { useText } from '../ui/language.js';
import { useState } from 'react';
import type { Hex } from '@proofpath/protocol';
import type { PlanChangeKind } from '../actions/signedActions.js';
import type { Actor } from '../api.js';
import type { DeviceSigner } from '../device/deviceKey.js';
import { RiderTicks } from '../gate/RiderTicks.js';
import type { ChildPlan } from '../handover/coordinator.js';
import { explainIncidentError, submitPlanEdit } from './incidentApi.js';
import { Button } from '../ui/primitives.js';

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
    label: 'I Will Take Them To School',
    effect: 'No morning van today. You drop your child at the school gate yourself.',
  },
  self_release: {
    label: 'Can Walk Home Alone',
    effect: 'The driver lets your child walk home alone from the stop. Nobody meets them.',
  },
  confirmed_absence: {
    label: 'Not Going Today',
    effect: 'The child is not travelling today. No handovers are expected.',
  },
  schedule_edit: {
    label: 'Other Change (School)',
    effect: 'A school change to these children\'s day. Explain it in the note.',
  },
  gate_pickup: { label: 'Someone Else Collects At The Gate', effect: '' },
  home_collector: { label: 'Someone Else Collects At Home', effect: '' },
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
  const t = useText();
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
    ? t("Enter your PIN in My Phone to change the plan.")
    : chosen.length === 0
      ? t('Tick at least one child.')
      : versions.size > 1
        ? t('These children have different plans today. Change them one at a time.')
        : kind === 'self_release' && !explicit
          ? t('Tick the box to say they can walk home alone.')
          : kind === 'schedule_edit' && note.trim().length === 0
            ? t('Explain the change in the note.')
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
      onSaved(t`${t(CHANGE_TEXT[kind].label)} signed for ${names} (now plan v${first.planVersion + 1}).`);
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
        <strong>{t("Change Today's Plan")}</strong>
      </div>
      <RiderTicks
        title={t("Children")}
        riders={kids.map((k) => ({ ref: k.saltedRef, name: k.displayName, note: `plan v${k.planVersion} · ${k.expectedStages.join(' → ') || t('no travel')}` }))}
        ticked={ticked}
        onChange={setTicked}
      />
      <label className="field">
        <span>{t("Change")}</span>
        <select
          value={kind}
          onChange={(e) => {
            setKind(e.target.value as PlanChangeKind);
            setExplicit(false);
          }}
        >
          {options.map((k) => (
            <option key={k} value={k}>
              {t(CHANGE_TEXT[k].label)}
            </option>
          ))}
        </select>
      </label>
      <p className="muted">{t(CHANGE_TEXT[kind].effect)}</p>
      {kind === 'self_release' && (
        <label>
          <input type="checkbox" checked={explicit} onChange={(e) => setExplicit(e.target.checked)} />{' '}
          {t`As their guardian, I allow ${names || t('these children')} to leave the van alone at the home stop today. I am signing this myself.`}
        </label>
      )}
      <label className="field">
        <span>{t("Note")} {kind === 'schedule_edit' ? t('(required)') : t('(optional)')}</span>
        <input value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} />
      </label>
      {problem && <p className="muted">{problem}</p>}
      <Button size="full" variant="primary" disabled={busy || problem !== null} onClick={() => void save()}>
        {busy ? t('Saving…') : t('Save Change')}
      </Button>
      {error && <p className="state-box state-error">{t(error)}</p>}
    </div>
  );
}
