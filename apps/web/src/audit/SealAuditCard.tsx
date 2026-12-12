import { useText } from '../ui/language.js';
import { IconButton } from '../ui/primitives.js';
import { useAppMode } from '../ui/mode.js';
import { useCallback, useEffect, useState } from 'react';
import type { Actor } from '../api.js';
import {
  cardanoscan,
  explainAuditError,
  fetchGateClaims,
  fetchTripSeal,
  type GateClaimRecord,
  type TripSealView,
} from './auditApi.js';
import { GateListsCompare } from './GateListsCompare.js';
import { TRIP_SEAL } from './sealDeployment.js';
import { SealedInclusion, useChainSeal } from './SealedInclusion.js';

// The reviewer's audit of one trip, from the coordinator's seal view:
//   1. the seal outcome (Complete, Discrepancy or Incomplete) and its faults;
//   2. Missing evidence (a required gate batch or stop that never arrived),
//      shown apart from
//   3. MISMATCHES (signed lists that disagree, batches the validator refused,
//      open cases): a missing proof and a disputed proof are different faults;
//   4. the two independent gate lists of every batch, child by child;
//   5. weak attestations (handovers confirmed only by an SMS code);
//   6. family receipt inclusion: each receipt's Merkle path, re-checked here
//      against the receipts root read from the Cardano seal itself;
//   7. the live Cardano and Midnight transactions: the seal as read from the
//      chain at the pinned seal address, next to the coordinator's record.

const OUTCOME_CLS: Readonly<Record<string, string>> = {
  Complete: 'badge-pass',
  Discrepancy: 'badge-fail',
  Incomplete: 'badge-fail',
};

export function SealAuditCard({
  actor,
  tripId,
  riderName,
  refName,
}: {
  actor: Actor;
  tripId: string;
  riderName: (riderId: string) => string;
  refName: (childRef: string) => string;
}) {
  const t = useText();
  const [seal, setSeal] = useState<TripSealView | null>(null);
  const [claims, setClaims] = useState<GateClaimRecord[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const [s, c] = await Promise.all([fetchTripSeal(actor, tripId), fetchGateClaims(actor, tripId).catch(() => null)]);
      setSeal(s);
      setClaims(c);
    } catch (e) {
      setError(explainAuditError(e));
    }
  }, [actor, tripId]);

  useEffect(() => {
    setSeal(null);
    setClaims(null);
    void load();
  }, [load]);

  const { chain, reread } = useChainSeal(seal);
  const { isDev } = useAppMode();

  if (error) return <p className="state-box state-error">{t("Could not load this trip:")} {t(error)}</p>;
  if (!seal) return <p className="state-box">{t("Loading…")}</p>;

  const names = (ids: string[]) => ids.map(riderName).join(', ');
  const pub = seal.publishedSeal;
  const m = seal.missingRequired;
  const mm = seal.mismatches;

  return (
    <div className="check-list">
      <div className="check-row">
        <div className="check-top">
          <strong>
            {t("Trip Record ·")} {seal.date} {t("· Van")} {seal.vanId}
          </strong>
          <span className={`badge ${OUTCOME_CLS[seal.outcome] ?? 'badge-idle'}`}>
            {seal.outcome === 'Complete' ? t('All Good') : seal.outcome === 'Discrepancy' ? t('Problem Found') : seal.outcome === 'Incomplete' ? t('Something Missing') : seal.outcome}
          </span>
        </div>
        <p className="muted">{seal.totalReceiptsCount} {t("handovers recorded")}</p>
        {isDev && <p className="muted">
          {t("Faults:")} {seal.faults.length ? seal.faults.join(' and ') : 'none'} · {seal.totalReceiptsCount} receipts · receipts
          root <code>{seal.receiptsRoot.slice(0, 16)}…</code> · plan v{seal.planVersion} · day manifest{' '}
          {seal.manifestExported ? (
            <>
              exported <code>{seal.manifestDigest?.slice(0, 16)}…</code>
            </>
          ) : (
            'not exported yet'
          )}
        </p>}
        <IconButton icon="refresh" label={t("Refresh")} onClick={() => void load()} />
      </div>

      <section className="audit-section">
        <h3>{t("Missing Handovers")}</h3>
        {m.missingGates.length === 0 && m.missingStops === 0 ? (
          <p className="state-box">{t("Nothing is missing. Every expected handover was recorded.")}</p>
        ) : (
          <ul className="phase-list">
            {m.missingGates.map((g) => (
              <li key={`${g.schoolId}-${g.phase}`}>
                <span className="badge badge-fail">{t("Missing")}</span> {t("Gate list for")} {({ H1: t('morning pickup'), H2: t('school arrival'), H3: t('afternoon pickup'), H4: t('home drop-off') } as Record<string, string>)[g.phase] ?? g.phase}
              </li>
            ))}
            {m.missingStops > 0 && (
              <li>
                <span className="badge badge-fail">{t("Missing")}</span> {t`${m.missingStops} stop handover${m.missingStops === 1 ? '' : 's'} not recorded`}
              </li>
            )}
          </ul>
        )}
      </section>

      <section className="audit-section">
        <h3>{t("Problems")}</h3>
        {mm.mismatchedBatchIds.length === 0 && mm.refusedBatches.length === 0 && mm.openCaseCount === 0 ? (
          <p className="state-box">{t("No problems. Every list agrees and nothing is waiting for review.")}</p>
        ) : (
          <ul className="phase-list">
            {mm.mismatchedBatchIds.map((id) => (
              <li key={id}>
                <span className="badge badge-fail">{t("Lists Differ")}</span> {t("The two phones counted different children. See the gate lists below.")}{isDev && ` (${id})`}
              </li>
            ))}
            {mm.refusedBatches.map((b) => (
              <li key={b.batchId}>
                <span className="badge badge-fail">{t("Not Accepted")}</span> {t("Gate list for")} {({ H1: t('morning pickup'), H2: t('school arrival'), H3: t('afternoon pickup'), H4: t('home drop-off') } as Record<string, string>)[b.phase] ?? b.phase}{isDev && ` · ${b.batchId} at ${b.schoolId}: ${b.reasons.join(', ')}`}
              </li>
            ))}
            {mm.openCaseCount > 0 && (
              <li>
                <span className="badge badge-running">{t("Waiting For Review")}</span> {mm.openCaseCount}
                {isDev && mm.openCaseIds.length ? `: ${mm.openCaseIds.join(', ')}` : ''}
              </li>
            )}
          </ul>
        )}
      </section>

      {claims !== null && (
        <section className="audit-section">
          <h3>{t("Gate Lists")}</h3>
          <GateListsCompare claims={claims} nameOf={refName} />
        </section>
      )}

      <section className="audit-section">
        <h3>{t("Text Code Handovers")}</h3>
        {seal.weakAttestations.length === 0 ? (
          <p className="state-box">{t("None. Every handover was confirmed by scanning on both phones.")}</p>
        ) : (
          <ul className="phase-list">
            {seal.weakAttestations.map((w) => (
              <li key={w.receiptHash}>
                <span className="badge badge-running">{t("Text Code")}</span> {({ H1: t('morning pickup'), H2: t('school arrival'), H3: t('afternoon pickup'), H4: t('home drop-off') } as Record<string, string>)[w.event] ?? w.event} · {names(w.riderIds)} ·{' '}
                {new Date(w.committedAt).toLocaleString()}
                {isDev && <> · receipt <code>{w.receiptHash.slice(0, 12)}…</code></>}
              </li>
            ))}
          </ul>
        )}
      </section>

      {isDev && <section className="audit-section">
        <h3>Family Receipt Inclusion</h3>
        <SealedInclusion seal={seal} chain={chain} reread={reread} riderName={riderName} />
      </section>}

      {isDev && <section className="audit-section">
        <h3>Live Transactions</h3>
        <ul className="phase-list">
          <li>
            Seal on Cardano, read by this phone:{' '}
            {chain.status === 'ok' ? (
              <>
                root <code>{chain.chain.receiptsRoot.slice(0, 16)}…</code> ({chain.chain.outcome}) locked by{' '}
                <a href={cardanoscan.tx(chain.chain.txHash)} target="_blank" rel="noreferrer">
                  {chain.chain.txHash.slice(0, 16)}…
                </a>
              </>
            ) : chain.status === 'not_published' ? (
              'no seal token for this trip yet'
            ) : chain.status === 'loading' ? (
              'reading…'
            ) : (
              'could not read the chain'
            )}
          </li>
          <li>
            Seal validator (pinned in the app): policy{' '}
            <a href={cardanoscan.policy(TRIP_SEAL.policyId)} target="_blank" rel="noreferrer">
              {TRIP_SEAL.policyId.slice(0, 16)}…
            </a>{' '}
            · seals locked at{' '}
            <a href={cardanoscan.address(TRIP_SEAL.address)} target="_blank" rel="noreferrer">
              {TRIP_SEAL.address.slice(0, 20)}…
            </a>
          </li>
          {pub ? (
            <li>
              Coordinator&apos;s record: {pub.outcome} seal in{' '}
              <a href={cardanoscan.tx(pub.cardanoTxHash)} target="_blank" rel="noreferrer">
                {pub.cardanoTxHash.slice(0, 16)}…
              </a>{' '}
              · recorded by {pub.recordedByActorId} at {new Date(pub.recordedAt).toLocaleString()}
              {chain.status === 'ok' &&
                (chain.chain.txHash !== pub.cardanoTxHash || chain.chain.receiptsRoot !== pub.receiptsRoot) &&
                ' · DOES NOT MATCH THE CHAIN'}
            </li>
          ) : (
            <li>The coordinator has not recorded a published seal for this trip.</li>
          )}
        </ul>
        <ul className="phase-list">
          <li>
            Midnight contract: {seal.midnightSummary.contractAddress ? <code>{seal.midnightSummary.contractAddress}</code> : 'not deployed'}
          </li>
          <li>
            Collector passes spent: {seal.midnightSummary.spentPassCount} · waiting to be spent:{' '}
            {seal.midnightSummary.pendingSpendCount}
          </li>
          {seal.midnightSummary.issueTxIds.map((id) => (
            <li key={`i-${id}`}>
              Midnight issue transaction <code>{id}</code>
            </li>
          ))}
          {seal.midnightSummary.spendTxIds.map((id) => (
            <li key={`s-${id}`}>
              Midnight spend transaction <code>{id}</code>
            </li>
          ))}
        </ul>
      </section>}
    </div>
  );
}