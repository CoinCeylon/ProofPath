import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkKey, type Registry } from '@proofpath/protocol';
import { aikenBinary, build } from './aiken.js';
import { readChainRegistry } from './chain-registry.js';
import { dryRun, emulatorContext } from './run.js';

// After the registry plan runs, reading it back from chain must give the
// fixture registry's answers: the revoked phone and the unapproved operator's
// driver are refused, the others are valid.

const fixture = JSON.parse(readFileSync(resolve(import.meta.dirname, '../../../fixtures/registry.json'), 'utf8')) as {
  registry: Registry;
  holders: Record<string, string>;
};
const keyOf = (holder: string) => Object.keys(fixture.holders).find((k) => fixture.holders[k] === holder) ?? '';

describe.skipIf(!aikenBinary())('registry read back from chain', () => {
  it('answers key checks the same way as the fixture registry', async () => {
    build();
    const ctx = await emulatorContext();
    await dryRun(() => {}, ctx);
    const { registry, utxos } = await readChainRegistry(ctx.lucid, ctx.plan);
    expect(utxos.length).toBe(7);
    expect(registry.credentials).toHaveLength(5);
    expect(registry.approvals).toHaveLength(2);

    const at = ctx.now();
    const check = (holder: string, role: 'driver' | 'gate_staff', schoolIds: string[]) =>
      checkKey(registry, { publicKey: keyOf(holder), role, at, schoolIds });
    expect(check('driver-1', 'driver', ['school-a']).ok).toBe(true);
    expect(check('gate-a', 'gate_staff', ['school-a']).ok).toBe(true);
    expect(check('gate-b', 'gate_staff', ['school-b']).ok).toBe(true);
    expect(check('gate-a-old', 'gate_staff', ['school-a'])).toEqual({ ok: false, error: 'not_registered' });
    expect(check('driver-x', 'driver', ['school-a'])).toEqual({ ok: false, error: 'operator_not_approved' });
    expect(check('gate-b', 'gate_staff', ['school-a'])).toEqual({ ok: false, error: 'wrong_school' });
    expect(check('driver-1', 'gate_staff', ['school-a'])).toEqual({ ok: false, error: 'wrong_role' });
  }, 240_000);
});
