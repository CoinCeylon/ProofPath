import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  fromHex,
  gateOfferDigest,
  observedSet,
  parentMap,
  signGateOffer,
  signGateReturn,
  signStopOffer,
  signStopReturn,
  stopOfferDigest,
  verifyInclusion,
  type GateEvidence,
  type GateOffer,
  type GateReturn,
  type StopEvidence,
  type StopOffer,
  type StopReturn,
} from '@proofpath/protocol';
import { buildApp } from '../../../services/api/src/app.js';
import { aikenBinary, build } from './aiken.js';
import { coordinatorSeal, emulatorSealContext, loadCoordinatorDay } from './seal-run.js';

// The relayer against a real coordinator, end to end: a seeded coordinator
// (in memory) records a clean van day from the fixture phones, exports its
// signed day after the cutoff, the relayer loads that export over the
// coordinator's own HTTP routes, seals it on Lucid's emulator with the real
// trip-seal validator, and records each seal back on the coordinator. Then a
// guardian's receipts must check against the root that was actually sealed.

const ROOT = resolve(import.meta.dirname, '../../..');
const FIXTURES = resolve(ROOT, 'fixtures');
const API = 'http://coordinator.test';
const VAN = 'van-1';

interface KeyFile {
  actors: { actorId: string; publicKeyHex: string; secretKeyHex: string }[];
}
const keys = JSON.parse(readFileSync(resolve(FIXTURES, 'keys.json'), 'utf8')) as KeyFile;
const seed = JSON.parse(readFileSync(resolve(FIXTURES, 'seed.json'), 'utf8')) as {
  trips: { id: string; riders: { id: string; saltedRef: string }[] }[];
};
const TRIP = seed.trips[0]!.id;
const ref = (riderId: string) => seed.trips[0]!.riders.find((r) => r.id === riderId)!.saltedRef;
const key = (actorId: string) => {
  const a = keys.actors.find((x) => x.actorId === actorId)!;
  return { pub: a.publicKeyHex, secret: fromHex(a.secretKeyHex) };
};
const nonce = (n: number) => n.toString(16).padStart(2, '0').repeat(16);

type App = ReturnType<typeof buildApp>;

/** fetch, answered by the in-memory coordinator through its own routes. */
function coordinatorFetch(app: App): typeof fetch {
  return async (url, init) => {
    const u = new URL(String(url));
    const res = await app.inject({
      method: (init?.method ?? 'GET') as 'GET' | 'POST',
      url: u.pathname + u.search,
      headers: init?.headers as Record<string, string>,
      ...(init?.body !== undefined ? { payload: String(init.body) } : {}),
    });
    return new Response(res.body, { status: res.statusCode, headers: { 'content-type': 'application/json' } });
  };
}

function stop(p: {
  event: 'H1' | 'H4';
  stopId: string;
  giver: ReturnType<typeof key>;
  receiver: ReturnType<typeof key>;
  giverRole: StopOffer['giverRole'];
  receiverRole: StopOffer['receiverRole'];
  children: { childRef: string; priorReceipt: string | null }[];
  at: number;
  n: number;
}): StopEvidence {
  const offer: StopOffer = {
    event: p.event,
    tripId: TRIP,
    stopId: p.stopId,
    planVersion: 1,
    giverRole: p.giverRole,
    receiverRole: p.receiverRole,
    receiverKey: p.receiver.pub,
    children: p.children,
    attestation: 'two_device',
    nonce: nonce(p.n),
    issuedAt: p.at,
    expiresAt: p.at + 30_000,
  };
  const ret: StopReturn = { offerDigest: stopOfferDigest(offer), giverKey: p.giver.pub, capturedAt: p.at + 4_000 };
  return { offer, receiverSignature: signStopOffer(offer, p.receiver.secret), ret, giverSignature: signStopReturn(ret, p.giver.secret) };
}

function gate(p: {
  schoolId: string;
  phase: 'H2' | 'H3';
  giver: ReturnType<typeof key>;
  receiver: ReturnType<typeof key>;
  roster: string[];
  parents: Record<string, string>;
  at: number;
  n: number;
}): GateEvidence {
  const seen = observedSet(p.roster, p.roster);
  const parents = p.roster.map((c) => ({ childRef: c, parentReceipt: p.parents[c]! }));
  const offer: GateOffer = {
    scope: { tripId: TRIP, schoolId: p.schoolId, phase: p.phase, batchId: `${p.phase}-${p.schoolId}`, planVersion: 1 },
    giverRole: p.phase === 'H2' ? 'driver' : 'gate_staff',
    receiverRole: p.phase === 'H2' ? 'gate_staff' : 'driver',
    receiverKey: p.receiver.pub,
    ...seen,
    nonce: nonce(p.n),
    issuedAt: p.at,
    expiresAt: p.at + 30_000,
  };
  const ret: GateReturn = { offerDigest: gateOfferDigest(offer), giverKey: p.giver.pub, capturedAt: p.at + 4_000, ...seen, ...parentMap(parents) };
  return {
    offer,
    receiverSignature: signGateOffer(offer, p.receiver.secret),
    ret,
    giverSignature: signGateReturn(ret, p.giver.secret),
    roster: p.roster,
    receiverObserved: p.roster,
    giverObserved: p.roster,
    parents,
  };
}

/** H1, H2, H3 and H4 for all four children, each committed live through the coordinator's routes. */
async function playCleanDay(app: App, base: number, setNow: (t: number) => void): Promise<void> {
  const driver = key('driver-1');
  const [g1, g2, gateA, gateB] = [key('guardian-1'), key('guardian-2'), key('gate-a'), key('gate-b')];
  const families = [
    { guardian: g1, stopId: 'stop-1', school: 'school-a', staff: gateA, staffId: 'gate-a', kids: [ref('child-1'), ref('child-2')] },
    { guardian: g2, stopId: 'stop-2', school: 'school-b', staff: gateB, staffId: 'gate-b', kids: [ref('child-3'), ref('child-4')] },
  ];
  let n = 0x40;
  let at = base;
  const post = async (url: string, actor: string, payload: unknown) => {
    setNow(at + 6_000);
    const res = await app.inject({ method: 'POST', url, headers: { 'x-actor-id': actor }, payload: payload as object });
    if (res.statusCode >= 300) throw new Error(`${url} as ${actor}: ${res.statusCode} ${res.body}`);
    at += 60_000;
    return res.json() as { receipt: string; riderReceipts: Record<string, string> };
  };
  /** Each child's current receipt, by salted ref. */
  const last: Record<string, string> = {};
  const riderIdOf = (childRef: string) => seed.trips[0]!.riders.find((r) => r.saltedRef === childRef)!.id;

  for (const f of families) {
    const children = f.kids.map((c) => ({ childRef: c, priorReceipt: null }));
    const r = await post('/api/handovers', 'driver-1', stop({ event: 'H1', stopId: f.stopId, giver: f.guardian, receiver: driver, giverRole: 'guardian', receiverRole: 'driver', children, at, n: n++ }));
    for (const c of f.kids) last[c] = r.receipt;
  }
  for (const phase of ['H2', 'H3'] as const) {
    for (const f of families) {
      const [giver, receiver] = phase === 'H2' ? [driver, f.staff] : [f.staff, driver];
      const r = await post('/api/gate-claims', phase === 'H2' ? f.staffId : 'driver-1', gate({ schoolId: f.school, phase, giver, receiver, roster: f.kids, parents: { ...last }, at, n: n++ }));
      for (const c of f.kids) last[c] = r.riderReceipts[riderIdOf(c)]!;
    }
  }
  for (const f of families) {
    const children = f.kids.map((c) => ({ childRef: c, priorReceipt: last[c]! }));
    await post('/api/handovers', 'driver-1', stop({ event: 'H4', stopId: f.stopId, giver: driver, receiver: f.guardian, giverRole: 'driver', receiverRole: 'guardian', children, at, n: n++ }));
  }
}

describe.skipIf(!aikenBinary())('relayer against a seeded coordinator', () => {
  it('seals the clean day the coordinator exported as Complete, records it back, and its receipts check against the sealed root', async () => {
    build();
    const ctx = await emulatorSealContext();
    // The day ran in the hours before the emulator's now, so the seal can be made within a day of its cutoff.
    const base = ctx.now() - 3 * 3_600_000;
    let now = base;
    const app = buildApp({
      clock: () => now,
      watchdogIntervalMs: false,
      fixturesPath: resolve(FIXTURES, 'seed.json'),
      registryFixturePath: resolve(FIXTURES, 'registry.json'),
    });
    const fetchImpl = coordinatorFetch(app);

    await playCleanDay(app, base, (t) => {
      now = t;
    });

    // After the cutoff, the coordinator signs and exports the van's day.
    const cutoff = base + 3_600_000;
    now = cutoff + 60_000;
    const exported = await app.inject({
      method: 'POST',
      url: `/api/vans/${VAN}/manifest`,
      headers: { 'x-actor-id': 'reviewer-1' },
      payload: { dayStart: base - 60_000, cutoff },
    });
    expect(exported.statusCode).toBe(201);

    // The relayer loads it over HTTP, seals it on the emulator and records it back.
    const day = await loadCoordinatorDay({ vanId: VAN, apiUrl: API, actorId: 'reviewer-1', plan: ctx.plan, now: ctx.now(), fetchImpl });
    expect(day.signed.manifest.trips.map((t) => t.tripId)).toEqual([TRIP]);
    expect(day.evidence[0]?.batches).toHaveLength(4);

    const report = await coordinatorSeal(ctx, day, { submit: true, record: { apiUrl: API, actorId: 'reviewer-1' }, fetchImpl });
    expect(report.refused).toEqual([]);
    const build0 = report.prepared.builds[0]!;
    expect(build0.datum.outcome).toBe('Complete');
    expect(build0.datum.faults).toEqual([]);
    expect(build0.redeemer.batches).toHaveLength(4);

    const txHash = report.sealed?.txHash;
    expect(txHash).toMatch(/^[0-9a-f]{64}$/);
    const unit = ctx.seal.policyId + build0.redeemer.tripRef;
    const onChain = await ctx.lucid.utxosAtWithUnit(ctx.seal.address, unit);
    expect(onChain.map((u) => u.txHash)).toEqual([txHash]);

    // The coordinator recorded the seal, and its own view of the trip agrees with what was sealed.
    expect(report.recorded).toEqual([{ tripId: TRIP, txHash, error: null, differs: [] }]);
    const view = (
      await app.inject({ method: 'GET', url: `/api/trips/${TRIP}/seals`, headers: { 'x-actor-id': 'guardian-1' } })
    ).json() as {
      publishedSeal: { cardanoTxHash: string; cardanoUnit: string } | null;
      inclusionProofs: { receiptHash: string; index: number; treeSize: number; siblings: string[] }[];
    };
    expect(view.publishedSeal).toMatchObject({ cardanoTxHash: txHash, cardanoUnit: unit });

    // Guardian-1's receipts (and only theirs) check against the root sealed on chain, not one the coordinator sends.
    expect(view.inclusionProofs.length).toBeGreaterThan(0);
    const sealedRoot = fromHex(build0.datum.receiptsRoot);
    for (const p of view.inclusionProofs) {
      expect(verifyInclusion(fromHex(p.receiptHash), p.index, p.treeSize, p.siblings.map((s) => fromHex(s)), sealedRoot)).toBe(true);
    }
  });
});
