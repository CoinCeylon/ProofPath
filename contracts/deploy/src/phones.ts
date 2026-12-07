import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { checkKey, type Registry, type RegistryRole } from '@proofpath/protocol';
import { build } from './aiken.js';
import { readChainRegistry } from './chain-registry.js';
import { PLAN_FILE, type PlanStep, type PreprodPlan } from './plan.js';
import { loadScripts, runStep, type StepContext } from './registry-tx.js';
import { issuerKeys, preprodLucid } from './run.js';

// Puts the demo phones' credentials on the Preprod registry. Keys made on real
// phones (Device Setup) get their credentials on the coordinator (Issuer
// Controls), but the trip-seal validator checks gate batches against the
// registry on Cardano, which only holds the fixture keys. This copies every
// active driver and gate staff credential the coordinator has and Preprod
// lacks, signed by the same fixture issuer keys, so those phones' batches seal.
//
//   npm run deploy:phones              list what would be minted; submits nothing
//   npm run deploy:phones -- --yes     mint them on Preprod, then check each key
//
// The coordinator is read at --api <url> (default PROOFPATH_API_URL or
// http://localhost:8787) as --as <actor> (default reviewer-1). Revocations are
// not copied: a key revoked on the coordinator but still on Preprod is listed
// for review. Each run that mints is added to preprod-phones.json.

const PHONES_FILE = resolve(import.meta.dirname, '../preprod-phones.json');
const DEFAULT_API_URL = 'http://localhost:8787';
/** The validator allows a day credential at most 24 hours past the transaction's start, which is a minute back. */
const DAY_CREDENTIAL_MAX_AHEAD_MS = 23 * 3_600_000;
/** A day credential must still be live when the mint lands (transactions are valid for 10 minutes). */
const DAY_CREDENTIAL_MIN_LEFT_MS = 15 * 60_000;
/** Per mint: about 2 tADA locked with the token plus the fee. */
const LOVELACE_PER_MINT = 3_000_000n;

/** One credential in the coordinator's registry (GET /api/registry). */
export interface CoordinatorCredential {
  actorId: string;
  role: RegistryRole;
  issuerId: string;
  publicKeyHex: string;
  status: 'active' | 'revoked' | 'expired';
  expiresAt?: string;
}

export type MintStep = Extract<PlanStep, { action: 'mint' }>;

export interface PhonePlan {
  mint: MintStep[];
  /** Already on Preprod with the same role and issuer. */
  onChain: string[];
  /** Not minted, with why. */
  skipped: { actorId: string; publicKey: string; reason: string }[];
  /** Revoked on the coordinator but still live on Preprod: burn by hand if needed. */
  revokedButOnChain: { actorId: string; publicKey: string }[];
}

/** What the coordinator vouches for that Preprod doesn't hold yet. */
export function phoneMints(plan: PreprodPlan, coordinator: CoordinatorCredential[], chain: Registry, now: number): PhonePlan {
  const out: PhonePlan = { mint: [], onChain: [], skipped: [], revokedButOnChain: [] };
  for (const c of coordinator) {
    const key = c.publicKeyHex.toLowerCase();
    const held = chain.credentials.find((x) => x.publicKey === key);
    const skip = (reason: string) => out.skipped.push({ actorId: c.actorId, publicKey: key, reason });

    if (c.status === 'revoked') {
      if (held) out.revokedButOnChain.push({ actorId: c.actorId, publicKey: key });
      continue;
    }
    if (held) {
      if (held.role === c.role && held.issuerId === c.issuerId) out.onChain.push(c.actorId);
      else skip(`on Preprod as ${held.role} from ${held.issuerId}`);
      continue;
    }
    if (c.status === 'expired') {
      skip('expired on the coordinator');
      continue;
    }
    if (!/^[0-9a-f]{64}$/.test(key)) {
      skip('not a 32-byte key');
      continue;
    }
    if (!plan.issuers.some((i) => i.id === c.issuerId)) {
      skip(`issuer ${c.issuerId} is not on Preprod`);
      continue;
    }

    const step: MintStep = { action: 'mint', issuer: c.issuerId, holder: c.actorId, role: c.role, tokenName: key };
    if (c.expiresAt !== undefined) {
      const end = Date.parse(c.expiresAt);
      if (!(end - now >= DAY_CREDENTIAL_MIN_LEFT_MS)) {
        skip('day credential ends too soon to mint');
        continue;
      }
      if (end - now > DAY_CREDENTIAL_MAX_AHEAD_MS) {
        skip('day credential ends more than 23 hours ahead');
        continue;
      }
      step.expiresAt = end;
    }
    out.mint.push(step);
  }
  return out;
}

/** Whether a minted key now passes the registry check where it will sign: its own school, or any approving school for a driver. */
export function checkMinted(plan: PreprodPlan, chain: Registry, step: MintStep, at: number): { ok: boolean; got: string } {
  const schools = step.role === 'gate_staff' ? [step.issuer] : plan.issuers.filter((i) => i.kind === 'school').map((i) => i.id);
  const results = schools.map((school) => checkKey(chain, { publicKey: step.tokenName, role: step.role, at, schoolIds: [school] }));
  const ok = results.some((r) => r.ok);
  return { ok, got: ok ? 'ok' : results.map((r) => (r.ok ? 'ok' : r.error)).join(', ') };
}

async function fetchCoordinatorRegistry(apiUrl: string, actorId: string): Promise<CoordinatorCredential[]> {
  const res = await fetch(`${apiUrl.replace(/\/$/, '')}/api/registry`, { headers: { 'x-actor-id': actorId, accept: 'application/json' } });
  if (!res.ok) throw new Error(`the coordinator at ${apiUrl} answered HTTP ${res.status} for its registry`);
  return ((await res.json()) as { credentials: CoordinatorCredential[] }).credentials;
}

function flag(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(name);
  if (i < 0) return undefined;
  const value = argv[i + 1];
  if (value === undefined || value.startsWith('--')) throw new Error(`${name} needs a value`);
  return value;
}

async function main(argv: string[]): Promise<void> {
  const submit = argv.includes('--yes');
  const apiUrl = flag(argv, '--api') ?? process.env.PROOFPATH_API_URL ?? DEFAULT_API_URL;
  const actorId = flag(argv, '--as') ?? 'reviewer-1';
  const plan = JSON.parse(readFileSync(PLAN_FILE, 'utf8')) as PreprodPlan;

  const coordinator = await fetchCoordinatorRegistry(apiUrl, actorId);
  const { lucid, lovelace } = await preprodLucid({ needWallet: submit });
  const chain = (await readChainRegistry(lucid, plan)).registry;
  const todo = phoneMints(plan, coordinator, chain, Date.now());

  console.log(`coordinator ${apiUrl}: ${coordinator.length} credentials; Preprod registry: ${chain.credentials.length}`);
  for (const id of todo.onChain) console.log(`on Preprod  ${id}`);
  for (const s of todo.skipped) console.log(`skipped     ${s.actorId} ${s.publicKey.slice(0, 16)}…: ${s.reason}`);
  for (const r of todo.revokedButOnChain) console.log(`REVIEW      ${r.actorId} ${r.publicKey.slice(0, 16)}…: revoked on the coordinator, still live on Preprod`);
  for (const m of todo.mint) {
    const until = m.expiresAt !== undefined ? ` until ${new Date(m.expiresAt).toISOString()}` : '';
    console.log(`to mint     ${m.holder} as ${m.role} from ${m.issuer}${until}: ${m.tokenName.slice(0, 16)}…`);
  }
  if (todo.mint.length === 0) {
    console.log('nothing to mint');
    return;
  }
  if (!submit) {
    console.log(`Nothing submitted: add --yes to mint ${todo.mint.length} credential(s) on Preprod.`);
    return;
  }
  const needed = LOVELACE_PER_MINT * BigInt(todo.mint.length);
  if (lovelace < needed) throw new Error(`fee wallet needs at least ${Number(needed) / 1e6} tADA for ${todo.mint.length} mint(s)`);

  build();
  const ctx: StepContext = { lucid, plan, scripts: loadScripts(plan, 'Preprod'), issuerKeys: issuerKeys(), now: () => Date.now() };
  const minted: { holder: string; role: RegistryRole; issuer: string; publicKey: string; expiresAt?: number; txHash: string }[] = [];
  for (const step of todo.mint) {
    const r = await runStep(ctx, step);
    console.log(`minted      ${step.holder}: ${r.txHash}${r.skipped ? ' (already on chain)' : ''}`);
    minted.push({ holder: step.holder, role: step.role, issuer: step.issuer, publicKey: step.tokenName, ...(step.expiresAt !== undefined ? { expiresAt: step.expiresAt } : {}), txHash: r.txHash });
  }

  // Read the registry back and check each key the way the seal will.
  const after = (await readChainRegistry(lucid, plan)).registry;
  const checks = todo.mint.map((step) => ({ step, ...checkMinted(plan, after, step, Date.now()) }));
  for (const c of checks) console.log(`${c.ok ? 'pass' : 'FAIL'}  ${c.step.holder} as ${c.step.role}: ${c.got}`);

  const record = existsSync(PHONES_FILE)
    ? (JSON.parse(readFileSync(PHONES_FILE, 'utf8')) as { runs: unknown[] })
    : { runs: [] as unknown[] };
  const file = {
    _note: 'Written by contracts/deploy/src/phones.ts (`npm run deploy:phones -- --yes`): demo phone credentials copied from the coordinator to the Preprod registry. TEST ISSUER KEYS.',
    network: 'preprod',
    registryAddress: plan.registry.address,
    runs: [...record.runs, { ranAt: new Date().toISOString(), coordinator: apiUrl, minted }],
  };
  writeFileSync(PHONES_FILE, `${JSON.stringify(file, null, 2)}\n`, 'utf8');
  console.log('wrote contracts/deploy/preprod-phones.json');
  if (checks.some((c) => !c.ok)) throw new Error('a minted key does not pass the registry check on Preprod');
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  main(process.argv.slice(2)).catch((e: unknown) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  });
}
