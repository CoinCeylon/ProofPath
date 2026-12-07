import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  checkReceipts,
  describeReceipt,
  expectedReceipts,
  lookupTx,
  receiptProblems,
  RECEIPTS_FILE,
  RUN_FILE,
  type IndexedTx,
  type MidnightRun,
} from './midnight-receipts.js';

const CONTRACT = 'a0'.repeat(32);
const run: MidnightRun = {
  contractAddress: CONTRACT,
  deployTxId: '00' + '11'.repeat(32),
  plan: { txId: '00' + '22'.repeat(32) },
  pickup: { txId: '00' + '33'.repeat(32) },
  passService: { planTxIds: ['00' + '44'.repeat(32)], spendTxIds: ['00' + '55'.repeat(32)] },
};

/** What the indexer answers for a transaction with these actions. */
function indexed(actions: { __typename: string; address: string; entryPoint?: string }[], over: Record<string, unknown> = {}) {
  return {
    __typename: 'RegularTransaction',
    hash: 'ff'.repeat(32),
    block: { height: 3650082, timestamp: Date.parse('2026-11-30T21:40:06Z') },
    transactionResult: { status: 'SUCCESS' },
    contractActions: actions,
    ...over,
  };
}

/** A stub indexer: answers each identifier from `byId`, and keeps every request. */
function stubIndexer(byId: Record<string, unknown | null>) {
  const bodies: { variables: { o: { identifier: string } } }[] = [];
  const fetchImpl: typeof fetch = async (_url, init) => {
    const body = JSON.parse(String(init?.body)) as { variables: { o: { identifier: string } } };
    bodies.push(body);
    const tx = byId[body.variables.o.identifier];
    return new Response(JSON.stringify({ data: { transactions: tx ? [tx] : [] } }), { status: 200 });
  };
  return { bodies, fetchImpl };
}

const call = (entryPoint: string, address = CONTRACT) => ({ __typename: 'ContractCall', address, entryPoint });

describe('Midnight receipts on the indexer', () => {
  it('names every id in the run record with the action it should be', () => {
    expect(expectedReceipts(run).map((r) => [r.label, r.action])).toEqual([
      ['contract deploy', { kind: 'deploy' }],
      ['plan publish', { kind: 'call', entryPoint: 'publishPlan' }],
      ['pickup', { kind: 'call', entryPoint: 'collect' }],
      ['pass plan (issue)', { kind: 'call', entryPoint: 'publishPlan' }],
      ['pass spend', { kind: 'call', entryPoint: 'collect' }],
    ]);
  });

  it('looks each one up by identifier and confirms it', async () => {
    const { bodies, fetchImpl } = stubIndexer({
      [run.deployTxId]: indexed([{ __typename: 'ContractDeploy', address: CONTRACT }]),
      [run.plan.txId]: indexed([call('publishPlan')]),
      [run.pickup.txId]: indexed([call('collect')]),
      [run.passService!.planTxIds[0]!]: indexed([call('publishPlan')]),
      [run.passService!.spendTxIds[0]!]: indexed([call('collect')]),
    });
    const checked = await checkReceipts(run, 'https://indexer.test', fetchImpl);
    expect(bodies.map((b) => b.variables.o.identifier)).toEqual(expectedReceipts(run).map((r) => r.identifier));
    expect(checked.map((r) => r.problems)).toEqual([[], [], [], [], []]);
    expect(describeReceipt(checked[4]!)).toBe(
      `  pass spend ${run.passService!.spendTxIds[0]!.slice(0, 16)}…: confirmed, collect at block 3650082 (2026-11-30T21:40:06.000Z), hash ${'ff'.repeat(8)}…`,
    );
  });

  it('refuses a receipt that is missing, failed, the wrong call or on another contract', async () => {
    const spend = expectedReceipts(run)[4]!;
    const tx = async (raw: unknown) => lookupTx('https://indexer.test', spend.identifier, stubIndexer({ [spend.identifier]: raw }).fetchImpl);

    expect(receiptProblems(spend, await tx(null), CONTRACT)).toEqual(['the indexer does not know this transaction']);
    expect(receiptProblems(spend, await tx(indexed([call('collect')], { transactionResult: { status: 'FAILURE' } })), CONTRACT)).toEqual([
      'its result is FAILURE, not SUCCESS',
    ]);
    expect(receiptProblems(spend, await tx(indexed([call('publishPlan')])), CONTRACT)).toEqual([
      `it is not a collect call on the collector contract (it has ContractCall publishPlan at ${CONTRACT.slice(0, 12)}…)`,
    ]);
    expect(receiptProblems(spend, await tx(indexed([call('collect', 'b0'.repeat(32))])), CONTRACT)).toHaveLength(1);
  });

  it('never shows the indexer project id in an error', async () => {
    const down: typeof fetch = async () => {
      throw new TypeError('fetch failed for https://midnight-preprod.blockfrost.io/api/v0?project_id=nightpreprodSECRET');
    };
    await expect(lookupTx('https://x', run.deployTxId, down)).rejects.toThrow('project_id=…');
    await expect(lookupTx('https://x', run.deployTxId, down)).rejects.not.toThrow('SECRET');

    const refused: typeof fetch = async () =>
      new Response(JSON.stringify({ data: null, errors: [{ message: 'invalid transaction hash' }] }), { status: 200 });
    await expect(lookupTx('https://x', 'zz', refused)).rejects.toThrow('the Midnight indexer refused the lookup: invalid transaction hash');
  });

  it('has a receipts record that confirms every id in the run record', () => {
    const runFile = JSON.parse(readFileSync(RUN_FILE, 'utf8')) as MidnightRun;
    const record = JSON.parse(readFileSync(RECEIPTS_FILE, 'utf8')) as {
      contractAddress: string;
      receipts: { identifier: string; confirmed: boolean; status: string; actions: IndexedTx['actions'] }[];
    };
    expect(record.contractAddress).toBe(runFile.contractAddress);
    expect(record.receipts.map((r) => r.identifier)).toEqual(expectedReceipts(runFile).map((r) => r.identifier));
    expect(record.receipts.every((r) => r.confirmed && r.status === 'SUCCESS')).toBe(true);
    expect(JSON.stringify(record)).not.toMatch(/nightpreprod|project_id/);
  });
});
