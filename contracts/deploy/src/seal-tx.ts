import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  applyParamsToScript,
  mintingPolicyToId,
  validatorToAddress,
  type LucidEvolution,
  type Network,
  type Script,
  type UTxO,
} from '@lucid-evolution/lucid';
import {
  buildTripSeal,
  checkDayManifest,
  dayManifestDigest,
  type SignedDayManifest,
  type TripDayEvidence,
  type TripSealBuild,
  type TripSealDatum,
} from '@proofpath/protocol';
import { AIKEN_PROJECT } from './aiken.js';
import { readChainRegistry, type ChainRegistry } from './chain-registry.js';
import type { PreprodPlan } from './plan.js';
import { privateKeyFromSeed } from './registry-tx.js';
import { sealDatum, sealRedeemer } from './seal-data.js';

// The relayer: once a day per van, after the cutoff, it checks the signed day
// manifest, builds each trip's seal against the registry as the chain shows it,
// and mints every trip's seal in one transaction. Each seal is locked at the
// trip-seal address, which has no spending path, so it can never change.

export interface SealScript {
  script: Script;
  policyId: string;
  address: string;
}

/** Applies trip_seal(registry, coordinator) with Lucid and checks it against the plan the Aiken CLI computed. */
export function loadSealScript(plan: PreprodPlan, network: Network): SealScript {
  const bp = JSON.parse(readFileSync(resolve(AIKEN_PROJECT, 'plutus.json'), 'utf8')) as { validators: { title: string; compiledCode: string }[] };
  const code = bp.validators.find((v) => v.title === 'trip_seal.trip_seal.mint')?.compiledCode;
  if (!code) throw new Error('trip_seal is not in plutus.json: run aiken build');
  const script: Script = { type: 'PlutusV3', script: applyParamsToScript(code, [plan.registry.scriptHash, plan.seal.coordinatorKeyHash]) };
  const policyId = mintingPolicyToId(script);
  if (policyId !== plan.seal.policyId) throw new Error('trip_seal policy id differs from the plan');
  const address = validatorToAddress(network, script);
  if (network === 'Preprod' && address !== plan.seal.address) throw new Error(`trip_seal address ${address} differs from the plan`);
  return { script, policyId, address };
}

export interface SealContext {
  lucid: LucidEvolution;
  plan: PreprodPlan;
  seal: SealScript;
  /** The coordinator's 32-byte Ed25519 seed (hex): signs the transaction as the validator's `coordinator`. */
  coordinatorSecretHex: string;
  now: () => number;
}

export interface PreparedVan {
  manifestDigest: string;
  dayStart: number;
  cutoff: number;
  builds: TripSealBuild[];
  registry: ChainRegistry;
}

/**
 * Checks the manifest after the cutoff and builds every trip's seal against
 * the registry as the chain shows it now. Throws if the manifest is refused.
 */
export async function prepareVanSeal(ctx: SealContext, signed: SignedDayManifest, evidence: TripDayEvidence[]): Promise<PreparedVan> {
  const errors = checkDayManifest(signed, { coordinatorKey: ctx.plan.seal.coordinatorKeyHex, now: ctx.now() });
  if (errors.length > 0) throw new Error(`day manifest refused: ${errors.join(', ')}`);
  const m = signed.manifest;
  const tripRefs = m.trips.map((t) => t.tripRef);
  if (evidence.length !== m.trips.length || evidence.some((e, i) => e.trip.tripRef !== tripRefs[i])) {
    throw new Error('evidence does not follow the manifest trips');
  }
  // Each trip's stages come from the signed manifest, never from the evidence bundle.
  const registry = await readChainRegistry(ctx.lucid, ctx.plan);
  const builds = m.trips.map((trip, i) =>
    buildTripSeal({ ...(evidence[i] as TripDayEvidence), trip }, { dayStart: m.dayStart, cutoff: m.cutoff, registry: registry.registry }),
  );
  return { manifestDigest: dayManifestDigest(m), dayStart: m.dayStart, cutoff: m.cutoff, builds, registry };
}

export interface SealedTrip {
  tripRef: string;
  unit: string;
  outcome: TripSealDatum['outcome'];
  /** The seal transaction, or the earlier one when the trip was already sealed. */
  txHash: string;
  alreadySealed: boolean;
}

export interface VanSealReport {
  manifestDigest: string;
  txHash: string | null;
  trips: SealedTrip[];
  /** Batches left out of the seal for review, by trip. */
  refused: { tripRef: string; batchId: string; reasons: string[] }[];
}

const SEAL_WINDOW_MS = 86_400_000;
const VALID_BEFORE_MS = 60_000;
const VALID_FOR_MS = 10 * 60_000;

/** The validity range: from the cutoff (or a minute ago) to at most a day after the cutoff, on slot boundaries. */
function validity(lucid: LucidEvolution, cutoff: number, now: number): { from: number; to: number } {
  let fromSlot = lucid.unixTimeToSlot(Math.max(cutoff, now - VALID_BEFORE_MS));
  if (lucid.slotToUnixTime(fromSlot) < cutoff) fromSlot += 1;
  const from = lucid.slotToUnixTime(fromSlot);
  const to = lucid.slotToUnixTime(lucid.unixTimeToSlot(Math.min(now + VALID_FOR_MS, cutoff + SEAL_WINDOW_MS)));
  if (from > now) throw new Error('the cutoff has not passed on chain yet');
  if (to <= from) throw new Error('the seal window for this day has closed');
  return { from, to };
}

/** The seal output already holding this trip's token, if any: nothing on chain stops a second seal, so the relayer checks. */
async function existingSeal(ctx: SealContext, unit: string): Promise<UTxO | undefined> {
  return (await ctx.lucid.utxosAtWithUnit(ctx.seal.address, unit))[0];
}

/**
 * Mints the seals for every trip not sealed yet, in one transaction. `datums`
 * replaces the computed datums; only tests use it, to show the validator
 * refuses a datum the evidence does not give.
 */
export async function sealVan(ctx: SealContext, prepared: PreparedVan, datums?: TripSealDatum[]): Promise<VanSealReport> {
  const trips: SealedTrip[] = [];
  const toSeal: { build: TripSealBuild; datum: TripSealDatum; unit: string }[] = [];
  for (const [i, build] of prepared.builds.entries()) {
    const unit = ctx.seal.policyId + build.redeemer.tripRef;
    const existing = await existingSeal(ctx, unit);
    if (existing) {
      trips.push({ tripRef: build.redeemer.tripRef, unit, outcome: build.datum.outcome, txHash: existing.txHash, alreadySealed: true });
    } else {
      toSeal.push({ build, datum: datums?.[i] ?? build.datum, unit });
    }
  }
  const refused = prepared.builds.flatMap((b) => b.refused.map((r) => ({ tripRef: b.redeemer.tripRef, batchId: r.batchId, reasons: r.reasons })));
  if (toSeal.length === 0) return { manifestDigest: prepared.manifestDigest, txHash: null, trips, refused };

  const { from, to } = validity(ctx.lucid, prepared.cutoff, ctx.now());
  const redeemer = sealRedeemer({ dayStart: prepared.dayStart, cutoff: prepared.cutoff, trips: toSeal.map((t) => t.build.redeemer) });
  let tx = ctx.lucid
    .newTx()
    .readFrom(prepared.registry.utxos)
    .attach.MintingPolicy(ctx.seal.script)
    .mintAssets(Object.fromEntries(toSeal.map((t) => [t.unit, 1n])), redeemer)
    .addSignerKey(ctx.plan.seal.coordinatorKeyHash)
    .validFrom(from)
    .validTo(to);
  for (const t of toSeal) {
    tx = tx.pay.ToContract(ctx.seal.address, { kind: 'inline', value: sealDatum(t.datum) }, { [t.unit]: 1n });
  }
  const built = await tx.complete();
  const signed = await built.sign.withWallet().sign.withPrivateKey(privateKeyFromSeed(ctx.coordinatorSecretHex)).complete();
  const txHash = await signed.submit();
  try {
    await ctx.lucid.awaitTx(txHash);
  } catch (e) {
    // Lucid 0.8.9 can't decode some Koios transaction replies (asset_list as the string "[]") and throws
    // after the transaction has already landed. The submit succeeded, so report it; callers confirm the
    // seals by reading the seal address (seal-run.ts, confirmSeals).
    console.warn(`awaitTx failed for ${txHash}, confirming from the seal address instead: ${e instanceof Error ? e.message.split('\n')[0] : e}`);
  }

  for (const t of toSeal) {
    trips.push({ tripRef: t.build.redeemer.tripRef, unit: t.unit, outcome: t.datum.outcome, txHash, alreadySealed: false });
  }
  return { manifestDigest: prepared.manifestDigest, txHash, trips, refused };
}
