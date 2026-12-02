import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { checkKey, type Registry, type RegistryRole } from '@proofpath/protocol';
import { readChainRegistry } from './chain-registry.js';
import { PLAN_FILE, type PreprodPlan } from './plan.js';
import { preprodLucid } from './run.js';

// Reads the live registry from Preprod and checks the keys the seal depends
// on: the valid driver and gate phones pass, and the revoked phone, the
// unapproved operator's driver, a gate phone at another school and a driver
// signing as gate staff are refused. Read only: no wallet, nothing submitted.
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
  if (rows.some((r) => !r.pass)) throw new Error('the live registry does not answer as planned');
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  main().catch((e: unknown) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  });
}
