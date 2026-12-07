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

// The driver's route for today's trip.
//   - Start duty keeps the screen awake and turns on alarm sound.
//   - H1 morning boarding: the driver RECEIVES, so shows a signed offer QR to
//     the guardian, then scans the guardian's return.
//   - H4 home stop: the driver GIVES, so scans the guardian's offer QR and
//     shows a signed return. A child whose guardian approved a collector at
//     the home stop goes to that collector instead, after a live pass check.
//   - Self-release: a child whose guardian signed a self-release for today
//     leaves the van alone at the home stop; only the driver signs.
//   - SMS fallback: if a guardian cannot scan at H1 or H4, the coordinator
//     sends them a one-time code by SMS; the driver types it in and signs.
//     It is recorded as a weaker handover.
//   - H2 school arrival and H3 afternoon boarding: the gate checklist for
//     each school, signed as a batch with the gate staff.
//   - Driver transfer: hand the children on the van to another credentialed
//     driver (two-phone handover); a substitute driver not on any trip yet
//     can take over from here too.
//   - End of route: the sweep lists any child still on the van; the driver
//     signs the route close, which the coordinator refuses while one is.
//   - Sync status: each child's committed, pending or disputed state.
// After a driver transfer, only the driver who holds the children now sees
// their H2, H4 and self-release steps (handover/custodyStage.ts).
// While any handover is still open, the page holds its data (useTripPlans),
// so a refresh never removes a code the other phone still has to scan.

function holderPill(c: ChildPlan) {
  return <span className={`holder-pill holder-${c.currentHolder}`}>Holder: {c.currentHolder}</span>;
}

/** Children waiting for H1 at their home stop: still with the guardian, nothing signed yet. */
const needsH1 = (c: ChildPlan) => c.currentHolder === 'guardian' && c.lastReceiptHash === null && c.expectedStages.includes('H1');
/** With this driver after afternoon boarding (H3, or a transfer after it), waiting for H4. */
const needsH4 = (c: ChildPlan, me: string) => afterAfternoonBoarding(c) && heldBy(c, me) && c.expectedStages.includes('H4');

/** With this driver after H3 (or a transfer after it), with no H4 on today's plan: the guardian signed a self-release. */
const needsSelfRelease = (c: ChildPlan, me: string) =>
  afterAfternoonBoarding(c) &&
  heldBy(c, me) &&
  !c.expectedStages.includes('H4') &&
  c.expectedStages.includes('H3') &&
  !c.authorizedCollector;

/** The guardian approved a collector to receive this child at the home stop. */
const toHomeCollector = (c: ChildPlan) => c.authorizedCollector?.stopId.startsWith('home:') === true;

/** One offer covers one family on one plan version. */
function samePlan(kids: ChildPlan[]): ChildPlan[] {
  const v = kids[0]?.planVersion;
  return kids.filter((k) => k.planVersion === v);
}

export function DriverPage({ actor, onOpenSetup }: { actor: Actor; onOpenSetup: () => void }) {
  const signer = useActiveSigner();
  const duty = useDuty();
  const { state, reload, hold, held } = useTripPlans(actor);
  const [notice, setNotice] = useState<string | null>(null);

  const onTransfer = (r: CommitResult) => {
    setNotice(`Driver transfer recorded: ${r.updatedRiders.map((u) => `${u.riderId} → ${u.currentHolder}`).join(', ')}`);
    void reload();
  };

  if (state.status === 'loading') return <section className="card">Loading today&apos;s route…</section>;
  if (state.status === 'empty') {
    // A substitute driver has no trip until a transfer to them is recorded.
    return (
      <section className="card">
        <p className="state-box">{state.reason}</p>
        <div className="check-list">
          {notice && <p className="state-box">{notice}</p>}
          <ReceiveTransferCard actor={actor} signer={signer} onCommitted={onTransfer} />
        </div>
      </section>
    );
  }
  if (state.status === 'error') {
    return (
      <section className="card">
        <p className="state-box state-error">Could not load the route: {state.message}</p>
        <button type="button" onClick={() => void reload()}>
          Retry
        </button>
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

  return (
    <section className="card">
      <div className="trip-header">
        <div>
          <h2>{trip.vanLabel}</h2>
          <p className="muted">
            Trip <code>{trip.id}</code> · {trip.date} · {trip.status}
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
            <p className="state-box">This phone&apos;s key is locked. Unlock it to sign handovers.</p>
            <button type="button" onClick={onOpenSetup}>
              Open Device Setup
            </button>
          </div>
        )}

        {notice && <p className="state-box">{notice}</p>}

        <RiderSyncCard actor={actor} tripId={trip.id} plans={plans} />

        {[...families.entries()].map(([guardianId, kids]) => {
          const h1 = samePlan(kids.filter(needsH1));
          const h4 = samePlan(kids.filter((k) => needsH4(k, actor.id) && !toHomeCollector(k)));
          const h4Collector = kids.filter((k) => needsH4(k, actor.id) && toHomeCollector(k));
          const selfRelease = samePlan(kids.filter((k) => needsSelfRelease(k, actor.id)));
          const first = h1[0] ?? h4[0];
          return (
            <div key={guardianId} className="check-row">
              <div className="check-top">
                <strong>Stop {homeStopId(guardianId)}</strong>
              </div>
              <ul className="roster-list">
                {kids.map((k) => (
                  <li key={k.riderId} className="roster-row">
                    <span>
                      <strong>{k.displayName}</strong>{' '}
                      <span className="muted">
                        ({k.grade}, {schoolName.get(k.schoolId) ?? k.schoolId}) · last {k.lastEventKind ?? 'none'}
                      </span>
                    </span>
                    {holderPill(k)}
                  </li>
                ))}
              </ul>
              {signer && first && h1.length > 0 && (
                <ShowOfferPanel
                  key={`h1-${guardianId}-${h1.map((k) => k.riderId).join()}`}
                  actor={actor}
                  signer={signer}
                  title="H1 · Morning boarding: show this to the guardian"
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
                    setNotice(`H1 recorded: ${r.updatedRiders.map((u) => `${u.riderId} → ${u.currentHolder}`).join(', ')}`);
                    void reload();
                  }}
                  onHold={(on) => hold(`h1-${guardianId}`, on)}
                />
              )}
              {signer && h1.length > 0 && (
                <SmsFallbackPanel
                  key={`h1sms-${guardianId}-${h1.map((k) => k.riderId).join()}`}
                  actor={actor}
                  signer={signer}
                  tripId={trip.id}
                  event="H1"
                  stopId={homeStopId(guardianId)}
                  kids={h1}
                  onCommitted={(r) => {
                    setNotice(`H1 by SMS code (weaker): ${r.updatedRiders.map((u) => `${u.riderId} → ${u.currentHolder}`).join(', ')}`);
                    void reload();
                  }}
                  onHold={(on) => hold(`h1sms-${guardianId}`, on)}
                />
              )}
              {signer && h4.length > 0 && (
                <ScanOfferPanel
                  key={`h4-${guardianId}-${h4.map((k) => k.riderId).join()}`}
                  actor={actor}
                  signer={signer}
                  title="H4 · Home stop: scan the guardian's offer"
                  expect={{ event: 'H4', tripId: trip.id, giverRole: 'driver' }}
                  childName={(ref) => h4.find((k) => k.saltedRef === ref)?.displayName ?? null}
                  onCommitted={(r) => {
                    setNotice(`H4 recorded: ${r.updatedRiders.map((u) => `${u.riderId} → ${u.currentHolder}`).join(', ')}`);
                    void reload();
                  }}
                  onHold={(on) => hold(`h4-${guardianId}`, on)}
                />
              )}
              {signer && h4.length > 0 && (
                <SmsFallbackPanel
                  key={`h4sms-${guardianId}-${h4.map((k) => k.riderId).join()}`}
                  actor={actor}
                  signer={signer}
                  tripId={trip.id}
                  event="H4"
                  stopId={homeStopId(guardianId)}
                  kids={h4}
                  onCommitted={(r) => {
                    setNotice(`H4 by SMS code (weaker): ${r.updatedRiders.map((u) => `${u.riderId} → ${u.currentHolder}`).join(', ')}`);
                    void reload();
                  }}
                  onHold={(on) => hold(`h4sms-${guardianId}`, on)}
                />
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
                    setNotice(`H4 to collector: ${r.updatedRiders.map((u) => `${u.riderId} → ${u.currentHolder}`).join(', ')}`);
                    void reload();
                  }}
                  onHold={(on) => hold(`h4c-${guardianId}`, on)}
                />
              )}
            </div>
          );
        })}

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
      </div>
    </section>
  );
}