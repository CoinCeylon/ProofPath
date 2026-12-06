import { useCallback, useEffect, useState } from 'react';
import { cardanoscan, checkInclusionAgainst, type InclusionProofView, type TripSealView } from './auditApi.js';
import { readSealFromChain, type ChainSeal } from './chainSeal.js';

// Receipt inclusion, checked against the seal ON CARDANO. The root sent by
// the coordinator (with each proof, or as its record of the published seal)
// is never what decides "included": the phone reads the seal transaction
// itself (chainSeal.ts) and checks every Merkle path against the receipts
// root in that trip's on-chain datum.
//   not published  no seal on chain yet: nothing is shown as included
//   reading        reading the seal transaction from Cardano
//   could not read the chain could not be read: nothing is shown as included
//   checked        INCLUDED or NOT IN THE SEALED ROOT, receipt by receipt

export type ChainState =
  | { status: 'not_published' }
  | { status: 'loading' }
  | { status: 'ok'; chain: ChainSeal }
  | { status: 'error'; message: string };

/** Reads the trip's seal from Cardano whenever the seal view names a published transaction. */
export function useChainSeal(seal: TripSealView | null): { chain: ChainState; reread: () => void } {
  const [chain, setChain] = useState<ChainState>({ status: 'not_published' });
  const txHash = seal?.publishedSeal?.cardanoTxHash ?? null;
  const tripRef = seal?.tripRef ?? null;

  const read = useCallback(async () => {
    if (!txHash || !tripRef) {
      setChain({ status: 'not_published' });
      return;
    }
    setChain({ status: 'loading' });
    try {
      setChain({ status: 'ok', chain: await readSealFromChain(txHash, tripRef) });
    } catch (e) {
      setChain({ status: 'error', message: e instanceof Error ? e.message : String(e) });
    }
  }, [txHash, tripRef]);

  useEffect(() => {
    void read();
  }, [read]);

  return { chain, reread: () => void read() };
}

export interface InclusionResult {
  proof: InclusionProofView;
  included: boolean;
}

/** Each proof checked against the root read from Cardano; empty unless the chain was read. */
export function inclusionResults(seal: TripSealView, chain: ChainState): InclusionResult[] {
  if (chain.status !== 'ok') return [];
  return seal.inclusionProofs.map((proof) => ({ proof, included: checkInclusionAgainst(proof, chain.chain.receiptsRoot) }));
}

export function SealedInclusion({
  seal,
  chain,
  reread,
  riderName,
}: {
  seal: TripSealView;
  chain: ChainState;
  reread: () => void;
  riderName: (riderId: string) => string;
}) {
  const results = inclusionResults(seal, chain);
  const included = results.filter((r) => r.included).length;
  const pub = seal.publishedSeal;
  const label = (p: InclusionProofView) =>
    `${p.event} · ${p.riderIds.map(riderName).join(', ') || 'whole batch'}${p.attestation === 'sms_otp' ? ' · SMS code (weaker)' : ''}`;

  if (chain.status === 'not_published') {
    return (
      <p className="state-box">
        The day&apos;s seal is not on Cardano yet, so no receipt can be shown as sealed. The coordinator lists{' '}
        {seal.inclusionProofs.length} receipt(s) so far.
      </p>
    );
  }
  if (chain.status === 'loading') return <p className="state-box">Reading the seal from Cardano…</p>;
  if (chain.status === 'error') {
    return (
      <div className="state-box state-error">
        <p>
          Could not read the seal from Cardano: {chain.message} Nothing is shown as included until the chain can be read.
        </p>
        <button type="button" onClick={reread}>
          Try again
        </button>
      </div>
    );
  }

  const c = chain.chain;
  return (
    <>
      <p className="muted">
        Checked on this phone against the receipts root <code>{c.receiptsRoot.slice(0, 16)}…</code> read from the Cardano
        seal{' '}
        <a href={cardanoscan.tx(c.txHash)} target="_blank" rel="noreferrer">
          {c.txHash.slice(0, 12)}…
        </a>{' '}
        ({c.outcome}): {included} of {results.length} included.
      </p>
      {pub && pub.receiptsRoot !== c.receiptsRoot && (
        <p className="state-box state-error">
          The coordinator&apos;s record of the sealed root does not match the root on Cardano. Trust the chain.
        </p>
      )}
      {seal.receiptsRoot !== c.receiptsRoot && (
        <p className="state-box">
          The coordinator&apos;s receipts have changed since the seal: receipts added after it are not in the sealed root.
        </p>
      )}
      <ul className="phase-list">
        {results.map(({ proof, included: ok }) => (
          <li key={`${proof.kind}-${proof.receiptHash}`}>
            <span className={`badge ${ok ? 'badge-pass' : 'badge-fail'}`}>{ok ? 'INCLUDED' : 'NOT IN THE SEALED ROOT'}</span>{' '}
            {label(proof)} · receipt <code>{proof.receiptHash.slice(0, 10)}…</code>
          </li>
        ))}
      </ul>
    </>
  );
}