import { useState } from 'react';
import type { Actor } from '../api.js';
import { explainAuditError, fetchTripSeal, type TripSealView } from './auditApi.js';
import { inclusionResults, SealedInclusion, useChainSeal } from './SealedInclusion.js';

// A guardian's own check of the day's seal: the coordinator returns ONLY this
// family's receipts, each with its Merkle path; this phone reads the trip's
// seal from Cardano itself and checks every path against the receipts root
// in it (SealedInclusion.tsx), so "included" never rests on a root the
// coordinator sent. Weak (SMS-code) handovers for this family are listed too.

export function FamilyReceiptsCard({
  actor,
  tripId,
  riderName,
}: {
  actor: Actor;
  tripId: string;
  riderName: (riderId: string) => string;
}) {
  const [seal, setSeal] = useState<TripSealView | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { chain, reread } = useChainSeal(seal);

  async function check() {
    setBusy(true);
    setError(null);
    try {
      setSeal(await fetchTripSeal(actor, tripId));
    } catch (e) {
      setError(explainAuditError(e));
    } finally {
      setBusy(false);
    }
  }

  const results = seal ? inclusionResults(seal, chain) : [];
  const badge =
    chain.status === 'not_published'
      ? { cls: 'badge-idle', text: 'NOT SEALED YET' }
      : chain.status === 'loading'
        ? { cls: 'badge-idle', text: 'READING CARDANO' }
        : chain.status === 'error'
          ? { cls: 'badge-running', text: 'CHAIN NOT READ' }
          : results.length === 0
            ? { cls: 'badge-idle', text: 'NO RECEIPTS' }
            : results.every((r) => r.included)
              ? { cls: 'badge-pass', text: 'ALL INCLUDED' }
              : { cls: 'badge-fail', text: 'NOT ALL SEALED' };

  return (
    <div className="check-row">
      <div className="check-top">
        <strong>My children&apos;s receipts in the day&apos;s seal</strong>
        {seal && <span className={`badge ${badge.cls}`}>{badge.text}</span>}
      </div>
      <button type="button" disabled={busy} onClick={() => void check()}>
        {busy ? 'Checking…' : seal ? 'Check again' : 'Check my receipts'}
      </button>
      {error && <p className="state-box state-error">{error}</p>}
      {seal && (
        <>
          <p className="muted">Only your children&apos;s receipts are shown; other families&apos; receipts never are.</p>
          <SealedInclusion seal={seal} chain={chain} reread={reread} riderName={riderName} />
          {seal.weakAttestations.length > 0 && (
            <p className="muted">
              {seal.weakAttestations.length} handover(s) for your children were confirmed by an SMS code instead of two
              phones; the reviewer sees these.
            </p>
          )}
        </>
      )}
    </div>
  );
}