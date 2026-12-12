import { useText } from './ui/language.js';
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
import {
  IconButton,
  DetailHelp,
  Button,
  childStatusView,
  CollapsiblePanel,
  StatusBadge,
  LockCta,
} from './ui/primitives.js';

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
  const t = useText();
  const { isDev } = useAppMode();
  const signer = useActiveSigner();
  const duty = useDuty();
  const { state, reload, hold, held } = useTripPlans(actor);
  const [notice, setNotice] = useState<string | null>(null);

  if (!actor.schoolId) return <section className="card">{t("This account is not linked to a school.")}</section>;
  if (state.status === 'loading') return <section className="card">{t("Loading today's gate list…")}</section>;
  if (state.status === 'empty') return <section className="card">{t(state.reason)}</section>;
  if (state.status === 'error') {
    return (
      <section className="card">
        <p className="state-box state-error">{t("Could not load gate list:")} {t(state.message)}</p>
        <Button size="action" variant="secondary" onClick={() => void reload()}>
          {t("Retry")}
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
  const inSchoolCount = plans.filter((k) => k.currentHolder === 'school').length;

  return (
    <div className="check-list">
      {/* Slim Navy Gate Summary Header */}
      <section className="route-banner" aria-label={t("School Gate Summary")}>
        <div className="route-banner-top">
          <div className="route-banner-title">
            <h2>{schoolName} {t("Gate")}</h2>
            <div className="route-banner-meta">
              <span className="route-banner-metric">{t`${inSchoolCount} In School`}</span>
              <span className="route-banner-sub">{trip.vanLabel} · {trip.date}</span>
            </div>
          </div>
          <div className="route-banner-actions">
            {isDev && <DetailHelp label={t("Trip Details")}><p>Trip ID · {trip.id}</p></DetailHelp>}
            <IconButton
              icon={held ? 'clock' : 'refresh'}
              label={held ? t('Refresh After Handover') : t('Refresh')}
              onClick={() => void reload()}
            />
          </div>
        </div>
        <DutyCard duty={duty} variant="banner" />
      </section>

      {!signer && (
        <LockCta
          reason={t("Your PIN lets this phone confirm children at the gate. It stays on this phone.")}
          onUnlock={onOpenSetup}
        />
      )}

      {notice && <p className="state-box">{notice}</p>}

      <div className={signer ? 'sky-grid' : 'check-list'}>
        {signer && (
          <section className="sky-col" aria-label={t("Gate Handovers")}>
            <div className="sky-step-panel">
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
            </div>

            {dropoffs.map((family) => {
              const first = family[0]!;
              const key = `dropoff-${family.map((k) => k.riderId).join()}`;
              return (
                <div key={key} className="sky-step-panel">
                  <ShowOfferPanel
                    actor={actor}
                    signer={signer}
                    title={t`Parent Drop-Off · ${family.map((k) => k.displayName).join(', ')}`}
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
                    childName={(ref) =>
                      plans.find((p) => p.saltedRef === ref)?.displayName ?? `${ref.slice(0, 8)}…`
                    }
                    onCommitted={(r) => {
                      setNotice(t`Received at gate (${r.updatedRiders.length}).`);
                      void reload();
                    }}
                    onHold={(on) => hold(key, on)}
                  />
                </div>
              );
            })}

            {pickups.length > 0 && (
              <div className="sky-step-panel">
                <ReleaseToCollectorPanel
                  key={`gate-pickup-${pickups.map((k) => k.riderId).join()}`}
                  actor={actor}
                  signer={signer}
                  tripId={trip.id}
                  event="gate_pickup"
                  kids={pickups}
                  onCommitted={(r) => {
                    setNotice(t`Released to collector (${r.updatedRiders.length}).`);
                    void reload();
                  }}
                  onHold={(on) => hold('gate-pickup', on)}
                />
              </div>
            )}
          </section>
        )}

        <section className="sky-col" aria-label={t("Children And Gate Tools")}>
          <div className="card compact">
            <CollapsiblePanel
              title={t("Today's Children")}
              defaultOpen
              badge={<StatusBadge tone="info">{t`${plans.length} Total`}</StatusBadge>}
            >
              <ul className="roster-list">
                {plans.map((k) => {
                  const st = childStatusView(k, isDev);
                  return (
                    <li key={k.riderId} className={`roster-row tone-${st.tone}`}>
                      <div className="inline-heading">
                        <strong>{k.displayName}</strong>
                        <DetailHelp label={t`Rider Details For ${k.displayName}`}>
                          <p>{t("Grade")} {k.grade}</p>
                          {isDev && <p>{t("Last event ·")} {k.lastEventKind ?? 'none'}</p>}
                        </DetailHelp>
                      </div>
                      <StatusBadge tone={st.tone}>{t(st.label)}</StatusBadge>
                    </li>
                  );
                })}
              </ul>
            </CollapsiblePanel>

            <CollapsiblePanel title={t("Mark Absent")} subtitle={t("Children not travelling today")}>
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

            <CollapsiblePanel title={t("Change Today's Plan")} subtitle={t("Update who travels today")}>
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

            <CollapsiblePanel title={t("Sending")} subtitle={t("Has each child's handover been sent?")}>
              <RiderSyncCard actor={actor} tripId={trip.id} plans={plans} />
            </CollapsiblePanel>
          </div>
        </section>
      </div>
    </div>
  );
}
