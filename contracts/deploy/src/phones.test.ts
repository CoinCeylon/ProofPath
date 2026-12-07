import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Registry } from '@proofpath/protocol';
import { aikenBinary, build } from './aiken.js';
import { readChainRegistry } from './chain-registry.js';
import { checkMinted, phoneMints, type CoordinatorCredential } from './phones.js';
import { PLAN_FILE, type PreprodPlan } from './plan.js';
import { runStep } from './registry-tx.js';
import { dryRun, emulatorContext } from './run.js';

// deploy:phones: which coordinator credentials go to Preprod, and that the
// minted ones pass the seal's registry check when read back from chain.

const plan = JSON.parse(readFileSync(PLAN_FILE, 'utf8')) as PreprodPlan;
const fixture = JSON.parse(readFileSync(resolve(import.meta.dirname, '../../../fixtures/registry.json'), 'utf8')) as {
  registry: Registry;
  holders: Record<string, string>;
};
const keyOf = (holder: string) => Object.keys(fixture.holders).find((k) => fixture.holders[k] === holder)!;
const phoneKey = (n: number) => n.toString(16).padStart(2, '0').repeat(32);
const HOUR = 3_600_000;

const cred = (actorId: string, publicKeyHex: string, over: Partial<CoordinatorCredential> = {}): CoordinatorCredential => ({
  actorId,
  role: 'driver',
  issuerId: 'operator-1',
  publicKeyHex,
  status: 'active',
  ...over,
});

describe('deploy:phones plan', () => {
  const now = Date.parse('2026-12-13T06:00:00Z');

  it('mints only active credentials Preprod lacks, from issuers Preprod knows', () => {
    const coordinator = [
      cred('driver-1', keyOf('driver-1')),
      cred('phone-driver', phoneKey(1)),
      cred('phone-gate-b', phoneKey(2), { role: 'gate_staff', issuerId: 'school-b' }),
      cred('old-phone', phoneKey(3), { status: 'expired', expiresAt: '2026-12-12T00:00:00Z' }),
      cred('elsewhere', phoneKey(4), { issuerId: 'operator-9' }),
      cred('gate-a-as-driver', keyOf('gate-a')),
    ];
    const p = phoneMints(plan, coordinator, fixture.registry, now);
    expect(p.mint.map((m) => [m.holder, m.role, m.issuer, m.tokenName])).toEqual([
      ['phone-driver', 'driver', 'operator-1', phoneKey(1)],
      ['phone-gate-b', 'gate_staff', 'school-b', phoneKey(2)],
    ]);
    expect(p.onChain).toEqual(['driver-1']);
    expect(p.skipped.map((s) => [s.actorId, s.reason])).toEqual([
      ['old-phone', 'expired on the coordinator'],
      ['elsewhere', 'issuer operator-9 is not on Preprod'],
      ['gate-a-as-driver', 'on Preprod as gate_staff from school-a'],
    ]);
  });

  it('copies a day credential with its end time only when the validator would take it', () => {
    const coordinator = [
      cred('sub-today', phoneKey(5), { expiresAt: new Date(now + 6 * HOUR).toISOString() }),
      cred('sub-ending', phoneKey(6), { expiresAt: new Date(now + 5 * 60_000).toISOString() }),
      cred('sub-too-long', phoneKey(7), { expiresAt: new Date(now + 30 * HOUR).toISOString() }),
    ];
    const p = phoneMints(plan, coordinator, fixture.registry, now);
    expect(p.mint).toEqual([expect.objectContaining({ holder: 'sub-today', expiresAt: now + 6 * HOUR })]);
    expect(p.skipped.map((s) => s.reason)).toEqual(['day credential ends too soon to mint', 'day credential ends more than 23 hours ahead']);
  });

  it('lists a key revoked on the coordinator that is still live on Preprod, and never mints a revoked one', () => {
    const coordinator = [cred('gate-b', keyOf('gate-b'), { role: 'gate_staff', issuerId: 'school-b', status: 'revoked' }), cred('gone', phoneKey(8), { status: 'revoked' })];
    const p = phoneMints(plan, coordinator, fixture.registry, now);
    expect(p.mint).toEqual([]);
    expect(p.revokedButOnChain).toEqual([{ actorId: 'gate-b', publicKey: keyOf('gate-b') }]);
  });
});

describe.skipIf(!aikenBinary())('deploy:phones on the emulator', () => {
  it('mints the phones the coordinator vouches for, each passes the seal registry check, and a rerun mints nothing', async () => {
    build();
    const ctx = await emulatorContext();
    await dryRun(() => {}, ctx);
    const coordinator = [
      cred('phone-driver', phoneKey(0x11)),
      cred('phone-gate-a', phoneKey(0x12), { role: 'gate_staff', issuerId: 'school-a' }),
      cred('phone-sub', phoneKey(0x13), { expiresAt: new Date(ctx.now() + 8 * HOUR).toISOString() }),
    ];

    const before = (await readChainRegistry(ctx.lucid, ctx.plan)).registry;
    const todo = phoneMints(ctx.plan, coordinator, before, ctx.now());
    expect(todo.mint).toHaveLength(3);
    for (const step of todo.mint) await runStep(ctx, step);

    const after = (await readChainRegistry(ctx.lucid, ctx.plan)).registry;
    for (const step of todo.mint) expect(checkMinted(ctx.plan, after, step, ctx.now()), step.holder).toEqual({ ok: true, got: 'ok' });
    // The gate phone is valid at its own school only, and the day credential ends when the coordinator's does.
    expect(checkMinted(ctx.plan, after, { ...todo.mint[1]!, issuer: 'school-b' }, ctx.now()).ok).toBe(false);
    expect(after.credentials.find((c) => c.publicKey === phoneKey(0x13))?.expiresAt).toBe(todo.mint[2]!.expiresAt);
    expect(checkMinted(ctx.plan, after, todo.mint[2]!, todo.mint[2]!.expiresAt! + 1).ok).toBe(false);

    const again = phoneMints(ctx.plan, coordinator, after, ctx.now());
    expect(again.mint).toEqual([]);
    expect(again.onChain).toEqual(['phone-driver', 'phone-gate-a', 'phone-sub']);
  }, 240_000);
});
