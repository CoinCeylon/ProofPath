import type { Hex } from '@proofpath/protocol';
import type { Actor } from '../api.js';
import type { DeviceSigner } from '../device/deviceKey.js';
import type { ChildPlan } from '../handover/coordinator.js';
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

/** On the van after morning boarding: ready to hand over at the gate (H2). */
const onVanAfterH1 = (c: ChildPlan) => c.currentHolder === 'driver' && c.lastEventKind === 'H1' && c.expectedStages.includes('H2');
/** At school after arrival: ready to board in the afternoon (H3). */
const atSchoolAfterH2 = (c: ChildPlan) => c.currentHolder === 'school' && c.lastEventKind === 'H2' && c.expectedStages.includes('H3');

export function SchoolGate({
  actor,
  signer,
  role,
  tripId,
  schoolId,
  schoolName,
  plans,
  onDone,
}: {
  actor: Actor;
  signer: DeviceSigner;
  role: 'driver' | 'gate_staff';
  tripId: string;
  schoolId: string;
  schoolName: string;
  plans: ChildPlan[];
  onDone: (result: GateClaimResult) => void;
}) {
  const kids = plans.filter((p) => p.schoolId === schoolId);
  const first = kids[0];
  if (!first) return null;

  const arriving = kids.filter(onVanAfterH1);
  const boarding = kids.filter(atSchoolAfterH2);
  const riderName = (riderId: string) => kids.find((k) => k.riderId === riderId)?.displayName ?? riderId;
  const base = (k: ChildPlan): TickRider => ({
    ref: k.saltedRef,
    name: k.displayName,
    note: `with ${k.lastHolderActorId ?? k.currentHolder}, last ${k.lastEventKind ?? 'none'}`,
  });
  const parentWhen = (ok: (c: ChildPlan) => boolean) => (ref: Hex) => {
    const k = kids.find((c) => c.saltedRef === ref);
    return k && ok(k) ? k.lastReceiptHash : null;
  };
  const common = { actor, signer, tripId, schoolId, riderName, onDone };
  const keyOf = (phase: string, list: ChildPlan[]) => `${phase}-${schoolId}-${list.map((k) => k.riderId).join()}`;

  return (
    <div className="check-row">
      <div className="check-top">
        <strong>Gate checklist · {schoolName}</strong>
      </div>
      {arriving.length === 0 && boarding.length === 0 && (
        <p className="muted">Nothing to sign at this gate right now.</p>
      )}

      {arriving.length > 0 &&
        (role === 'driver' ? (
          <GateGiverPanel
            key={keyOf('H2', arriving)}
            {...common}
            title="H2 · School arrival: scan the gate staff's offer"
            phase="H2"
            riders={kids.map((k) => ({ ...base(k), disabled: !onVanAfterH1(k) }))}
            parentFor={parentWhen(onVanAfterH1)}
            defaultTicked={arriving.map((k) => k.saltedRef)}
          />
        ) : (
          <GateReceiverPanel
            key={keyOf('H2', arriving)}
            {...common}
            title="H2 · School arrival: tick who you see, then show the driver"
            phase="H2"
            planVersion={first.planVersion}
            riders={kids.map(base)}
            defaultTicked={arriving.map((k) => k.saltedRef)}
          />
        ))}

      {boarding.length > 0 &&
        (role === 'gate_staff' ? (
          <GateGiverPanel
            key={keyOf('H3', boarding)}
            {...common}
            title="H3 · Afternoon boarding: scan the driver's offer"
            phase="H3"
            riders={kids.map((k) => ({ ...base(k), disabled: !atSchoolAfterH2(k) }))}
            parentFor={parentWhen(atSchoolAfterH2)}
            defaultTicked={boarding.map((k) => k.saltedRef)}
          />
        ) : (
          <GateReceiverPanel
            key={keyOf('H3', boarding)}
            {...common}
            title="H3 · Afternoon boarding: tick who boards, then show the gate staff"
            phase="H3"
            planVersion={first.planVersion}
            riders={kids.map(base)}
            defaultTicked={boarding.map((k) => k.saltedRef)}
          />
        ))}
    </div>
  );
}