import { useEffect, useState } from 'react';
import { fetchTrips, type Actor, type ScopedTripSummary } from '../api.js';
import { fetchPlans, type ChildPlan } from '../handover/coordinator.js';
import { explainAuditError } from './auditApi.js';
import { SealAuditCard } from './SealAuditCard.js';

// The reviewer's trip audit: pick a trip, then see its seal audit
// (SealAuditCard). Children's names come from the trip's plans, so the gate
// lists and receipts read as names instead of salted references.

export function TripAuditSection({ actor }: { actor: Actor }) {
  const [trips, setTrips] = useState<ScopedTripSummary[] | null>(null);
  const [tripId, setTripId] = useState<string | null>(null);
  const [plans, setPlans] = useState<ChildPlan[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    fetchTrips(actor).then(
      ({ trips: list }) => {
        if (!live) return;
        setTrips(list);
        setTripId((current) => current ?? (list.find((t) => t.status === 'open') ?? list[0])?.id ?? null);
      },
      (e: unknown) => live && setError(explainAuditError(e)),
    );
    return () => {
      live = false;
    };
  }, [actor]);

  useEffect(() => {
    if (!tripId) return;
    let live = true;
    setPlans([]);
    fetchPlans(actor, tripId).then(
      (r) => live && setPlans(r.plans),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [actor, tripId]);

  const riderName = (id: string) => plans.find((p) => p.riderId === id)?.displayName ?? id;
  const refName = (ref: string) => plans.find((p) => p.saltedRef === ref)?.displayName ?? `${ref.slice(0, 10)}…`;

  return (
    <section className="card">
      <div className="trip-header">
        <div>
          <h2>Trip audit</h2>
          <p className="muted">
            The day&apos;s seal for one trip: missing evidence and mismatches kept apart, both gate lists side by side, weak
            attestations, family receipt inclusion and the live transactions.
          </p>
        </div>
        <div className="trip-actions">
          {trips && trips.length > 0 && (
            <select aria-label="Trip to audit" value={tripId ?? ''} onChange={(e) => setTripId(e.target.value)}>
              {trips.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.vanLabel} · {t.date} · {t.status}
                </option>
              ))}
            </select>
          )}
        </div>
      </div>
      {error && <p className="state-box state-error">{error}</p>}
      {trips === null && !error && <p className="state-box">Loading trips…</p>}
      {trips !== null && trips.length === 0 && <p className="state-box">No trips to audit.</p>}
      {tripId && <SealAuditCard key={tripId} actor={actor} tripId={tripId} riderName={riderName} refName={refName} />}
    </section>
  );
}