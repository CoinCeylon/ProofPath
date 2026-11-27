import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  checkGateKeys,
  checkStopKeys,
  fromHex,
  gateSchoolOf,
  LocalRegistryAdapter,
  signRegistryAction,
  type GateEvidence,
  type Registry,
  type StopEvidence,
} from '@proofpath/protocol';

// Every signed example, checked against the registry fixture: each signer
// must be credentialled for the role it signed as, on this trip, at this school.

const read = (name: string) => JSON.parse(readFileSync(new URL(`../${name}`, import.meta.url), 'utf8'));
const examples: { name: string; kind: string; evidence: StopEvidence | GateEvidence }[] = read('examples.json').examples;
const reg = read('registry.json') as { registry: Registry; holders: Record<string, string> };
const keys = read('keys.json') as { issuers: { issuerId: string; secretKeyHex: string }[] };
const tripSchoolIds: string[] = read('seed.json').trips[0].schoolIds;
const ctx = { tripSchoolIds };

const keyOf = (holder: string) => Object.entries(reg.holders).find(([, h]) => h === holder)?.[0] as string;
const example = <T>(name: string) => examples.find((e) => e.name === name)?.evidence as T;
const h1 = example<StopEvidence>('h1-family-1');
const h2 = example<GateEvidence>('h2-school-a');
const NEXT_DAY = Date.parse('2026-11-27T01:30:00Z');

describe('handover keys of every fixture example', () => {
  for (const ex of examples) {
    it(`${ex.name}: both signers are allowed`, () => {
      const v =
        ex.kind === 'gate'
          ? checkGateKeys(reg.registry, (ex.evidence as GateEvidence).offer, (ex.evidence as GateEvidence).ret, ctx)
          : checkStopKeys(reg.registry, (ex.evidence as StopEvidence).offer, (ex.evidence as StopEvidence).ret, ctx);
      expect(v.ok).toBe(true);
    });
  }

  it('names the issuer for registry roles and leaves guardians and collectors to their own checks', () => {
    expect(checkStopKeys(reg.registry, h1.offer, h1.ret, ctx)).toEqual({
      ok: true,
      receiver: { status: 'valid', issuerId: 'operator-1' },
      giver: { status: 'not_in_registry' },
    });
    expect(checkGateKeys(reg.registry, h2.offer, h2.ret, ctx)).toEqual({
      ok: true,
      receiver: { status: 'valid', issuerId: 'school-a' },
      giver: { status: 'valid', issuerId: 'operator-1' },
    });
    const pickup = example<StopEvidence>('gate-pickup-school-b');
    expect(checkStopKeys(reg.registry, pickup.offer, pickup.ret, ctx)).toMatchObject({
      giver: { status: 'valid', issuerId: 'school-b' },
      receiver: { status: 'not_in_registry' },
    });
  });
});

describe('handovers the registry refuses', () => {
  const withDriver = (holder: string) => ({ ...h1.offer, receiverKey: keyOf(holder) });

  it('a substitute driver counts on their day, not after it', () => {
    expect(checkStopKeys(reg.registry, withDriver('driver-sub-1'), h1.ret, ctx).ok).toBe(true);
    expect(checkStopKeys(reg.registry, withDriver('driver-sub-1'), h1.ret, { ...ctx, at: NEXT_DAY }).receiver).toEqual({
      status: 'invalid',
      error: 'expired',
    });
  });

  it("a driver whose operator no school on the trip approved", () => {
    expect(checkStopKeys(reg.registry, withDriver('driver-x'), h1.ret, ctx)).toMatchObject({
      ok: false,
      receiver: { status: 'invalid', error: 'operator_not_approved' },
    });
    expect(checkStopKeys(reg.registry, h1.offer, h1.ret, { tripSchoolIds: ['school-z'] }).receiver).toEqual({
      status: 'invalid',
      error: 'operator_not_approved',
    });
  });

  it('gate staff at another school, or at a school not on the trip', () => {
    const atB = { ...h2.offer, scope: { ...h2.offer.scope, schoolId: 'school-b' } };
    expect(checkGateKeys(reg.registry, atB, h2.ret, ctx).receiver).toEqual({ status: 'invalid', error: 'wrong_school' });
    expect(checkGateKeys(reg.registry, h2.offer, h2.ret, { tripSchoolIds: ['school-b'] }).receiver).toEqual({
      status: 'invalid',
      error: 'wrong_school',
    });
  });

  it('gate staff signing away from a school gate', () => {
    const pickup = example<StopEvidence>('gate-pickup-school-b');
    const atHome = { ...pickup.offer, stopId: 'home:family-2' };
    expect(checkStopKeys(reg.registry, atHome, pickup.ret, ctx).giver).toEqual({ status: 'invalid', error: 'wrong_school' });
  });

  it('a key signing as a role it was not issued for', () => {
    const driverAsGate = { ...h2.offer, receiverKey: keyOf('driver-1') };
    expect(checkGateKeys(reg.registry, driverAsGate, h2.ret, ctx).receiver).toEqual({ status: 'invalid', error: 'wrong_role' });
  });

  it("a phone burned after the handover fails when the pair is checked", async () => {
    const at = h1.ret.capturedAt;
    const adapter = new LocalRegistryAdapter(reg.registry, () => at);
    const secret = fromHex(keys.issuers.find((i) => i.issuerId === 'operator-1')?.secretKeyHex ?? '');
    const burn = signRegistryAction({ type: 'burn', issuerId: 'operator-1', nonce: '0'.repeat(32), at, publicKey: keyOf('driver-1') }, secret);
    expect(await adapter.submit(burn)).toMatchObject({ ok: true });
    expect(checkStopKeys(await adapter.snapshot(), h1.offer, h1.ret, ctx).receiver).toEqual({ status: 'invalid', error: 'not_registered' });
  });
});

describe('gate stop ids', () => {
  it('read the school from gate:<schoolId> only', () => {
    expect(gateSchoolOf('gate:school-b')).toBe('school-b');
    expect(gateSchoolOf('home:family-1')).toBeNull();
    expect(gateSchoolOf('gate:')).toBeNull();
  });
});
