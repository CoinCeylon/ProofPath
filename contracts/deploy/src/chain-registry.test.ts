import { describe, expect, it } from 'vitest';
import { aikenBinary, build } from './aiken.js';
import { readChainRegistry } from './chain-registry.js';
import { fixtureHolders, runRegistryChecks } from './check.js';
import { dryRun, emulatorContext } from './run.js';

// After the registry plan runs, reading it back from chain must give the
// fixture registry's answers: the revoked phone and the unapproved operator's
// driver are refused, the others are valid. `npm run deploy:check` runs the
// same checks against the live Preprod registry.

describe.skipIf(!aikenBinary())('registry read back from chain', () => {
  it('answers key checks the same way as the fixture registry', async () => {
    build();
    const ctx = await emulatorContext();
    await dryRun(() => {}, ctx);
    const { registry, utxos } = await readChainRegistry(ctx.lucid, ctx.plan);
    expect(utxos.length).toBe(7);
    expect(registry.credentials).toHaveLength(5);
    expect(registry.approvals).toHaveLength(2);

    const rows = runRegistryChecks(registry, fixtureHolders(), ctx.now());
    expect(rows.filter((r) => !r.pass)).toEqual([]);
    expect(rows.map((r) => r.got)).toContain('not_registered');
    expect(rows.map((r) => r.got)).toContain('operator_not_approved');
  }, 240_000);
});
