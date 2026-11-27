import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  applyParamsToScript,
  CML,
  Constr,
  Data,
  mintingPolicyToId,
  validatorToAddress,
  validatorToScriptHash,
  type LucidEvolution,
  type Network,
  type Script,
  type UTxO,
} from '@lucid-evolution/lucid';
import { fromHex, type RegistryRole } from '@proofpath/protocol';
import { AIKEN_PROJECT } from './aiken.js';
import type { PlanStep, PreprodPlan } from './plan.js';

// Builds, signs and submits the registry transactions in preprod-plan.json.
// The same code runs against Lucid's emulator (dry run) and against Preprod.

// ---------------------------------------------------------------- datums (lib/proofpath/registry.ak)

const roleData = (role: RegistryRole) => new Constr(role === 'driver' ? 0 : 1, []);

/** RegistryDatum.CredentialDatum { role, device_key, expires_at }. */
export function credentialDatum(role: RegistryRole, deviceKey: string, expiresAt?: number): string {
  const expiry = expiresAt === undefined ? new Constr(1, []) : new Constr(0, [BigInt(expiresAt)]);
  return Data.to(new Constr(0, [roleData(role), deviceKey, expiry]));
}

/** RegistryDatum.ApprovalDatum { operator_policy }. */
export function approvalDatum(operatorPolicy: string): string {
  return Data.to(new Constr(1, [operatorPolicy]));
}

// ---------------------------------------------------------------- scripts

interface Blueprint {
  validators: { title: string; compiledCode: string }[];
}

function compiled(title: string): string {
  const bp = JSON.parse(readFileSync(resolve(AIKEN_PROJECT, 'plutus.json'), 'utf8')) as Blueprint;
  const v = bp.validators.find((x) => x.title === title);
  if (!v) throw new Error(`${title} is not in plutus.json: run aiken build`);
  return v.compiledCode;
}

export interface Scripts {
  registry: Script;
  registryAddress: string;
  /** Each issuer's applied minting policy, by issuer id. */
  policies: Record<string, Script>;
}

/**
 * Applies the scripts with Lucid and checks every hash, policy id and address
 * against the plan, which the Aiken CLI computed. Both tools must agree before
 * anything is signed.
 */
export function loadScripts(plan: PreprodPlan, network: Network): Scripts {
  const registry: Script = { type: 'PlutusV3', script: applyParamsToScript(compiled('registry.registry_address.spend'), []) };
  if (validatorToScriptHash(registry) !== plan.registry.scriptHash) throw new Error('registry hash differs from the plan');
  const registryAddress = validatorToAddress(network, registry);
  if (registryAddress !== plan.registry.address) throw new Error(`registry address ${registryAddress} differs from the plan`);

  const credential = compiled('credential.credential.mint');
  const policies: Record<string, Script> = {};
  for (const i of plan.issuers) {
    const kind = new Constr(i.kind === 'operator' ? 0 : 1, []);
    const script: Script = { type: 'PlutusV3', script: applyParamsToScript(credential, [i.keyHash, kind, plan.registry.scriptHash]) };
    if (mintingPolicyToId(script) !== i.policyId) throw new Error(`${i.id}: Lucid policy id differs from the plan`);
    policies[i.id] = script;
  }
  return { registry, registryAddress, policies };
}

/** Lucid's private key format (bech32 ed25519_sk) from a 32-byte Ed25519 seed. */
export function privateKeyFromSeed(seedHex: string): string {
  return CML.PrivateKey.from_normal_bytes(fromHex(seedHex, 32)).to_bech32();
}

// ---------------------------------------------------------------- steps

export interface StepContext {
  lucid: LucidEvolution;
  plan: PreprodPlan;
  scripts: Scripts;
  /** Issuer signing keys (bech32), by issuer id. */
  issuerKeys: Record<string, string>;
  /** Current chain time in milliseconds. */
  now: () => number;
}

export interface StepResult {
  step: PlanStep;
  txHash: string;
  /** The datum locked with the token, for mints and approvals. */
  datum?: string;
  /** True when the token was already in the registry from an earlier run, so nothing was submitted. */
  skipped?: boolean;
}

const VALID_BEFORE_MS = 60_000;
const VALID_FOR_MS = 10 * 60_000;
const INDEX_POLL_MS = 3_000;
const INDEX_TIMEOUT_MS = 5 * 60_000;

/**
 * Waits until the provider's view of the fee wallet includes this
 * transaction's change output. Blockfrost confirms a transaction before its
 * address index catches up; building the next transaction earlier would try to
 * spend coins this one already spent ("All inputs are spent").
 */
async function waitForIndex(ctx: StepContext, txHash: string): Promise<void> {
  const deadline = Date.now() + INDEX_TIMEOUT_MS;
  for (;;) {
    const utxos = await ctx.lucid.wallet().getUtxos();
    if (utxos.some((u) => u.txHash === txHash)) return;
    if (Date.now() > deadline) throw new Error(`${txHash} confirmed but the wallet's coins were not updated within 5 minutes`);
    await new Promise((r) => setTimeout(r, INDEX_POLL_MS));
  }
}

export async function runStep(ctx: StepContext, step: PlanStep): Promise<StepResult> {
  const issuer = ctx.plan.issuers.find((i) => i.id === step.issuer);
  const policy = ctx.scripts.policies[step.issuer];
  const signingKey = ctx.issuerKeys[step.issuer];
  if (!issuer || !policy || !signingKey) throw new Error(`unknown issuer ${step.issuer}`);
  const unit = issuer.policyId + step.tokenName;

  // A rerun after a failure skips approvals and credentials already on chain, so nothing is minted twice.
  if (step.action !== 'burn') {
    const existing = await ctx.lucid.utxosAtWithUnit(ctx.scripts.registryAddress, unit);
    const first = existing[0];
    if (first) return { step, txHash: first.txHash, ...(first.datum ? { datum: first.datum } : {}), skipped: true };
  }

  const now = ctx.now();
  const from = now - VALID_BEFORE_MS;

  let tx = ctx.lucid
    .newTx()
    .attach.MintingPolicy(policy)
    .addSignerKey(issuer.keyHash)
    .validFrom(from)
    .validTo(now + VALID_FOR_MS);

  let datum: string | undefined;
  if (step.action === 'burn') {
    const held: UTxO[] = await ctx.lucid.utxosAtWithUnit(ctx.scripts.registryAddress, unit);
    if (held.length === 0) throw new Error(`nothing to burn: ${step.holder} is not in the registry`);
    tx = tx
      .collectFrom(held, Data.void())
      .attach.SpendingValidator(ctx.scripts.registry)
      .mintAssets({ [unit]: -BigInt(held.length) }, Data.void());
  } else {
    datum =
      step.action === 'approve'
        ? approvalDatum(step.tokenName)
        : credentialDatum(
            step.role,
            step.tokenName,
            step.dayCredentialHours !== undefined ? now + step.dayCredentialHours * 3_600_000 : undefined,
          );
    tx = tx
      .mintAssets({ [unit]: 1n }, Data.void())
      .pay.ToContract(ctx.scripts.registryAddress, { kind: 'inline', value: datum }, { [unit]: 1n });
  }

  const built = await tx.complete();
  const signed = await built.sign.withWallet().sign.withPrivateKey(signingKey).complete();
  const txHash = await signed.submit();
  await ctx.lucid.awaitTx(txHash);
  await waitForIndex(ctx, txHash);
  return { step, txHash, ...(datum !== undefined ? { datum } : {}) };
}

/** What the registry address should hold after the run: every minted or approved unit not burned later. */
export function expectedHoldings(plan: PreprodPlan, results: StepResult[]): Map<string, string> {
  const policyOf = (id: string) => plan.issuers.find((i) => i.id === id)?.policyId ?? '';
  const held = new Map<string, string>();
  for (const r of results) {
    const unit = policyOf(r.step.issuer) + r.step.tokenName;
    if (r.step.action === 'burn') held.delete(unit);
    else if (r.datum) held.set(unit, r.datum);
  }
  return held;
}
