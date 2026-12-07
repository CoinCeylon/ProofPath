import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

// Confirms the Midnight receipts the seal records name, on Midnight Preprod's
// own indexer, instead of trusting the ids copied from the run record
// (preprod-run.json). Each id must be a transaction the indexer knows, that
// succeeded, and that is the expected action on the collector contract:
//
//   deploy            the contract deploy, at the recorded contract address
//   plan / pass plan  a publishPlan call (the plan and pass commitments)
//   pickup / spend    a collect call (the one-time tag spent at pickup)
//
//   npm run preprod:receipts -w contracts/compact
//
// Reads only. Writes what the indexer returned to preprod-receipts.json.
// Needs MIDNIGHT_BLOCKFROST_PREPROD_PROJECT_ID in the repo's .env.

const PROJECT = resolve(import.meta.dirname, '..');
const ROOT = resolve(PROJECT, '../..');
export const RUN_FILE = resolve(PROJECT, 'preprod-run.json');
export const RECEIPTS_FILE = resolve(PROJECT, 'preprod-receipts.json');
const HTTP_TIMEOUT_MS = 30_000;

const redact = (text: string) => text.replace(/project_id=[^&\s"]+/g, 'project_id=…');

export interface MidnightRun {
  contractAddress: string;
  deployTxId: string;
  plan: { txId: string };
  pickup: { txId: string };
  passService?: { planTxIds: string[]; spendTxIds: string[] };
}

export type ExpectedAction = { kind: 'deploy' } | { kind: 'call'; entryPoint: 'publishPlan' | 'collect' };

export interface ExpectedReceipt {
  label: string;
  identifier: string;
  action: ExpectedAction;
}

/** Every Midnight transaction id the run record names, with the action it should be. */
export function expectedReceipts(run: MidnightRun): ExpectedReceipt[] {
  const publish: ExpectedAction = { kind: 'call', entryPoint: 'publishPlan' };
  const collect: ExpectedAction = { kind: 'call', entryPoint: 'collect' };
  return [
    { label: 'contract deploy', identifier: run.deployTxId, action: { kind: 'deploy' } },
    { label: 'plan publish', identifier: run.plan.txId, action: publish },
    { label: 'pickup', identifier: run.pickup.txId, action: collect },
    ...(run.passService?.planTxIds ?? []).map((identifier) => ({ label: 'pass plan (issue)', identifier, action: publish })),
    ...(run.passService?.spendTxIds ?? []).map((identifier) => ({ label: 'pass spend', identifier, action: collect })),
  ];
}

/** One transaction as the indexer shows it. */
export interface IndexedTx {
  hash: string;
  kind: string;
  status: string | null;
  blockHeight: number;
  blockTime: string;
  actions: { kind: string; address: string; entryPoint: string | null }[];
}

const TX_QUERY = `query($o: TransactionOffset!) {
  transactions(offset: $o) {
    __typename hash block { height timestamp }
    ... on RegularTransaction { transactionResult { status } }
    contractActions { __typename address ... on ContractCall { entryPoint } }
  }
}`;

type RawTx = {
  __typename?: string;
  hash?: string;
  block?: { height?: number; timestamp?: number };
  transactionResult?: { status?: string };
  contractActions?: { __typename?: string; address?: string; entryPoint?: string }[];
};

/** Looks a transaction up by its identifier (the id midnight-js returns). Null if the indexer does not know it. */
export async function lookupTx(indexerUrl: string, identifier: string, fetchImpl: typeof fetch = fetch): Promise<IndexedTx | null> {
  let res: Response;
  try {
    res = await fetchImpl(indexerUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: TX_QUERY, variables: { o: { identifier } } }),
      signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
    });
  } catch (e) {
    throw new Error(redact(`could not reach the Midnight indexer: ${e instanceof Error ? e.message : String(e)}`));
  }
  if (!res.ok) throw new Error(`the Midnight indexer answered HTTP ${res.status}`);
  const body = (await res.json()) as { data?: { transactions?: RawTx[] } | null; errors?: { message?: string }[] };
  if (body.errors?.length) throw new Error(redact(`the Midnight indexer refused the lookup: ${body.errors.map((e) => e.message).join('; ')}`));
  const tx = body.data?.transactions?.[0];
  if (!tx) return null;
  return {
    hash: tx.hash ?? '',
    kind: tx.__typename ?? 'unknown',
    status: tx.transactionResult?.status ?? null,
    blockHeight: tx.block?.height ?? -1,
    blockTime: new Date(tx.block?.timestamp ?? 0).toISOString(),
    actions: (tx.contractActions ?? []).map((a) => ({
      kind: a.__typename ?? 'unknown',
      address: a.address ?? '',
      entryPoint: a.entryPoint ?? null,
    })),
  };
}

/** What is wrong with one receipt as indexed; empty means confirmed. */
export function receiptProblems(expected: ExpectedReceipt, tx: IndexedTx | null, contractAddress: string): string[] {
  if (!tx) return ['the indexer does not know this transaction'];
  const problems: string[] = [];
  if (tx.kind !== 'RegularTransaction') problems.push(`it is a ${tx.kind}, not a regular transaction`);
  if (tx.status !== 'SUCCESS') problems.push(`its result is ${tx.status ?? 'unknown'}, not SUCCESS`);
  const ours = tx.actions.filter((a) => a.address === contractAddress);
  const a = expected.action;
  const matches =
    a.kind === 'deploy' ? ours.some((x) => x.kind === 'ContractDeploy') : ours.some((x) => x.kind === 'ContractCall' && x.entryPoint === a.entryPoint);
  if (!matches) {
    const want = a.kind === 'deploy' ? 'a deploy of the collector contract' : `a ${a.entryPoint} call on the collector contract`;
    const got = tx.actions.map((x) => `${x.kind}${x.entryPoint ? ` ${x.entryPoint}` : ''} at ${x.address.slice(0, 12)}…`).join(', ') || 'no contract actions';
    problems.push(`it is not ${want} (it has ${got})`);
  }
  return problems;
}

export interface CheckedReceipt extends ExpectedReceipt {
  tx: IndexedTx | null;
  problems: string[];
}

export async function checkReceipts(run: MidnightRun, indexerUrl: string, fetchImpl: typeof fetch = fetch): Promise<CheckedReceipt[]> {
  const out: CheckedReceipt[] = [];
  for (const e of expectedReceipts(run)) {
    const tx = await lookupTx(indexerUrl, e.identifier, fetchImpl);
    out.push({ ...e, tx, problems: receiptProblems(e, tx, run.contractAddress) });
  }
  return out;
}

export function describeReceipt(r: CheckedReceipt): string {
  const head = `${r.label} ${r.identifier.slice(0, 16)}…`;
  if (r.problems.length > 0) return `  ${head}: NOT CONFIRMED: ${r.problems.join('; ')}`;
  const t = r.tx!;
  const action = r.action.kind === 'deploy' ? 'deploy' : r.action.entryPoint;
  return `  ${head}: confirmed, ${action} at block ${t.blockHeight} (${t.blockTime}), hash ${t.hash.slice(0, 16)}…`;
}

function indexerUrl(): string {
  const envFile = resolve(ROOT, '.env');
  if (existsSync(envFile)) process.loadEnvFile(envFile);
  const projectId = process.env.MIDNIGHT_BLOCKFROST_PREPROD_PROJECT_ID;
  if (!projectId?.startsWith('nightpreprod')) {
    throw new Error('Set MIDNIGHT_BLOCKFROST_PREPROD_PROJECT_ID (a "nightpreprod…" project) in .env (see contracts/compact/README.md)');
  }
  return `https://midnight-preprod.blockfrost.io/api/v0?${new URLSearchParams({ project_id: projectId })}`;
}

async function main(): Promise<void> {
  const run = JSON.parse(readFileSync(RUN_FILE, 'utf8')) as MidnightRun;
  console.log(`checking the Midnight receipts in preprod-run.json for contract ${run.contractAddress.slice(0, 16)}…`);
  const checked = await checkReceipts(run, indexerUrl());
  for (const r of checked) console.log(describeReceipt(r));
  const record = {
    _note: 'Written by contracts/compact/src/midnight-receipts.ts (`npm run preprod:receipts`): each Midnight id in preprod-run.json as the Midnight Preprod indexer shows it.',
    network: 'preprod',
    contractAddress: run.contractAddress,
    receipts: checked.map((r) => ({
      label: r.label,
      identifier: r.identifier,
      expected: r.action.kind === 'deploy' ? 'deploy' : r.action.entryPoint,
      confirmed: r.problems.length === 0,
      problems: r.problems,
      ...(r.tx ? { hash: r.tx.hash, blockHeight: r.tx.blockHeight, blockTime: r.tx.blockTime, status: r.tx.status, actions: r.tx.actions } : {}),
    })),
    checkedAt: new Date().toISOString(),
  };
  writeFileSync(RECEIPTS_FILE, `${JSON.stringify(record, null, 2)}\n`, 'utf8');
  console.log('wrote contracts/compact/preprod-receipts.json');
  const bad = checked.filter((r) => r.problems.length > 0).length;
  if (bad > 0) throw new Error(`${bad} of ${checked.length} Midnight receipts are not confirmed`);
  console.log(`all ${checked.length} Midnight receipts confirmed on the indexer`);
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  main().catch((e: unknown) => {
    console.error(redact(e instanceof Error ? e.message : String(e)));
    process.exitCode = 1;
  });
}
