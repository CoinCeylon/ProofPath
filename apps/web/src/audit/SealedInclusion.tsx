import { useText } from '../ui/language.js';
import { useCallback, useEffect, useState } from 'react';
import { cardanoscan, checkInclusionAgainst, type InclusionProofView, type TripSealView } from './auditApi.js';
import { NotSealedYet, readSealFromChain, type ChainSeal } from './chainSeal.js';

// Receipt inclusion, checked against the seal ON CARDANO. The root sent by
// the coordinator (with each proof, or as its record of the published seal)
// is never what decides "included", and neither is the transaction it names:
// the phone finds the trip's seal token at the pinned seal address itself
// (chainSeal.ts) and checks every Merkle path against the receipts root in
// that output's datum.
//   not published  no seal token for this trip on chain: nothing is included
//   reading        reading the seal transaction from Cardano
//   could not read the chain could not be read: nothing is shown as included
//   checked        Included or Not in the Sealed Root, receipt by receipt

export type ChainState =
  | { status: 'not_published' }
  | { status: 'loading' }
  | { status: 'ok'; chain: ChainSeal }
  | { status: 'error'; message: string };

/** Reads the trip's seal from Cardano by its token, whatever the coordinator says was published. */
export function useChainSeal(seal: TripSealView | null): { chain: ChainState; reread: () => void } {
  const [chain, setChain] = useState<ChainState>({ status: 'not_published' });
  const tripRef = seal?.tripRef ?? null;

  const read = useCallback(async () => {
    if (!tripRef) {
      setChain({ status: 'not_published' });
      return;
    }
    setChain({ status: 'loading' });
    try {
      setChain({ status: 'ok', chain: await readSealFromChain(tripRef) });
    } catch (e) {
      if (e instanceof NotSealedYet) setChain({ status: 'not_published' });
      else setChain({ status: 'error', message: e instanceof Error ? e.message : String(e) });
    }
  }, [tripRef]);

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
  const t = useText();
  const results = inclusionResults(seal, chain);
  const included = results.filter((r) => r.included).length;
  const pub = seal.publishedSeal;
  const label = (p: InclusionProofView) =>
    `${p.event} · ${p.riderIds.map(riderName).join(', ') || 'whole batch'}${p.attestation === 'sms_otp' ? ' · SMS code (weaker)' : ''}`;

  if (chain.status === 'not_published') {
    return (
      <p className="state-box">
        This trip has no seal token on Cardano yet, so no receipt can be shown as sealed. The coordinator lists{' '}
        {seal.inclusionProofs.length} receipt(s) so far.
      </p>
    );
  }
  if (chain.status === 'loading') return <p className="state-box">{t("Checking the public record…")}</p>;
  if (chain.status === 'error') {
    return (
      <div className="state-box state-error">
        <p>
          Could not read the seal from Cardano: {chain.message} Nothing is shown as included until the chain can be read.
        </p>
        <button type="button" onClick={reread}>
          {t("Try Again")}
        </button>
      </div>
    );
  }

  const c = chain.chain;
  return (
    <>
      <p className="muted">
        Checked on this phone against the receipts root <code>{c.receiptsRoot.slice(0, 16)}…</code> in this trip&apos;s
        seal token at the seal address, locked by{' '}
        <a href={cardanoscan.tx(c.txHash)} target="_blank" rel="noreferrer">
          {c.txHash.slice(0, 12)}…
        </a>{' '}
        ({c.outcome}): {included} {t("of")} {results.length} included.
      </p>
      {pub && (pub.receiptsRoot !== c.receiptsRoot || pub.cardanoTxHash !== c.txHash) && (
        <p className="state-box state-error">
          {t("ProofPath's copy does not match the public record. Trust the public record.")}
        </p>
      )}
      {seal.receiptsRoot !== c.receiptsRoot && (
        <p className="state-box">
          {t("Some handovers were added after the day was locked in, so they are not in the public record.")}
        </p>
      )}
      <ul className="phase-list">
        {results.map(({ proof, included: ok }) => (
          <li key={`${proof.kind}-${proof.receiptHash}`}>
            <span className={`badge ${ok ? 'badge-pass' : 'badge-fail'}`}>{ok ? t('Included') : t('Not In The Record')}</span>{' '}
            {label(proof)} · receipt <code>{proof.receiptHash.slice(0, 10)}…</code>
          </li>
        ))}
      </ul>
    </>
  );
}