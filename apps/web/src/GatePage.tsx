import { useState } from 'react';
import type { Actor } from './api.js';
import { useActiveSigner } from './device/session.js';
import { DutyCard } from './duty/DutyCard.js';
import { useDuty } from './duty/useDuty.js';
import { describeGateResult } from './gate/gateApi.js';
import { SchoolGate } from './gate/SchoolGate.js';
import { useTripPlans } from './handover/useTripPlans.js';

// The gate staff's page for their own school: start duty, then the gate
// checklist (H2 school arrival, H3 afternoon boarding) with the driver.
// While a batch is still open, the page holds its data (useTripPlans), so a
// refresh never removes a code the other phone still has to scan.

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
      </div>
    </section>
  );
}