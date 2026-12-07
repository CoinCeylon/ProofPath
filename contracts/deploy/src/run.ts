import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Blockfrost, Emulator, generateEmulatorAccount, Koios, Lucid, type LucidEvolution, type Provider } from '@lucid-evolution/lucid';
import { build } from './aiken.js';
import { PLAN_FILE, type PreprodPlan } from './plan.js';
import { expectedHoldings, loadScripts, privateKeyFromSeed, runStep, type StepContext, type StepResult } from './registry-tx.js';

// Step 6b: run preprod-plan.json.
//
//   npm run deploy:run                     dry run on Lucid's emulator (default): no funds, no network
//   npm run deploy:run -- --preprod        check the wallet and provider access, submit nothing
//   npm run deploy:run -- --preprod --yes  submit the transactions to Preprod
//
// Preprod needs PREPROD_WALLET_SEED in the repo's .env (never committed).
// With BLOCKFROST_PREPROD_PROJECT_ID set it uses Blockfrost; without it, Koios's
// public Preprod API, which needs no key, so a free Blockfrost project can go
// to Midnight. The wallet only pays fees and min-ada; the fixture issuer keys
// sign as the issuers.

const ROOT = resolve(import.meta.dirname, '../../..');
export const RUN_FILE = resolve(import.meta.dirname, '../preprod-run.json');
const BLOCKFROST_PREPROD = 'https://cardano-preprod.blockfrost.io/api/v0';
const KOIOS_PREPROD = 'https://preprod.koios.rest/api/v1';
/** Enough tADA for nine transactions with min-ada outputs, with room to spare. */
const MIN_WALLET_LOVELACE = 40_000_000n;

const readJson = <T>(path: string): T => JSON.parse(readFileSync(path, 'utf8')) as T;

/** The fixture issuers' signing keys, by issuer id. TEST KEYS: anyone can sign as these issuers. */
export function issuerKeys(): Record<string, string> {
  const keys = readJson<{ issuers: { issuerId: string; secretKeyHex: string }[] }>(resolve(ROOT, 'fixtures/keys.json'));
  return Object.fromEntries(keys.issuers.map((i) => [i.issuerId, privateKeyFromSeed(i.secretKeyHex)]));
}

export interface RunReport {
  mode: 'emulator' | 'preprod';
  registryAddress: string;
  steps: { action: string; issuer: string; holder: string; txHash: string; skipped?: boolean }[];
  /** Tokens at the registry address afterwards, each with the datum it was locked with. */
  holdings: { unit: string; datum: string }[];
}

function context(lucid: LucidEvolution, mode: RunReport['mode'], now: () => number): StepContext {
  const plan = readJson<PreprodPlan>(PLAN_FILE);
  return { lucid, plan, scripts: loadScripts(plan, mode === 'emulator' ? 'Custom' : 'Preprod'), issuerKeys: issuerKeys(), now };
}

async function execute(ctx: StepContext, mode: RunReport['mode'], log: (line: string) => void): Promise<RunReport> {
  const { lucid, plan, scripts } = ctx;

  const results: StepResult[] = [];
  for (const [n, step] of plan.steps.entries()) {
    const r = await runStep(ctx, step);
    results.push(r);
    log(`${n + 1}/${plan.steps.length} ${step.action} ${step.issuer} → ${'holder' in step ? step.holder : step.operator}: ${r.txHash}${r.skipped ? ' (already on chain, skipped)' : ''}`);
  }

  // The registry address must hold exactly the expected tokens, each with its datum.
  const expected = expectedHoldings(plan, results);
  const utxos = await lucid.utxosAt(scripts.registryAddress);
  const holdings = utxos.flatMap((u) =>
    Object.keys(u.assets)
      .filter((unit) => unit !== 'lovelace')
      .map((unit) => ({ unit, datum: u.datum ?? '' })),
  );
  const problems = [
    ...[...expected].filter(([unit, datum]) => !holdings.some((h) => h.unit === unit && h.datum === datum)).map(([u]) => `missing ${u}`),
    ...holdings.filter((h) => !expected.has(h.unit)).map((h) => `unexpected ${h.unit}`),
  ];
  if (problems.length > 0) throw new Error(`registry check failed: ${problems.join(', ')}`);
  log(`registry holds ${holdings.length} tokens, as planned`);

  return {
    mode,
    registryAddress: scripts.registryAddress,
    steps: results.map((r) => ({
      action: r.step.action,
      issuer: r.step.issuer,
      holder: 'holder' in r.step ? r.step.holder : r.step.operator,
      txHash: r.txHash,
      ...(r.skipped ? { skipped: true } : {}),
    })),
    holdings,
  };
}

/** A fresh emulated chain with a funded fee wallet, ready to run plan steps. */
export async function emulatorContext(): Promise<StepContext> {
  const account = generateEmulatorAccount({ lovelace: 1_000_000_000n });
  const emulator = new Emulator([account]);
  const lucid = await Lucid(emulator, 'Custom');
  lucid.selectWallet.fromSeed(account.seedPhrase);
  // The emulator chain starts at slot 0; move past the one-minute look-back each transaction uses.
  emulator.awaitSlot(300);
  return context(lucid, 'emulator', () => emulator.now());
}

/** Runs every planned transaction on Lucid's emulator, which applies the real ledger and script rules. */
export async function dryRun(log: (line: string) => void = () => {}, ctx?: StepContext): Promise<RunReport> {
  return execute(ctx ?? (await emulatorContext()), 'emulator', log);
}

/**
 * Lucid on Preprod with the fee wallet selected, from the repo's .env. Without
 * a wallet seed it reads only: `wallet` is then false and nothing can be signed.
 */
export async function preprodLucid(o: { needWallet: boolean }): Promise<{ lucid: LucidEvolution; wallet: boolean; lovelace: bigint }> {
  const envFile = resolve(ROOT, '.env');
  if (existsSync(envFile)) process.loadEnvFile(envFile);
  const projectId = process.env.BLOCKFROST_PREPROD_PROJECT_ID;
  const seed = process.env.PREPROD_WALLET_SEED;
  if (!seed && o.needWallet) throw new Error('Set PREPROD_WALLET_SEED in .env (see contracts/deploy/README.md)');
  const provider: Provider = projectId ? new Blockfrost(BLOCKFROST_PREPROD, projectId) : new Koios(KOIOS_PREPROD);
  console.log(`provider: ${projectId ? 'Blockfrost' : 'Koios (public, no key)'}`);

  const lucid = await Lucid(provider, 'Preprod');
  if (!seed) return { lucid, wallet: false, lovelace: 0n };
  lucid.selectWallet.fromSeed(seed);
  const address = await lucid.wallet().address();
  const lovelace = (await lucid.wallet().getUtxos()).reduce((sum, u) => sum + (u.assets.lovelace ?? 0n), 0n);
  console.log(`fee wallet ${address}: ${Number(lovelace) / 1e6} tADA`);
  return { lucid, wallet: true, lovelace };
}

async function preprod(submit: boolean): Promise<void> {
  const { lucid, lovelace } = await preprodLucid({ needWallet: true });
  if (lovelace < MIN_WALLET_LOVELACE) throw new Error(`fee wallet needs at least ${Number(MIN_WALLET_LOVELACE) / 1e6} tADA from the Preprod faucet`);

  if (!submit) {
    console.log('Wallet and provider are ready. Nothing submitted: add --yes to run the plan on Preprod.');
    return;
  }
  const report = await execute(context(lucid, 'preprod', () => Date.now()), 'preprod', console.log);
  writeFileSync(RUN_FILE, `${JSON.stringify({ ...report, ranAt: new Date().toISOString() }, null, 2)}\n`, 'utf8');
  console.log('wrote contracts/deploy/preprod-run.json');
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  const args = new Set(process.argv.slice(2));
  build();
  const run = args.has('--preprod') ? preprod(args.has('--yes')) : dryRun(console.log).then(() => console.log('dry run passed'));
  run.catch((e: unknown) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  });
}
