import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildTripSeal, type Registry } from '@proofpath/protocol';
import { aikenBinary, build } from './aiken.js';
import { describeBuilds, parseDayExport, refusedForReview, type CoordinatorDay } from './coordinator-day.js';
import { PLAN_FILE, type PreprodPlan } from './plan.js';
import { rehearsalDay } from './rehearsal.js';
import { coordinatorEmulatorSeal } from './seal-run.js';

// A coordinator day built into seals: batches the validator would refuse are
// left out and listed for review, and the rest seals on the emulator.

const plan = JSON.parse(readFileSync(PLAN_FILE, 'utf8')) as PreprodPlan;
const { registry } = JSON.parse(readFileSync(resolve(import.meta.dirname, '../../../fixtures/registry.json'), 'utf8')) as {
  registry: Registry;
};

/** A signed day as the coordinator exports it, through JSON. */
function exportedDay(cutoff: number, label: string): CoordinatorDay {
  const day = rehearsalDay(plan, { cutoff, label });
  return parseDayExport(JSON.parse(JSON.stringify({ signed: day.signed, evidence: day.evidence })));
}

/** Trip 1's H3 batch with its giving phone's signature broken, as a forged or corrupted batch would be. */
function forgeH3(day: CoordinatorDay): string {
  const batch = day.evidence[0]?.batches[1];
  if (!batch?.giver) throw new Error('trip 1 has no signed H3 batch');
  const sig = batch.giver.signature;
  batch.giver.signature = (sig.startsWith('00') ? 'ff' : '00') + sig.slice(2);
  return batch.offer.scope.batchId;
}

describe('coordinator day seals', () => {
  const cutoff = Date.parse('2026-12-07T12:00:00Z');
  const buildAll = (day: CoordinatorDay) =>
    day.evidence.map((e) => buildTripSeal(e, { dayStart: day.signed.manifest.dayStart, cutoff, registry }));

  it('leaves nothing out of a day that checks', () => {
    const day = exportedDay(cutoff, 'review');
    const builds = buildAll(day);
    expect(refusedForReview(day, builds)).toEqual([]);
    expect(describeBuilds(day, builds)).toHaveLength(3);
  });

  it('lists a refused batch for review by trip, in plain words', () => {
    const day = exportedDay(cutoff, 'review');
    const batchId = forgeH3(day);
    const builds = buildAll(day);
    const tripId = day.signed.manifest.trips[0]?.tripId;
    expect(refusedForReview(day, builds)).toEqual([{ tripId, batchId, phase: 'H3', schoolId: 'school-a', reasons: ['giver_signature_invalid'] }]);

    const lines = describeBuilds(day, builds);
    expect(lines[0]).toContain('1 batches sealed, 1 left out');
    expect(lines).toContain('1 gate batch(es) left out of the seal and sent to review:');
    expect(lines.at(-1)).toBe(
      `  ${tripId} H3 at school-a, batch ${batchId}: the giving phone's signature does not check (giver_signature_invalid)`,
    );
  });
});

describe.skipIf(!aikenBinary())('coordinator day on the emulator', () => {
  it('seals the day with the real validator, leaving the refused batch out', async () => {
    build();
    const day = exportedDay(Date.now() - 120_000, 'coordinator-emulator');
    const batchId = forgeH3(day);
    const lines: string[] = [];
    const report = await coordinatorEmulatorSeal(day, (l) => lines.push(l));

    expect(report.refused.map((r) => r.batchId)).toEqual([batchId]);
    expect(report.sealed?.txHash).toMatch(/^[0-9a-f]{64}$/);
    // Trip 1 lost its H3 batch, so a required gate stage has no batch signed by both sides.
    expect(report.sealed?.trips.map((t) => t.outcome)).toEqual(['Incomplete', 'Discrepancy', 'Incomplete']);
    expect(lines.at(-1)).toMatch(/^sealed on the emulator in [0-9a-f]{64}$/);
  });
});
