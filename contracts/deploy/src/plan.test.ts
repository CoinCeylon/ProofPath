import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Registry } from '@proofpath/protocol';
import { aikenBinary } from './aiken.js';
import { cborBytes, cborIssuerKind, credentialParams, keyHash } from './params.js';
import { buildPlan, PLAN_FILE, type PreprodPlan } from './plan.js';

const plan = JSON.parse(readFileSync(PLAN_FILE, 'utf8')) as PreprodPlan;
const fixture = JSON.parse(readFileSync(resolve(import.meta.dirname, '../../../fixtures/registry.json'), 'utf8')) as {
  registry: Registry;
  holders: Record<string, string>;
};

describe('credential policy parameters', () => {
  it('encodes byte strings and issuer kinds as Plutus Data', () => {
    expect(cborBytes('ab'.repeat(28))).toBe(`581c${'ab'.repeat(28)}`);
    expect(cborBytes('0102')).toBe('420102');
    expect(cborIssuerKind('operator')).toBe('d87980');
    expect(cborIssuerKind('school')).toBe('d87a80');
  });

  it('hashes an issuer key to a 28-byte verification key hash', () => {
    const issuer = fixture.registry.issuers[0];
    if (!issuer) throw new Error('no issuer');
    expect(keyHash(issuer.publicKey)).toMatch(/^[0-9a-f]{56}$/);
    expect(credentialParams(issuer.publicKey, issuer.kind, 'ee'.repeat(28))).toEqual([
      `581c${keyHash(issuer.publicKey)}`,
      cborIssuerKind(issuer.kind),
      `581c${'ee'.repeat(28)}`,
    ]);
  });
});

describe('Preprod plan', () => {
  it('has every fixture issuer with its key hash and its own policy id', () => {
    expect(plan.issuers.map((i) => [i.id, i.kind, i.publicKeyHex])).toEqual(
      fixture.registry.issuers.map((i) => [i.id, i.kind, i.publicKey]),
    );
    for (const i of plan.issuers) {
      expect(i.keyHash).toBe(keyHash(i.publicKeyHex));
      expect(i.policyId).toMatch(/^[0-9a-f]{56}$/);
    }
    expect(new Set(plan.issuers.map((i) => i.policyId)).size).toBe(plan.issuers.length);
    expect(plan.registry.address).toMatch(/^addr_test1/);
  });

  it('recreates every approval and credential in the fixture, then burns one', () => {
    const policyOf = (id: string) => plan.issuers.find((i) => i.id === id)?.policyId;
    for (const a of fixture.registry.approvals) {
      expect(plan.steps).toContainEqual({ action: 'approve', issuer: a.schoolId, operator: a.operatorId, tokenName: policyOf(a.operatorId) });
    }
    for (const c of fixture.registry.credentials) {
      expect(plan.steps).toContainEqual(expect.objectContaining({ action: 'mint', issuer: c.issuerId, tokenName: c.publicKey, role: c.role }));
    }
    const day = plan.steps.find((s) => s.action === 'mint' && s.holder === 'driver-sub-1');
    expect(day).toMatchObject({ dayCredentialHours: 12 });
    expect(plan.steps.at(-1)).toMatchObject({ action: 'burn', issuer: 'school-a', holder: 'gate-a-old' });
    // Approvals come before the drivers they make valid.
    expect(plan.steps.findIndex((s) => s.action === 'approve')).toBeLessThan(plan.steps.findIndex((s) => s.action === 'mint'));
  });

  it('applies the trip-seal validator to the registry and the fixture coordinator', () => {
    const keys = JSON.parse(readFileSync(resolve(import.meta.dirname, '../../../fixtures/keys.json'), 'utf8')) as {
      coordinator: { publicKeyHex: string };
    };
    expect(plan.seal.coordinatorKeyHex).toBe(keys.coordinator.publicKeyHex);
    expect(plan.seal.coordinatorKeyHash).toBe(keyHash(keys.coordinator.publicKeyHex));
    expect(plan.seal.policyId).toMatch(/^[0-9a-f]{56}$/);
    expect(plan.seal.address).toMatch(/^addr_test1w/);
  });

  it.skipIf(!aikenBinary())(
    'matches a fresh build with the pinned Aiken (run `npm run deploy:plan` after changing the contracts)',
    () => {
      expect(buildPlan(), 'contracts/deploy/preprod-plan.json is stale').toEqual(plan);
    },
    120_000,
  );
});
