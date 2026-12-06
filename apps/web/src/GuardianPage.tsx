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

// The guardian's view of today: each child's current holder and a timeline of
// every confirmed handover, as the coordinator records it.
//   - H1 morning boarding: the guardian GIVES, so scans the driver's offer QR
//     and shows a signed return.
//   - Direct drop-off: on a day the guardian signed a direct drop-off, they
//     take the child to the school gate and GIVE them to the gate staff: scan
//     the staff phone's offer QR and show a signed return.
//   - H4 home stop: the guardian RECEIVES, so shows a signed offer QR to the
//     driver, then scans the driver's return. Not for a child an approved
//     collector is collecting instead.
//   - Collector passes: invite someone else to collect a child, then approve
//     their pass after checking them and the fingerprint in person.
//   - Change today's plan: signed direct drop-off, self-release or absence.
//   - Sync status: each child's committed, pending or disputed state.
//   - Receipts in the day's seal: this family's receipts, each Merkle path
//     checked on this phone against the sealed root.
//   - Each child's timeline also shows open cases and the reviewer's signed
//     resolution of each case.
// While a handover is still open, the page holds its data (useTripPlans),
// so a refresh never removes a code the other phone still has to scan.

const needsH1 = (c: ChildPlan) => c.currentHolder === 'guardian' && c.lastReceiptHash === null && c.expectedStages.includes('H1');
/** Today's plan is a direct drop-off at the gate, and the child is still with the guardian. */
const needsDropoff = (c: ChildPlan) =>
  c.currentHolder === 'guardian' && c.lastReceiptHash === null && c.expectedStages.length > 0 && !c.expectedStages.includes('H1');
/** On the van after afternoon boarding (H3, or a driver transfer after it), waiting for H4. */
const needsH4 = (c: ChildPlan) => afterAfternoonBoarding(c) && c.expectedStages.includes('H4');

function samePlan(kids: ChildPlan[]): ChildPlan[] {
  const v = kids[0]?.planVersion;
  return kids.filter((k) => k.planVersion === v);
}

function who(role: string, actorId: string | null, key: string): string {
  return `${actorId ?? role} (${fingerprint(key)})`;
}

function CaseNotes({ child }: { child: ChildPlan }) {
  if (child.openCases.length === 0 && child.resolutions.length === 0) return null;
  return (
    <ul className="phase-list">
      {child.openCases.map((c) => (
        <li key={c.id}>
          <span className="badge badge-running">OPEN CASE</span> {c.summary}
        </li>
      ))}
      {child.resolutions.map((r) => (
        <li key={r.resolutionId}>
          <span className="badge badge-pass">RESOLVED</span> {new Date(r.resolvedAt).toLocaleString()} · reviewer{' '}
          {r.reviewerActorId} (<code>{fingerprint(r.reviewerKeyHex)}</code>), signed · now with{' '}
          <strong>{r.resolvedHolder}</strong> · {r.resolutionSummary}
        </li>
      ))}
    </ul>
  );
}

function Timeline({ accounts }: { accounts: WitnessAccount[] }) {
  if (accounts.length === 0) return <p className="muted">No handovers confirmed yet today.</p>;
  const sorted = [...accounts].sort((a, b) => a.committedAt.localeCompare(b.committedAt));
  return (
    <ol className="phase-list">
      {sorted.map((w) => (
        <li key={`${w.kind}-${w.receiptHash}`}>
          <strong>{w.event}</strong> {new Date(w.capturedAt).toLocaleTimeString()} ·{' '}
          {who(w.giverRole, w.giverActorId, w.giverKey)} → {who(w.receiverRole, w.receiverActorId, w.receiverKey)} ·
          receipt <code>{w.receiptHash.slice(0, 10)}…</code>
        </li>
      ))}
    </ol>
  );
}

export function GuardianPage({ actor, onOpenSetup }: { actor: Actor; onOpenSetup: () => void }) {
  const signer = useActiveSigner();
  const { state, reload, hold, held } = useTripPlans(actor);
  const [notice, setNotice] = useState<string | null>(null);

  if (state.status === 'loading') return <section className="card">Loading your children&apos;s day…</section>;
  if (state.status === 'empty') return <section className="card">{state.reason}</section>;
  if (state.status === 'error') {
    return (
      <section className="card">
        <p className="state-box state-error">Could not load today&apos;s plan: {state.message}</p>
        <button type="button" onClick={() => void reload()}>
          Retry
        </button>
      </section>
    );
  }

  const { trip, schools, plans } = state.data;
  const schoolName = new Map(schools.map((s) => [s.id, s.name]));
  const h1 = samePlan(plans.filter(needsH1));
  const dropoff = samePlan(plans.filter(needsDropoff));
  const h4 = samePlan(plans.filter((c) => needsH4(c) && !c.authorizedCollector));
  const firstH4 = h4[0];

  return (
    <section className="card">
      <div className="trip-header">
        <div>
          <h2>Today · {trip.vanLabel}</h2>
          <p className="muted">
            Trip <code>{trip.id}</code> · {trip.date}
          </p>
        </div>
        <div className="trip-actions">
          <button type="button" onClick={() => void reload()}>
            {held ? 'Refresh (after the open handover)' : 'Refresh'}
          </button>
        </div>
      </div>

      <div className="check-list">
        {!signer && (h1.length > 0 || dropoff.length > 0 || h4.length > 0) && (
          <div className="check-row">
            <p className="state-box">This phone&apos;s key is locked. Unlock it to confirm a handover.</p>
            <button type="button" onClick={onOpenSetup}>
              Open Device Setup
            </button>
          </div>
        )}

        {notice && <p className="state-box">{notice}</p>}

        <RiderSyncCard actor={actor} tripId={trip.id} plans={plans} />

        {signer && h1.length > 0 && (
          <ScanOfferPanel
            key={`h1-${h1.map((k) => k.riderId).join()}`}
            actor={actor}
            signer={signer}
            title="H1 · Morning boarding: scan the driver's offer"
            expect={{ event: 'H1', tripId: trip.id, giverRole: 'guardian' }}
            childName={(ref) => h1.find((k) => k.saltedRef === ref)?.displayName ?? null}
            onCommitted={(r) => {
              setNotice(`Handed over: ${r.updatedRiders.map((u) => `${u.riderId} → ${u.currentHolder}`).join(', ')}`);
              void reload();
            }}
            onHold={(on) => hold('h1', on)}
          />
        )}

        {signer && dropoff.length > 0 && (
          <ScanOfferPanel
            key={`dropoff-${dropoff.map((k) => k.riderId).join()}`}
            actor={actor}
            signer={signer}
            title="Direct drop-off at the school gate: scan the gate staff's offer"
            expect={{ event: 'direct_dropoff', tripId: trip.id, giverRole: 'guardian' }}
            childName={(ref) => dropoff.find((k) => k.saltedRef === ref)?.displayName ?? null}
            onCommitted={(r) => {
              setNotice(`Handed to the school: ${r.updatedRiders.map((u) => `${u.riderId} → ${u.currentHolder}`).join(', ')}`);
              void reload();
            }}
            onHold={(on) => hold('dropoff', on)}
          />
        )}

        {signer && firstH4 && (
          <ShowOfferPanel
            key={`h4-${h4.map((k) => k.riderId).join()}`}
            actor={actor}
            signer={signer}
            title="H4 · Home stop: show this to the driver"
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
              setNotice(`Received: ${r.updatedRiders.map((u) => `${u.riderId} → ${u.currentHolder}`).join(', ')}`);
              void reload();
            }}
            onHold={(on) => hold('h4', on)}
          />
        )}

        <InviteCollectorPanel actor={actor} tripId={trip.id} kids={plans} />
        <ApprovePassPanel actor={actor} signer={signer} tripId={trip.id} kids={plans} onApproved={() => void reload()} />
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

        <FamilyReceiptsCard
          actor={actor}
          tripId={trip.id}
          riderName={(id) => plans.find((p) => p.riderId === id)?.displayName ?? id}
        />

        {plans.map((c) => (
          <div key={c.riderId} className="check-row">
            <div className="check-top">
              <strong>
                {c.displayName} <span className="muted">({c.grade}, {schoolName.get(c.schoolId) ?? c.schoolId})</span>
              </strong>
              <span className={`holder-pill holder-${c.currentHolder}`}>With: {c.lastHolderActorId ?? c.currentHolder}</span>
            </div>
            <p className="muted">
              Plan v{c.planVersion} · today: {c.expectedStages.join(' → ') || 'no travel'}
              {c.authorizedCollector &&
                ` · collector approved at ${c.authorizedCollector.stopId.startsWith('gate:') ? 'the school gate' : 'the home stop'}`}
            </p>
            <Timeline accounts={c.witnessAccounts} />
            <CaseNotes child={c} />
          </div>
        ))}
      </div>
    </section>
  );
}