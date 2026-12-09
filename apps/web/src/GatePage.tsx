import { useState } from 'react';
import type { Actor } from './api.js';
import { ReleaseToCollectorPanel } from './collector/ReleaseToCollectorPanel.js';
import { useActiveSigner } from './device/session.js';
import { DutyCard } from './duty/DutyCard.js';
import { useDuty } from './duty/useDuty.js';
import { AbsencePanel } from './fallback/AbsencePanel.js';
import { describeGateResult } from './gate/gateApi.js';
import { SchoolGate } from './gate/SchoolGate.js';
import type { ChildPlan } from './handover/coordinator.js';
import { ShowOfferPanel } from './handover/ShowOfferPanel.js';
import { childLinks, gateStopId, makeStopOffer } from './handover/stopSigning.js';
import { useTripPlans } from './handover/useTripPlans.js';
import { PlanEditorPanel } from './incidents/PlanEditorPanel.js';
import { RiderSyncCard } from './sync/RiderSyncCard.js';
import { useAppMode } from './ui/mode.js';
import { IconButton, DetailHelp, Button, childStatusView, CollapsiblePanel, StatusBadge } from './ui/primitives.js';

const awaitsDirectDropoff = (c: ChildPlan, schoolId: string) =>
  c.schoolId === schoolId &&
  c.currentHolder === 'guardian' &&
  c.lastReceiptHash === null &&
  c.expectedStages.length > 0 &&
  !c.expectedStages.includes('H1');

function dropoffFamilies(kids: ChildPlan[]): ChildPlan[][] {
  const groups = new Map<string, ChildPlan[]>();
  for (const k of kids) {
    const key = `${k.guardianIds[0] ?? 'unknown'}|v${k.planVersion}`;
    groups.set(key, [...(groups.get(key) ?? []), k]);
  }
  return [...groups.values()];
}

const awaitsGatePickup = (c: ChildPlan, schoolId: string) =>
  c.currentHolder === 'school' && c.authorizedCollector?.stopId === `gate:${schoolId}`;

export function GatePage({ actor, onOpenSetup }: { actor: Actor; onOpenSetup: () => void }) {
  const { isDev } = useAppMode();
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
        <p className="state-box state-error">Could not load gate list: {state.message}</p>
        <Button size="action" variant="secondary" onClick={() => void reload()}>
          Retry
        </Button>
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
    <div className="check-list">
      <section className="card">
        <div className="trip-header">
          <div className="trip-title-block">
            <h2>{schoolName} Gate</h2>
            <p className="muted">
              {trip.vanLabel} · {trip.date}
            </p>
          </div>
          <div className="trip-actions">
            {isDev && <DetailHelp label="Trip Details"><p>Trip ID · {trip.id}</p></DetailHelp>}
            <IconButton
              icon={held ? 'clock' : 'refresh'}
              label={held ? 'Refresh After Handover' : 'Refresh'}
              onClick={() => void reload()}
            />
          </div>
        </div>

        <DutyCard duty={duty} />

        {!signer && (
          <div className="lock-cta-box">
            <div>
              <strong>Signing Key: Locked</strong>
              <p className="muted">Unlock with your PIN to sign gate checklists.</p>
            </div>
            <Button size="full" variant="primary" onClick={onOpenSetup}>
              Open Device Setup
            </Button>
          </div>
        )}

        {notice && <p className="state-box">{notice}</p>}

        <ul className="roster-list">
          {plans.map((k) => {
            const st = childStatusView(k, isDev);
            return (
              <li key={k.riderId} className="roster-row">
                <div className="inline-heading">
                  <strong>{k.displayName}</strong>
                  <DetailHelp label={`Rider Details for ${k.displayName}`}>
                    <p>Grade {k.grade}</p>
                    {isDev && <p>Last event · {k.lastEventKind ?? 'none'}</p>}
                  </DetailHelp>
                </div>
                <StatusBadge tone={st.tone}>{st.label}</StatusBadge>
              </li>
            );
          })}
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
                title={`Direct Drop-Off · ${family.map((k) => k.displayName).join(', ')}`}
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
                  setNotice(`Received at gate (${r.updatedRiders.length}).`);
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
              setNotice(`Released to collector (${r.updatedRiders.length}).`);
              void reload();
            }}
            onHold={(on) => hold('gate-pickup', on)}
          />
        )}
      </section>

      {/* Secondary Gate Tools — Collapsible */}
      <section className="card compact">
        <CollapsiblePanel title="Mark Absence" subtitle="Confirm students not travelling">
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
        </CollapsiblePanel>

        <CollapsiblePanel title="Schedule & Plan Edits" subtitle="Authorised school updates">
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
        </CollapsiblePanel>

        <CollapsiblePanel title="Sync Status" subtitle="Per-student sync state">
          <RiderSyncCard actor={actor} tripId={trip.id} plans={plans} />
        </CollapsiblePanel>
      </section>
    </div>
  );
}
