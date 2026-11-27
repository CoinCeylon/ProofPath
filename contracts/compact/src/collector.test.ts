import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { collectorSet } from './collector-set.js';

// Runs the compiled collector contract in the Compact runtime. Needs
// `npm run compact:compile -- --skip-zk` first (the output is git-ignored).

const compiled = existsSync(new URL('../managed/collector/contract/index.js', import.meta.url));

const bytes = (fill: number) => new Uint8Array(32).fill(fill);
const COORDINATOR = bytes(0xc0);
const TRIP = bytes(0x01);
const OTHER_TRIP = bytes(0x02);
const PLAN_V1 = bytes(0xa1);
const PLAN_V2 = bytes(0xa2);
const AUNT = bytes(0x11);
const GRANDAD = bytes(0x12);
const STRANGER = bytes(0x99);

describe.skipIf(!compiled)('collector contract', async () => {
  const { CollectorSimulator } = await import('./simulator.js');
  const { pureCircuits } = await import('../managed/collector/contract/index.js');
  const { coordinatorKey, passCommitment, oneTimeTag } = pureCircuits;

  const asCoordinator = { coordinatorSecret: COORDINATOR };
  const v1 = collectorSet([passCommitment(AUNT), passCommitment(GRANDAD)]);
  const holder = (secret: Uint8Array, set = v1) => ({ collectorSecret: secret, collectorPath: set.pathFor(passCommitment(secret)) });

  async function withPlan() {
    const sim = await CollectorSimulator.deploy(coordinatorKey(COORDINATOR));
    await sim.publishPlan(asCoordinator, TRIP, 1n, PLAN_V1, v1.root);
    return sim;
  }

  describe('publishing plans', () => {
    it('stores the coordinator key and each trip’s current plan', async () => {
      const sim = await withPlan();
      expect(sim.ledger.coordinator).toEqual(coordinatorKey(COORDINATOR));
      expect(sim.ledger.plans.lookup(TRIP)).toEqual({ version: 1n, planCommitment: PLAN_V1, collectorsRoot: v1.root });
    });

    it('refuses anyone but the coordinator', async () => {
      const sim = await CollectorSimulator.deploy(coordinatorKey(COORDINATOR));
      await expect(sim.publishPlan({ coordinatorSecret: STRANGER }, TRIP, 1n, PLAN_V1, v1.root)).rejects.toThrow(
        /only the coordinator publishes plans/,
      );
    });

    it('only lets a trip’s plan version go up', async () => {
      const sim = await withPlan();
      await expect(sim.publishPlan(asCoordinator, TRIP, 1n, PLAN_V2, v1.root)).rejects.toThrow(/plan version must increase/);
      await sim.publishPlan(asCoordinator, TRIP, 2n, PLAN_V2, v1.root);
      expect(sim.ledger.plans.lookup(TRIP).version).toBe(2n);
    });
  });

  describe('collecting', () => {
    it('accepts a pass in the current plan and records its one-time tag', async () => {
      const sim = await withPlan();
      const tag = await sim.collect(holder(AUNT), TRIP, 1n);
      expect(tag).toEqual(oneTimeTag(AUNT, TRIP, 1n));
      expect(sim.ledger.usedTags.member(tag)).toBe(true);
    });

    it('refuses the same pass a second time, as with a screenshot', async () => {
      const sim = await withPlan();
      await sim.collect(holder(AUNT), TRIP, 1n);
      await expect(sim.collect(holder(AUNT), TRIP, 1n)).rejects.toThrow(/pass already used/);
      // Another collector on the same plan is unaffected.
      await sim.collect(holder(GRANDAD), TRIP, 1n);
    });

    it('refuses a pass from a superseded plan version', async () => {
      const sim = await withPlan();
      const v2 = collectorSet([passCommitment(GRANDAD)]); // the guardian removed the aunt
      await sim.publishPlan(asCoordinator, TRIP, 2n, PLAN_V2, v2.root);
      await expect(sim.collect(holder(AUNT), TRIP, 1n)).rejects.toThrow(/not for the current plan version/);
      await expect(sim.collect(holder(AUNT), TRIP, 2n)).rejects.toThrow(/not in this plan's collector set/);
      await sim.collect(holder(GRANDAD, v2), TRIP, 2n);
    });

    it('refuses a secret that is not in the collector set', async () => {
      const sim = await withPlan();
      // A stranger borrowing the aunt's path: the path's leaf is not their commitment.
      await expect(sim.collect({ collectorSecret: STRANGER, collectorPath: v1.pathFor(passCommitment(AUNT)) }, TRIP, 1n)).rejects.toThrow(
        /path is for another pass/,
      );
      // A stranger forging a path ending at their own commitment: the root doesn't match.
      const forged = { ...(v1.pathFor(passCommitment(AUNT)) ?? { path: [] }), leaf: passCommitment(STRANGER) };
      await expect(sim.collect({ collectorSecret: STRANGER, collectorPath: forged }, TRIP, 1n)).rejects.toThrow(
        /not in this plan's collector set/,
      );
    });

    it('refuses a trip with no plan', async () => {
      const sim = await withPlan();
      await expect(sim.collect(holder(AUNT), OTHER_TRIP, 1n)).rejects.toThrow(/no plan for this trip/);
    });
  });

  describe('privacy', () => {
    it('gives the same pass unlinkable tags on different trips and plan versions', async () => {
      const sim = await withPlan();
      await sim.publishPlan(asCoordinator, OTHER_TRIP, 1n, PLAN_V1, v1.root);
      const a = await sim.collect(holder(AUNT), TRIP, 1n);
      const b = await sim.collect(holder(AUNT), OTHER_TRIP, 1n);
      expect(a).not.toEqual(b);
      expect(oneTimeTag(AUNT, TRIP, 2n)).not.toEqual(a);
    });

    it('never puts a secret or a pass commitment on the ledger', async () => {
      const sim = await withPlan();
      await sim.collect(holder(AUNT), TRIP, 1n);
      const onLedger = [
        sim.ledger.coordinator,
        ...[...sim.ledger.usedTags],
        ...[...sim.ledger.plans].flatMap(([trip, p]) => [trip, p.planCommitment]),
      ];
      for (const secret of [AUNT, GRANDAD, COORDINATOR, passCommitment(AUNT), passCommitment(GRANDAD)]) {
        expect(onLedger).not.toContainEqual(secret);
      }
    });
  });
});

describe('collector set', () => {
  it('gives a path only for commitments in the set, and a different root for a different set', () => {
    const a = collectorSet([bytes(1), bytes(2)]);
    const b = collectorSet([bytes(1), bytes(3)]);
    expect(a.pathFor(bytes(2))?.leaf).toEqual(bytes(2));
    expect(a.pathFor(bytes(3))).toBeUndefined();
    expect(a.pathFor(bytes(1))?.path).toHaveLength(8);
    expect(a.root).not.toEqual(b.root);
  });
});
