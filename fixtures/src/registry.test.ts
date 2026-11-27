import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { checkKey, mintCredential, toHex, type Registry, type RegistryError, type RegistryRole } from '@proofpath/protocol';
import { fixtureKey } from './build.js';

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
