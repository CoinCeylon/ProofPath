import { useText } from './ui/language.js';
import { useEffect, useState } from 'react';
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
import { afterAfternoonBoarding, afterMorningBoarding, atSchoolForAfternoon, heldBy } from './handover/custodyStage.js';
import { ScanOfferPanel } from './handover/ScanOfferPanel.js';
import { ShowOfferPanel } from './handover/ShowOfferPanel.js';
import { childLinks, homeStopId, makeStopOffer } from './handover/stopSigning.js';
import { useTripPlans } from './handover/useTripPlans.js';
import { SweepCard } from './incidents/SweepCard.js';
import { RiderSyncCard } from './sync/RiderSyncCard.js';
import { AppIcon } from './ui/icons.js';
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
const isGateReady = (c: ChildPlan, schoolId: string, me: string) =>
  c.schoolId === schoolId &&
  ((afterMorningBoarding(c) && c.expectedStages.includes('H2') && heldBy(c, me)) ||
    (atSchoolForAfternoon(c) && c.expectedStages.includes('H3')));

function samePlan(kids: ChildPlan[]): ChildPlan[] {
  const v = kids[0]?.planVersion;
  return kids.filter((k) => k.planVersion === v);
}

export function DriverPage({ actor, onOpenSetup }: { actor: Actor; onOpenSetup: () => void }) {
  const t = useText();
  const { isDev } = useAppMode();
  const signer = useActiveSigner();
  const duty = useDuty();
  const { state, reload, hold, held } = useTripPlans(actor);
  const [notice, setNotice] = useState<string | null>(null);
  const [manualStop, setManualStop] = useState<string | null>(null);
  // After the driver hands children over, the stop stays open until the other
  // phone has scanned the codes back; then the next stop opens by itself.
  const [leaveStop, setLeaveStop] = useState(false);
  useEffect(() => {
    if (!leaveStop || held) return;
    setLeaveStop(false);
    setManualStop(null);
  }, [leaveStop, held]);
  const openStop = (key: string) => {
    setLeaveStop(false);
    setManualStop(key);
  };

  const onTransfer = (r: CommitResult) => {
    setNotice(t`Driver swap saved (${r.updatedRiders.length}).`);
    void reload();
  };

  if (state.status === 'loading') return <section className="card">{t("Loading today's route…")}</section>;
  if (state.status === 'empty') {
    return (
      <section className="card">
        <p className="state-box">{t(state.reason)}</p>
        {notice && <p className="state-box">{notice}</p>}
        <ReceiveTransferCard actor={actor} signer={signer} onCommitted={onTransfer} />
      </section>
    );
  }
  if (state.status === 'error') {
    return (
      <section className="card">
        <p className="state-box state-error">{t("Could not load route:")} {t(state.message)}</p>
        <Button size="action" variant="secondary" onClick={() => void reload()}>
          {t("Retry")}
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

  const familyEntries = [...families.entries()].map(([guardianId, kids], idx) => {
    const h1 = samePlan(kids.filter(needsH1));
    const h4 = samePlan(kids.filter((k) => needsH4(k, actor.id) && !toHomeCollector(k)));
    const h4Collector = kids.filter((k) => needsH4(k, actor.id) && toHomeCollector(k));
    const selfRelease = samePlan(kids.filter((k) => needsSelfRelease(k, actor.id)));
    const actionable = h1.length > 0 || h4.length > 0 || h4Collector.length > 0 || selfRelease.length > 0;
    const allCompleted = kids.every(
      (k) =>
        k.expectedStages.length === 0 ||
        k.lastEventKind === 'H4' ||
        k.lastEventKind === 'gate_pickup' ||
        k.lastEventKind === 'self_release' ||
        (!actionable && k.lastReceiptHash !== null),
    );
    return {
      key: `home:${guardianId}`,
      guardianId,
      idx,
      kids,
      h1,
      h4,
      h4Collector,
      selfRelease,
      actionable,
      allCompleted,
    };
  });

  const gateEntries = trip.schoolIds.map((schoolId) => {
    const schoolKids = plans.filter((p) => p.schoolId === schoolId);
    const actionable = schoolKids.some((k) => isGateReady(k, schoolId, actor.id));
    const allCompleted =
      schoolKids.length > 0 &&
      !actionable &&
      schoolKids.every((k) => k.lastEventKind === 'H2' || k.lastEventKind === 'H3' || k.lastEventKind === 'H4');
    return {
      key: `gate:${schoolId}`,
      schoolId,
      name: schoolName.get(schoolId) ?? schoolId,
      schoolKids,
      actionable,
      allCompleted,
    };
  });

  // Auto-focus the first actionable stop on the Sky Track spine (user can tap any stop to inspect it).
  const firstActionableKey =
    familyEntries.find((f) => f.actionable)?.key ??
    gateEntries.find((g) => g.actionable)?.key ??
    familyEntries[0]?.key ??
    gateEntries[0]?.key ??
    null;

  const activeKey = manualStop ?? firstActionableKey;

  return (
    <div className="check-list">
      {/* Slim Navy Route Summary Strip (Sky Track Driver Header) */}
      <section className="route-banner" aria-label={t("Route Summary")}>
        <div className="route-banner-top">
          <div className="route-banner-title">
            <h2>{trip.vanLabel}</h2>
            <div className="route-banner-meta">
              <span className="route-banner-metric">{t`${onVanCount} On Van`}</span>
              <span className="route-banner-sub">{trip.date}</span>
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
          reason={t("Your PIN lets this phone confirm each pickup and drop-off. It stays on this phone.")}
          onUnlock={onOpenSetup}
        />
      )}

      {notice && <p className="state-box">{notice}</p>}

      <div className="sky-grid">
        <section className="sky-col" aria-label={t("Route Stops")}>
          <ol className="sky-spine">
            {familyEntries.map((stop) => {
              const isExpanded = activeKey === stop.key;
              const isDone = !stop.actionable && stop.allCompleted;
              const first = stop.h1[0] ?? stop.h4[0];
              const stopTitle = t`Home Stop ${stop.idx + 1}`;
              const actionHint =
                stop.h1.length > 0
                  ? t('Morning Pickup')
                  : stop.h4.length > 0
                    ? t('Home Drop-Off')
                    : stop.h4Collector.length > 0
                      ? t('Collector Pickup')
                      : stop.selfRelease.length > 0
                        ? t('Walk Home Alone')
                        : isDone
                          ? t('Done')
                          : t('Waiting');

              const stepClass = isExpanded
                ? 'sky-step sky-step-active'
                : isDone
                  ? 'sky-step sky-step-done'
                  : stop.actionable
                    ? 'sky-step sky-step-next'
                    : 'sky-step sky-step-upcoming';

              return (
                <li key={stop.key} className={stepClass}>
                  <div className="sky-rail-col" aria-hidden="true">
                    <span className="sky-node">
                      {isExpanded ? (
                        <AppIcon name="bus" size={18} />
                      ) : isDone ? (
                        <AppIcon name="check" size={16} />
                      ) : null}
                    </span>
                    <span className="sky-line" />
                  </div>

                  <div className="sky-step-content">
                    {isExpanded ? (
                      <div className="sky-step-panel">
                        <div className="sky-step-panel-head">
                          <div>
                            <span className="sky-now-eyebrow">{actionHint}</span>
                            <div className="inline-heading">
                              <strong className="sky-now-title">{stopTitle}</strong>
                              {isDev && <DetailHelp label={t("Stop Details")}>{homeStopId(stop.guardianId)}</DetailHelp>}
                            </div>
                          </div>
                          <StatusBadge tone={stop.actionable ? 'brand' : isDone ? 'pass' : 'idle'}>
                            {stop.kids.length === 1 ? t`${stop.kids.length} Child` : t`${stop.kids.length} Children`}
                          </StatusBadge>
                        </div>

                        <ul className="sky-child-list">
                          {stop.kids.map((k) => {
                            const st = childStatusView(k, isDev);
                            return (
                              <li key={k.riderId} className="sky-child-row">
                                <div className="sky-child-row-top">
                                  <div className="inline-heading">
                                    <span className="sky-child-name">{k.displayName}</span>
                                    <DetailHelp label={t`Rider Details For ${k.displayName}`}>
                                      <p>{t("Grade")} {k.grade}</p>
                                      <p>{schoolName.get(k.schoolId) ?? k.schoolId}</p>
                                    </DetailHelp>
                                  </div>
                                  <StatusBadge tone={st.tone}>{t(st.label)}</StatusBadge>
                                </div>
                              </li>
                            );
                          })}
                        </ul>

                        {signer && first && stop.h1.length > 0 && (
                          <ShowOfferPanel
                            key={`h1-${stop.guardianId}-${stop.h1.map((k) => k.riderId).join()}`}
                            actor={actor}
                            signer={signer}
                            title={t("Morning Pickup · Show Your Code")}
                            makeOffer={(s) =>
                              makeStopOffer(s, {
                                event: 'H1',
                                tripId: trip.id,
                                stopId: homeStopId(stop.guardianId),
                                planVersion: first.planVersion,
                                giverRole: 'guardian',
                                receiverRole: 'driver',
                                children: childLinks('H1', stop.h1),
                              })
                            }
                            childName={(ref) =>
                              plans.find((p) => p.saltedRef === ref)?.displayName ?? `${ref.slice(0, 8)}…`
                            }
                            onCommitted={(r) => {
                              setNotice(t`Picked up (${r.updatedRiders.length}).`);
                              setManualStop(null);
                              void reload();
                            }}
                            onHold={(on) => hold(`h1-${stop.guardianId}`, on)}
                          />
                        )}

                        {signer && stop.h1.length > 0 && (
                          <CollapsiblePanel title={t("Can't Scan? Use A Text Code")}>
                            <SmsFallbackPanel
                              key={`h1sms-${stop.guardianId}-${stop.h1.map((k) => k.riderId).join()}`}
                              actor={actor}
                              signer={signer}
                              tripId={trip.id}
                              event="H1"
                              stopId={homeStopId(stop.guardianId)}
                              kids={stop.h1}
                              onCommitted={(r) => {
                                setNotice(t`Picked up with a text code (${r.updatedRiders.length}).`);
                                setManualStop(null);
                                void reload();
                              }}
                              onHold={(on) => hold(`h1sms-${stop.guardianId}`, on)}
                            />
                          </CollapsiblePanel>
                        )}

                        {signer && stop.h4.length > 0 && (
                          <ScanOfferPanel
                            key={`h4-${stop.guardianId}-${stop.h4.map((k) => k.riderId).join()}`}
                            actor={actor}
                            signer={signer}
                            title={t("Home Drop-Off · Scan The Parent's Code")}
                            expect={{ event: 'H4', tripId: trip.id, giverRole: 'driver' }}
                            childName={(ref) => stop.h4.find((k) => k.saltedRef === ref)?.displayName ?? null}
                            onCommitted={(r) => {
                              setNotice(t`Dropped off at home (${r.updatedRiders.length}).`);
                              setLeaveStop(true);
                              void reload();
                            }}
                            onHold={(on) => hold(`h4-${stop.guardianId}`, on)}
                          />
                        )}

                        {signer && stop.h4.length > 0 && (
                          <CollapsiblePanel title={t("Can't Scan? Use A Text Code")}>
                            <SmsFallbackPanel
                              key={`h4sms-${stop.guardianId}-${stop.h4.map((k) => k.riderId).join()}`}
                              actor={actor}
                              signer={signer}
                              tripId={trip.id}
                              event="H4"
                              stopId={homeStopId(stop.guardianId)}
                              kids={stop.h4}
                              onCommitted={(r) => {
                                setNotice(t`Dropped off with a text code (${r.updatedRiders.length}).`);
                                setManualStop(null);
                                void reload();
                              }}
                              onHold={(on) => hold(`h4sms-${stop.guardianId}`, on)}
                            />
                          </CollapsiblePanel>
                        )}

                        {signer && stop.selfRelease.length > 0 && (
                          <SelfReleasePanel
                            key={`sr-${stop.guardianId}-${stop.selfRelease.map((k) => k.riderId).join()}`}
                            actor={actor}
                            signer={signer}
                            tripId={trip.id}
                            stopId={homeStopId(stop.guardianId)}
                            kids={stop.selfRelease}
                            onDone={(message) => {
                              setNotice(message);
                              setManualStop(null);
                              void reload();
                            }}
                          />
                        )}

                        {signer && stop.h4Collector.length > 0 && (
                          <ReleaseToCollectorPanel
                            key={`h4c-${stop.guardianId}-${stop.h4Collector.map((k) => k.riderId).join()}`}
                            actor={actor}
                            signer={signer}
                            tripId={trip.id}
                            event="H4"
                            kids={stop.h4Collector}
                            onCommitted={(r) => {
                              setNotice(t`Released to collector (${r.updatedRiders.length}).`);
                              setLeaveStop(true);
                              void reload();
                            }}
                            onHold={(on) => hold(`h4c-${stop.guardianId}`, on)}
                          />
                        )}
                      </div>
                    ) : (
                      <button
                        type="button"
                        className="sky-stop-toggle"
                        onClick={() => openStop(stop.key)}
                        aria-expanded={false}
                      >
                        <span className="sky-stop-toggle-main">
                          <strong>{stopTitle}</strong>
                          <span className="muted">
                            {stop.kids.length === 1 ? t`${stop.kids.length} Child` : t`${stop.kids.length} Children`}
                          </span>
                        </span>
                        <span className="sky-stop-toggle-meta">
                          <StatusBadge tone={isDone ? 'pass' : stop.actionable ? 'info' : 'idle'}>
                            {actionHint}
                          </StatusBadge>
                          <AppIcon name="chevron" size={16} className="panel-chevron" />
                        </span>
                      </button>
                    )}
                  </div>
                </li>
              );
            })}

            {/* School Gate Nodes on the same vertical Sky Track spine */}
            {gateEntries.map((gate) => {
              const isExpanded = activeKey === gate.key;
              const isDone = gate.allCompleted;
              const stepClass = isExpanded
                ? 'sky-step sky-step-active'
                : isDone
                  ? 'sky-step sky-step-done'
                  : gate.actionable
                    ? 'sky-step sky-step-next'
                    : 'sky-step sky-step-upcoming';

              return (
                <li key={gate.key} className={stepClass}>
                  <div className="sky-rail-col" aria-hidden="true">
                    <span className="sky-node">
                      {isExpanded ? (
                        <AppIcon name="gate_staff" size={18} />
                      ) : isDone ? (
                        <AppIcon name="check" size={16} />
                      ) : null}
                    </span>
                    <span className="sky-line" />
                  </div>

                  <div className="sky-step-content">
                    {isExpanded ? (
                      <div className="sky-step-panel">
                        <div className="sky-step-panel-head">
                          <div>
                            <span className="sky-now-eyebrow">{t("School Gate · Group Handover")}</span>
                            <div className="sky-now-title">{gate.name}</div>
                          </div>
                          <StatusBadge tone={gate.actionable ? 'brand' : isDone ? 'pass' : 'idle'}>
                            {gate.schoolKids.length === 1 ? t`${gate.schoolKids.length} Child` : t`${gate.schoolKids.length} Children`}
                          </StatusBadge>
                        </div>

                        {signer ? (
                          <SchoolGate
                            actor={actor}
                            signer={signer}
                            role="driver"
                            tripId={trip.id}
                            schoolId={gate.schoolId}
                            schoolName={gate.name}
                            plans={plans}
                            onDone={(r) => {
                              setNotice(describeGateResult(r, riderName));
                              setLeaveStop(true);
                              void reload();
                            }}
                            onHold={hold}
                          />
                        ) : (
                          <p className="muted">{t("Enter your PIN above to confirm children at the school gate.")}</p>
                        )}
                      </div>
                    ) : (
                      <button
                        type="button"
                        className="sky-stop-toggle"
                        onClick={() => openStop(gate.key)}
                        aria-expanded={false}
                      >
                        <span className="sky-stop-toggle-main">
                          <strong>{t("School Gate ·")} {gate.name}</strong>
                          <span className="muted">{t("Group Handover")}</span>
                        </span>
                        <span className="sky-stop-toggle-meta">
                          <StatusBadge tone={isDone ? 'pass' : gate.actionable ? 'info' : 'idle'}>
                            {gate.actionable ? t('Ready') : isDone ? t('Done') : t`${gate.schoolKids.length} Children`}
                          </StatusBadge>
                          <AppIcon name="chevron" size={16} className="panel-chevron" />
                        </span>
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ol>
        </section>

        <section className="sky-col" aria-label={t("Driver Tools")}>
          <div className="card compact">
            <CollapsiblePanel
              title={t("Empty Van Check")}
              badge={
                <StatusBadge tone={onVanCount > 0 ? 'danger' : 'pass'}>
                  {onVanCount > 0 ? t`${onVanCount} Still On Van` : t('Van Empty')}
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

            <CollapsiblePanel title={t("Swap Driver")} subtitle={t("Hand children to another driver, or take them over")}>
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

            <CollapsiblePanel title={t("Sending")} subtitle={t("Has each child's handover been sent?")}>
              <RiderSyncCard actor={actor} tripId={trip.id} plans={plans} />
            </CollapsiblePanel>
          </div>
        </section>
      </div>
    </div>
  );
}
