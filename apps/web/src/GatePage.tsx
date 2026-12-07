import { useState } from 'react';
import type { Actor } from './api.js';
import { useActiveSigner } from './device/session.js';
import { DutyCard } from './duty/DutyCard.js';
import { useDuty } from './duty/useDuty.js';
import { ReleaseToCollectorPanel } from './collector/ReleaseToCollectorPanel.js';
import { AbsencePanel } from './fallback/AbsencePanel.js';
import { describeGateResult } from './gate/gateApi.js';
import { SchoolGate } from './gate/SchoolGate.js';
import type { ChildPlan } from './handover/coordinator.js';
import { ShowOfferPanel } from './handover/ShowOfferPanel.js';
import { childLinks, gateStopId, makeStopOffer } from './handover/stopSigning.js';
import { useTripPlans } from './handover/useTripPlans.js';
import { PlanEditorPanel } from './incidents/PlanEditorPanel.js';
import { RiderSyncCard } from './sync/RiderSyncCard.js';

// The gate staff's page for their own school: start duty, then the gate
// checklist (H2 school arrival, H3 afternoon boarding) with the driver.
// Children whose guardian approved a collector at this gate are released to
// that collector (gate pickup) after a live pass check, instead of boarding.
// A child whose guardian signed a direct drop-off is received here from the
// guardian (the staff phone shows the offer, the guardian scans it).
// School staff may also sign authorised schedule edits and confirmed absences,
// and mark several children absent at once with one school signature.
// The sync status shows each child as committed, pending or disputed.
// While a batch is still open, the page holds its data (useTripPlans), so a
// refresh never removes a code the other phone still has to scan.

/** The guardian brings this child to the gate themselves today (no H1 or H2), and has not yet. */
const awaitsDirectDropoff = (c: ChildPlan, schoolId: string) =>
  c.schoolId === schoolId &&
  c.currentHolder === 'guardian' &&
  c.lastReceiptHash === null &&
  c.expectedStages.length > 0 &&
  !c.expectedStages.includes('H1');

/** One offer covers one family on one plan version. */
function dropoffFamilies(kids: ChildPlan[]): ChildPlan[][] {
  const groups = new Map<string, ChildPlan[]>();
  for (const k of kids) {
    const key = `${k.guardianIds[0] ?? 'unknown'}|v${k.planVersion}`;
    groups.set(key, [...(groups.get(key) ?? []), k]);
  }
  return [...groups.values()];
}

/** At school, waiting for an approved collector at this school's gate. */
const awaitsGatePickup = (c: ChildPlan, schoolId: string) =>
  c.currentHolder === 'school' && c.authorizedCollector?.stopId === `gate:${schoolId}`;

export function GatePage({ actor, onOpenSetup }: { actor: Actor; onOpenSetup: () => void }) {
  const signer = useActiveSigner();
  const duty = useDuty();
  const { state, reload, hold, held } = useTripPlans(actor);
  const [notice, setNotice] = useState<string | null>(null);

  if (!actor.schoolId) return <section className="card">This gate staff account has no school.</section>;
  if (state.status === 'loading') return <section className="card">Loading today&apos;s gate list…</section>;
  if (state.status === 'empty') return <section className="card">{state.reason}</section>;
  if (state.status === 'error') {
    return (
      <section className="card">
        <p className="state-box state-error">Could not load the gate list: {state.message}</p>
        <button type="button" onClick={() => void reload()}>
          Retry
        </button>
      </section>
    );
  }

  const { trip, schools, plans } = state.data;
  const schoolId = actor.schoolId;
  const schoolName = schools.find((s) => s.id === schoolId)?.name ?? schoolId;
  const riderName = (id: string) => plans.find((p) => p.riderId === id)?.displayName ?? id;
  const pickups = plans.filter((k) => awaitsGatePickup(k, schoolId));
  const dropoffs = dropoffFamilies(plans.filter((k) => awaitsDirectDropoff(k, schoolId)));

  return (
    <section className="card">
      <div className="trip-header">
        <div>
          <h2>{schoolName} gate</h2>
          <p className="muted">
            {trip.vanLabel} · trip <code>{trip.id}</code> · {trip.date}
          </p>
        </div>
        <div className="trip-actions">
          <button type="button" onClick={() => void reload()}>
            {held ? 'Refresh (after the open handover)' : 'Refresh'}
          </button>
        </div>
      </div>

      <div className="check-list">
        <DutyCard duty={duty} />

        {!signer && (
          <div className="check-row">
            <p className="state-box">This phone&apos;s key is locked. Unlock it to sign the gate list.</p>
            <button type="button" onClick={onOpenSetup}>
              Open Device Setup
            </button>
          </div>
        )}

        {notice && <p className="state-box">{notice}</p>}

        <RiderSyncCard actor={actor} tripId={trip.id} plans={plans} />

        <ul className="roster-list">
          {plans.map((k) => (
            <li key={k.riderId} className="roster-row">
              <span>
                <strong>{k.displayName}</strong> <span className="muted">({k.grade}) · last {k.lastEventKind ?? 'none'}</span>
              </span>
              <span className={`holder-pill holder-${k.currentHolder}`}>Holder: {k.currentHolder}</span>
            </li>
          ))}
        </ul>

        {signer && (
          <SchoolGate
            actor={actor}
            signer={signer}
            role="gate_staff"
            tripId={trip.id}
            schoolId={schoolId}
            schoolName={schoolName}
            plans={plans}
            onDone={(r) => {
              setNotice(describeGateResult(r, riderName));
              void reload();
            }}
            onHold={hold}
          />
        )}

        {signer &&
          dropoffs.map((family) => {
            const first = family[0]!;
            const key = `dropoff-${family.map((k) => k.riderId).join()}`;
            return (
              <ShowOfferPanel
                key={key}
                actor={actor}
                signer={signer}
                title={`Direct drop-off: show this to the guardian of ${family.map((k) => k.displayName).join(', ')}`}
                makeOffer={(s) =>
                  makeStopOffer(s, {
                    event: 'direct_dropoff',
                    tripId: trip.id,
                    stopId: gateStopId(schoolId),
                    planVersion: first.planVersion,
                    giverRole: 'guardian',
                    receiverRole: 'gate_staff',
                    children: childLinks('direct_dropoff', family),
                  })
                }
                childName={(ref) => plans.find((p) => p.saltedRef === ref)?.displayName ?? `${ref.slice(0, 8)}…`}
                onCommitted={(r) => {
                  setNotice(`Received from the guardian: ${r.updatedRiders.map((u) => `${riderName(u.riderId)} → ${u.currentHolder}`).join(', ')}`);
                  void reload();
                }}
                onHold={(on) => hold(key, on)}
              />
            );
          })}

        {signer && pickups.length > 0 && (
          <ReleaseToCollectorPanel
            key={`gate-pickup-${pickups.map((k) => k.riderId).join()}`}
            actor={actor}
            signer={signer}
            tripId={trip.id}
            event="gate_pickup"
            kids={pickups}
            onCommitted={(r) => {
              setNotice(`Released to collector: ${r.updatedRiders.map((u) => `${riderName(u.riderId)} → ${u.currentHolder}`).join(', ')}`);
              void reload();
            }}
            onHold={(on) => hold('gate-pickup', on)}
          />
        )}

        <AbsencePanel
          actor={actor}
          signer={signer}
          tripId={trip.id}
          schoolId={schoolId}
          kids={plans}
          onSaved={(message) => {
            setNotice(message);
            void reload();
          }}
        />

        <PlanEditorPanel
          actor={actor}
          signer={signer}
          tripId={trip.id}
          kids={plans}
          onSaved={(message) => {
            setNotice(message);
            void reload();
          }}
        />
      </div>
    </section>
  );
}