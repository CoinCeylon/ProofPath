import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { build } from './aiken.js';
import { PLAN_FILE, type PreprodPlan } from './plan.js';
import { coordinatorSecretHex, rehearsalDay, type RehearsalDay } from './rehearsal.js';
import { dryRun, emulatorContext, preprodLucid } from './run.js';
import { sealDatum } from './seal-data.js';
import { loadSealScript, prepareVanSeal, sealVan, type PreparedVan, type SealContext, type VanSealReport } from './seal-tx.js';

// Seals a rehearsal day for van-1 (rehearsal.ts): three trips, one per outcome.
//
//   npm run seal:run                      dry run on Lucid's emulator: registry plan, then the seal
//   npm run seal:run -- --preprod         check the manifest and every batch against the live registry; submit nothing
//   npm run seal:run -- --preprod --yes   submit the seal transaction to Preprod and write preprod-seal-run.json
//
// Preprod needs PREPROD_WALLET_SEED in the repo's .env, like deploy:run. The
// wallet pays the fee and the min-ada locked with each seal (about 2 tADA a
// trip, locked forever); the fixture coordinator key signs as the coordinator.

const ROOT = resolve(import.meta.dirname, '../../..');
export const SEAL_RUN_FILE = resolve(import.meta.dirname, '../preprod-seal-run.json');
const MIN_WALLET_LOVELACE = 20_000_000n;
const INDEX_POLL_MS = 3_000;
const INDEX_TIMEOUT_MS = 5 * 60_000;

/** The cutoff two minutes ago, on a whole second, so the seal can be made now. */
const recentCutoff = (now: number) => Math.floor((now - 120_000) / 1000) * 1000;

function describe(prepared: PreparedVan, day: RehearsalDay, log: (line: string) => void): void {
  log(`manifest ${prepared.manifestDigest}: ${day.signed.manifest.trips.length} trips, cutoff ${new Date(prepared.cutoff).toISOString()}`);
  for (const [i, b] of prepared.builds.entries()) {
    const trip = day.signed.manifest.trips[i];
    log(`  ${trip?.tripId}: ${b.datum.outcome}${b.datum.faults.length ? ` (${b.datum.faults.join(', ')})` : ''}, ${b.redeemer.batches.length} batches, ${b.refused.length} refused`);
  }
}

function checkOutcomes(prepared: PreparedVan, day: RehearsalDay): void {
  const got = prepared.builds.map((b) => b.datum.outcome);
  if (got.join() !== day.outcomes.join()) throw new Error(`expected ${day.outcomes.join(', ')} but the evidence gives ${got.join(', ')}`);
  if (prepared.builds.some((b) => b.refused.length > 0)) throw new Error('a rehearsal batch was refused');
}

/** Waits until the provider shows every seal with exactly its datum. */
async function confirmSeals(ctx: SealContext, prepared: PreparedVan, report: VanSealReport): Promise<void> {
  const deadline = Date.now() + INDEX_TIMEOUT_MS;
  for (const b of prepared.builds) {
    const unit = ctx.seal.policyId + b.redeemer.tripRef;
    for (;;) {
      const held = await ctx.lucid.utxosAtWithUnit(ctx.seal.address, unit);
      if (held.length === 1) {
        if (held[0]?.datum !== sealDatum(b.datum)) throw new Error(`seal ${unit} holds a different datum`);
        break;
      }
      if (Date.now() > deadline) throw new Error(`timed out waiting for seal ${unit} in ${report.txHash}`);
      await new Promise((r) => setTimeout(r, INDEX_POLL_MS));
    }
  }
}

export async function emulatorSeal(log: (line: string) => void = () => {}): Promise<VanSealReport> {
  const step = await emulatorContext();
  await dryRun(() => {}, step);
  const ctx: SealContext = { lucid: step.lucid, plan: step.plan, seal: loadSealScript(step.plan, 'Custom'), coordinatorSecretHex: coordinatorSecretHex(), now: step.now };
  const day = rehearsalDay(ctx.plan, { cutoff: recentCutoff(ctx.now()), label: 'emulator' });
  const prepared = await prepareVanSeal(ctx, day.signed, day.evidence);
  describe(prepared, day, log);
  checkOutcomes(prepared, day);
  const report = await sealVan(ctx, prepared);
  log(`sealed in ${report.txHash}`);
  return report;
}

async function preprodSeal(submit: boolean): Promise<void> {
  const plan = JSON.parse(readFileSync(PLAN_FILE, 'utf8')) as PreprodPlan;
  const { lucid, lovelace } = await preprodLucid({ needWallet: true });
  if (lovelace < MIN_WALLET_LOVELACE) throw new Error(`fee wallet needs at least ${Number(MIN_WALLET_LOVELACE) / 1e6} tADA`);
  const ctx: SealContext = { lucid, plan, seal: loadSealScript(plan, 'Preprod'), coordinatorSecretHex: coordinatorSecretHex(), now: () => Date.now() };
  console.log(`seal policy ${ctx.seal.policyId} at ${ctx.seal.address}`);

  const cutoff = recentCutoff(Date.now());
  const label = new Date(cutoff).toISOString().slice(0, 16).replace(/[-:]/g, '');
  const day = rehearsalDay(plan, { cutoff, label });
  const prepared = await prepareVanSeal(ctx, day.signed, day.evidence);
  describe(prepared, day, console.log);
  checkOutcomes(prepared, day);
  if (!submit) {
    console.log('Manifest and batches check out against the live registry. Nothing submitted: add --yes to seal on Preprod.');
    return;
  }

  const report = await sealVan(ctx, prepared);
  if (!report.txHash) throw new Error('nothing was sealed');
  console.log(`submitted ${report.txHash}; waiting for the seals to show`);
  await confirmSeals(ctx, prepared, report);
  console.log('every seal is on chain with the datum the evidence gives');

  const midnight = JSON.parse(readFileSync(resolve(ROOT, 'contracts/compact/preprod-run.json'), 'utf8')) as {
    contractAddress: string;
    passService?: { planTxIds: string[]; spendTxIds: string[] };
  };
  const record = {
    _note: 'Written by contracts/deploy/src/seal-run.ts (`npm run seal:run -- --preprod --yes`). TEST DATA ONLY: a rehearsal day signed by the public fixture keys.',
    network: 'preprod',
    seal: { policyId: ctx.seal.policyId, address: ctx.seal.address },
    manifestDigest: report.manifestDigest,
    dayStart: prepared.dayStart,
    cutoff: prepared.cutoff,
    txHash: report.txHash,
    trips: prepared.builds.map((b, i) => ({
      tripId: day.signed.manifest.trips[i]?.tripId,
      tripRef: b.redeemer.tripRef,
      outcome: b.datum.outcome,
      faults: b.datum.faults,
      batches: b.redeemer.batches.length,
      receiptsRoot: b.datum.receiptsRoot,
    })),
    // Copied from the Midnight run (contracts/compact/preprod-run.json) so one record names both networks' receipts.
    midnight: {
      contractAddress: midnight.contractAddress,
      issueTxIds: midnight.passService?.planTxIds ?? [],
      spendTxIds: midnight.passService?.spendTxIds ?? [],
    },
    ranAt: new Date().toISOString(),
  };
  writeFileSync(SEAL_RUN_FILE, `${JSON.stringify(record, null, 2)}\n`, 'utf8');
  console.log('wrote contracts/deploy/preprod-seal-run.json');
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  const args = new Set(process.argv.slice(2));
  build();
  const run = args.has('--preprod') ? preprodSeal(args.has('--yes')) : emulatorSeal(console.log).then(() => console.log('dry run passed'));
  run.catch((e: unknown) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  });
}
