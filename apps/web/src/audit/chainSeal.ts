// Reads a trip's seal straight from the Cardano preprod chain, so a receipt
// is checked against the root that is REALLY sealed on chain, not against a
// root the coordinator sends. Uses Koios's public preprod API (no key; the
// same provider contracts/deploy falls back to).
//
// The seal transaction locks one output per trip at the seal validator, with
// an inline SealDatum (contracts/deploy/src/seal-data.ts):
//   Constr 0 [ tripRef, dayStart, outcome, faults, gates, receiptsRoot ]
// so the trip's output is the one whose datum starts with this trip's ref,
// and its last field is the sealed receipts root.

const KOIOS_PREPROD = 'https://preprod.koios.rest/api/v1';
const OUTCOMES = ['Complete', 'Discrepancy', 'Incomplete'] as const;
const HEX64 = /^[0-9a-f]{64}$/;

export interface ChainSeal {
  txHash: string;
  tripRef: string;
  outcome: (typeof OUTCOMES)[number] | 'unknown';
  receiptsRoot: string;
}

type PlutusJson = { constructor?: number; fields?: PlutusJson[]; bytes?: string; int?: number; list?: PlutusJson[] };
type KoiosOutput = { inline_datum?: { bytes?: string; value?: PlutusJson } | null };
type KoiosTx = { tx_hash?: string; outputs?: KoiosOutput[] };

export async function readSealFromChain(txHash: string, tripRef: string): Promise<ChainSeal> {
  let res: Response;
  try {
    res = await fetch(`${KOIOS_PREPROD}/tx_info`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({
        _tx_hashes: [txHash],
        _inputs: false,
        _metadata: false,
        _assets: true,
        _withdrawals: false,
        _certs: false,
        _scripts: true,
        _bytecode: false,
      }),
    });
  } catch {
    throw new Error('Could not reach the Cardano preprod chain (Koios).');
  }
  if (!res.ok) throw new Error(`The Cardano chain reader answered HTTP ${res.status}.`);
  const txs = (await res.json()) as KoiosTx[];
  const tx = txs.find((t) => t.tx_hash === txHash);
  if (!tx) throw new Error('The seal transaction was not found on Cardano preprod.');

  for (const out of tx.outputs ?? []) {
    const fields = out.inline_datum?.value?.fields;
    if (!fields || fields.length < 6 || fields[0]?.bytes !== tripRef) continue;
    const root = fields[5]?.bytes;
    if (typeof root !== 'string' || !HEX64.test(root)) throw new Error("The trip's seal on chain has no receipts root.");
    const outcomeIndex = fields[2]?.constructor;
    return {
      txHash,
      tripRef,
      outcome: typeof outcomeIndex === 'number' ? (OUTCOMES[outcomeIndex] ?? 'unknown') : 'unknown',
      receiptsRoot: root,
    };
  }
  throw new Error("This trip's seal was not found in that Cardano transaction.");
}