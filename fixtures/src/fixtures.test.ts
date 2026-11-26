import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  childRef,
  fromHex,
  isOfferLive,
  keyPairFromSeed,
  toHex,
  verifyGateEvidence,
  verifyStopEvidence,
  type GateEvidence,
  type StopEvidence,
} from '@proofpath/protocol';
import { buildAll, fixtureKey, serialize, type Example } from './build.js';

const dir = resolve(import.meta.dirname, '..');
const read = (name: string) => readFileSync(resolve(dir, name), 'utf8').replace(/\r\n/g, '\n');
const onDisk = <T>(name: string) => JSON.parse(read(name)) as T;

const seed = onDisk<{
  actors: { id: string; publicKeyHex: string }[];
  trips: { salt: string; riders: { id: string; saltedRef: string }[] }[];
}>('seed.json');
const keys = onDisk<{ actors: { actorId: string; publicKeyHex: string; secretKeyHex: string }[] }>('keys.json');
const examples = onDisk<{ examples: Example[]; children: Record<string, string> }>('examples.json');

describe('fixture files', () => {
  it('match a fresh build (run `npm run fixtures` after changing the builder or the protocol)', () => {
    for (const [name, value] of Object.entries(buildAll())) {
      expect(read(name), `fixtures/${name} is stale`).toBe(serialize(value));
    }
  });

  it('give every actor the key derived from its id', () => {
    for (const a of seed.actors) {
      expect(a.publicKeyHex).toBe(toHex(fixtureKey(a.id).publicKey));
    }
    for (const k of keys.actors) {
      expect(toHex(keyPairFromSeed(fromHex(k.secretKeyHex)).publicKey)).toBe(k.publicKeyHex);
    }
  });

  it('give every rider its salted child ref', () => {
    const trip = seed.trips[0];
    expect(trip?.salt).toMatch(/^[0-9a-f]{64}$/);
    for (const r of trip?.riders ?? []) {
      expect(r.saltedRef).toBe(childRef(trip?.salt as string, r.id));
      expect(examples.children[r.id]).toBe(r.saltedRef);
    }
  });
});

describe('signed examples', () => {
  for (const x of examples.examples) {
    it(`${x.name} reproduces its recorded outcome`, () => {
      if (x.kind === 'stop') {
        const v = verifyStopEvidence(x.evidence as StopEvidence);
        expect({ ok: v.ok, errors: v.errors, receipt: v.receipt }).toEqual({
          ok: x.expected.ok,
          errors: x.expected.errors,
          receipt: x.expected.receipt,
        });
      } else {
        const e = x.evidence as GateEvidence;
        const v = verifyGateEvidence(e);
        expect({ ok: v.ok, errors: v.errors, receipt: v.receipt }).toEqual({
          ok: x.expected.ok,
          errors: x.expected.errors,
          receipt: x.expected.receipt,
        });
        const id = (r: string) => Object.entries(examples.children).find(([, ref]) => ref === r)?.[0];
        expect(v.matched.map(id)).toEqual(x.expected.gate?.matched);
        expect(v.giverOnly.map(id)).toEqual(x.expected.gate?.giverOnly);
        expect(v.receiverOnly.map(id)).toEqual(x.expected.gate?.receiverOnly);
        expect(e.offer.observedRoot === e.ret.observedRoot).toBe(x.expected.gate?.rootsMatch);
      }
      expect(isOfferLive(x.evidence.offer, x.submittedAt)).toBe(x.expected.liveAtSubmit);
    });
  }

  it('covers what the plan asks for', () => {
    const names = examples.examples.map((x) => x.name);
    expect(names).toEqual(expect.arrayContaining(['h1-family-2-offline', 'h2-school-b-wrong-parent', 'h2-school-a', 'h3-school-a']));
    const stopIds = examples.examples.filter((x) => x.kind === 'stop').map((x) => (x.evidence as StopEvidence).offer.stopId);
    expect(stopIds).toEqual(expect.arrayContaining(['home:family-1', 'gate:school-b']));
  });
});
