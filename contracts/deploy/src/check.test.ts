import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { receiptsRoot } from '@proofpath/protocol';
import { sealChecks, type ChainSealOutput, type SealRecord } from './check.js';
import { PLAN_FILE, type PreprodPlan } from './plan.js';
import { REHEARSAL_DAY_MS, rehearsalDay } from './rehearsal.js';

// The seal read-back in deploy:check, offline: a rehearsal day stands in for
// what the seal run recorded, and the "chain" is built from that record, then
// changed one way at a time.

const plan = JSON.parse(readFileSync(PLAN_FILE, 'utf8')) as PreprodPlan;
const cutoff = Date.parse('2026-12-02T07:39:00Z');
const day = rehearsalDay(plan, { cutoff, label: 'check' });
const TX = 'aa'.repeat(32);
const MIDNIGHT = { contractAddress: 'c0'.repeat(32), receipts: [
  { identifier: 'i1', expected: 'publishPlan', confirmed: true },
  { identifier: 's1', expected: 'collect', confirmed: true },
] };

const record: SealRecord = {
  seal: plan.seal,
  dayStart: cutoff - REHEARSAL_DAY_MS,
  cutoff,
  txHash: TX,
  trips: day.evidence.map((e) => ({
    tripId: e.trip.tripId,
    tripRef: e.trip.tripRef,
    unit: plan.seal.policyId + e.trip.tripRef,
    outcome: 'Complete',
    faults: [],
    receiptsRoot: receiptsRoot(e.receipts),
  })),
  midnight: { contractAddress: MIDNIGHT.contractAddress, issueTxIds: ['i1'], spendTxIds: ['s1'] },
};

const chainOf = (r: SealRecord): ChainSealOutput[] =>
  r.trips.map((t) => ({
    txHash: r.txHash,
    units: [t.unit],
    datum: { tripRef: t.tripRef, dayStart: r.dayStart, outcome: 'Complete', faults: [], gates: [], receiptsRoot: t.receiptsRoot },
  }));

const failing = (chain: ChainSealOutput[], midnight = MIDNIGHT) =>
  sealChecks(plan, record, chain, day.evidence, midnight).filter((r) => !r.pass).map((r) => `${r.name}: ${r.detail}`);

describe('deploy:check seal read-back', () => {
  it('passes when every recorded seal is on chain as recorded and every receipt is in its root', () => {
    const rows = sealChecks(plan, record, chainOf(record), day.evidence, MIDNIGHT);
    expect(rows.filter((r) => !r.pass)).toEqual([]);
    expect(rows.filter((r) => r.name.startsWith('receipts'))).toHaveLength(day.evidence.length);
  });

  it('fails a trip whose root on chain differs, and its receipts against that root', () => {
    const chain = chainOf(record);
    chain[0]!.datum!.receiptsRoot = 'ee'.repeat(32);
    const trip = record.trips[0]!.tripId;
    expect(failing(chain)).toEqual([
      `seal ${trip}: receipts root on chain differs from the record`,
      expect.stringMatching(new RegExp(`^receipts ${trip}: 0 of \\d+ receipts included`)),
    ]);
  });

  it('fails a token held twice, or in another transaction, or under another outcome', () => {
    const twice = [...chainOf(record), chainOf(record)[0]!];
    expect(failing(twice)[0]).toMatch(/2 outputs hold its token/);

    const moved = chainOf(record);
    moved[1]!.txHash = 'bb'.repeat(32);
    expect(failing(moved)).toEqual([expect.stringMatching(/token is in bbbb.*not the recorded aaaa/)]);

    const outcome = chainOf(record);
    outcome[2]!.datum!.outcome = 'Incomplete';
    expect(failing(outcome)).toEqual([expect.stringMatching(/outcome on chain is Incomplete/)]);
  });

  it('fails a recorded seal that is not on chain at all', () => {
    expect(failing(chainOf(record).slice(1))).toEqual([
      expect.stringMatching(/0 outputs hold its token/),
      expect.stringMatching(/no seal on chain to check against/),
    ]);
  });

  it('lists a seal at the address that the record does not name, without failing', () => {
    const other: ChainSealOutput = { txHash: 'cc'.repeat(32), units: [`${plan.seal.policyId}${'dd'.repeat(32)}`], datum: null };
    const rows = sealChecks(plan, record, [...chainOf(record), other], day.evidence, MIDNIGHT);
    expect(rows.find((r) => r.name === 'also at the seal address')).toMatchObject({ pass: true });
  });

  it('fails a Midnight id that the indexer did not confirm or that is missing', () => {
    const unconfirmed = { ...MIDNIGHT, receipts: [{ ...MIDNIGHT.receipts[0]!, confirmed: false }] };
    expect(failing(chainOf(record), unconfirmed)).toEqual([
      expect.stringMatching(/^midnight publishPlan: i1… NOT confirmed/),
      expect.stringMatching(/^midnight collect: s1… not in preprod-receipts.json/),
    ]);
  });
});
