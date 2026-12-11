import { useState } from 'react';
import type { Actor } from '../api.js';
import { explainAuditError, fetchTripSeal, type TripSealView } from './auditApi.js';
import { inclusionResults, SealedInclusion, useChainSeal } from './SealedInclusion.js';
import { useAppMode } from '../ui/mode.js';
import { DetailHelp } from '../ui/primitives.js';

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

  const { isDev } = useAppMode();
  const results = seal ? inclusionResults(seal, chain) : [];
  const badge =
    chain.status === 'not_published'
      ? { cls: 'badge-idle', text: 'Not Locked In Yet' }
      : chain.status === 'loading'
        ? { cls: 'badge-idle', text: 'Checking' }
        : chain.status === 'error'
          ? { cls: 'badge-running', text: 'Try Again Later' }
          : results.length === 0
            ? { cls: 'badge-idle', text: 'Nothing Yet' }
            : results.every((r) => r.included)
              ? { cls: 'badge-pass', text: 'All Safe' }
              : { cls: 'badge-fail', text: 'Something Is Missing' };

  return (
    <div className="check-row">
      <div className="check-top">
        <span className="inline-heading">
          <strong>Is Today&apos;s Record Safe?</strong>
          <DetailHelp label="Is Today's Record Safe?">
            <p>At the end of the day, ProofPath locks all of today&apos;s handovers into a public record that nobody can change afterwards.</p>
            <p>This check makes sure your children&apos;s handovers are in it. Only your own children are shown.</p>
          </DetailHelp>
        </span>
        {seal && <span className={`badge ${badge.cls}`}>{badge.text}</span>}
      </div>
      <button type="button" disabled={busy} onClick={() => void check()}>
        {busy ? 'Checking…' : seal ? 'Check Again' : 'Check Now'}
      </button>
      {error && <p className="state-box state-error">{error}</p>}
      {seal && (
        <>
          {isDev && <SealedInclusion seal={seal} chain={chain} reread={reread} riderName={riderName} />}
          {seal.weakAttestations.length > 0 && (
            <p className="muted">
              {seal.weakAttestations.length} handover{seal.weakAttestations.length === 1 ? ' was' : 's were'} confirmed with a text code
              instead of scanning. The safeguarding team can see this.
            </p>
          )}
        </>
      )}
    </div>
  );
}