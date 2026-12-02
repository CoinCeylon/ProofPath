import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildTripSeal, checkDayManifest, type Registry } from '@proofpath/protocol';
import { PLAN_FILE, type PreprodPlan } from './plan.js';
import { rehearsalDay } from './rehearsal.js';

const plan = JSON.parse(readFileSync(PLAN_FILE, 'utf8')) as PreprodPlan;
const { registry } = JSON.parse(readFileSync(resolve(import.meta.dirname, '../../../fixtures/registry.json'), 'utf8')) as {
  registry: Registry;
};

describe('rehearsal day', () => {
  const cutoff = Date.parse('2026-12-02T12:00:00Z');
  const day = rehearsalDay(plan, { cutoff, label: 'test' });

  it('has a coordinator manifest that passes the after-cutoff check', () => {
    expect(checkDayManifest(day.signed, { coordinatorKey: plan.seal.coordinatorKeyHex, now: cutoff })).toEqual([]);
    expect(checkDayManifest(day.signed, { coordinatorKey: plan.seal.coordinatorKeyHex, now: cutoff - 1 })).toEqual(['before_cutoff']);
  });

  it('seals one trip with each outcome and refuses no batch', () => {
    const builds = day.evidence.map((e) => buildTripSeal(e, { dayStart: day.signed.manifest.dayStart, cutoff, registry }));
    expect(builds.flatMap((b) => b.refused)).toEqual([]);
    expect(builds.map((b) => b.datum.outcome)).toEqual(day.outcomes);
    expect(builds.map((b) => b.datum.faults)).toEqual([[], ['mismatch'], ['missing_required']]);
  });

  it('names each rehearsal’s trips apart, so seals never collide', () => {
    const other = rehearsalDay(plan, { cutoff, label: 'other' });
    const refs = [...day.signed.manifest.trips, ...other.signed.manifest.trips].map((t) => t.tripRef);
    expect(new Set(refs).size).toBe(6);
  });
});
