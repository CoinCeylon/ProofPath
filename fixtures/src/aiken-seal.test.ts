import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { OFFER_TTL_MS, SEAL_OUTCOMES } from '@proofpath/protocol';
import { AIKEN_SEAL_FIXTURE, buildAikenSealFixture } from './build.js';

// The trip-seal validator (contracts/aiken/lib/proofpath/seal.ak and gate.ak)
// must read the same bytes and apply the same limits as the TypeScript side.

const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8').replaceAll('\r\n', '\n');

describe('Aiken trip seal', () => {
  it('has a current generated fixture (run `npm run fixtures`)', () => {
    expect(read(AIKEN_SEAL_FIXTURE), `${AIKEN_SEAL_FIXTURE} is stale`).toBe(buildAikenSealFixture());
  });

  it('seals with every outcome and refuses every forgery', () => {
    const tests = [...buildAikenSealFixture().matchAll(/^test (\w+)\(\)( fail)? \{/gm)];
    for (const outcome of SEAL_OUTCOMES) {
      expect(tests.some((t) => t[1]?.endsWith(`_seals_as_${outcome.toLowerCase()}`))).toBe(true);
    }
    expect(tests.filter((t) => t[2]).map((t) => t[1])).toEqual(
      expect.arrayContaining(['refuses_two_drivers', 'refuses_driver_roles_both_sides', 'refuses_same_key_both_sides']),
    );
  });

  it('uses the same offer window and outcome names', () => {
    const gate = read('contracts/aiken/lib/proofpath/gate.ak');
    expect(Number(gate.match(/pub const offer_ttl_ms: Int = ([0-9_]+)/)?.[1]?.replaceAll('_', ''))).toBe(OFFER_TTL_MS);
    const seal = read('contracts/aiken/lib/proofpath/seal.ak');
    const outcomes = seal.match(/pub type SealOutcome \{([^}]*)\}/)?.[1]?.trim().split(/\s+/);
    expect(outcomes).toEqual([...SEAL_OUTCOMES]);
  });
});
