import { useText } from '../ui/language.js';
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
  const t = useText();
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
      ? { cls: 'badge-idle', text: t('Not Locked In Yet') }
      : chain.status === 'loading'
        ? { cls: 'badge-idle', text: t('Checking') }
        : chain.status === 'error'
          ? { cls: 'badge-running', text: t('Try Again Later') }
          : results.length === 0
            ? { cls: 'badge-idle', text: t('Nothing Yet') }
            : results.every((r) => r.included)
              ? { cls: 'badge-pass', text: t('All Safe') }
              : { cls: 'badge-fail', text: t('Something Is Missing') };

  return (
    <div className="check-row">
      <div className="check-top">
        <span className="inline-heading">
          <strong>{t("Is Today's Record Safe?")}</strong>
          <DetailHelp label={t("Is Today's Record Safe?")}>
            <p>{t("At the end of the day, ProofPath locks all of today's handovers into a public record that nobody can change afterwards.")}</p>
            <p>{t("This check makes sure your children's handovers are in it. Only your own children are shown.")}</p>
          </DetailHelp>
        </span>
        {seal && <span className={`badge ${badge.cls}`}>{badge.text}</span>}
      </div>
      <button type="button" disabled={busy} onClick={() => void check()}>
        {busy ? t('Checking…') : seal ? t('Check Again') : t('Check Now')}
      </button>
      {error && <p className="state-box state-error">{t(error)}</p>}
      {seal && (
        <>
          {isDev && <SealedInclusion seal={seal} chain={chain} reread={reread} riderName={riderName} />}
          {seal.weakAttestations.length > 0 && (
            <p className="muted">
              {t`${seal.weakAttestations.length} handover${seal.weakAttestations.length === 1 ? ' was' : 's were'} confirmed with a text code instead of scanning. The safeguarding team can see this.`}
            </p>
          )}
        </>
      )}
    </div>
  );
}
