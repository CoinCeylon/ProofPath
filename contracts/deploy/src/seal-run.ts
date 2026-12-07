import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Constr, Data } from '@lucid-evolution/lucid';
import type { TripSealBuild } from '@proofpath/protocol';
import { build } from './aiken.js';
import {
  checkCoordinatorDay,
  DAY_ERROR_TEXT,
  describeBuilds,
  describeRecorded,
  fetchDayExport,
  readDayExportFile,
  recordSeals,
  refusedForReview,
  type CoordinatorDay,
  type RecordedSeal,
  type RefusedBatch,
  type SealToRecord,
} from './coordinator-day.js';
import { PLAN_FILE, type PreprodPlan } from './plan.js';
import { coordinatorSecretHex, REHEARSAL_DAY_MS, rehearsalDay, type RehearsalDay } from './rehearsal.js';
import { dryRun, emulatorContext, preprodLucid } from './run.js';
import { sealDatum } from './seal-data.js';
import { loadSealScript, prepareVanSeal, sealVan, type PreparedVan, type SealContext, type VanSealReport } from './seal-tx.js';

// Seals a rehearsal day for van-1 (rehearsal.ts): three trips, one per outcome.
//
//   npm run seal:run                      dry run on Lucid's emulator: registry plan, then the seal
//   npm run seal:run -- --preprod         check the manifest and every batch against the live registry; submit nothing
//   npm run seal:run -- --preprod --yes   submit the seal transaction to Preprod and write preprod-seal-run.json
//   npm run seal:run -- --recover <tx>    rewrite preprod-seal-run.json for a seal transaction already on Preprod
//
// Or seals a real van day the coordinator exported (coordinator-day.ts),
// after checking it, with each gate batch the validator would refuse left out
// and listed for review:
//
//   npm run seal:run -- --van <vanId>                     dry run on Lucid's emulator: the real validator seals the day
//   npm run seal:run -- --van <vanId> --preprod           build the seals against the live registry; submit nothing
//   npm run seal:run -- --van <vanId> --preprod --yes     seal the day on Preprod, then record each trip's seal on the
//                                                         coordinator (POST /api/trips/:tripId/seals/record); running
//                                                         it again seals nothing twice and records again
//
// The day comes from the coordinator's latest export (--api <url>, default
// PROOFPATH_API_URL or http://localhost:8787; --as <reviewer id>, default
// reviewer-1), or from a saved export with --day-file <path>.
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

/** Waits until the provider shows each of these seals, made by `txHash`, with exactly its datum. */
async function confirmSeals(ctx: SealContext, builds: TripSealBuild[], txHash: string): Promise<void> {
  const deadline = Date.now() + INDEX_TIMEOUT_MS;
  for (const b of builds) {
    const unit = ctx.seal.policyId + b.redeemer.tripRef;
    for (;;) {
      const held = await ctx.lucid.utxosAtWithUnit(ctx.seal.address, unit);
      if (held.length === 1) {
        if (held[0]?.txHash !== txHash) throw new Error(`seal ${unit} was made by ${held[0]?.txHash}, not ${txHash}`);
        if (held[0]?.datum !== sealDatum(b.datum)) throw new Error(`seal ${unit} holds a different datum`);
        break;
      }
      if (Date.now() > deadline) throw new Error(`timed out waiting for seal ${unit} in ${txHash}`);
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
  await confirmSeals(ctx, prepared.builds, report.txHash);
  writeRecord(ctx, prepared, day, report.txHash);
}

/**
 * Rewrites preprod-seal-run.json for a seal transaction already on Preprod,
 * for when a run submitted but stopped before writing it. Rebuilds the
 * rehearsal day from the day start in the on-chain datum (the cutoff is 12
 * hours later) and refuses unless every seal holds exactly the rebuilt datum.
 */
async function recoverRecord(txHash: string): Promise<void> {
  const plan = JSON.parse(readFileSync(PLAN_FILE, 'utf8')) as PreprodPlan;
  const { lucid } = await preprodLucid({ needWallet: false });
  const ctx: SealContext = { lucid, plan, seal: loadSealScript(plan, 'Preprod'), coordinatorSecretHex: coordinatorSecretHex(), now: () => Date.now() };
  const outputs = (await lucid.utxosAt(ctx.seal.address)).filter((u) => u.txHash === txHash);
  const first = outputs[0]?.datum;
  if (!first) throw new Error(`no seal from ${txHash} at ${ctx.seal.address}`);
  const dayStart = Number((Data.from(first) as Constr<Data>).fields[1] as bigint);
  const cutoff = dayStart + REHEARSAL_DAY_MS;
  const label = new Date(cutoff).toISOString().slice(0, 16).replace(/[-:]/g, '');
  const day = rehearsalDay(plan, { cutoff, label });
  const prepared = await prepareVanSeal(ctx, day.signed, day.evidence);
  describe(prepared, day, console.log);
  if (outputs.length !== prepared.builds.length) throw new Error(`${txHash} holds ${outputs.length} seals, the rebuilt day has ${prepared.builds.length}`);
  await confirmSeals(ctx, prepared.builds, txHash);
  writeRecord(ctx, prepared, day, txHash);
}

function writeRecord(ctx: SealContext, prepared: PreparedVan, day: RehearsalDay, txHash: string): void {
  console.log('every seal is on chain with the datum the evidence gives');
  const midnight = JSON.parse(readFileSync(resolve(ROOT, 'contracts/compact/preprod-run.json'), 'utf8')) as {
    contractAddress: string;
    passService?: { planTxIds: string[]; spendTxIds: string[] };
  };
  const record = {
    _note: 'Written by contracts/deploy/src/seal-run.ts (`npm run seal:run -- --preprod --yes`). TEST DATA ONLY: a rehearsal day signed by the public fixture keys.',
    network: 'preprod',
    seal: { policyId: ctx.seal.policyId, address: ctx.seal.address },
    manifestDigest: prepared.manifestDigest,
    dayStart: prepared.dayStart,
    cutoff: prepared.cutoff,
    txHash,
    trips: prepared.builds.map((b, i) => ({
      tripId: day.signed.manifest.trips[i]?.tripId,
      tripRef: b.redeemer.tripRef,
      unit: ctx.seal.policyId + b.redeemer.tripRef,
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
  writeFileSync(SEAL_RUN_FILE, `${JSON.stringify(record, null, 2)}
`, 'utf8');
  console.log('wrote contracts/deploy/preprod-seal-run.json');
}

const DEFAULT_API_URL = 'http://localhost:8787';
const DEFAULT_RELAYER_ACTOR = 'reviewer-1';

/**
 * Loads a van day the coordinator exported and checks it can be sealed: the
 * right van, the coordinator key the seal script expects, signed after a cutoff
 * that has passed, and evidence that follows the manifest's trips. Throws with
 * every reason if not. Sends nothing to any chain.
 */
export async function loadCoordinatorDay(
  o: { vanId: string; dayFile?: string | undefined; apiUrl: string; actorId: string; plan: PreprodPlan; now: number; fetchImpl?: typeof fetch },
  log: (line: string) => void = () => {},
): Promise<CoordinatorDay> {
  const day = o.dayFile
    ? readDayExportFile(o.dayFile)
    : await fetchDayExport({ apiUrl: o.apiUrl, vanId: o.vanId, actorId: o.actorId }, o.fetchImpl);
  const m = day.signed.manifest;
  log(`day export for ${m.vanId} from ${o.dayFile ?? o.apiUrl}: ${m.trips.length} trips, ${new Date(m.dayStart).toISOString()} to cutoff ${new Date(m.cutoff).toISOString()}`);
  const errors = checkCoordinatorDay(day, { vanId: o.vanId, coordinatorKey: o.plan.seal.coordinatorKeyHex, now: o.now });
  if (errors.length > 0) {
    throw new Error(`the day export for ${o.vanId} cannot be sealed:\n${errors.map((e) => `  - ${DAY_ERROR_TEXT[e]} (${e})`).join('\n')}`);
  }
  for (const [i, t] of m.trips.entries()) {
    const e = day.evidence[i];
    log(`  ${t.tripId}: plan v${t.planVersion}, ${t.gates.length} gate stages, ${t.stops.length} stop stages, ${e?.batches.length ?? 0} signed batches, ${e?.committedStops.length ?? 0} committed stops, ${e?.openCases ?? 0} open cases`);
  }
  return day;
}

export interface CoordinatorSealReport {
  prepared: PreparedVan;
  /** Batches left out of the seal for a reviewer. */
  refused: RefusedBatch[];
  /** The seal report; null for a Preprod check, which submits nothing. */
  sealed: VanSealReport | null;
  /** What the coordinator answered for each sealed trip; empty when nothing was recorded. */
  recorded: RecordedSeal[];
}

/**
 * Builds a coordinator day's seals, then (unless `submit` is false) seals
 * every trip not sealed yet in one transaction, waits until each new seal
 * shows with exactly its datum, and records every sealed trip on the
 * coordinator (when `record` is given), including trips an earlier run
 * sealed. So if recording fails after the seal landed, running again records
 * the same transactions and seals nothing twice.
 */
export async function coordinatorSeal(
  ctx: SealContext,
  day: CoordinatorDay,
  o: { submit: boolean; record: { apiUrl: string; actorId: string } | null; fetchImpl?: typeof fetch },
  log: (line: string) => void = () => {},
): Promise<CoordinatorSealReport> {
  const prepared = await prepareVanSeal(ctx, day.signed, day.evidence);
  for (const line of describeBuilds(day, prepared.builds)) log(line);
  const refused = refusedForReview(day, prepared.builds);
  if (!o.submit) return { prepared, refused, sealed: null, recorded: [] };

  const sealed = await sealVan(ctx, prepared);
  if (sealed.txHash) {
    log(`submitted ${sealed.txHash}; waiting for the seals to show`);
    const fresh = new Set(sealed.trips.filter((t) => !t.alreadySealed).map((t) => t.tripRef));
    await confirmSeals(ctx, prepared.builds.filter((b) => fresh.has(b.redeemer.tripRef)), sealed.txHash);
    log('every new seal is on chain with the datum the evidence gives');
  }
  for (const t of sealed.trips.filter((x) => x.alreadySealed)) log(`  ${t.tripRef.slice(0, 16)}… was already sealed in ${t.txHash}`);
  if (!o.record) return { prepared, refused, sealed, recorded: [] };

  const trips = day.signed.manifest.trips;
  const toRecord: SealToRecord[] = sealed.trips.map((t) => {
    const i = prepared.builds.findIndex((b) => b.redeemer.tripRef === t.tripRef);
    const build = prepared.builds[i];
    if (!build) throw new Error(`no build for sealed trip ${t.tripRef}`);
    return { tripId: trips[i]?.tripId ?? '', txHash: t.txHash, policyId: ctx.seal.policyId, address: ctx.seal.address, unit: t.unit, datum: build.datum };
  });
  const recorded = await recordSeals(o.record, toRecord, o.fetchImpl);
  for (const line of describeRecorded(recorded)) log(line);
  return { prepared, refused, sealed, recorded };
}

/**
 * Seals a coordinator day on Lucid's emulator with the real validator, after
 * deploying the planned registry there. Shows the day would seal as built.
 * Nothing is recorded on the coordinator: an emulator transaction is not on any chain.
 */
export async function coordinatorEmulatorSeal(day: CoordinatorDay, log: (line: string) => void = () => {}): Promise<CoordinatorSealReport> {
  const ctx = await emulatorSealContext();
  const report = await coordinatorSeal(ctx, day, { submit: true, record: null }, log);
  log(report.sealed?.txHash ? `sealed on the emulator in ${report.sealed.txHash}` : 'every trip was already sealed');
  return report;
}

/** An emulator with the planned registry deployed, ready to seal. */
export async function emulatorSealContext(): Promise<SealContext> {
  const step = await emulatorContext();
  await dryRun(() => {}, step);
  return { lucid: step.lucid, plan: step.plan, seal: loadSealScript(step.plan, 'Custom'), coordinatorSecretHex: coordinatorSecretHex(), now: step.now };
}

/**
 * Builds a coordinator day's seals against the registry as Preprod shows it
 * now. With `submit`, seals it on Preprod and records each trip's seal on the
 * coordinator; without, reads only.
 */
async function coordinatorPreprod(day: CoordinatorDay, submit: boolean, record: { apiUrl: string; actorId: string }): Promise<void> {
  const plan = JSON.parse(readFileSync(PLAN_FILE, 'utf8')) as PreprodPlan;
  const { lucid, lovelace } = await preprodLucid({ needWallet: submit });
  if (submit && lovelace < MIN_WALLET_LOVELACE) throw new Error(`fee wallet needs at least ${Number(MIN_WALLET_LOVELACE) / 1e6} tADA`);
  const ctx: SealContext = { lucid, plan, seal: loadSealScript(plan, 'Preprod'), coordinatorSecretHex: coordinatorSecretHex(), now: () => Date.now() };
  const report = await coordinatorSeal(ctx, day, { submit, record }, console.log);
  if (!submit) {
    console.log('Built against the live registry. Nothing submitted: add --yes to seal on Preprod and record it on the coordinator.');
    return;
  }
  if (report.recorded.some((r) => r.error)) {
    throw new Error('the seals are on Preprod, but the coordinator did not record them all: run the same command again to record them');
  }
}

/** The value after a flag, if the flag is given. */
function flag(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(name);
  if (i < 0) return undefined;
  const value = argv[i + 1];
  if (value === undefined || value.startsWith('--')) throw new Error(`${name} needs a value`);
  return value;
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  const args = new Set(process.argv.slice(2));
  const argv = process.argv.slice(2);
  const recover = argv[argv.indexOf('--recover') + 1];
  const run = args.has('--van')
    ? Promise.resolve().then(async () => {
        if (args.has('--yes') && !args.has('--preprod')) throw new Error('--yes submits to Preprod: add --preprod');
        const plan = JSON.parse(readFileSync(PLAN_FILE, 'utf8')) as PreprodPlan;
        const coordinator = {
          apiUrl: flag(argv, '--api') ?? process.env.PROOFPATH_API_URL ?? DEFAULT_API_URL,
          actorId: flag(argv, '--as') ?? DEFAULT_RELAYER_ACTOR,
        };
        const day = await loadCoordinatorDay(
          { vanId: flag(argv, '--van') ?? '', dayFile: flag(argv, '--day-file'), ...coordinator, plan, now: Date.now() },
          console.log,
        );
        build();
        if (args.has('--preprod')) {
          await coordinatorPreprod(day, args.has('--yes'), coordinator);
        } else {
          await coordinatorEmulatorSeal(day, console.log);
          console.log('dry run passed');
        }
      })
    : Promise.resolve().then(() => {
        build();
        return args.has('--recover')
          ? recoverRecord(recover ?? '')
          : args.has('--preprod')
            ? preprodSeal(args.has('--yes'))
            : emulatorSeal(console.log).then(() => console.log('dry run passed'));
      });
  run.catch((e: unknown) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  });
}
