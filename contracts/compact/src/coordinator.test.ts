import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { toHex } from '@proofpath/protocol';

// The coordinator API end to end on the simulator, with the fixture trip.
// Needs `npm run compact:compile -- --skip-zk` first (the output is git-ignored).

const compiled = existsSync(new URL('../managed/collector/contract/index.js', import.meta.url));
const examples = JSON.parse(readFileSync(new URL('../../../fixtures/examples.json', import.meta.url), 'utf8')) as {
  tripId: string;
  children: Record<string, string>;
};
const TRIP = examples.tripId;
const CHILD_3 = examples.children['child-3'] as string;
const CHILD_4 = examples.children['child-4'] as string;
const SALT_1 = '5a'.repeat(32);
const SALT_2 = '5b'.repeat(32);
const COORDINATOR = new Uint8Array(32).fill(0xc0);

describe.skipIf(!compiled)('coordinator API', async () => {
  const { CollectorSimulator } = await import('./simulator.js');
  const { collectorWitness, newPass, passStatus, pickupTag, planCommitment, preparePlan, tripKey } = await import('./coordinator.js');
  const { pureCircuits } = await import('../managed/collector/contract/index.js');

  it('runs a plan change from the aunt to the grandad', async () => {
    const sim = await CollectorSimulator.deploy(pureCircuits.coordinatorKey(COORDINATOR));
    const asCoordinator = { coordinatorSecret: COORDINATOR };
    const publish = (p: ReturnType<typeof preparePlan>) => sim.publishPlan(asCoordinator, p.trip, p.version, p.planCommitment, p.collectorsRoot);

    // The aunt makes her pass on her own phone; only the commitment is shared.
    const aunt = newPass();
    const v1 = preparePlan({
      tripId: TRIP,
      version: 1,
      salt: SALT_1,
      collectors: [{ commitment: toHex(aunt.commitment), location: 'gate:school-b', childRefs: [CHILD_3] }],
    });
    const auntTag = pickupTag(aunt.secret, TRIP, 1);
    expect(passStatus(sim.ledger, TRIP, 1, auntTag)).toBe('pending');

    await publish(v1);
    expect(passStatus(sim.ledger, TRIP, 1, auntTag)).toBe('unused');

    // Pickup: the aunt proves her pass; the tag the circuit publishes is the one she expected.
    expect(await sim.collect(collectorWitness(aunt.secret, v1.set), tripKey(TRIP), 1n)).toEqual(auntTag);
    expect(passStatus(sim.ledger, TRIP, 1, auntTag)).toBe('used');
    await expect(sim.collect(collectorWitness(aunt.secret, v1.set), tripKey(TRIP), 1n)).rejects.toThrow(/pass already used/);

    // The guardian changes the plan: the grandad collects child-3 and child-4 instead.
    const grandad = newPass();
    const v2 = preparePlan({
      tripId: TRIP,
      version: 2,
      salt: SALT_2,
      collectors: [{ commitment: toHex(grandad.commitment), location: 'gate:school-b', childRefs: [CHILD_3, CHILD_4] }],
    });
    const grandadTag = pickupTag(grandad.secret, TRIP, 2);
    expect(passStatus(sim.ledger, TRIP, 2, grandadTag)).toBe('pending');
    await publish(v2);
    expect(passStatus(sim.ledger, TRIP, 1, pickupTag(aunt.secret, TRIP, 1))).toBe('stale');
    expect(passStatus(sim.ledger, TRIP, 2, grandadTag)).toBe('unused');
    expect(() => collectorWitness(aunt.secret, v2.set)).toThrow(/not in the plan’s collector set/);
    expect(await sim.collect(collectorWitness(grandad.secret, v2.set), tripKey(TRIP), 2n)).toEqual(grandadTag);
  });

  it('commits to the plan contents, whatever order they are listed in', () => {
    const a = newPass();
    const b = newPass();
    const plan = {
      tripId: TRIP,
      version: 1,
      salt: SALT_1,
      collectors: [
        { commitment: toHex(a.commitment), location: 'gate:school-b', childRefs: [CHILD_3, CHILD_4] },
        { commitment: toHex(b.commitment), location: 'home:family-2', childRefs: [CHILD_4] },
      ],
    };
    const base = planCommitment(plan);
    expect(planCommitment({ ...plan, collectors: [...plan.collectors].reverse() })).toEqual(base);
    expect(planCommitment({ ...plan, collectors: [{ ...plan.collectors[0]!, childRefs: [CHILD_4, CHILD_3] }, plan.collectors[1]!] })).toEqual(base);
    expect(preparePlan(plan).collectorsRoot).toEqual(preparePlan({ ...plan, collectors: [...plan.collectors].reverse() }).collectorsRoot);

    for (const changed of [
      { ...plan, salt: SALT_2 },
      { ...plan, version: 2 },
      { ...plan, collectors: [{ ...plan.collectors[0]!, location: 'home:family-2' }, plan.collectors[1]!] },
      { ...plan, collectors: [{ ...plan.collectors[0]!, childRefs: [CHILD_3] }, plan.collectors[1]!] },
    ]) {
      expect(planCommitment(changed)).not.toEqual(base);
    }
  });

  it('refuses a plan listing the same pass twice', () => {
    const a = newPass();
    const entry = { commitment: toHex(a.commitment), location: 'gate:school-b', childRefs: [CHILD_3] };
    expect(() => preparePlan({ tripId: TRIP, version: 1, salt: SALT_1, collectors: [entry, entry] })).toThrow(/appears twice/);
  });

  it('gives each trip its own key', () => {
    expect(tripKey(TRIP)).toHaveLength(32);
    expect(tripKey(TRIP)).not.toEqual(tripKey('trip-demo-2'));
  });
});
