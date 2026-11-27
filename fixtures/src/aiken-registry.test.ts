import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DAY_CREDENTIAL_MAX_MS, KEY_LEN, ROLE_ISSUER } from '@proofpath/protocol';

// The Aiken registry (contracts/aiken/lib/proofpath/registry.ak) must enforce
// the same limits as the TypeScript rules the coordinator uses.

const ak = readFileSync(new URL('../../contracts/aiken/lib/proofpath/registry.ak', import.meta.url), 'utf8');
const constant = (name: string) => Number(ak.match(new RegExp(`pub const ${name}: Int = ([0-9_]+)`))?.[1]?.replaceAll('_', ''));

describe('Aiken registry matches the TypeScript rules', () => {
  it('has the same day credential limit and key length', () => {
    expect(constant('day_credential_max_ms')).toBe(DAY_CREDENTIAL_MAX_MS);
    expect(constant('device_key_length')).toBe(KEY_LEN);
  });

  it('lets the same kind of issuer mint each role', () => {
    const allowed = [...ak.matchAll(/\((Operator|School), (Driver|GateStaff)\) -> True/g)].map((m) => `${m[1]}:${m[2]}`);
    const ts = Object.entries(ROLE_ISSUER).map(([role, kind]) => `${kind === 'operator' ? 'Operator' : 'School'}:${role === 'driver' ? 'Driver' : 'GateStaff'}`);
    expect(allowed.sort()).toEqual(ts.sort());
  });
});
