import { useText } from '../ui/language.js';
import type { Hex } from '@proofpath/protocol';
import type { Actor } from '../api.js';
import type { DeviceSigner } from '../device/deviceKey.js';
import type { ChildPlan } from '../handover/coordinator.js';
import { afterMorningBoarding, atSchoolForAfternoon, heldBy } from '../handover/custodyStage.js';
import type { GateClaimResult } from './gateApi.js';
import { GateGiverPanel } from './GateGiverPanel.js';
import { GateReceiverPanel } from './GateReceiverPanel.js';
import type { TickRider } from './RiderTicks.js';

// The gate checklist for one school on one trip, from either side:
//
//              H2 school arrival            H3 afternoon boarding
//   driver     gives  (scans the offer)     receives (shows the offer)
//   gate staff receives (shows the offer)   gives  (scans the offer)
//
// The batch roster is every child of this school on the trip. Each phone
// ticks only what it sees; only children both phones tick will move.
//
// A batch is signed for ONE plan version, and the coordinator moves a child
// only if the child is on that version. So children are split into one batch
// per plan version: usually just one, but if a child's plan changed (for
// example a collector was added), that child gets a batch of its own version
// and is never ticked in another version's batch.

// Who is ready (handover/custodyStage.ts): H2 takes children on the van after
// morning boarding, also after a driver transfer (only the driver holding
// them now hands them over); H3 takes children at school after arriving by
// van OR being dropped off at the gate by their guardian.

/** On the van after morning boarding (or a transfer after it): ready to hand over at the gate (H2). */
const onVanAfterH1 = (c: ChildPlan) => afterMorningBoarding(c) && c.expectedStages.includes('H2');
/** At school after arriving by van or a direct drop-off: ready to board in the afternoon (H3). */
const atSchoolAfterH2 = (c: ChildPlan) => atSchoolForAfternoon(c) && c.expectedStages.includes('H3');

/** The distinct plan versions among these children, lowest first. */
function versionsOf(list: ChildPlan[]): number[] {
  return [...new Set(list.map((k) => k.planVersion))].sort((a, b) => a - b);
}

export function SchoolGate({
  actor,
  signer,
  role,
  tripId,
  schoolId,
  schoolName,
  plans,
  onDone,
  onHold,
}: {
  actor: Actor;
  signer: DeviceSigner;
  role: 'driver' | 'gate_staff';
  tripId: string;
  schoolId: string;
  schoolName: string;
  plans: ChildPlan[];
  onDone: (result: GateClaimResult) => void;
  /** Holds the page while a batch panel, named by key, is still open (see useTripPlans). */
  onHold?: (key: string, on: boolean) => void;
}) {
  const t = useText();
  const kids = plans.filter((p) => p.schoolId === schoolId);
  if (kids.length === 0) return null;

  // A driver hands over only the children it holds now; the gate sees every child on the van.
  const isArriving = (k: ChildPlan) => onVanAfterH1(k) && (role !== 'driver' || heldBy(k, actor.id));
  const arriving = kids.filter(isArriving);
  const boarding = kids.filter(atSchoolAfterH2);
  const riderName = (riderId: string) => kids.find((k) => k.riderId === riderId)?.displayName ?? riderId;
  const base = (k: ChildPlan): TickRider => ({
    ref: k.saltedRef,
    name: k.displayName,
    note: `with ${k.lastHolderActorId ?? k.currentHolder}, last ${k.lastEventKind ?? 'none'}, plan v${k.planVersion}`,
  });
  const parentWhen = (ok: (c: ChildPlan) => boolean, v: number) => (ref: Hex) => {
    const k = kids.find((c) => c.saltedRef === ref);
    return k && k.planVersion === v && ok(k) ? k.lastReceiptHash : null;
  };
  const common = { actor, signer, tripId, schoolId, riderName, onDone };
  const batchKey = (phase: string, v: number) => `gate-${phase}-${schoolId}-v${v}`;
  const holdFor = (key: string) => (on: boolean) => onHold?.(key, on);
  const keyOf = (phase: string, v: number, list: ChildPlan[]) =>
    `${batchKey(phase, v)}-${list.map((k) => k.riderId).join()}`;
  const titleOf = (text: string, v: number, versions: number[]) => (versions.length > 1 ? t`${text} (Group ${versions.indexOf(v) + 1})` : text);
  const arrivingVersions = versionsOf(arriving);
  const boardingVersions = versionsOf(boarding);

  return (
    <div className="check-list">
      <div className="check-top">
        <strong>{t("Gate Handover ·")} {schoolName}</strong>
      </div>
      {arriving.length === 0 && boarding.length === 0 && (
        <p className="muted">{t("Nothing to do at the gate right now.")}</p>
      )}

      {arrivingVersions.map((v) => {
        const these = arriving.filter((k) => k.planVersion === v);
        const ready = (k: ChildPlan) => k.planVersion === v && isArriving(k);
        return role === 'driver' ? (
          <GateGiverPanel
            key={keyOf('H2', v, these)}
            {...common}
            title={titleOf(t('School Arrival · Scan The Gate Code'), v, arrivingVersions)}
            phase="H2"
            planVersion={v}
            riders={kids.map((k) => ({ ...base(k), disabled: !ready(k) }))}
            parentFor={parentWhen(isArriving, v)}
            defaultTicked={these.map((k) => k.saltedRef)}
            onHold={holdFor(batchKey('H2', v))}
          />
        ) : (
          <GateReceiverPanel
            key={keyOf('H2', v, these)}
            {...common}
            title={titleOf(t('School Arrival · Tick Children, Show Your Code'), v, arrivingVersions)}
            phase="H2"
            planVersion={v}
            riders={kids.map((k) => ({ ...base(k), disabled: k.planVersion !== v }))}
            defaultTicked={these.map((k) => k.saltedRef)}
            onHold={holdFor(batchKey('H2', v))}
          />
        );
      })}

      {boardingVersions.map((v) => {
        const these = boarding.filter((k) => k.planVersion === v);
        const ready = (k: ChildPlan) => k.planVersion === v && atSchoolAfterH2(k);
        return role === 'gate_staff' ? (
          <GateGiverPanel
            key={keyOf('H3', v, these)}
            {...common}
            title={titleOf(t("Afternoon Pickup · Scan The Driver's Code"), v, boardingVersions)}
            phase="H3"
            planVersion={v}
            riders={kids.map((k) => ({ ...base(k), disabled: !ready(k) }))}
            parentFor={parentWhen(atSchoolAfterH2, v)}
            defaultTicked={these.map((k) => k.saltedRef)}
            onHold={holdFor(batchKey('H3', v))}
          />
        ) : (
          <GateReceiverPanel
            key={keyOf('H3', v, these)}
            {...common}
            title={titleOf(t('Afternoon Pickup · Tick Children, Show Your Code'), v, boardingVersions)}
            phase="H3"
            planVersion={v}
            riders={kids.map((k) => ({ ...base(k), disabled: k.planVersion !== v }))}
            defaultTicked={these.map((k) => k.saltedRef)}
            onHold={holdFor(batchKey('H3', v))}
          />
        );
      })}
    </div>
  );
}