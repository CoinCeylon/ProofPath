import { useText } from './ui/language.js';
import { useState } from 'react';
import type { Actor } from './api.js';
import { FamilyReceiptsCard } from './audit/FamilyReceiptsCard.js';
import { ApprovePassPanel } from './collector/ApprovePassPanel.js';
import { InviteCollectorPanel } from './collector/InviteCollectorPanel.js';
import { fingerprint, useActiveSigner } from './device/session.js';
import type { ChildPlan, WitnessAccount } from './handover/coordinator.js';
import { afterAfternoonBoarding } from './handover/custodyStage.js';
import { ScanOfferPanel } from './handover/ScanOfferPanel.js';
import { ShowOfferPanel } from './handover/ShowOfferPanel.js';
import { childLinks, homeStopId, makeStopOffer } from './handover/stopSigning.js';
import { useTripPlans } from './handover/useTripPlans.js';
import { PlanEditorPanel } from './incidents/PlanEditorPanel.js';
import { RiderSyncCard } from './sync/RiderSyncCard.js';
import { useAppMode } from './ui/mode.js';
import {
  IconButton,
  Button,
  childStatusView,
  CollapsiblePanel,
  DetailHelp,
  CustodyStepper,
  StatusBadge,
  LockCta,
} from './ui/primitives.js';

const needsH1 = (c: ChildPlan) =>
  c.currentHolder === 'guardian' && c.lastReceiptHash === null && c.expectedStages.includes('H1');
const needsDropoff = (c: ChildPlan) =>
  c.currentHolder === 'guardian' &&
  c.lastReceiptHash === null &&
  c.expectedStages.length > 0 &&
  !c.expectedStages.includes('H1');
const needsH4 = (c: ChildPlan) => afterAfternoonBoarding(c) && c.expectedStages.includes('H4');

function samePlan(kids: ChildPlan[]): ChildPlan[] {
  const v = kids[0]?.planVersion;
  return kids.filter((k) => k.planVersion === v);
}

const EVENT_NAMES: Readonly<Record<string, string>> = {
  H1: 'Morning Pickup',
  H2: 'School Arrival',
  H3: 'Afternoon Pickup',
  H4: 'Home Drop-Off',
  direct_dropoff: 'Direct Drop-Off',
  gate_pickup: 'Gate Pickup',
  self_release: 'Walked Home Alone',
  driver_transfer: 'Driver Swap',
};

function CaseNotes({ child, isDev }: { child: ChildPlan; isDev: boolean }) {
  const t = useText();
  if (child.openCases.length === 0 && child.resolutions.length === 0) return null;
  return (
    <ul className="phase-list">
      {child.openCases.map((c) => (
        <li key={c.id}>
          <StatusBadge tone="warn">{t("Being Checked")}</StatusBadge> {c.summary}
        </li>
      ))}
      {child.resolutions.map((r) => (
        <li key={r.resolutionId}>
          <StatusBadge tone="pass">{t("Resolved")}</StatusBadge> {new Date(r.resolvedAt).toLocaleTimeString()} ·{' '}
          {r.resolutionSummary}
          {isDev && (
            <>
              {' '}
              (<code>{fingerprint(r.reviewerKeyHex)}</code>)
            </>
          )}
        </li>
      ))}
    </ul>
  );
}

function Timeline({ accounts, isDev }: { accounts: WitnessAccount[]; isDev: boolean }) {
  const t = useText();
  if (accounts.length === 0) return <p className="muted">{t("No handovers confirmed yet today.")}</p>;
  const sorted = [...accounts].sort((a, b) => a.committedAt.localeCompare(b.committedAt));
  return (
    <ol className="phase-list">
      {sorted.map((w) => (
        <li key={`${w.kind}-${w.receiptHash}`}>
          <strong>{t(EVENT_NAMES[w.event] ?? w.event)}</strong> · {new Date(w.capturedAt).toLocaleTimeString()}
          {isDev && (
            <>
              {' '}
              · {w.giverActorId ?? w.giverRole} → {w.receiverActorId ?? w.receiverRole} ·{' '}
              <code>{w.receiptHash.slice(0, 10)}…</code>
            </>
          )}
        </li>
      ))}
    </ol>
  );
}

type DrawerTab = 'collector' | 'plan' | 'receipts' | null;

export function GuardianPage({ actor, onOpenSetup }: { actor: Actor; onOpenSetup: () => void }) {
  const t = useText();
  const { isDev } = useAppMode();
  const signer = useActiveSigner();
  const { state, reload, hold, held } = useTripPlans(actor);
  const [notice, setNotice] = useState<string | null>(null);
  const [drawer, setDrawer] = useState<DrawerTab>(null);

  if (state.status === 'loading') return <section className="card">{t("Loading today's plan…")}</section>;
  if (state.status === 'empty') return <section className="card">{t(state.reason)}</section>;
  if (state.status === 'error') {
    return (
      <section className="card">
        <p className="state-box state-error">{t("Could not load today's plan:")} {t(state.message)}</p>
        <Button size="action" variant="secondary" onClick={() => void reload()}>
          {t("Retry")}
        </Button>
      </section>
    );
  }

  const { trip, schools, plans } = state.data;
  const schoolName = new Map(schools.map((s) => [s.id, s.name]));
  const h1 = samePlan(plans.filter(needsH1));
  const dropoff = samePlan(plans.filter(needsDropoff));
  const h4 = samePlan(plans.filter((c) => needsH4(c) && !c.authorizedCollector));
  const firstH4 = h4[0];
  const hasPendingHandover = h1.length > 0 || dropoff.length > 0 || h4.length > 0;

  const toggleDrawer = (tab: Exclude<DrawerTab, null>) =>
    setDrawer((cur) => (cur === tab ? null : tab));

  const childrenInsideActiveStep = (
    <ul className="sky-child-list">
      {plans.map((c) => {
        const st = childStatusView(c, isDev);
        const hasHistory =
          c.witnessAccounts.length > 0 || c.openCases.length > 0 || c.resolutions.length > 0;
        return (
          <li key={c.riderId} className="sky-child-row">
            <div className="sky-child-row-top">
              <div className="inline-heading">
                <span className="sky-child-name">{c.displayName}</span>
                <DetailHelp label={t`Rider Details For ${c.displayName}`}>
                  <p>{t("Grade")} {c.grade} · {schoolName.get(c.schoolId) ?? c.schoolId}</p>
                  {isDev && <p>Plan version {c.planVersion}</p>}
                </DetailHelp>
              </div>
              <StatusBadge tone={st.tone}>{t(st.label)}</StatusBadge>
            </div>

            {c.authorizedCollector && (
              <p className="muted">
                {t`Someone else is collecting at the ${c.authorizedCollector.stopId.startsWith('gate:') ? t('school gate') : t('home stop')} today.`}
              </p>
            )}
            {(c.openCases.length > 0 || c.resolutions.length > 0) && (
              <CaseNotes child={c} isDev={isDev} />
            )}
            {hasHistory && (
              <CollapsiblePanel
                title={t("Today's Timeline")}
                subtitle={`${c.witnessAccounts.length} confirmed`}
              >
                <Timeline accounts={c.witnessAccounts} isDev={isDev} />
              </CollapsiblePanel>
            )}
          </li>
        );
      })}
    </ul>
  );

  return (
    <div className="check-list">
      <div className="trip-header">
        <div className="trip-title-block">
          <h2>{t("Today ·")} {trip.vanLabel}</h2>
          <p className="muted">{trip.date}</p>
        </div>
        <div className="trip-actions">
          {isDev && <DetailHelp label={t("Trip Details")}><p>Trip ID · {trip.id}</p></DetailHelp>}
          <IconButton
            icon={held ? 'clock' : 'refresh'}
            label={held ? t('Refresh After Handover') : t('Refresh')}
            onClick={() => void reload()}
          />
        </div>
      </div>

      {notice && <p className="state-box">{notice}</p>}

      <div className="sky-grid">
        <section className="sky-col" aria-label={t("Child Journey")}>
          <CustodyStepper plans={plans} activeBody={childrenInsideActiveStep} />
        </section>

        <section className="sky-col" aria-label={t("Handover And Options")}>
          {!signer && hasPendingHandover && (
            <div className="sky-dock">
              <LockCta
                reason={t("Your PIN lets this phone confirm when you hand over or collect your child. It stays on this phone.")}
                onUnlock={onOpenSetup}
              />
            </div>
          )}

          {signer && h1.length > 0 && (
            <div className="sky-dock">
              <ScanOfferPanel
                key={`h1-${h1.map((k) => k.riderId).join()}`}
                actor={actor}
                signer={signer}
                title={t("Morning Pickup · Scan The Driver's Code")}
                expect={{ event: 'H1', tripId: trip.id, giverRole: 'guardian' }}
                childName={(ref) => h1.find((k) => k.saltedRef === ref)?.displayName ?? null}
                onCommitted={(r) => {
                  setNotice(t`Handed over (${r.updatedRiders.length} child${r.updatedRiders.length === 1 ? '' : 'ren'}).`);
                  void reload();
                }}
                onHold={(on) => hold('h1', on)}
              />
            </div>
          )}

          {signer && dropoff.length > 0 && (
            <div className="sky-dock">
              <ScanOfferPanel
                key={`dropoff-${dropoff.map((k) => k.riderId).join()}`}
                actor={actor}
                signer={signer}
                title={t("Drop-Off At School · Scan The Gate Code")}
                expect={{ event: 'direct_dropoff', tripId: trip.id, giverRole: 'guardian' }}
                childName={(ref) => dropoff.find((k) => k.saltedRef === ref)?.displayName ?? null}
                onCommitted={(r) => {
                  setNotice(t`Dropped off at school (${r.updatedRiders.length}).`);
                  void reload();
                }}
                onHold={(on) => hold('dropoff', on)}
              />
            </div>
          )}

          {signer && firstH4 && (
            <div className="sky-dock">
              <ShowOfferPanel
                key={`h4-${h4.map((k) => k.riderId).join()}`}
                actor={actor}
                signer={signer}
                title={t("Home Drop-Off · Show Your Code")}
                makeOffer={(s) =>
                  makeStopOffer(s, {
                    event: 'H4',
                    tripId: trip.id,
                    stopId: homeStopId(firstH4.guardianIds[0] ?? actor.id),
                    planVersion: firstH4.planVersion,
                    giverRole: 'driver',
                    receiverRole: 'guardian',
                    children: childLinks('H4', h4),
                  })
                }
                childName={(ref) => plans.find((p) => p.saltedRef === ref)?.displayName ?? `${ref.slice(0, 8)}…`}
                onCommitted={(r) => {
                  setNotice(t`Received at home (${r.updatedRiders.length}).`);
                  void reload();
                }}
                onHold={(on) => hold('h4', on)}
              />
            </div>
          )}

          {/* Secondary Guardian Tabs */}
          <div className="card compact">
            <div className="action-tab-bar" role="tablist" aria-label={t("Guardian Actions")}>
              <button
                type="button"
                role="tab"
                aria-selected={drawer === 'collector'}
                className={`action-tab-btn ${drawer === 'collector' ? 'active' : ''}`}
                onClick={() => toggleDrawer('collector')}
              >
                {t("Collector Pass")}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={drawer === 'plan'}
                className={`action-tab-btn ${drawer === 'plan' ? 'active' : ''}`}
                onClick={() => toggleDrawer('plan')}
              >
                {t("Change Plan")}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={drawer === 'receipts'}
                className={`action-tab-btn ${drawer === 'receipts' ? 'active' : ''}`}
                onClick={() => toggleDrawer('receipts')}
              >
                {t("History")}
              </button>
            </div>

            {drawer === 'collector' && (
              <div className="check-list">
                <InviteCollectorPanel actor={actor} tripId={trip.id} kids={plans} />
                <ApprovePassPanel
                  actor={actor}
                  signer={signer}
                  tripId={trip.id}
                  kids={plans}
                  onApproved={() => void reload()}
                />
              </div>
            )}

            {drawer === 'plan' && (
              <PlanEditorPanel
                actor={actor}
                signer={signer}
                tripId={trip.id}
                kids={plans}
                onSaved={(message) => {
                  setNotice(message);
                  setDrawer(null);
                  void reload();
                }}
              />
            )}

            {drawer === 'receipts' && (
              <div className="check-list">
                <RiderSyncCard actor={actor} tripId={trip.id} plans={plans} />
                <FamilyReceiptsCard
                  actor={actor}
                  tripId={trip.id}
                  riderName={(id) => plans.find((p) => p.riderId === id)?.displayName ?? id}
                />
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
