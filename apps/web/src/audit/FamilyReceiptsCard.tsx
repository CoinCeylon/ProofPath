import { useState } from 'react';
import type { Actor } from '../api.js';
import { cardanoscan, checkInclusionHere, explainAuditError, fetchTripSeal, type TripSealView } from './auditApi.js';

// A guardian's own check of the day's seal: the coordinator returns ONLY this
// family's receipts, each with its Merkle path; this phone checks every path
// against the sealed receipts root itself, and links the published Cardano
// transaction so the guardian can see the root on chain. Weak (SMS-code)
// handovers for this family are listed too.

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

  const proofs = seal ? seal.inclusionProofs.map((p) => ({ p, ok: checkInclusionHere(p) })) : [];
  const allOk = proofs.length > 0 && proofs.every((x) => x.ok);
  const pub = seal?.publishedSeal ?? null;

  return (
    <div className="check-row">
      <div className="check-top">
        <strong>My children&apos;s receipts in the day&apos;s seal</strong>
        {seal && (
          <span className={`badge ${allOk ? 'badge-pass' : 'badge-running'}`}>
            {proofs.length === 0 ? 'NO RECEIPTS YET' : allOk ? 'ALL INCLUDED' : 'CHECK FAILED'}
          </span>
        )}
      </div>
      <button type="button" disabled={busy} onClick={() => void check()}>
        {busy ? 'Checking…' : seal ? 'Check again' : 'Check my receipts'}
      </button>
      {error && <p className="state-box state-error">{error}</p>}
      {seal && (
        <>
          <p className="muted">
            Each receipt below was checked on this phone against the sealed receipts root{' '}
            <code>{seal.receiptsRoot.slice(0, 16)}…</code>. Other families&apos; receipts are never shown here.
          </p>
          <ul className="phase-list">
            {proofs.map(({ p, ok }) => (
              <li key={`${p.kind}-${p.receiptHash}`}>
                <span className={`badge ${ok ? 'badge-pass' : 'badge-fail'}`}>{ok ? 'INCLUDED' : 'DOES NOT CHECK'}</span>{' '}
                {p.event} · {p.riderIds.map(riderName).join(', ') || 'school batch'}
                {p.attestation === 'sms_otp' ? ' · SMS code (weaker)' : ''} · receipt{' '}
                <code>{p.receiptHash.slice(0, 10)}…</code>
              </li>
            ))}
          </ul>
          {seal.weakAttestations.length > 0 && (
            <p className="muted">
              {seal.weakAttestations.length} handover(s) for your children were confirmed by an SMS code instead of two
              phones; the reviewer sees these.
            </p>
          )}
          {pub ? (
            <p className="muted">
              Sealed on Cardano preprod ({pub.outcome}):{' '}
              <a href={pub.explorerUrl || cardanoscan.tx(pub.cardanoTxHash)} target="_blank" rel="noreferrer">
                {pub.cardanoTxHash.slice(0, 16)}…
              </a>
              {pub.receiptsRoot !== seal.receiptsRoot && ' (the sealed root differs from today\'s current root)'}
            </p>
          ) : (
            <p className="muted">The day&apos;s seal has not been published on chain yet.</p>
          )}
        </>
      )}
    </div>
  );
}