import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkCoordinatorDay, fetchDayExport, parseDayExport, type CoordinatorDay } from './coordinator-day.js';
import { PLAN_FILE, type PreprodPlan } from './plan.js';
import { rehearsalDay } from './rehearsal.js';
import { loadCoordinatorDay } from './seal-run.js';

const plan = JSON.parse(readFileSync(PLAN_FILE, 'utf8')) as PreprodPlan;
const cutoff = Date.parse('2026-12-06T12:00:00Z');
const coordinatorKey = plan.seal.coordinatorKeyHex;

/** A signed day as the coordinator's export route sends it: through JSON, with its extra fields. */
function exported(): unknown {
  const day = rehearsalDay(plan, { cutoff, label: 'export' });
  return JSON.parse(
    JSON.stringify({ ok: true, manifestDigest: 'ignored', vanId: 'van-1', signed: day.signed, evidence: day.evidence }),
  ) as unknown;
}

const check = (day: CoordinatorDay, o: Partial<{ vanId: string; now: number }> = {}) =>
  checkCoordinatorDay(day, { vanId: o.vanId ?? 'van-1', coordinatorKey, now: o.now ?? cutoff });

describe('coordinator day export', () => {
  it('accepts a signed day for the right van after its cutoff', () => {
    expect(check(parseDayExport(exported()))).toEqual([]);
  });

  it('refuses a day for another van or before the cutoff', () => {
    const day = parseDayExport(exported());
    expect(check(day, { vanId: 'van-2' })).toEqual(['wrong_van']);
    expect(check(day, { now: cutoff - 1 })).toEqual(['before_cutoff']);
  });

  it('refuses a manifest changed after the coordinator signed it', () => {
    const day = parseDayExport(exported());
    const trip = day.signed.manifest.trips[0];
    if (!trip) throw new Error('no trip');
    trip.gates = trip.gates.slice(1);
    day.evidence[0] = { ...day.evidence[0]!, trip };
    expect(check(day)).toEqual(['signature_invalid']);
  });

  it('refuses evidence that does not follow the manifest trips', () => {
    const swapped = parseDayExport(exported());
    swapped.evidence.reverse();
    expect(check(swapped)).toEqual(['evidence_out_of_order']);

    const short = parseDayExport(exported());
    short.evidence.pop();
    expect(check(short)).toEqual(['evidence_count']);
  });

  it('refuses a body that is not a day export', () => {
    expect(() => parseDayExport(null)).toThrow('not a JSON object');
    expect(() => parseDayExport({ evidence: [] })).toThrow('no signed manifest');
    expect(() => parseDayExport({ signed: (exported() as { signed: unknown }).signed })).toThrow('no evidence');
  });

  it('fetches the latest export from the coordinator as a reviewer', async () => {
    const calls: { url: string; headers: Record<string, string> }[] = [];
    const ok: typeof fetch = async (url, init) => {
      calls.push({ url: String(url), headers: init?.headers as Record<string, string> });
      return new Response(JSON.stringify(exported()), { status: 200 });
    };
    const day = await fetchDayExport({ apiUrl: 'http://coordinator:8787/', vanId: 'van-1', actorId: 'reviewer-1' }, ok);
    expect(calls).toEqual([
      { url: 'http://coordinator:8787/api/vans/van-1/manifest', headers: { 'x-actor-id': 'reviewer-1', 'x-role': 'reviewer' } },
    ]);
    expect(day.signed.manifest.trips).toHaveLength(3);

    const missing: typeof fetch = async () =>
      new Response(JSON.stringify({ error: 'manifest_not_found', message: 'No day manifest exported for van van-1' }), { status: 404 });
    await expect(fetchDayExport({ apiUrl: 'http://coordinator:8787', vanId: 'van-1', actorId: 'reviewer-1' }, missing)).rejects.toThrow(
      'No day manifest exported for van van-1 (export the day first',
    );

    const down: typeof fetch = async () => {
      throw new TypeError('fetch failed');
    };
    await expect(fetchDayExport({ apiUrl: 'http://coordinator:8787', vanId: 'van-1', actorId: 'reviewer-1' }, down)).rejects.toThrow(
      'could not reach the coordinator',
    );
  });

  it('loads a saved export and lists every reason it cannot be sealed', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'proofpath-day-'));
    const file = join(dir, 'van-1.json');
    writeFileSync(file, JSON.stringify(exported()));
    const base = { vanId: 'van-1', dayFile: file, apiUrl: 'unused', actorId: 'reviewer-1', plan, now: cutoff };

    const lines: string[] = [];
    const day = await loadCoordinatorDay(base, (l) => lines.push(l));
    expect(day.evidence).toHaveLength(3);
    expect(lines[0]).toContain('3 trips');

    const otherKey = { ...plan, seal: { ...plan.seal, coordinatorKeyHex: '00'.repeat(32) } };
    await expect(loadCoordinatorDay({ ...base, vanId: 'van-2', plan: otherKey })).rejects.toThrow(
      /different coordinator key.*\(wrong_coordinator\)[\s\S]*different van \(wrong_van\)/,
    );
  });
});
