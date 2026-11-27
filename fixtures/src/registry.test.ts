import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  checkKey,
  fromHex,
  LocalRegistryAdapter,
  mintCredential,
  signRegistryAction,
  toHex,
  type Registry,
  type RegistryAction,
  type RegistryError,
  type RegistryRole,
} from '@proofpath/protocol';
import { AIKEN_REGISTRY_FIXTURE, buildAikenRegistryFixture, fixtureKey } from './build.js';

const read = (name: string) => JSON.parse(readFileSync(new URL(`../${name}`, import.meta.url), 'utf8'));

const file = read('registry.json') as {
  registry: Registry;
  holders: Record<string, string>;
  checks: { name: string; publicKeyHex: string; role: RegistryRole; at: number; schoolIds: string[]; expected: 'ok' | RegistryError }[];
};
const keys = read('keys.json') as {
  issuers: { issuerId: string; publicKeyHex: string; secretKeyHex: string }[];
  devices: { deviceId: string; publicKeyHex: string; secretKeyHex: string }[];
};

describe('registry fixture', () => {
  for (const c of file.checks) {
    it(`${c.name} → ${c.expected}`, () => {
      const got = checkKey(file.registry, { publicKey: c.publicKeyHex, role: c.role, at: c.at, schoolIds: c.schoolIds });
      expect(got.ok ? 'ok' : got.error).toBe(c.expected);
    });
  }

  it('holds only credentials the mint rules accept', () => {
    let r: Registry = { ...file.registry, credentials: [] };
    for (const c of file.registry.credentials) {
      const res = mintCredential(r, c.issuerId, {
        role: c.role,
        publicKey: c.publicKey,
        at: c.mintedAt,
        ...(c.expiresAt !== undefined ? { expiresAt: c.expiresAt } : {}),
      });
      if (!res.ok) throw new Error(`${file.holders[c.publicKey]}: ${res.error}`);
      r = res.registry;
    }
    expect(r.credentials).toEqual(file.registry.credentials);
  });

  it('gives every issuer and registry device the key derived from its id', () => {
    for (const i of keys.issuers) {
      expect(i.publicKeyHex).toBe(toHex(fixtureKey(i.issuerId).publicKey));
      expect(file.registry.issuers.find((x) => x.id === i.issuerId)?.publicKey).toBe(i.publicKeyHex);
    }
    for (const d of keys.devices) expect(d.publicKeyHex).toBe(toHex(fixtureKey(d.deviceId).publicKey));
  });

  it('matches the operator of the van and the schools on the trip', () => {
    const seed = read('seed.json');
    const van = seed.vans[0];
    for (const schoolId of seed.trips[0].schoolIds) {
      expect(file.registry.approvals).toContainEqual(expect.objectContaining({ schoolId, operatorId: van.operatorId }));
    }
  });
});

describe('local adapter seeded from the registry fixture', () => {
  const now = file.checks[0]?.at ?? 0;
  const issuerSecret = (id: string) => fromHex(keys.issuers.find((i) => i.issuerId === id)?.secretKeyHex ?? '');
  const keyOf = (holder: string) => Object.entries(file.holders).find(([, h]) => h === holder)?.[0] ?? '';
  let n = 0;
  const nonce = () => (++n).toString(16).padStart(32, '0');
  const signed = (a: RegistryAction, signer = a.issuerId) => signRegistryAction(a, issuerSecret(signer));
  const driverOnTrip = { publicKey: keyOf('driver-1'), role: 'driver' as const, at: now, schoolIds: ['school-a', 'school-b'] };

  it('accepts actions signed with the fixture issuer keys', async () => {
    const reg = new LocalRegistryAdapter(file.registry, () => now);

    // school-a stops working with operator-1: driver-1 still counts on this trip through school-b.
    expect(await reg.submit(signed({ type: 'remove_approval', issuerId: 'school-a', nonce: nonce(), at: now, operatorId: 'operator-1' }))).toMatchObject({ ok: true });
    expect(await reg.checkKey(driverOnTrip)).toMatchObject({ ok: true });
    expect(await reg.checkKey({ ...driverOnTrip, schoolIds: ['school-a'] })).toEqual({ ok: false, error: 'operator_not_approved' });

    // operator-1 revokes driver-1's phone.
    expect(await reg.submit(signed({ type: 'burn', issuerId: 'operator-1', nonce: nonce(), at: now, publicKey: keyOf('driver-1') }))).toMatchObject({ ok: true });
    expect(await reg.checkKey(driverOnTrip)).toEqual({ ok: false, error: 'not_registered' });
  });

  it('rejects an action for one issuer signed with another issuer’s key', async () => {
    const reg = new LocalRegistryAdapter(file.registry, () => now);
    const forged = signed({ type: 'burn', issuerId: 'operator-1', nonce: nonce(), at: now, publicKey: keyOf('driver-1') }, 'school-a');
    expect(await reg.submit(forged)).toEqual({ ok: false, error: 'bad_signature' });
    expect(await reg.checkKey(driverOnTrip)).toMatchObject({ ok: true });
  });

  it('does not change the fixture it was seeded from', async () => {
    const before = JSON.stringify(file.registry);
    const reg = new LocalRegistryAdapter(file.registry, () => now);
    await reg.submit(signed({ type: 'burn', issuerId: 'school-b', nonce: nonce(), at: now, publicKey: keyOf('gate-b') }));
    expect(JSON.stringify(file.registry)).toBe(before);
  });
});

describe('generated Aiken registry fixture', () => {
  it('matches a fresh build (run `npm run fixtures` after changing the registry fixture)', () => {
    const onDisk = readFileSync(new URL(`../../${AIKEN_REGISTRY_FIXTURE}`, import.meta.url), 'utf8').replaceAll('\r\n', '\n');
    expect(onDisk, `${AIKEN_REGISTRY_FIXTURE} is stale`).toBe(buildAikenRegistryFixture());
  });

  it('has one Aiken test per key check', () => {
    expect(buildAikenRegistryFixture().match(/^test /gm)?.length).toBe(file.checks.length);
  });
});
