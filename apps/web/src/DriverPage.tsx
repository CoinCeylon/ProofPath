import { useState } from 'react';
import type { Actor } from './api.js';
import { useActiveSigner } from './device/session.js';
import { useDuty } from './duty/useDuty.js';
import type { ChildPlan } from './handover/coordinator.js';
import { ScanOfferPanel } from './handover/ScanOfferPanel.js';
import { ShowOfferPanel } from './handover/ShowOfferPanel.js';
import { childLinks, homeStopId, makeStopOffer } from './handover/stopSigning.js';
import { useTripPlans } from './handover/useTripPlans.js';

// The driver's route for today's trip.
//   - Start duty keeps the screen awake and turns on alarm sound.
//   - H1 morning boarding: the driver RECEIVES, so shows a signed offer QR to
//     the guardian, then scans the guardian's return.
//   - H4 home stop: the driver GIVES, so scans the guardian's offer QR and
//     shows a signed return.
//   - H2/H3 at the school gate are batch handovers (the gate checklist).

function holderPill(c: ChildPlan) {
  return <span className={`holder-pill holder-${c.currentHolder}`}>Holder: {c.currentHolder}</span>;
}

/** Children waiting for H1 at their home stop: still with the guardian, nothing signed yet. */
const needsH1 = (c: ChildPlan) => c.currentHolder === 'guardian' && c.lastReceiptHash === null && c.expectedStages.includes('H1');
/** Children back on the van after afternoon boarding, waiting for H4. */
const needsH4 = (c: ChildPlan) => c.currentHolder === 'driver' && c.lastEventKind === 'H3' && c.expectedStages.includes('H4');

/** One offer covers one family on one plan version. */
function samePlan(kids: ChildPlan[]): ChildPlan[] {
  const v = kids[0]?.planVersion;
  return kids.filter((k) => k.planVersion === v);
}

export function DriverPage({ actor, onOpenSetup }: { actor: Actor; onOpenSetup: () => void }) {
  const signer = useActiveSigner();
  const duty = useDuty();
  const { state, reload } = useTripPlans(actor);
  const [notice, setNotice] = useState<string | null>(null);

  if (state.status === 'loading') return <section className="card">Loading today&apos;s route…</section>;
  if (state.status === 'empty') return <section className="card">{state.reason}</section>;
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
  const atSchoolOrGate = plans.filter((p) => !needsH1(p) && !needsH4(p));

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
            Refresh
          </button>
        </div>
      </div>

      <div className="check-list">
        <div className="check-row">
          <div className="check-top">
            <strong>Duty</strong>
            <span className={`badge ${duty.onDuty ? 'badge-pass' : 'badge-idle'}`}>{duty.onDuty ? 'ON DUTY' : 'OFF DUTY'}</span>
          </div>
          {duty.onDuty ? (
            <>
              <p className="muted">
                Screen awake: <strong>{duty.wake}</strong> · Alarm sound: <strong>{duty.audioReady ? 'ready' : 'off'}</strong>
              </p>
              <div className="trip-actions">
                <button type="button" onClick={duty.alarm} disabled={!duty.audioReady}>
                  Test alarm
                </button>
                <button type="button" onClick={duty.stop}>
                  End duty
                </button>
              </div>
            </>
          ) : (
            <button type="button" onClick={() => void duty.start()}>
              Start duty
            </button>
          )}
          {duty.error && <p className="state-box state-error">{duty.error}</p>}
        </div>

        {!signer && (
          <div className="check-row">
            <p className="state-box">This phone&apos;s key is locked. Unlock it to sign handovers.</p>
            <button type="button" onClick={onOpenSetup}>
              Open Device Setup
            </button>
          </div>
        )}

        {notice && <p className="state-box">{notice}</p>}

        {[...families.entries()].map(([guardianId, kids]) => {
          const h1 = samePlan(kids.filter(needsH1));
          const h4 = samePlan(kids.filter(needsH4));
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
                />
              )}
            </div>
          );
        })}

        {atSchoolOrGate.length > 0 && (
          <div className="check-row">
            <strong>Between home stops</strong>
            <p className="muted">
              H2 (school arrival) and H3 (afternoon boarding) are signed as a batch with gate staff on the gate checklist.
            </p>
            <ul className="phase-list">
              {atSchoolOrGate.map((k) => (
                <li key={k.riderId}>
                  {k.displayName}: holder {k.currentHolder}, last {k.lastEventKind ?? 'none'}
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </section>
  );
}