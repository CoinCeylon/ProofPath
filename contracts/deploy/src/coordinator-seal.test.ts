import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildTripSeal, type Registry } from '@proofpath/protocol';
import { aikenBinary, build } from './aiken.js';
import {
  describeBuilds,
  describeRecorded,
  parseDayExport,
  recordSeals,
  refusedForReview,
  type CoordinatorDay,
  type SealToRecord,
} from './coordinator-day.js';
import { PLAN_FILE, type PreprodPlan } from './plan.js';
import { rehearsalDay } from './rehearsal.js';
import { coordinatorEmulatorSeal, coordinatorSeal, emulatorSealContext } from './seal-run.js';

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

/** A stub coordinator: keeps every call, and answers each record with `answer(tripId)`. */
function stubCoordinator(answer: (tripId: string) => Response | Promise<Response>) {
  const calls: { url: string; headers: Record<string, string>; body: Record<string, string> }[] = [];
  const fetchImpl: typeof fetch = async (url, init) => {
    calls.push({ url: String(url), headers: init?.headers as Record<string, string>, body: JSON.parse(String(init?.body)) as Record<string, string> });
    const tripId = decodeURIComponent(String(url).split('/api/trips/')[1]?.split('/')[0] ?? '');
    return answer(tripId);
  };
  return { calls, fetchImpl };
}

describe('recording seals on the coordinator', () => {
  const day = exportedDay(Date.parse('2026-12-07T12:00:00Z'), 'record');
  const builds = day.evidence.map((e) =>
    buildTripSeal(e, { dayStart: day.signed.manifest.dayStart, cutoff: day.signed.manifest.cutoff, registry }),
  );
  const txHash = 'ab'.repeat(32);
  const seals: SealToRecord[] = builds.map((b, i) => ({
    tripId: day.signed.manifest.trips[i]?.tripId ?? '',
    txHash,
    policyId: plan.seal.policyId,
    address: plan.seal.address,
    unit: plan.seal.policyId + b.redeemer.tripRef,
    datum: b.datum,
  }));
  const echo = (s: SealToRecord, change: Record<string, unknown> = {}) =>
    new Response(JSON.stringify({ ok: true, seal: { ...s.datum, tripId: s.tripId, cardanoTxHash: s.txHash, ...change } }), { status: 201 });

  it('posts each trip as a reviewer and accepts a record that matches the seal', async () => {
    const { calls, fetchImpl } = stubCoordinator((tripId) => echo(seals.find((s) => s.tripId === tripId)!));
    const recorded = await recordSeals({ apiUrl: 'http://coordinator:8787/', actorId: 'reviewer-1' }, seals, fetchImpl);

    expect(recorded.map((r) => [r.error, r.differs])).toEqual([[null, []], [null, []], [null, []]]);
    expect(calls.map((c) => c.url)).toEqual(seals.map((s) => `http://coordinator:8787/api/trips/${s.tripId}/seals/record`));
    expect(calls[0]?.headers).toMatchObject({ 'x-actor-id': 'reviewer-1', 'x-role': 'reviewer' });
    expect(calls[0]?.body).toEqual({ cardanoTxHash: txHash, cardanoPolicyId: plan.seal.policyId, cardanoAddress: plan.seal.address, cardanoUnit: seals[0]?.unit });
    expect(describeRecorded(recorded)[0]).toBe(`  ${seals[0]?.tripId}: recorded on the coordinator (${txHash.slice(0, 16)}…)`);
  });

  it("says where the coordinator's view differs from what was sealed", async () => {
    const first = seals[0]!;
    const { fetchImpl } = stubCoordinator(() => echo(first, { receiptsRoot: '00'.repeat(32), outcome: 'Discrepancy', faults: ['mismatch'] }));
    const [r] = await recordSeals({ apiUrl: 'http://coordinator:8787', actorId: 'reviewer-1' }, [first], fetchImpl);
    expect(r?.differs).toEqual(['outcome (coordinator Discrepancy, sealed Complete)', 'faults', 'receipts root']);
    expect(describeRecorded([r!])[0]).toContain("the coordinator's view now differs from the seal in its outcome");
  });

  it('reports a refusal or an unreachable coordinator for each trip, and goes on with the rest', async () => {
    let n = 0;
    const { fetchImpl } = stubCoordinator((tripId) => {
      n += 1;
      if (n === 1) throw new TypeError('fetch failed');
      if (n === 2) return new Response(JSON.stringify({ error: 'reviewer_role_required', message: 'Only a reviewer/relayer operator may record' }), { status: 403 });
      return echo(seals.find((s) => s.tripId === tripId)!);
    });
    const recorded = await recordSeals({ apiUrl: 'http://coordinator:8787', actorId: 'driver-1' }, seals, fetchImpl);
    expect(recorded.map((r) => r.error)).toEqual(['could not reach the coordinator: fetch failed', 'Only a reviewer/relayer operator may record', null]);
    expect(describeRecorded(recorded)[1]).toBe(`  ${seals[1]?.tripId}: NOT recorded on the coordinator: Only a reviewer/relayer operator may record`);
  });
});

describe.skipIf(!aikenBinary())('sealing and recording a coordinator day on the emulator', () => {
  it('records every trip after the seal lands, and a second run records the same transaction again', async () => {
    build();
    const ctx = await emulatorSealContext();
    const day = exportedDay(ctx.now() - 120_000, 'coordinator-record');
    const { calls, fetchImpl } = stubCoordinator(() => new Response(JSON.stringify({ ok: true, seal: {} }), { status: 201 }));
    const record = { apiUrl: 'http://coordinator:8787', actorId: 'reviewer-1' };

    const first = await coordinatorSeal(ctx, day, { submit: true, record, fetchImpl });
    const txHash = first.sealed?.txHash;
    expect(txHash).toMatch(/^[0-9a-f]{64}$/);
    expect(first.recorded.map((r) => [r.tripId, r.txHash, r.error])).toEqual(day.signed.manifest.trips.map((t) => [t.tripId, txHash, null]));
    expect(calls.map((c) => c.body.cardanoUnit)).toEqual(first.prepared.builds.map((b) => ctx.seal.policyId + b.redeemer.tripRef));

    // Recording failed or not, running again seals nothing twice and records the same transaction.
    const again = await coordinatorSeal(ctx, day, { submit: true, record, fetchImpl });
    expect(again.sealed?.txHash).toBeNull();
    expect(again.recorded.map((r) => r.txHash)).toEqual([txHash, txHash, txHash]);
    expect(calls).toHaveLength(6);
  });

  it('records nothing for a check, or for an emulator dry run', async () => {
    build();
    const ctx = await emulatorSealContext();
    const day = exportedDay(ctx.now() - 120_000, 'coordinator-check');
    const { calls, fetchImpl } = stubCoordinator(() => new Response('{}', { status: 201 }));
    const check = await coordinatorSeal(ctx, day, { submit: false, record: { apiUrl: 'http://x', actorId: 'reviewer-1' }, fetchImpl });
    expect(check.sealed).toBeNull();
    expect(check.recorded).toEqual([]);
    expect(calls).toEqual([]);
    expect((await coordinatorEmulatorSeal(day)).recorded).toEqual([]);
  });
});
