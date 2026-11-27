import { Data } from '@lucid-evolution/lucid';
import { describe, expect, it } from 'vitest';
import { aikenBinary, build } from './aiken.js';
import { approvalDatum, credentialDatum, runStep } from './registry-tx.js';
import { dryRun, emulatorContext } from './run.js';

// Runs the Preprod plan on Lucid's emulator, which applies the real ledger
// rules and evaluates the Aiken scripts. Needs the pinned aiken to build them.

describe.skipIf(!aikenBinary())('Preprod plan on the emulator', () => {
  it('submits all nine transactions and leaves exactly the planned registry', async () => {
    build();
    const report = await dryRun();
    expect(report.mode).toBe('emulator');
    expect(report.steps.map((s) => `${s.action} ${s.holder}`)).toEqual([
      'approve operator-1',
      'approve operator-1',
      'mint driver-1',
      'mint gate-a',
      'mint gate-b',
      'mint driver-x',
      'mint driver-sub-1',
      'mint gate-a-old',
      'burn gate-a-old',
    ]);
    expect(report.holdings).toHaveLength(7);
  }, 240_000);

  it('can be rerun after a failure without minting anything twice', async () => {
    const ctx = await emulatorContext();
    const first = [];
    for (const step of ctx.plan.steps.slice(0, 3)) first.push(await runStep(ctx, step));
    expect(first.every((r) => !r.skipped)).toBe(true);

    // "Crash" after step 3, then run the whole plan again.
    const rerun = [];
    for (const step of ctx.plan.steps) rerun.push(await runStep(ctx, step));
    expect(rerun.slice(0, 3).every((r) => r.skipped)).toBe(true);
    expect(rerun.slice(0, 3).map((r) => r.txHash)).toEqual(first.map((r) => r.txHash));
    expect(rerun.slice(3).every((r) => !r.skipped)).toBe(true);

    const tokens = (await ctx.lucid.utxosAt(ctx.scripts.registryAddress)).flatMap((u) => Object.keys(u.assets).filter((k) => k !== 'lovelace'));
    expect(tokens).toHaveLength(7);
    expect(new Set(tokens).size).toBe(7);
  }, 240_000);

  it('is refused by the policy when an operator tries to mint gate staff', async () => {
    const ctx = await emulatorContext();
    const forged = {
      action: 'mint' as const,
      issuer: 'operator-1',
      holder: 'forged',
      role: 'gate_staff' as const,
      tokenName: '77'.repeat(32),
    };
    await expect(runStep(ctx, forged)).rejects.toThrow(/failed script execution Mint/);
  }, 240_000);

  it('is refused by the registry address when a burn is skipped and the token kept', async () => {
    const ctx = await emulatorContext();
    const step = { action: 'mint' as const, issuer: 'school-a', holder: 'gate-a', role: 'gate_staff' as const, tokenName: ctx.plan.issuers[0]?.publicKeyHex ?? '' };
    await runStep(ctx, step);
    // Spend the registry output but keep the token instead of burning it.
    const unit = (ctx.plan.issuers.find((i) => i.id === 'school-a')?.policyId ?? '') + step.tokenName;
    const held = await ctx.lucid.utxosAtWithUnit(ctx.scripts.registryAddress, unit);
    const wallet = await ctx.lucid.wallet().address();
    const steal = ctx.lucid
      .newTx()
      .collectFrom(held, Data.void())
      .attach.SpendingValidator(ctx.scripts.registry)
      .pay.ToAddress(wallet, { [unit]: 1n });
    await expect(steal.complete()).rejects.toThrow(/failed script execution Spend/);
  }, 240_000);
});

describe('datum encoding', () => {
  it('matches the Aiken RegistryDatum constructors', () => {
    // CredentialDatum = constructor 0 (tag 121), Driver = 0, None = 1 (tag 122).
    expect(credentialDatum('driver', 'ab'.repeat(32))).toBe(`d8799fd87980582${'0'}${'ab'.repeat(32)}d87a80ff`);
    // ApprovalDatum = constructor 1 (tag 122).
    expect(approvalDatum('cd'.repeat(28)).startsWith('d87a9f581c')).toBe(true);
  });
});
