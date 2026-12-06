import { useCallback, useEffect, useState } from 'react';
import type { Actor } from '../api.js';
import {
  cardanoscan,
  checkInclusionHere,
  explainAuditError,
  fetchGateClaims,
  fetchTripSeal,
  type GateClaimRecord,
  type TripSealView,
} from './auditApi.js';
import { GateListsCompare } from './GateListsCompare.js';

// The reviewer's audit of one trip, from the coordinator's seal view:
//   1. the seal outcome (Complete, Discrepancy or Incomplete) and its faults;
//   2. MISSING evidence (a required gate batch or stop that never arrived),
//      shown apart from
//   3. MISMATCHES (signed lists that disagree, batches the validator refused,
//      open cases): a missing proof and a disputed proof are different faults;
//   4. the two independent gate lists of every batch, child by child;
//   5. weak attestations (handovers confirmed only by an SMS code);
//   6. family receipt inclusion: each receipt's Merkle path, re-checked here;
//   7. the live Cardano and Midnight transactions of the published seal.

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

  if (error) return <p className="state-box state-error">Could not load the seal for {tripId}: {error}</p>;
  if (!seal) return <p className="state-box">Building the seal view…</p>;

  const names = (ids: string[]) => ids.map(riderName).join(', ');
  const proofsHere = seal.inclusionProofs.map((p) => ({ p, ok: checkInclusionHere(p) }));
  const failedHere = proofsHere.filter((x) => !x.ok).length;
  const pub = seal.publishedSeal;
  const m = seal.missingRequired;
  const mm = seal.mismatches;

  return (
    <div className="check-list">
      <div className="check-row">
        <div className="check-top">
          <strong>
            Seal · {seal.tripRef.slice(0, 12)}… · {seal.date} · van {seal.vanId}
          </strong>
          <span className={`badge ${OUTCOME_CLS[seal.outcome] ?? 'badge-idle'}`}>{seal.outcome.toUpperCase()}</span>
        </div>
        <p className="muted">
          Faults: {seal.faults.length ? seal.faults.join(' and ') : 'none'} · {seal.totalReceiptsCount} receipts · receipts
          root <code>{seal.receiptsRoot.slice(0, 16)}…</code> · plan v{seal.planVersion} · day manifest{' '}
          {seal.manifestExported ? (
            <>
              exported <code>{seal.manifestDigest?.slice(0, 16)}…</code>
            </>
          ) : (
            'not exported yet'
          )}
        </p>
        <button type="button" onClick={() => void load()}>
          Refresh
        </button>
      </div>

      <section className="audit-section">
        <h3>Missing evidence</h3>
        {m.missingGates.length === 0 && m.missingStops === 0 ? (
          <p className="state-box">Nothing required is missing: every expected gate batch and stop handover arrived.</p>
        ) : (
          <ul className="phase-list">
            {m.missingGates.map((g) => (
              <li key={`${g.schoolId}-${g.phase}`}>
                <span className="badge badge-fail">MISSING</span> {g.phase} gate batch at {g.schoolId}
              </li>
            ))}
            {m.missingStops > 0 && (
              <li>
                <span className="badge badge-fail">MISSING</span> {m.missingStops} required stop handover(s) with no receipt
              </li>
            )}
          </ul>
        )}
      </section>

      <section className="audit-section">
        <h3>Mismatches</h3>
        {mm.mismatchedBatchIds.length === 0 && mm.refusedBatches.length === 0 && mm.openCaseCount === 0 ? (
          <p className="state-box">No mismatches: every signed list agrees and no case is open.</p>
        ) : (
          <ul className="phase-list">
            {mm.mismatchedBatchIds.map((id) => (
              <li key={id}>
                <span className="badge badge-fail">LISTS DIFFER</span> batch {id} (see the gate lists below)
              </li>
            ))}
            {mm.refusedBatches.map((b) => (
              <li key={b.batchId}>
                <span className="badge badge-fail">REFUSED</span> {b.phase} batch {b.batchId} at {b.schoolId}: {b.reasons.join(', ')}
              </li>
            ))}
            {mm.openCaseCount > 0 && (
              <li>
                <span className="badge badge-running">OPEN CASES</span> {mm.openCaseCount}
                {mm.openCaseIds.length ? `: ${mm.openCaseIds.join(', ')}` : ''}
              </li>
            )}
          </ul>
        )}
      </section>

      {claims !== null && (
        <section className="audit-section">
          <h3>Independent gate lists</h3>
          <GateListsCompare claims={claims} nameOf={refName} />
        </section>
      )}

      <section className="audit-section">
        <h3>Weak attestations</h3>
        {seal.weakAttestations.length === 0 ? (
          <p className="state-box">None: every handover was confirmed by two signing phones.</p>
        ) : (
          <ul className="phase-list">
            {seal.weakAttestations.map((w) => (
              <li key={w.receiptHash}>
                <span className="badge badge-running">SMS CODE</span> {w.event} · {names(w.riderIds)} ·{' '}
                {new Date(w.committedAt).toLocaleString()} · receipt <code>{w.receiptHash.slice(0, 12)}…</code>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="audit-section">
        <h3>Family receipt inclusion</h3>
        <p className="muted">
          Each receipt&apos;s Merkle path is checked on this phone against the sealed receipts root (
          {proofsHere.length - failedHere} of {proofsHere.length} check out).
        </p>
        <ul className="phase-list">
          {proofsHere.map(({ p, ok }) => (
            <li key={`${p.kind}-${p.receiptHash}`}>
              <span className={`badge ${ok ? 'badge-pass' : 'badge-fail'}`}>{ok ? 'INCLUDED' : 'DOES NOT CHECK'}</span>{' '}
              {p.event} · {p.kind.replace('_', ' ')} · {names(p.riderIds) || 'whole batch'}
              {p.attestation === 'sms_otp' ? ' · SMS code' : ''} · leaf {p.index + 1} of {p.treeSize}
            </li>
          ))}
        </ul>
      </section>

      <section className="audit-section">
        <h3>Live transactions</h3>
        {pub ? (
          <ul className="phase-list">
            <li>
              Cardano seal ({pub.outcome}):{' '}
              <a href={pub.explorerUrl || cardanoscan.tx(pub.cardanoTxHash)} target="_blank" rel="noreferrer">
                {pub.cardanoTxHash.slice(0, 16)}…
              </a>{' '}
              · recorded by {pub.recordedByActorId} at {new Date(pub.recordedAt).toLocaleString()}
            </li>
            {pub.cardanoPolicyId && (
              <li>
                School policy:{' '}
                <a href={cardanoscan.policy(pub.cardanoPolicyId)} target="_blank" rel="noreferrer">
                  {pub.cardanoPolicyId.slice(0, 16)}…
                </a>
                {pub.cardanoUnit && (
                  <>
                    {' '}
                    · seal token <code>{pub.cardanoUnit.slice(0, 20)}…</code>
                  </>
                )}
              </li>
            )}
            {pub.cardanoAddress && (
              <li>
                Seal address:{' '}
                <a href={cardanoscan.address(pub.cardanoAddress)} target="_blank" rel="noreferrer">
                  {pub.cardanoAddress.slice(0, 20)}…
                </a>
              </li>
            )}
            <li>
              Sealed receipts root <code>{pub.receiptsRoot.slice(0, 16)}…</code>{' '}
              {pub.receiptsRoot === seal.receiptsRoot ? '(matches the coordinator now)' : '(DIFFERS from the coordinator now)'}
            </li>
          </ul>
        ) : (
          <p className="state-box">This trip&apos;s seal has not been published on chain yet.</p>
        )}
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
      </section>
    </div>
  );
}