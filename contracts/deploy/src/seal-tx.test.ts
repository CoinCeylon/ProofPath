import { describe, expect, it } from 'vitest';
import { aikenBinary, build } from './aiken.js';
import { rehearsalDay, coordinatorSecretHex } from './rehearsal.js';
import { dryRun, emulatorContext } from './run.js';
import { sealDatum } from './seal-data.js';
import { loadSealScript, prepareVanSeal, sealVan, type SealContext } from './seal-tx.js';

// The relayer on Lucid's emulator, which runs the real trip-seal validator:
// the registry plan first, then a rehearsal day sealed in one transaction.

async function sealContext(): Promise<SealContext> {
  const ctx = await emulatorContext();
  await dryRun(() => {}, ctx);
  return { lucid: ctx.lucid, plan: ctx.plan, seal: loadSealScript(ctx.plan, 'Custom'), coordinatorSecretHex: coordinatorSecretHex(), now: ctx.now };
}

/** A rehearsal day whose cutoff passed two minutes ago on the emulator's clock. */
const pastDay = (ctx: SealContext, label: string) => rehearsalDay(ctx.plan, { cutoff: ctx.now() - 120_000, label });

describe.skipIf(!aikenBinary())('relayer on the emulator', () => {
  it('seals a van’s three trips in one transaction with Complete, Discrepancy and Incomplete', async () => {
    build();
    const ctx = await sealContext();
    const day = pastDay(ctx, 'emulator');
    const prepared = await prepareVanSeal(ctx, day.signed, day.evidence);
    const report = await sealVan(ctx, prepared);

    expect(report.txHash).toMatch(/^[0-9a-f]{64}$/);
    expect(report.refused).toEqual([]);
    expect(report.trips.map((t) => t.outcome)).toEqual(day.outcomes);

    // Each seal sits at the seal address with exactly the datum the evidence gives.
    const sealed = await ctx.lucid.utxosAt(ctx.seal.address);
    expect(sealed).toHaveLength(3);
    for (const b of prepared.builds) {
      const out = sealed.find((u) => u.assets[ctx.seal.policyId + b.redeemer.tripRef] === 1n);
      expect(out?.datum).toBe(sealDatum(b.datum));
    }

    // Running the relayer again seals nothing twice.
    const again = await sealVan(ctx, await prepareVanSeal(ctx, day.signed, day.evidence));
    expect(again.txHash).toBeNull();
    expect(again.trips.every((t) => t.alreadySealed && t.txHash === report.txHash)).toBe(true);
  }, 300_000);

  it('is refused by the validator when the relayer claims a better outcome than the evidence', async () => {
    const ctx = await sealContext();
    const day = pastDay(ctx, 'lie');
    const prepared = await prepareVanSeal(ctx, day.signed, day.evidence);
    const datums = prepared.builds.map((b) => ({ ...b.datum, outcome: 'Complete' as const, faults: [] }));
    await expect(sealVan(ctx, prepared, datums)).rejects.toThrow(/failed script execution Mint/);
  }, 300_000);

  it('refuses a manifest before the cutoff', async () => {
    const ctx = await emulatorContext();
    const sctx = { lucid: ctx.lucid, plan: ctx.plan, seal: loadSealScript(ctx.plan, 'Custom'), coordinatorSecretHex: coordinatorSecretHex(), now: ctx.now };
    const day = rehearsalDay(ctx.plan, { cutoff: ctx.now() + 60_000, label: 'early' });
    await expect(prepareVanSeal(sctx, day.signed, day.evidence)).rejects.toThrow(/before_cutoff/);
  }, 120_000);
});
