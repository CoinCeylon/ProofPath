import { useState } from 'react';
import type { Actor } from './api.js';
import { ReleaseToCollectorPanel } from './collector/ReleaseToCollectorPanel.js';
import { useActiveSigner } from './device/session.js';
import { DutyCard } from './duty/DutyCard.js';
import { useDuty } from './duty/useDuty.js';
import { SelfReleasePanel } from './fallback/SelfReleasePanel.js';
import { SmsFallbackPanel } from './fallback/SmsFallbackPanel.js';
import { GiveTransferPanel, ReceiveTransferCard } from './fallback/TransferPanels.js';
import { describeGateResult } from './gate/gateApi.js';
import { SchoolGate } from './gate/SchoolGate.js';
import type { ChildPlan, CommitResult } from './handover/coordinator.js';
import { afterAfternoonBoarding, heldBy } from './handover/custodyStage.js';
import { ScanOfferPanel } from './handover/ScanOfferPanel.js';
import { ShowOfferPanel } from './handover/ShowOfferPanel.js';
import { childLinks, homeStopId, makeStopOffer } from './handover/stopSigning.js';
import { useTripPlans } from './handover/useTripPlans.js';
import { SweepCard } from './incidents/SweepCard.js';
import { RiderSyncCard } from './sync/RiderSyncCard.js';
import { useAppMode } from './ui/mode.js';
import { IconButton, DetailHelp, Button, childStatusView, CollapsiblePanel, StatusBadge } from './ui/primitives.js';

const needsH1 = (c: ChildPlan) =>
  c.currentHolder === 'guardian' && c.lastReceiptHash === null && c.expectedStages.includes('H1');
const needsH4 = (c: ChildPlan, me: string) =>
  afterAfternoonBoarding(c) && heldBy(c, me) && c.expectedStages.includes('H4');
const needsSelfRelease = (c: ChildPlan, me: string) =>
  afterAfternoonBoarding(c) &&
  heldBy(c, me) &&
  !c.expectedStages.includes('H4') &&
  c.expectedStages.includes('H3') &&
  !c.authorizedCollector;
const toHomeCollector = (c: ChildPlan) => c.authorizedCollector?.stopId.startsWith('home:') === true;

function samePlan(kids: ChildPlan[]): ChildPlan[] {
  const v = kids[0]?.planVersion;
  return kids.filter((k) => k.planVersion === v);
}

export function DriverPage({ actor, onOpenSetup }: { actor: Actor; onOpenSetup: () => void }) {
  const { isDev } = useAppMode();
  const signer = useActiveSigner();
  const duty = useDuty();
  const { state, reload, hold, held } = useTripPlans(actor);
  const [notice, setNotice] = useState<string | null>(null);

  const onTransfer = (r: CommitResult) => {
    setNotice(`Driver transfer recorded (${r.updatedRiders.length}).`);
    void reload();
  };

  if (state.status === 'loading') return <section className="card">Loading today&apos;s route…</section>;
  if (state.status === 'empty') {
    return (
      <section className="card">
        <p className="state-box">{state.reason}</p>
        {notice && <p className="state-box">{notice}</p>}
        <ReceiveTransferCard actor={actor} signer={signer} onCommitted={onTransfer} />
      </section>
    );
  }
  if (state.status === 'error') {
    return (
      <section className="card">
        <p className="state-box state-error">Could not load route: {state.message}</p>
        <Button size="action" variant="secondary" onClick={() => void reload()}>
          Retry
        </Button>
      </section>
    );
  }

  const { trip, schools, plans } = state.data;
  const schoolName = new Map(schools.map((s) => [s.id, s.name]));
  const families = new Map<string, ChildPlan[]>();
  for (const p of plans) {
    const key = p.guardianIds[0] ?? 'unknown';
    families.set(key, [...(families.get(key) ?? []), p]);
  }
  const riderName = (id: string) => plans.find((p) => p.riderId === id)?.displayName ?? id;
  const onVanCount = plans.filter((p) => heldBy(p, actor.id)).length;

  return (
    <div className="check-list">
      <section className="card">
        <div className="trip-header">
          <div className="trip-title-block">
            <h2>{trip.vanLabel}</h2>
            <p className="muted">
              {trip.date} · {onVanCount} on van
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
              <p className="muted">Unlock with your PIN to sign handovers.</p>
            </div>
            <Button size="full" variant="primary" onClick={onOpenSetup}>
              Open Device Setup
            </Button>
          </div>
        )}

        {notice && <p className="state-box">{notice}</p>}

        {/* Home Stops */}
        {[...families.entries()].map(([guardianId, kids], idx) => {
          const h1 = samePlan(kids.filter(needsH1));
          const h4 = samePlan(kids.filter((k) => needsH4(k, actor.id) && !toHomeCollector(k)));
          const h4Collector = kids.filter((k) => needsH4(k, actor.id) && toHomeCollector(k));
          const selfRelease = samePlan(kids.filter((k) => needsSelfRelease(k, actor.id)));
          const first = h1[0] ?? h4[0];
          const stopTitle = `Home Stop ${idx + 1}`;

          return (
            <div key={guardianId} className="check-row">
              <div className="check-top">
                <div className="inline-heading">
                  <strong>{stopTitle}</strong>
                  {isDev && <DetailHelp label="Stop Details">{homeStopId(guardianId)}</DetailHelp>}
                </div>
                <StatusBadge tone="idle">{kids.length} Rider{kids.length === 1 ? '' : 's'}</StatusBadge>
              </div>
              <ul className="roster-list">
                {kids.map((k) => {
                  const st = childStatusView(k, isDev);
                  return (
                    <li key={k.riderId} className="roster-row">
                      <div className="inline-heading">
                        <strong>{k.displayName}</strong>
                        <DetailHelp label={`Rider Details for ${k.displayName}`}>
                          <p>Grade {k.grade}</p>
                          <p>{schoolName.get(k.schoolId) ?? k.schoolId}</p>
                        </DetailHelp>
                      </div>
                      <StatusBadge tone={st.tone}>{st.label}</StatusBadge>
                    </li>
                  );
                })}
              </ul>

              {signer && first && h1.length > 0 && (
                <ShowOfferPanel
                  key={`h1-${guardianId}-${h1.map((k) => k.riderId).join()}`}
                  actor={actor}
                  signer={signer}
                  title="Morning Boarding · Show QR to Guardian"
                  makeOffer={(s) =>
                    makeStopOffer(s, {
                      event: 'H1',
                      tripId: trip.id,
                      stopId: homeStopId(guardianId),
                      planVersion: first.planVersion,
                      giverRole: 'guardian',
                      receiverRole: 'driver',
                      children: childLinks('H1', h1),
                    })
                  }
                  childName={(ref) => plans.find((p) => p.saltedRef === ref)?.displayName ?? `${ref.slice(0, 8)}…`}
                  onCommitted={(r) => {
                    setNotice(`Morning boarding recorded (${r.updatedRiders.length}).`);
                    void reload();
                  }}
                  onHold={(on) => hold(`h1-${guardianId}`, on)}
                />
              )}

              {signer && h1.length > 0 && (
                <CollapsiblePanel title="SMS Code Fallback (Morning)">
                  <SmsFallbackPanel
                    key={`h1sms-${guardianId}-${h1.map((k) => k.riderId).join()}`}
                    actor={actor}
                    signer={signer}
                    tripId={trip.id}
                    event="H1"
                    stopId={homeStopId(guardianId)}
                    kids={h1}
                    onCommitted={(r) => {
                      setNotice(`Morning boarding recorded by SMS (${r.updatedRiders.length}).`);
                      void reload();
                    }}
                    onHold={(on) => hold(`h1sms-${guardianId}`, on)}
                  />
                </CollapsiblePanel>
              )}

              {signer && h4.length > 0 && (
                <ScanOfferPanel
                  key={`h4-${guardianId}-${h4.map((k) => k.riderId).join()}`}
                  actor={actor}
                  signer={signer}
                  title="Home Drop-Off · Scan Guardian Offer"
                  expect={{ event: 'H4', tripId: trip.id, giverRole: 'driver' }}
                  childName={(ref) => h4.find((k) => k.saltedRef === ref)?.displayName ?? null}
                  onCommitted={(r) => {
                    setNotice(`Home drop-off recorded (${r.updatedRiders.length}).`);
                    void reload();
                  }}
                  onHold={(on) => hold(`h4-${guardianId}`, on)}
                />
              )}

              {signer && h4.length > 0 && (
                <CollapsiblePanel title="SMS Code Fallback (Home)">
                  <SmsFallbackPanel
                    key={`h4sms-${guardianId}-${h4.map((k) => k.riderId).join()}`}
                    actor={actor}
                    signer={signer}
                    tripId={trip.id}
                    event="H4"
                    stopId={homeStopId(guardianId)}
                    kids={h4}
                    onCommitted={(r) => {
                      setNotice(`Home drop-off recorded by SMS (${r.updatedRiders.length}).`);
                      void reload();
                    }}
                    onHold={(on) => hold(`h4sms-${guardianId}`, on)}
                  />
                </CollapsiblePanel>
              )}

              {signer && selfRelease.length > 0 && (
                <SelfReleasePanel
                  key={`sr-${guardianId}-${selfRelease.map((k) => k.riderId).join()}`}
                  actor={actor}
                  signer={signer}
                  tripId={trip.id}
                  stopId={homeStopId(guardianId)}
                  kids={selfRelease}
                  onDone={(message) => {
                    setNotice(message);
                    void reload();
                  }}
                />
              )}

              {signer && h4Collector.length > 0 && (
                <ReleaseToCollectorPanel
                  key={`h4c-${guardianId}-${h4Collector.map((k) => k.riderId).join()}`}
                  actor={actor}
                  signer={signer}
                  tripId={trip.id}
                  event="H4"
                  kids={h4Collector}
                  onCommitted={(r) => {
                    setNotice(`Released to collector (${r.updatedRiders.length}).`);
                    void reload();
                  }}
                  onHold={(on) => hold(`h4c-${guardianId}`, on)}
                />
              )}
            </div>
          );
        })}

        {/* School Gate Checklists */}
        {signer &&
          trip.schoolIds.map((schoolId) => (
            <SchoolGate
              key={schoolId}
              actor={actor}
              signer={signer}
              role="driver"
              tripId={trip.id}
              schoolId={schoolId}
              schoolName={schoolName.get(schoolId) ?? schoolId}
              plans={plans}
              onDone={(r) => {
                setNotice(describeGateResult(r, riderName));
                void reload();
              }}
              onHold={hold}
            />
          ))}
      </section>

      {/* Secondary Driver Operations — Collapsible */}
      <section className="card compact">
        <CollapsiblePanel
          title="End of Route Sweep"
          badge={
            <StatusBadge tone={onVanCount > 0 ? 'danger' : 'pass'}>
              {onVanCount > 0 ? `${onVanCount} On Van` : 'Van Empty'}
            </StatusBadge>
          }
        >
          <SweepCard
            actor={actor}
            signer={signer}
            tripId={trip.id}
            refreshKey={`${trip.status}|${plans.map((p) => `${p.riderId}:${p.currentHolder}`).join()}`}
            onClosed={(message) => {
              setNotice(message);
              void reload();
            }}
          />
        </CollapsiblePanel>

        <CollapsiblePanel title="Driver Transfer" subtitle="Hand off or take over van">
          {signer && (
            <GiveTransferPanel
              actor={actor}
              signer={signer}
              tripId={trip.id}
              kids={plans.filter((p) => heldBy(p, actor.id))}
              onCommitted={onTransfer}
              onHold={(on) => hold('transfer-give', on)}
            />
          )}
          <ReceiveTransferCard actor={actor} signer={signer} onCommitted={onTransfer} />
        </CollapsiblePanel>

        <CollapsiblePanel title="Sync Status" subtitle="Per-rider sync state">
          <RiderSyncCard actor={actor} tripId={trip.id} plans={plans} />
        </CollapsiblePanel>
      </section>
    </div>
  );
}
