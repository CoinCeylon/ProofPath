import { TRIP_SEAL } from './sealDeployment.js';

// Reads a trip's seal from the Cardano preprod chain, so a receipt is
// checked against the root REALLY sealed on chain, not one the coordinator
// sends. Nothing the coordinator says decides which output is read:
//   - the seal token is found by its unit: the PINNED seal policy id
//     (sealDeployment.ts) + the trip's ref;
//   - its output must sit at the PINNED seal address, so the seal validator
//     accepted it (an output in any other transaction or at any other
//     address, even with the same datum, is ignored);
//   - its inline SealDatum (contracts/deploy/src/seal-data.ts)
//       Constr 0 [ tripRef, dayStart, outcome, faults, gates, receiptsRoot ]
//     must name the same trip; its last field is the sealed receipts root.
//
// The chain is read through Koios's public preprod API (no key; the same
// provider contracts/deploy falls back to). Koios does not allow browser
// (CORS) reads, so the app calls it on its own origin at /chain/koios-preprod,
// a plain pass-through to https://preprod.koios.rest/api/v1 (vite.config.ts;
// the hosting must forward the same path, like /api). The pass-through only
// forwards: the token, address and datum are all checked here.

const KOIOS = '/chain/koios-preprod';
const OUTCOMES = ['Complete', 'Discrepancy', 'Incomplete'] as const;
const HEX64 = /^[0-9a-f]{64}$/;

export interface ChainSeal {
  /** The transaction that locked this trip's seal output. */
  txHash: string;
  outputIndex: number;
  tripRef: string;
  outcome: (typeof OUTCOMES)[number] | 'unknown';
  receiptsRoot: string;
}

type PlutusJson = { constructor?: number; fields?: PlutusJson[]; bytes?: string; int?: number; list?: PlutusJson[] };
type KoiosUtxo = {
  tx_hash?: string;
  tx_index?: number;
  address?: string;
  asset_list?: { policy_id?: string; asset_name?: string; quantity?: string | number }[] | null;
  inline_datum?: { bytes?: string; value?: PlutusJson } | null;
};

export class NotSealedYet extends Error {}

/** Reads the seal of the trip named by tripRef, or throws NotSealedYet if there is none on chain. */
export async function readSealFromChain(tripRef: string): Promise<ChainSeal> {
  if (!HEX64.test(tripRef)) throw new Error('The trip reference is not valid.');
  let res: Response;
  try {
    res = await fetch(`${KOIOS}/asset_utxos`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ _asset_list: [[TRIP_SEAL.policyId, tripRef]], _extended: true }),
    });
  } catch {
    throw new Error('Could not reach the Cardano preprod chain.');
  }
  if (!res.ok) throw new Error(`The Cardano chain reader answered HTTP ${res.status}.`);
  const utxos = (await res.json()) as KoiosUtxo[];

  const sealed = utxos.filter(
    (u) =>
      u.address === TRIP_SEAL.address &&
      (u.asset_list ?? []).some(
        (a) => a.policy_id === TRIP_SEAL.policyId && a.asset_name === tripRef && Number(a.quantity) === 1,
      ),
  );
  if (sealed.length === 0) throw new NotSealedYet("This trip's seal is not on Cardano yet.");
  if (sealed.length > 1) throw new Error('More than one seal output for this trip on chain: report it to the reviewer.');

  const u = sealed[0]!;
  const fields = u.inline_datum?.value?.fields;
  if (!fields || fields.length < 6 || fields[0]?.bytes !== tripRef) {
    throw new Error("The seal output on chain does not carry this trip's datum.");
  }
  const root = fields[5]?.bytes;
  if (typeof root !== 'string' || !HEX64.test(root)) throw new Error("The trip's seal on chain has no receipts root.");
  const outcomeIndex = fields[2]?.constructor;
  return {
    txHash: u.tx_hash ?? '',
    outputIndex: u.tx_index ?? 0,
    tripRef,
    outcome: typeof outcomeIndex === 'number' ? (OUTCOMES[outcomeIndex] ?? 'unknown') : 'unknown',
    receiptsRoot: root,
  };
}