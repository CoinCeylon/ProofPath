import { describe, expect, it } from 'vitest';
import { toHex } from './bytes.js';
import { newNonce } from './handover-qr.js';
import { EMPTY_REGISTRY, type Registry } from './registry.js';
import { ACTION_MAX_AGE_MS, LocalRegistryAdapter } from './registry-adapter.js';
import {
  encodeRegistryAction,
  REGISTRY_ACTION_DOMAIN,
  registryActionId,
  signRegistryAction,
  verifyRegistryAction,
  type RegistryAction,
} from './registry-actions.js';
import { domainSeparated, generateKeyPair } from './signing.js';

const T = 1_795_600_000_000;
const HOUR = 3_600_000;
const operator = generateKeyPair();
const school = generateKeyPair();
const device = () => toHex(generateKeyPair().publicKey);

function start(): Registry {
  return {
    ...EMPTY_REGISTRY,
    issuers: [
      { id: 'operator-1', kind: 'operator', publicKey: toHex(operator.publicKey) },
      { id: 'school-a', kind: 'school', publicKey: toHex(school.publicKey) },
    ],
  };
}

const byOperator = (a: Omit<Extract<RegistryAction, { type: 'mint' }>, 'issuerId' | 'nonce' | 'at' | 'type'> & { at?: number }) =>
  signRegistryAction({ type: 'mint', issuerId: 'operator-1', nonce: newNonce(), at: a.at ?? T, role: a.role, publicKey: a.publicKey, ...(a.expiresAt ? { expiresAt: a.expiresAt } : {}) }, operator.secretKey);
const approve = (at = T) =>
  signRegistryAction({ type: 'approve', issuerId: 'school-a', nonce: newNonce(), at, operatorId: 'operator-1' }, school.secretKey);

const adapter = (now = T) => new LocalRegistryAdapter(start(), () => now);

describe('signed registry actions', () => {
  it('are signed over the domain-tagged canonical bytes', () => {
    const a: RegistryAction = { type: 'burn', issuerId: 'school-a', nonce: '00'.repeat(16), at: T, publicKey: '11'.repeat(32) };
    const bytes = encodeRegistryAction(a);
    expect(bytes[0]).toBe(2); // burn
    expect(domainSeparated(REGISTRY_ACTION_DOMAIN, bytes).length).toBe(REGISTRY_ACTION_DOMAIN.length + 1 + bytes.length);
    expect(registryActionId(a)).toMatch(/^[0-9a-f]{64}$/);
  });

  it('verify only against the key the registry holds for that issuer', () => {
    const r = start();
    const good = approve();
    expect(verifyRegistryAction(r, good)).toBeNull();
    // School action signed with the operator's key.
    const forged = signRegistryAction(good.action, operator.secretKey);
    expect(verifyRegistryAction(r, forged)).toBe('bad_signature');
    // Signed action altered afterwards.
    const approval = good.action as Extract<RegistryAction, { type: 'approve' }>;
    expect(verifyRegistryAction(r, { ...good, action: { ...approval, operatorId: 'operator-2' } })).toBe('bad_signature');
    expect(verifyRegistryAction(r, { ...good, action: { ...good.action, issuerId: 'school-z' } })).toBe('unknown_issuer');
    expect(verifyRegistryAction(r, { ...good, action: { ...good.action, nonce: 'xyz' } })).toBe('malformed');
  });
});

describe('local registry adapter', () => {
  it('applies the four issuer actions and answers key checks', async () => {
    const reg = adapter();
    const driver = device();
    expect(reg.source).toBe('local');
    expect(await reg.submit(approve())).toMatchObject({ ok: true });
    expect(await reg.submit(byOperator({ role: 'driver', publicKey: driver }))).toMatchObject({ ok: true });
    expect(await reg.checkKey({ publicKey: driver, role: 'driver', at: T, schoolIds: ['school-a'] })).toMatchObject({ ok: true });

    const burn = signRegistryAction({ type: 'burn', issuerId: 'operator-1', nonce: newNonce(), at: T, publicKey: driver }, operator.secretKey);
    expect(await reg.submit(burn)).toMatchObject({ ok: true });
    expect(await reg.checkKey({ publicKey: driver, role: 'driver', at: T, schoolIds: ['school-a'] })).toEqual({ ok: false, error: 'not_registered' });

    const remove = signRegistryAction({ type: 'remove_approval', issuerId: 'school-a', nonce: newNonce(), at: T, operatorId: 'operator-1' }, school.secretKey);
    expect(await reg.submit(remove)).toMatchObject({ ok: true });
    expect((await reg.snapshot()).approvals).toEqual([]);
    expect((await reg.history()).map((h) => h.signed.action.type)).toEqual(['approve', 'mint', 'burn', 'remove_approval']);
  });

  it('issues a day credential that expires', async () => {
    const reg = adapter();
    const sub = device();
    await reg.submit(approve());
    expect(await reg.submit(byOperator({ role: 'driver', publicKey: sub, expiresAt: T + 10 * HOUR }))).toMatchObject({ ok: true });
    expect(await reg.checkKey({ publicKey: sub, role: 'driver', at: T + 11 * HOUR, schoolIds: ['school-a'] })).toEqual({ ok: false, error: 'expired' });
    expect(await reg.submit(byOperator({ role: 'driver', publicKey: device(), expiresAt: T + 25 * HOUR }))).toEqual({ ok: false, error: 'day_credential_too_long' });
  });

  it('enforces the registry rules on signed actions', async () => {
    const reg = adapter();
    expect(await reg.submit(byOperator({ role: 'gate_staff', publicKey: device() }))).toEqual({ ok: false, error: 'issuer_cannot_mint_role' });
    const burnOther = signRegistryAction({ type: 'burn', issuerId: 'school-a', nonce: newNonce(), at: T, publicKey: device() }, school.secretKey);
    expect(await reg.submit(burnOther)).toEqual({ ok: false, error: 'not_registered' });
  });

  it('refuses a replayed action, so a removed approval cannot be restored by resending the old one', async () => {
    const reg = adapter();
    const original = approve();
    expect(await reg.submit(original)).toMatchObject({ ok: true });
    const remove = signRegistryAction({ type: 'remove_approval', issuerId: 'school-a', nonce: newNonce(), at: T, operatorId: 'operator-1' }, school.secretKey);
    expect(await reg.submit(remove)).toMatchObject({ ok: true });
    expect(await reg.submit(original)).toEqual({ ok: false, error: 'replayed_action' });
    expect((await reg.snapshot()).approvals).toEqual([]);
  });

  it('refuses actions signed too long ago or for the future', async () => {
    expect(await adapter(T + ACTION_MAX_AGE_MS + 1).submit(approve(T))).toEqual({ ok: false, error: 'stale_action' });
    expect(await adapter(T - ACTION_MAX_AGE_MS - 1).submit(approve(T))).toEqual({ ok: false, error: 'stale_action' });
    expect(await adapter(T + ACTION_MAX_AGE_MS).submit(approve(T))).toMatchObject({ ok: true });
  });

  it('refuses an unsigned or forged action without changing anything', async () => {
    const reg = adapter();
    const forged = signRegistryAction(approve().action, operator.secretKey);
    expect(await reg.submit(forged)).toEqual({ ok: false, error: 'bad_signature' });
    expect((await reg.snapshot()).approvals).toEqual([]);
    expect(await reg.history()).toEqual([]);
  });
});
