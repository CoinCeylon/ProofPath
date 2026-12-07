import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  checkKey,
  fromHex,
  receiptInclusion,
  verifyInclusion,
  type Registry,
  type RegistryRole,
  type TripDayEvidence,
  type TripSealDatum,
} from '@proofpath/protocol';
import { readChainRegistry } from './chain-registry.js';
import { PLAN_FILE, type PreprodPlan } from './plan.js';
import { rehearsalDay, rehearsalLabel } from './rehearsal.js';
import { preprodLucid } from './run.js';
import { readSealDatum } from './seal-data.js';

// Reads the live registry from Preprod and checks the keys the seal depends
// on: the valid driver and gate phones pass, and the revoked phone, the
// unapproved operator's driver, a gate phone at another school and a driver
// signing as gate staff are refused. Then reads every output at the seal
// address and checks the recorded seals against it (sealChecks). Read only:
// no wallet, nothing submitted.
//
// The Midnight ids are checked against contracts/compact/preprod-receipts.json,
// which `npm run preprod:receipts -w @proofpath/collector` writes from
// Midnight's own indexer: rerun that first for a live answer.
//
//   npm run deploy:check

const ROOT = resolve(import.meta.dirname, '../../..');

export const REGISTRY_CHECKS: { holder: string; role: RegistryRole; school: string; expect: 'ok' | string }[] = [
  { holder: 'driver-1', role: 'driver', school: 'school-a', expect: 'ok' },
  { holder: 'gate-a', role: 'gate_staff', school: 'school-a', expect: 'ok' },
  { holder: 'gate-b', role: 'gate_staff', school: 'school-b', expect: 'ok' },
  { holder: 'gate-a-old', role: 'gate_staff', school: 'school-a', expect: 'not_registered' },
  { holder: 'driver-x', role: 'driver', school: 'school-a', expect: 'operator_not_approved' },
  { holder: 'gate-b', role: 'gate_staff', school: 'school-a', expect: 'wrong_school' },
  { holder: 'driver-1', role: 'gate_staff', school: 'school-a', expect: 'wrong_role' },
];

/** Runs every check against a registry; `holders` maps device keys to fixture names. */
export function runRegistryChecks(registry: Registry, holders: Record<string, string>, at: number) {
  const keyOf = (holder: string) => Object.keys(holders).find((k) => holders[k] === holder) ?? '';
  return REGISTRY_CHECKS.map((c) => {
    const r = checkKey(registry, { publicKey: keyOf(c.holder), role: c.role, at, schoolIds: [c.school] });
    const got = r.ok ? 'ok' : r.error;
    return { ...c, got, pass: got === c.expect };
  });
}

/** preprod-seal-run.json: what the seal run says it put on Preprod. */
export interface SealRecord {
  seal: { policyId: string; address: string };
  dayStart: number;
  cutoff: number;
  txHash: string;
  trips: { tripId: string; tripRef: string; unit: string; outcome: string; faults: string[]; receiptsRoot: string }[];
  midnight: { contractAddress: string; issueTxIds: string[]; spendTxIds: string[] };
}

/** One output at the seal address as Preprod holds it. */
export interface ChainSealOutput {
  txHash: string;
  units: string[];
  datum: TripSealDatum | null;
}

/** contracts/compact/preprod-receipts.json: each Midnight id as the Midnight indexer showed it. */
export interface MidnightReceipt {
  identifier: string;
  expected: string;
  confirmed: boolean;
}

export interface CheckRow {
  name: string;
  pass: boolean;
  detail: string;
}

/**
 * Checks the seal record against the chain, never the other way round: each
 * recorded trip's token sits in exactly one output at the pinned seal address,
 * from the recorded transaction, with the recorded datum; every receipt of the
 * rebuilt rehearsal day has an inclusion path to the root read from chain; and
 * the Midnight ids the record names were confirmed on Midnight's indexer.
 */
export function sealChecks(
  plan: { seal: { policyId: string; address: string } },
  record: SealRecord,
  chain: ChainSealOutput[],
  rehearsal: TripDayEvidence[],
  midnight: { contractAddress: string; receipts: MidnightReceipt[] },
): CheckRow[] {
  const rows: CheckRow[] = [];
  const row = (name: string, pass: boolean, detail: string) => rows.push({ name, pass, detail });

  row('seal script', record.seal.policyId === plan.seal.policyId && record.seal.address === plan.seal.address, `policy ${plan.seal.policyId.slice(0, 16)}… at ${plan.seal.address}`);

  for (const t of record.trips) {
    const held = chain.filter((o) => o.units.includes(t.unit));
    const o = held[0];
    const d = o?.datum;
    const problems = [
      held.length !== 1 && `${held.length} outputs hold its token`,
      o && o.txHash !== record.txHash && `token is in ${o.txHash}, not the recorded ${record.txHash}`,
      o && !d && 'its datum is not a SealDatum',
      d && d.tripRef !== t.tripRef && 'datum names another trip',
      d && d.dayStart !== record.dayStart && 'datum has another day',
      d && d.outcome !== t.outcome && `outcome on chain is ${d.outcome}`,
      d && d.faults.join() !== t.faults.join() && `faults on chain are [${d.faults.join(', ')}]`,
      d && d.receiptsRoot !== t.receiptsRoot && 'receipts root on chain differs from the record',
    ].filter((p): p is string => typeof p === 'string');
    row(`seal ${t.tripId}`, problems.length === 0, problems.join('; ') || `${t.outcome}, root ${t.receiptsRoot.slice(0, 16)}…`);

    const evidence = rehearsal.find((e) => e.trip.tripId === t.tripId);
    if (!d || !evidence) {
      row(`receipts ${t.tripId}`, false, evidence ? 'no seal on chain to check against' : 'trip is not in the rebuilt rehearsal day');
      continue;
    }
    const root = fromHex(d.receiptsRoot);
    const outside = evidence.receipts.filter((r) => {
      const p = receiptInclusion(evidence.receipts, r);
      return !verifyInclusion(fromHex(r), p.index, p.treeSize, p.siblings.map((s) => fromHex(s)), root);
    });
    row(`receipts ${t.tripId}`, outside.length === 0, `${evidence.receipts.length - outside.length} of ${evidence.receipts.length} receipts included in the root on chain`);
  }

  const recorded = new Set(record.trips.map((t) => t.unit));
  for (const o of chain.filter((x) => !x.units.some((u) => recorded.has(u)))) {
    row('also at the seal address', true, `${o.txHash}: ${o.datum ? `${o.datum.outcome}, root ${o.datum.receiptsRoot.slice(0, 16)}…` : 'no seal datum'}`);
  }

  const midnightIds = [
    ...record.midnight.issueTxIds.map((id) => ({ id, expected: 'publishPlan' })),
    ...record.midnight.spendTxIds.map((id) => ({ id, expected: 'collect' })),
  ];
  row('midnight contract', midnight.contractAddress === record.midnight.contractAddress, `${record.midnight.contractAddress.slice(0, 16)}…`);
  for (const { id, expected } of midnightIds) {
    const r = midnight.receipts.find((x) => x.identifier === id);
    row(`midnight ${expected}`, r?.confirmed === true && r.expected === expected, r ? `${id.slice(0, 16)}… ${r.confirmed ? 'confirmed' : 'NOT confirmed'} as ${r.expected}` : `${id.slice(0, 16)}… not in preprod-receipts.json`);
  }
  return rows;
}

export function fixtureHolders(): Record<string, string> {
  return (JSON.parse(readFileSync(resolve(ROOT, 'fixtures/registry.json'), 'utf8')) as { holders: Record<string, string> }).holders;
}

async function main(): Promise<void> {
  const plan = JSON.parse(readFileSync(PLAN_FILE, 'utf8')) as PreprodPlan;
  const { lucid } = await preprodLucid({ needWallet: false });
  const { registry, utxos } = await readChainRegistry(lucid, plan);
  console.log(`registry ${plan.registry.address}: ${utxos.length} outputs, ${registry.credentials.length} credentials, ${registry.approvals.length} approvals`);
  const rows = runRegistryChecks(registry, fixtureHolders(), Date.now());
  for (const r of rows) console.log(`${r.pass ? 'pass' : 'FAIL'}  ${r.holder} as ${r.role} at ${r.school}: ${r.got}${r.pass ? '' : ` (expected ${r.expect})`}`);

  const record = JSON.parse(readFileSync(resolve(ROOT, 'contracts/deploy/preprod-seal-run.json'), 'utf8')) as SealRecord;
  const outputs = await lucid.utxosAt(plan.seal.address);
  const chain: ChainSealOutput[] = outputs.map((u) => {
    let datum: TripSealDatum | null = null;
    try {
      datum = u.datum ? readSealDatum(u.datum) : null;
    } catch {
      datum = null;
    }
    return { txHash: u.txHash, units: Object.keys(u.assets).filter((a) => a.startsWith(plan.seal.policyId)), datum };
  });
  const rehearsal = rehearsalDay(plan, { cutoff: record.cutoff, label: rehearsalLabel(record.cutoff) }).evidence;
  const midnight = JSON.parse(readFileSync(resolve(ROOT, 'contracts/compact/preprod-receipts.json'), 'utf8')) as { contractAddress: string; receipts: MidnightReceipt[] };
  console.log(`seal address ${plan.seal.address}: ${outputs.length} outputs`);
  const seals = sealChecks(plan, record, chain, rehearsal, midnight);
  for (const r of seals) console.log(`${r.pass ? 'pass' : 'FAIL'}  ${r.name}: ${r.detail}`);

  if (rows.some((r) => !r.pass)) throw new Error('the live registry does not answer as planned');
  if (seals.some((r) => !r.pass)) throw new Error('the seals on chain do not match preprod-seal-run.json');
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  main().catch((e: unknown) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  });
}
