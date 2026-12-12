import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  buildTripSeal,
  checkCollectorBinding,
  checkDayManifest,
  collectorBindingDigest,
  fromHex,
  gateOfferDigest,
  generateKeyPair,
  observedSet,
  parentMap,
  planEditsRoot,
  signCollectorApproval,
  signCollectorBinding,
  signGateOffer,
  signGateReturn,
  signRelease,
  signStopOffer,
  signStopReturn,
  stopOfferDigest,
  toHex,
  verifyInclusion,
  type CollectorBinding,
  type GateEvidence,
  type GateOffer,
  type GateReturn,
  type ReleaseStatement,
  type SignedDayManifest,
  type StopEvidence,
  type StopOffer,
  type StopReturn,
  type TripDayEvidence,
} from '@proofpath/protocol';
import { createDefaultSmsDispatcher } from './alerts.js';
import { buildApp } from './app.js';
import { loadStagingConfig } from './config.js';
import type { CoordinatorPassProofPort, PickupSpendRequest, VerifiedPassProofView } from './passes.js';
import type { SyncOfflineQueueResult } from './replay.js';
import type { TripSealAuditView } from './seals.js';
import { loadRegistryDataset } from './seed.js';
import {
  signBulkScheduleEdit,
  signInviteClaim,
  signPassApproval,
  signPlanEdit,
  signRouteClose,
  signSmsFallbackConfirm,
  signSmsFallbackRequest,
} from './signed-actions.js';
import {
  type ChildPlanRead,
  type CustodyAlert,
  type CustodyCase,
} from './store.js';

interface KeyFixture {
  actors: { actorId: string; role: string; publicKeyHex: string; secretKeyHex: string }[];
  devices: { deviceId: string; role: string; publicKeyHex: string; secretKeyHex: string }[];
  coordinator: { coordinatorId: string; publicKeyHex: string; secretKeyHex: string };
}

const fixturesDir = resolve(import.meta.dirname, '../../../fixtures');
const deployDir = resolve(import.meta.dirname, '../../../contracts/deploy');
const keyFixture = JSON.parse(readFileSync(resolve(fixturesDir, 'keys.json'), 'utf8')) as KeyFixture;
const seedFixture = JSON.parse(readFileSync(resolve(fixturesDir, 'seed.json'), 'utf8')) as {
  trips: { id: string; riders: { id: string; saltedRef: string; schoolId: string }[] }[];
};

const TRIP_ID = seedFixture.trips[0]!.id; // 'trip-demo-1'

function actorKey(actorId: string) {
  const entry = keyFixture.actors.find((a) => a.actorId === actorId);
  if (entry) {
    return { publicKeyHex: entry.publicKeyHex, secretKey: fromHex(entry.secretKeyHex) };
  }
  const dev = keyFixture.devices.find((d) => d.deviceId === actorId);
  if (dev) {
    return { publicKeyHex: dev.publicKeyHex, secretKey: fromHex(dev.secretKeyHex) };
  }
  throw new Error(`Missing fixture key for ${actorId}`);
}

function childRefOf(riderId: string): string {
  const rider = seedFixture.trips[0]?.riders.find((r) => r.id === riderId);
  if (!rider) throw new Error(`Missing rider ${riderId}`);
  return rider.saltedRef;
}

const BASE_TIME = 1795656600000; // Inside demo day (2026-11-26, within driver-sub-1 day credential window)
const DAY_START = BASE_TIME - 60_000;
// In fixtures/seed.json: school-a has [child-1, child-2] (guardian-1), school-b has [child-3, child-4] (guardian-2)
const SCHOOL_A_ROSTER = [childRefOf('child-1'), childRefOf('child-2')];
const SCHOOL_B_ROSTER = [childRefOf('child-3'), childRefOf('child-4')];

function makeNonce(seedByte: number): string {
  return seedByte.toString(16).padStart(2, '0').repeat(16);
}

function makeStopEvidence(params: {
  event: StopOffer['event'];
  stopId: string;
  planVersion?: number;
  giverRole: StopOffer['giverRole'];
  receiverRole: StopOffer['receiverRole'];
  giverSecretKey: Uint8Array;
  giverPublicKey: string;
  receiverSecretKey: Uint8Array;
  receiverPublicKey: string;
  children: { childRef: string; priorReceipt: string | null }[];
  issuedAt: number;
  expiresAt?: number;
  capturedAt?: number;
  nonceByte: number;
}): StopEvidence {
  const offer: StopOffer = {
    event: params.event,
    tripId: TRIP_ID,
    stopId: params.stopId,
    planVersion: params.planVersion ?? 1,
    giverRole: params.giverRole,
    receiverRole: params.receiverRole,
    receiverKey: params.receiverPublicKey,
    children: params.children,
    attestation: 'two_device',
    nonce: makeNonce(params.nonceByte),
    issuedAt: params.issuedAt,
    expiresAt: params.expiresAt ?? params.issuedAt + 30_000,
  };
  const receiverSignature = signStopOffer(offer, params.receiverSecretKey);
  const ret: StopReturn = {
    offerDigest: stopOfferDigest(offer),
    giverKey: params.giverPublicKey,
    capturedAt: params.capturedAt ?? params.issuedAt + 5_000,
  };
  const giverSignature = signStopReturn(ret, params.giverSecretKey);
  return { offer, receiverSignature, ret, giverSignature };
}

function makeGateEvidence(params: {
  schoolId: string;
  phase: 'H2' | 'H3';
  batchId: string;
  planVersion?: number;
  roster: string[];
  receiverObserved: string[];
  giverObserved: string[];
  parents: { childRef: string; parentReceipt: string }[];
  giverSecretKey: Uint8Array;
  giverPublicKey: string;
  receiverSecretKey: Uint8Array;
  receiverPublicKey: string;
  issuedAt: number;
  expiresAt?: number;
  capturedAt?: number;
  nonceByte: number;
}): GateEvidence {
  const giverRole = params.phase === 'H2' ? 'driver' : 'gate_staff';
  const receiverRole = params.phase === 'H2' ? 'gate_staff' : 'driver';
  const rSet = observedSet(params.roster, params.receiverObserved);
  const gSet = observedSet(params.roster, params.giverObserved);
  const pMap = parentMap(params.parents);

  const offer: GateOffer = {
    scope: {
      tripId: TRIP_ID,
      schoolId: params.schoolId,
      phase: params.phase,
      batchId: params.batchId,
      planVersion: params.planVersion ?? 1,
    },
    giverRole,
    receiverRole,
    receiverKey: params.receiverPublicKey,
    rosterSize: rSet.rosterSize,
    observedCount: rSet.observedCount,
    observedRoot: rSet.observedRoot,
    nonce: makeNonce(params.nonceByte),
    issuedAt: params.issuedAt,
    expiresAt: params.expiresAt ?? params.issuedAt + 30_000,
  };
  const receiverSignature = signGateOffer(offer, params.receiverSecretKey);
  const ret: GateReturn = {
    offerDigest: gateOfferDigest(offer),
    giverKey: params.giverPublicKey,
    capturedAt: params.capturedAt ?? params.issuedAt + 5_000,
    rosterSize: gSet.rosterSize,
    observedCount: gSet.observedCount,
    observedRoot: gSet.observedRoot,
    parentCount: pMap.parentCount,
    parentMapRoot: pMap.parentMapRoot,
  };
  const giverSignature = signGateReturn(ret, params.giverSecretKey);
  return {
    offer,
    receiverSignature,
    ret,
    giverSignature,
    roster: params.roster,
    receiverObserved: params.receiverObserved,
    giverObserved: params.giverObserved,
    parents: params.parents,
  };
}

class MockPassProofPort implements CoordinatorPassProofPort {
  readonly mode = 'local_adapter' as const;
  readonly views = new Map<string, VerifiedPassProofView>();
  readonly submittedSpends: PickupSpendRequest[] = [];

  registerPass(input: {
    binding: CollectorBinding;
    collectorSignature: string;
    guardianKey: string;
    guardianSignature: string;
  }) {
    const errors = checkCollectorBinding(
      input.binding,
      input.collectorSignature,
      input.guardianKey,
      input.guardianSignature,
    );
    if (errors.length > 0) {
      return { ok: false as const, statusCode: 401 as const, error: errors[0]!, message: errors.join(', ') };
    }
    const passId = collectorBindingDigest(input.binding);
    const view: VerifiedPassProofView = {
      passId,
      status: 'pending',
      mode: 'local_adapter',
      tripId: input.binding.tripId,
      planVersion: input.binding.planVersion,
      stopId: input.binding.stopId,
      childRefs: [...input.binding.childRefs],
      collectorKey: input.binding.collectorKey,
      tag: null,
      proofDigest: null,
      spendTxIds: [],
    };
    this.views.set(passId, view);
    return { ok: true as const, pass: view };
  }

  markReadyInService(passId: string, tag: string, proofDigest: string) {
    const view = this.views.get(passId);
    if (!view) throw new Error(`Unknown pass ${passId}`);
    view.status = 'ready';
    view.tag = tag;
    view.proofDigest = proofDigest;
  }

  async acceptWitness() {
    return {
      ok: false as const,
      statusCode: 400 as const,
      error: 'not_implemented_in_mock',
      message: 'Use markReadyInService() in MockPassProofPort',
    };
  }

  status(passId: string) {
    return this.views.get(passId) ?? null;
  }

  async submitSpend(req: PickupSpendRequest) {
    this.submittedSpends.push(req);
    for (const [k, v] of this.views.entries()) {
      if (v.tag === req.tag) {
        const updated: VerifiedPassProofView = {
          ...v,
          status: 'used',
          spendTxIds: [...(v.spendTxIds ?? []), 'a'.repeat(64)],
        };
        this.views.set(k, updated);
        return { ok: true as const, pass: updated, idempotencyKey: `${k}:${req.tag}` };
      }
    }
    return { ok: true as const, pass: { passId: req.tag, status: 'used', spendTxIds: ['a'.repeat(64)] }, idempotencyKey: req.tag };
  }
}

// ============================================================================
// 1. Capture-time validation & clock-skew flagging
// ============================================================================

describe('28 Nov — Capture-time validation & clock-skew flagging', () => {
  it('preserves strict 30s live expiry on /api/handovers, accepts valid offline pairs on /api/sync, rejects outside-window captures, flags clock skew for review, and blocks collector bypass on /api/sync', async () => {
    const now = BASE_TIME + 40 * 60_000; // Sync happens 40 minutes after morning pickup
    const app = buildApp({
      clock: () => now,
      watchdogIntervalMs: false,
      fixturesPath: resolve(fixturesDir, 'seed.json'),
      registryFixturePath: resolve(fixturesDir, 'registry.json'),
    });

    const driver = actorKey('driver-1');
    const g1 = actorKey('guardian-1');
    const g2 = actorKey('guardian-2');
    const collector = actorKey('collector-1');

    // Valid pair captured 40 minutes ago inside its 30s offer window
    const offlineH1 = makeStopEvidence({
      event: 'H1',
      stopId: 'stop-1',
      giverRole: 'guardian',
      receiverRole: 'driver',
      giverSecretKey: g1.secretKey,
      giverPublicKey: g1.publicKeyHex,
      receiverSecretKey: driver.secretKey,
      receiverPublicKey: driver.publicKeyHex,
      children: [
        { childRef: childRefOf('child-1'), priorReceipt: null },
        { childRef: childRefOf('child-2'), priorReceipt: null },
      ],
      issuedAt: BASE_TIME,
      expiresAt: BASE_TIME + 30_000,
      capturedAt: BASE_TIME + 8_000,
      nonceByte: 0x11,
    });

    // 1. Live /api/handovers MUST still reject expired offers
    const liveRes = await app.inject({
      method: 'POST',
      url: '/api/handovers',
      headers: { 'x-actor-id': 'driver-1' },
      payload: offlineH1,
    });
    expect(liveRes.statusCode).toBe(400);
    expect(liveRes.json().error).toBe('expired_offer');

    // 2. Pair signed OUTSIDE its 30s offer window MUST be rejected even on /api/sync
    const badWindow = makeStopEvidence({
      event: 'H1',
      stopId: 'stop-2',
      giverRole: 'guardian',
      receiverRole: 'driver',
      giverSecretKey: g2.secretKey,
      giverPublicKey: g2.publicKeyHex,
      receiverSecretKey: driver.secretKey,
      receiverPublicKey: driver.publicKeyHex,
      children: [{ childRef: childRefOf('child-3'), priorReceipt: null }],
      issuedAt: BASE_TIME,
      expiresAt: BASE_TIME + 30_000,
      capturedAt: BASE_TIME + 45_000, // outside 30s window
      nonceByte: 0x12,
    });

    // 3. Collector pickup attempt through /api/sync MUST be refused (no bypass of /api/passes/redeem)
    const collectorBypass = makeStopEvidence({
      event: 'H4',
      stopId: 'home:stop-1',
      giverRole: 'driver',
      receiverRole: 'collector',
      giverSecretKey: driver.secretKey,
      giverPublicKey: driver.publicKeyHex,
      receiverSecretKey: collector.secretKey,
      receiverPublicKey: collector.publicKeyHex,
      children: [{ childRef: childRefOf('child-1'), priorReceipt: 'b'.repeat(64) }],
      issuedAt: BASE_TIME + 60_000,
      capturedAt: BASE_TIME + 65_000,
      nonceByte: 0x13,
    });

    // 4. Valid pair with skewed device clock (+5 minutes ahead of coordinator) -> accepted & flagged for review
    const syncRes = await app.inject({
      method: 'POST',
      url: '/api/sync',
      headers: { 'x-actor-id': 'driver-1' },
      payload: {
        deviceClockMs: now + 5 * 60_000,
        items: [
          { clientItemId: 'h1-ok-skew', kind: 'stop', evidence: offlineH1 },
          { clientItemId: 'h1-bad-window', kind: 'stop', evidence: badWindow },
          { clientItemId: 'h4-collector-bypass', kind: 'stop', evidence: collectorBypass },
        ],
      },
    });
    expect(syncRes.statusCode).toBe(200);
    const body = syncRes.json() as SyncOfflineQueueResult;
    expect(body.flaggedForReview).toBe(true);
    expect(body.deviceClockSkewMs).toBe(5 * 60_000);

    expect(body.results[0]!.status).toBe('committed');
    expect(body.results[0]!.flaggedForReview).toBe(true);
    expect(body.results[0]!.clockFlags).toContain('device_clock_skew');
    expect(body.results[0]!.reviewCaseIds.length).toBe(2);

    expect(body.results[1]!.status).toBe('rejected');
    expect(body.results[1]!.error).toBe('capture_outside_offer_window');

    expect(body.results[2]!.status).toBe('rejected');
    expect(body.results[2]!.error).toBe('collector_redemption_required');

    // Verify clock_skew cases are open in reviewer cases queue
    const casesRes = await app.inject({
      method: 'GET',
      url: `/api/trips/${TRIP_ID}/cases`,
      headers: { 'x-actor-id': 'reviewer-1' },
    });
    const cases = casesRes.json().cases as CustodyCase[];
    expect(cases.filter((c) => c.kind === 'clock_skew').length).toBe(2);

    await app.close();
  });
});

// ============================================================================
// 2. Dependency Replay — Exact Merge Gate Scenarios (H2, H3, Exact Driver, Cascade)
// ============================================================================

describe('28 Nov — Merge Gate Dependency Replay (H2, H3 & reversed batch cascade)', () => {
  it('Merge Gate H2: queues H2, sends exact H1 twice -> exactly ONE transfer; separate trip different H1 leaves H2 unresolved', async () => {
    const now = BASE_TIME + 15 * 60_000;
    const driver = actorKey('driver-1');
    const g1 = actorKey('guardian-1');
    const gateA = actorKey('gate-a');

    // Separate H1 for child-1 and child-2 so we can test partial resolution cleanly
    const h1Child1 = makeStopEvidence({
      event: 'H1',
      stopId: 'stop-1',
      giverRole: 'guardian',
      receiverRole: 'driver',
      giverSecretKey: g1.secretKey,
      giverPublicKey: g1.publicKeyHex,
      receiverSecretKey: driver.secretKey,
      receiverPublicKey: driver.publicKeyHex,
      children: [{ childRef: childRefOf('child-1'), priorReceipt: null }],
      issuedAt: BASE_TIME,
      capturedAt: BASE_TIME + 5_000,
      nonceByte: 0x21,
    });
    const h1Child2 = makeStopEvidence({
      event: 'H1',
      stopId: 'stop-1',
      giverRole: 'guardian',
      receiverRole: 'driver',
      giverSecretKey: g1.secretKey,
      giverPublicKey: g1.publicKeyHex,
      receiverSecretKey: driver.secretKey,
      receiverPublicKey: driver.publicKeyHex,
      children: [{ childRef: childRefOf('child-2'), priorReceipt: null }],
      issuedAt: BASE_TIME + 40_000,
      capturedAt: BASE_TIME + 45_000,
      nonceByte: 0x22,
    });

    // Probe exact receipts
    const probe = buildApp({
      clock: () => now,
      watchdogIntervalMs: false,
      fixturesPath: resolve(fixturesDir, 'seed.json'),
      registryFixturePath: resolve(fixturesDir, 'registry.json'),
    });
    const probeSync = (
      await probe.inject({
        method: 'POST',
        url: '/api/sync',
        headers: { 'x-actor-id': 'driver-1' },
        payload: {
          items: [
            { kind: 'stop', evidence: h1Child1 },
            { kind: 'stop', evidence: h1Child2 },
          ],
        },
      })
    ).json() as SyncOfflineQueueResult;
    const h1c1Receipt = probeSync.results[0]!.receipt!;
    const h1c2Receipt = probeSync.results[1]!.receipt!;
    await probe.close();

    const h2SchoolA = makeGateEvidence({
      schoolId: 'school-a',
      phase: 'H2',
      batchId: 'batch-h2-a-1',
      roster: SCHOOL_A_ROSTER,
      receiverObserved: SCHOOL_A_ROSTER,
      giverObserved: SCHOOL_A_ROSTER,
      parents: [
        { childRef: childRefOf('child-1'), parentReceipt: h1c1Receipt },
        { childRef: childRefOf('child-2'), parentReceipt: h1c2Receipt },
      ],
      giverSecretKey: driver.secretKey,
      giverPublicKey: driver.publicKeyHex,
      receiverSecretKey: gateA.secretKey,
      receiverPublicKey: gateA.publicKeyHex,
      issuedAt: BASE_TIME + 300_000,
      capturedAt: BASE_TIME + 306_000,
      nonceByte: 0x23,
    });

    // Trip A: queue H2 FIRST -> send exact H1 twice -> ONE transfer to school
    const appA = buildApp({
      clock: () => now,
      watchdogIntervalMs: false,
      fixturesPath: resolve(fixturesDir, 'seed.json'),
      registryFixturePath: resolve(fixturesDir, 'registry.json'),
    });

    const qH2 = await appA.inject({
      method: 'POST',
      url: '/api/sync',
      headers: { 'x-actor-id': 'gate-a' },
      payload: { items: [{ clientItemId: 'h2-early', kind: 'gate', evidence: h2SchoolA }] },
    });
    expect(qH2.statusCode).toBe(200);
    const qH2Body = qH2.json() as SyncOfflineQueueResult;
    expect(qH2Body.results[0]!.status).toBe('buffered');
    expect(qH2Body.results[0]!.pendingParentRiderIds).toEqual(
      expect.arrayContaining(['child-1', 'child-2']),
    );

    // Guardian-1 sees child-1 & child-2 pending; guardian-2 sees NOTHING from school-a!
    const g1Pending = await appA.inject({
      method: 'GET',
      url: `/api/sync/pending?tripId=${TRIP_ID}`,
      headers: { 'x-actor-id': 'guardian-1' },
    });
    expect(g1Pending.json().pendingGateParents.map((p: { riderId: string }) => p.riderId).sort()).toEqual([
      'child-1',
      'child-2',
    ]);
    const g2Pending = await appA.inject({
      method: 'GET',
      url: `/api/sync/pending?tripId=${TRIP_ID}`,
      headers: { 'x-actor-id': 'guardian-2' },
    });
    expect(g2Pending.json().pendingGateParents).toEqual([]);

    // Send exact h1Child1 TWICE
    const sendH1First = await appA.inject({
      method: 'POST',
      url: '/api/sync',
      headers: { 'x-actor-id': 'driver-1' },
      payload: { items: [{ clientItemId: 'h1-1', kind: 'stop', evidence: h1Child1 }] },
    });
    expect(sendH1First.json().results[0].status).toBe('committed');

    const sendH1Second = await appA.inject({
      method: 'POST',
      url: '/api/sync',
      headers: { 'x-actor-id': 'driver-1' },
      payload: { items: [{ clientItemId: 'h1-2', kind: 'stop', evidence: h1Child1 }] },
    });
    expect(sendH1Second.json().results[0].status).toBe('idempotent_replay');

    // child-1 moved to school ONCE, while child-2 still awaits h1Child2
    const plansA = (
      await appA.inject({
        method: 'GET',
        url: `/api/trips/${TRIP_ID}/plans`,
        headers: { 'x-actor-id': 'reviewer-1' },
      })
    ).json().plans as ChildPlanRead[];
    const c1 = plansA.find((p) => p.riderId === 'child-1')!;
    const c2 = plansA.find((p) => p.riderId === 'child-2')!;
    expect(c1.currentHolder).toBe('school');
    expect(c1.witnessAccounts.filter((w) => w.event === 'H2').length).toBe(1);
    expect(c1.pendingGateBatches.length).toBe(0);
    expect(c2.currentHolder).toBe('guardian');
    expect(c2.pendingGateBatches.length).toBe(1);
    await appA.close();

    // Trip B (separate trip): queue H2 expecting h1Child1, then send a DIFFERENT H1 -> H2 stays UNRESOLVED + parent_conflict case
    const appB = buildApp({
      clock: () => now,
      watchdogIntervalMs: false,
      fixturesPath: resolve(fixturesDir, 'seed.json'),
      registryFixturePath: resolve(fixturesDir, 'registry.json'),
    });

    await appB.inject({
      method: 'POST',
      url: '/api/sync',
      headers: { 'x-actor-id': 'gate-a' },
      payload: { items: [{ kind: 'gate', evidence: h2SchoolA }] },
    });

    const differentH1 = makeStopEvidence({
      event: 'H1',
      stopId: 'stop-1',
      giverRole: 'guardian',
      receiverRole: 'driver',
      giverSecretKey: g1.secretKey,
      giverPublicKey: g1.publicKeyHex,
      receiverSecretKey: driver.secretKey,
      receiverPublicKey: driver.publicKeyHex,
      children: [{ childRef: childRefOf('child-1'), priorReceipt: null }],
      issuedAt: BASE_TIME + 1_000,
      capturedAt: BASE_TIME + 6_000,
      nonceByte: 0x99, // different H1 receipt!
    });

    await appB.inject({
      method: 'POST',
      url: '/api/sync',
      headers: { 'x-actor-id': 'driver-1' },
      payload: { items: [{ kind: 'stop', evidence: differentH1 }] },
    });

    const plansB = (
      await appB.inject({
        method: 'GET',
        url: `/api/trips/${TRIP_ID}/plans`,
        headers: { 'x-actor-id': 'reviewer-1' },
      })
    ).json().plans as ChildPlanRead[];
    const bC1 = plansB.find((p) => p.riderId === 'child-1')!;
    expect(bC1.currentHolder).toBe('driver'); // NOT promoted to school!
    expect(bC1.pendingGateBatches.length).toBe(1); // H2 remains unresolved
    expect(bC1.openCases.some((c) => c.kind === 'parent_conflict')).toBe(true);
    await appB.close();
  });

  it('Merge Gate H3: queues H3 (school as giver), sends exact H2 twice -> ONE transfer; separate trip different H2 leaves H3 unresolved; reversed [H4,H3,H2,H1] batch replays completely', async () => {
    const now = BASE_TIME + 6 * 60 * 60_000;
    const driver = actorKey('driver-1');
    const g2 = actorKey('guardian-2');
    const gateB = actorKey('gate-b');

    // Probe receipts cleanly for school-b (child-3 & child-4)
    const probe = buildApp({
      clock: () => now,
      watchdogIntervalMs: false,
      fixturesPath: resolve(fixturesDir, 'seed.json'),
      registryFixturePath: resolve(fixturesDir, 'registry.json'),
    });

    const h1b = makeStopEvidence({
      event: 'H1',
      stopId: 'stop-2',
      giverRole: 'guardian',
      receiverRole: 'driver',
      giverSecretKey: g2.secretKey,
      giverPublicKey: g2.publicKeyHex,
      receiverSecretKey: driver.secretKey,
      receiverPublicKey: driver.publicKeyHex,
      children: [
        { childRef: childRefOf('child-3'), priorReceipt: null },
        { childRef: childRefOf('child-4'), priorReceipt: null },
      ],
      issuedAt: BASE_TIME,
      capturedAt: BASE_TIME + 5_000,
      nonceByte: 0x31,
    });
    const h1Receipt = (
      await probe.inject({
        method: 'POST',
        url: '/api/sync',
        headers: { 'x-actor-id': 'driver-1' },
        payload: { items: [{ kind: 'stop', evidence: h1b }] },
      })
    ).json().results[0].receipt as string;

    const h2b = makeGateEvidence({
      schoolId: 'school-b',
      phase: 'H2',
      batchId: 'batch-h2-b-1',
      roster: SCHOOL_B_ROSTER,
      receiverObserved: SCHOOL_B_ROSTER,
      giverObserved: SCHOOL_B_ROSTER,
      parents: [
        { childRef: childRefOf('child-3'), parentReceipt: h1Receipt },
        { childRef: childRefOf('child-4'), parentReceipt: h1Receipt },
      ],
      giverSecretKey: driver.secretKey,
      giverPublicKey: driver.publicKeyHex,
      receiverSecretKey: gateB.secretKey,
      receiverPublicKey: gateB.publicKeyHex,
      issuedAt: BASE_TIME + 600_000,
      capturedAt: BASE_TIME + 605_000,
      nonceByte: 0x32,
    });
    const h2ProbeRes = await probe.inject({
      method: 'POST',
      url: '/api/sync',
      headers: { 'x-actor-id': 'gate-b' },
      payload: { items: [{ kind: 'gate', evidence: h2b }] },
    });
    expect(h2ProbeRes.json().results[0].status).toBe('committed');
    const plansAfterH2 = (
      await probe.inject({
        method: 'GET',
        url: `/api/trips/${TRIP_ID}/plans`,
        headers: { 'x-actor-id': 'reviewer-1' },
      })
    ).json().plans as ChildPlanRead[];
    const h2c3Receipt = plansAfterH2.find((p) => p.riderId === 'child-3')!.lastReceiptHash!;
    const h2c4Receipt = plansAfterH2.find((p) => p.riderId === 'child-4')!.lastReceiptHash!;

    const h3b = makeGateEvidence({
      schoolId: 'school-b',
      phase: 'H3',
      batchId: 'batch-h3-b-1',
      roster: SCHOOL_B_ROSTER,
      receiverObserved: SCHOOL_B_ROSTER,
      giverObserved: SCHOOL_B_ROSTER,
      parents: [
        { childRef: childRefOf('child-3'), parentReceipt: h2c3Receipt },
        { childRef: childRefOf('child-4'), parentReceipt: h2c4Receipt },
      ],
      giverSecretKey: gateB.secretKey,
      giverPublicKey: gateB.publicKeyHex,
      receiverSecretKey: driver.secretKey,
      receiverPublicKey: driver.publicKeyHex,
      issuedAt: BASE_TIME + 3_600_000,
      capturedAt: BASE_TIME + 3_605_000,
      nonceByte: 0x33,
    });
    await probe.inject({
      method: 'POST',
      url: '/api/sync',
      headers: { 'x-actor-id': 'driver-1' },
      payload: { items: [{ kind: 'gate', evidence: h3b }] },
    });
    const plansAfterH3 = (
      await probe.inject({
        method: 'GET',
        url: `/api/trips/${TRIP_ID}/plans`,
        headers: { 'x-actor-id': 'reviewer-1' },
      })
    ).json().plans as ChildPlanRead[];
    const h3c3Receipt = plansAfterH3.find((p) => p.riderId === 'child-3')!.lastReceiptHash!;
    const h3c4Receipt = plansAfterH3.find((p) => p.riderId === 'child-4')!.lastReceiptHash!;

    const h4b = makeStopEvidence({
      event: 'H4',
      stopId: 'stop-2',
      giverRole: 'driver',
      receiverRole: 'guardian',
      giverSecretKey: driver.secretKey,
      giverPublicKey: driver.publicKeyHex,
      receiverSecretKey: g2.secretKey,
      receiverPublicKey: g2.publicKeyHex,
      children: [
        { childRef: childRefOf('child-3'), priorReceipt: h3c3Receipt },
        { childRef: childRefOf('child-4'), priorReceipt: h3c4Receipt },
      ],
      issuedAt: BASE_TIME + 4_200_000,
      capturedAt: BASE_TIME + 4_205_000,
      nonceByte: 0x34,
    });
    await probe.close();

    // 1. Fresh app: commit H1, queue H3 BEFORE H2, then send exact H2 TWICE -> ONE transfer to driver
    const app1 = buildApp({
      clock: () => now,
      watchdogIntervalMs: false,
      fixturesPath: resolve(fixturesDir, 'seed.json'),
      registryFixturePath: resolve(fixturesDir, 'registry.json'),
    });
    await app1.inject({
      method: 'POST',
      url: '/api/sync',
      headers: { 'x-actor-id': 'driver-1' },
      payload: { items: [{ kind: 'stop', evidence: h1b }] },
    });
    const qH3 = await app1.inject({
      method: 'POST',
      url: '/api/sync',
      headers: { 'x-actor-id': 'driver-1' },
      payload: { items: [{ kind: 'gate', evidence: h3b }] },
    });
    expect(qH3.json().results[0].status).toBe('buffered');

    const h2First = await app1.inject({
      method: 'POST',
      url: '/api/sync',
      headers: { 'x-actor-id': 'gate-b' },
      payload: { items: [{ kind: 'gate', evidence: h2b }] },
    });
    expect(h2First.json().results[0].status).toBe('committed');

    const h2Second = await app1.inject({
      method: 'POST',
      url: '/api/sync',
      headers: { 'x-actor-id': 'gate-b' },
      payload: { items: [{ kind: 'gate', evidence: h2b }] },
    });
    expect(h2Second.json().results[0].status).toBe('idempotent_replay');

    const c4After = (
      (
        await app1.inject({
          method: 'GET',
          url: `/api/trips/${TRIP_ID}/plans`,
          headers: { 'x-actor-id': 'reviewer-1' },
        })
      ).json().plans as ChildPlanRead[]
    ).find((p) => p.riderId === 'child-4')!;
    expect(c4After.currentHolder).toBe('driver');
    expect(c4After.lastEventKind).toBe('H3');
    expect(c4After.witnessAccounts.filter((w) => w.event === 'H3').length).toBe(1);
    await app1.close();

    // 2. Separate trip: queue H3 expecting h2b, then send DIFFERENT H2 -> H3 stays unresolved + parent_conflict
    const app2 = buildApp({
      clock: () => now,
      watchdogIntervalMs: false,
      fixturesPath: resolve(fixturesDir, 'seed.json'),
      registryFixturePath: resolve(fixturesDir, 'registry.json'),
    });
    await app2.inject({
      method: 'POST',
      url: '/api/sync',
      headers: { 'x-actor-id': 'driver-1' },
      payload: { items: [{ kind: 'stop', evidence: h1b }] },
    });
    await app2.inject({
      method: 'POST',
      url: '/api/sync',
      headers: { 'x-actor-id': 'driver-1' },
      payload: { items: [{ kind: 'gate', evidence: h3b }] },
    });
    const differentH2b = makeGateEvidence({
      schoolId: 'school-b',
      phase: 'H2',
      batchId: 'batch-h2-b-different',
      roster: SCHOOL_B_ROSTER,
      receiverObserved: SCHOOL_B_ROSTER,
      giverObserved: SCHOOL_B_ROSTER,
      parents: [
        { childRef: childRefOf('child-3'), parentReceipt: h1Receipt },
        { childRef: childRefOf('child-4'), parentReceipt: h1Receipt },
      ],
      giverSecretKey: driver.secretKey,
      giverPublicKey: driver.publicKeyHex,
      receiverSecretKey: gateB.secretKey,
      receiverPublicKey: gateB.publicKeyHex,
      issuedAt: BASE_TIME + 601_000,
      capturedAt: BASE_TIME + 606_000,
      nonceByte: 0x77,
    });
    await app2.inject({
      method: 'POST',
      url: '/api/sync',
      headers: { 'x-actor-id': 'gate-b' },
      payload: { items: [{ kind: 'gate', evidence: differentH2b }] },
    });
    const c4Conflict = (
      (
        await app2.inject({
          method: 'GET',
          url: `/api/trips/${TRIP_ID}/plans`,
          headers: { 'x-actor-id': 'reviewer-1' },
        })
      ).json().plans as ChildPlanRead[]
    ).find((p) => p.riderId === 'child-4')!;
    expect(c4Conflict.currentHolder).toBe('school'); // H3 NOT promoted!
    expect(c4Conflict.pendingGateBatches.length).toBe(1);
    expect(c4Conflict.openCases.some((c) => c.kind === 'parent_conflict')).toBe(true);
    await app2.close();

    // 3. Reversed single-batch cascade: [H4, H3, H2, H1] in ONE /api/sync call replays all 4 stages!
    const app3 = buildApp({
      clock: () => now,
      watchdogIntervalMs: false,
      fixturesPath: resolve(fixturesDir, 'seed.json'),
      registryFixturePath: resolve(fixturesDir, 'registry.json'),
    });
    const cascadeRes = await app3.inject({
      method: 'POST',
      url: '/api/sync',
      headers: { 'x-actor-id': 'driver-1' },
      payload: {
        items: [
          { clientItemId: 'rev-h4', kind: 'stop', evidence: h4b },
          { clientItemId: 'rev-h3', kind: 'gate', evidence: h3b },
          { clientItemId: 'rev-h2', kind: 'gate', evidence: h2b },
          { clientItemId: 'rev-h1', kind: 'stop', evidence: h1b },
        ],
      },
    });
    const cascadeBody = cascadeRes.json() as SyncOfflineQueueResult;
    expect(cascadeBody.promotedFromBuffer.some((p) => p.event === 'H4')).toBe(true);

    const c4Final = (
      (
        await app3.inject({
          method: 'GET',
          url: `/api/trips/${TRIP_ID}/plans`,
          headers: { 'x-actor-id': 'guardian-2' },
        })
      ).json().plans as ChildPlanRead[]
    ).find((p) => p.riderId === 'child-4')!;
    expect(c4Final.currentHolder).toBe('guardian');
    expect(c4Final.lastEventKind).toBe('H4');
    expect(c4Final.witnessAccounts.map((w) => w.event)).toEqual(['H1', 'H2', 'H3', 'H4']);
    await app3.close();
  });
});

// ============================================================================
// 3. Exceptional Routes: Substitute Driver, Bulk Schedule, Direct Dropoff,
//    Self-Release, Sibling Pass & Weak SMS OTP Fallback
// ============================================================================

describe('28 Nov — Exceptional routes (substitute driver, bulk schedules, direct dropoff, self-release, sibling pass & SMS OTP)', () => {
  it('enforces exact driver holder on H2, handles breakdown driver_transfer + substitute alert + substitute roster/H2/close access', async () => {
    const now = BASE_TIME + 10_000;
    const app = buildApp({
      clock: () => now,
      watchdogIntervalMs: false,
      fixturesPath: resolve(fixturesDir, 'seed.json'),
      registryFixturePath: resolve(fixturesDir, 'registry.json'),
    });

    const d1 = actorKey('driver-1');
    const sub = actorKey('driver-sub-1');
    const g2 = actorKey('guardian-2');
    const gateB = actorKey('gate-b');

    // H1 by driver-1 for child-3 & child-4
    const h1 = makeStopEvidence({
      event: 'H1',
      stopId: 'stop-2',
      giverRole: 'guardian',
      receiverRole: 'driver',
      giverSecretKey: g2.secretKey,
      giverPublicKey: g2.publicKeyHex,
      receiverSecretKey: d1.secretKey,
      receiverPublicKey: d1.publicKeyHex,
      children: [
        { childRef: childRefOf('child-3'), priorReceipt: null },
        { childRef: childRefOf('child-4'), priorReceipt: null },
      ],
      issuedAt: BASE_TIME,
      capturedAt: BASE_TIME + 5_000,
      nonceByte: 0x41,
    });
    const h1Receipt = (
      await app.inject({
        method: 'POST',
        url: '/api/handovers',
        headers: { 'x-actor-id': 'driver-1' },
        payload: h1,
      })
    ).json().receipt as string;

    // driver-sub-1 tries H2 WITHOUT a driver_transfer -> exact holder check blocks custody transfer!
    const badSubH2 = makeGateEvidence({
      schoolId: 'school-b',
      phase: 'H2',
      batchId: 'batch-sub-unauth',
      roster: SCHOOL_B_ROSTER,
      receiverObserved: SCHOOL_B_ROSTER,
      giverObserved: SCHOOL_B_ROSTER,
      parents: [
        { childRef: childRefOf('child-3'), parentReceipt: h1Receipt },
        { childRef: childRefOf('child-4'), parentReceipt: h1Receipt },
      ],
      giverSecretKey: sub.secretKey,
      giverPublicKey: sub.publicKeyHex,
      receiverSecretKey: gateB.secretKey,
      receiverPublicKey: gateB.publicKeyHex,
      issuedAt: BASE_TIME + 2_000,
      capturedAt: BASE_TIME + 7_000,
      nonceByte: 0x42,
    });
    const badH2Res = await app.inject({
      method: 'POST',
      url: '/api/gate-claims',
      headers: { 'x-actor-id': 'gate-b' },
      payload: badSubH2,
    });
    expect(badH2Res.statusCode).toBe(200);
    expect(badH2Res.json().matchedRiderIds).toEqual([]);
    expect(badH2Res.json().conflictRiderIds).toEqual(expect.arrayContaining(['child-3', 'child-4']));

    // Breakdown occurs -> driver-1 hands custody of child-3 & child-4 to driver-sub-1 via driver_transfer
    const transfer = makeStopEvidence({
      event: 'driver_transfer',
      stopId: 'breakdown:junction-3',
      giverRole: 'driver',
      receiverRole: 'driver',
      giverSecretKey: d1.secretKey,
      giverPublicKey: d1.publicKeyHex,
      receiverSecretKey: sub.secretKey,
      receiverPublicKey: sub.publicKeyHex,
      children: [
        { childRef: childRefOf('child-3'), priorReceipt: h1Receipt },
        { childRef: childRefOf('child-4'), priorReceipt: h1Receipt },
      ],
      issuedAt: BASE_TIME + 3_000,
      capturedAt: BASE_TIME + 8_000,
      nonceByte: 0x43,
    });
    const transferRes = await app.inject({
      method: 'POST',
      url: '/api/handovers',
      headers: { 'x-actor-id': 'driver-1' },
      payload: transfer,
    });
    expect(transferRes.statusCode).toBe(200);
    const transferReceipt = transferRes.json().receipt as string;

    // Now that driver-sub-1 has taken over via driver_transfer, register push subscription + SMS phone for driver-sub-1
    expect(
      (
        await app.inject({
          method: 'PUT',
          url: '/api/alerts/contacts',
          headers: { 'x-actor-id': 'driver-sub-1' },
          payload: { phone: '94772220002' },
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/alerts/subscribe',
          headers: { 'x-actor-id': 'driver-sub-1' },
          payload: { endpoint: 'https://push.example/sub/driver-sub-1', keys: { p256dh: 'p-sub', auth: 'a-sub' } },
        })
      ).statusCode,
    ).toBe(201);

    // Substitute alert emitted to guardian-2 and gate-b!
    const g2Alerts = (
      await app.inject({
        method: 'GET',
        url: `/api/trips/${TRIP_ID}/alerts`,
        headers: { 'x-actor-id': 'guardian-2' },
      })
    ).json().alerts as CustodyAlert[];
    expect(g2Alerts.some((a) => a.kind === 'substitute_driver')).toBe(true);

    // driver-sub-1 can now access roster and commit H2 at school-b
    const subRoster = await app.inject({
      method: 'GET',
      url: `/api/trips/${TRIP_ID}/roster`,
      headers: { 'x-actor-id': 'driver-sub-1' },
    });
    expect(subRoster.statusCode).toBe(200);
    expect(subRoster.json().trip.substituteDriverIds).toContain('driver-sub-1');

    const validSubH2 = makeGateEvidence({
      schoolId: 'school-b',
      phase: 'H2',
      batchId: 'batch-sub-valid',
      roster: SCHOOL_B_ROSTER,
      receiverObserved: SCHOOL_B_ROSTER,
      giverObserved: SCHOOL_B_ROSTER,
      parents: [
        { childRef: childRefOf('child-3'), parentReceipt: transferReceipt },
        { childRef: childRefOf('child-4'), parentReceipt: transferReceipt },
      ],
      giverSecretKey: sub.secretKey,
      giverPublicKey: sub.publicKeyHex,
      receiverSecretKey: gateB.secretKey,
      receiverPublicKey: gateB.publicKeyHex,
      issuedAt: BASE_TIME + 4_000,
      capturedAt: BASE_TIME + 9_000,
      nonceByte: 0x44,
    });
    const validH2Res = await app.inject({
      method: 'POST',
      url: '/api/gate-claims',
      headers: { 'x-actor-id': 'driver-sub-1' },
      payload: validSubH2,
    });
    expect(validH2Res.statusCode).toBe(200);
    expect(validH2Res.json().matchedRiderIds).toEqual(expect.arrayContaining(['child-3', 'child-4']));

    await app.close();
  });

  it('supports school-signed bulk schedule edits across mixed plan versions, direct_dropoff -> H3, self_release permission checks, sibling passes & SMS OTP fallback', async () => {
    const now = BASE_TIME + 10_000;
    const sentSms: { phone: string; message: string }[] = [];
    const proofPort = new MockPassProofPort();

    const app = buildApp({
      clock: () => now,
      watchdogIntervalMs: false,
      fixturesPath: resolve(fixturesDir, 'seed.json'),
      registryFixturePath: resolve(fixturesDir, 'registry.json'),
      passProofs: proofPort,
      stagingConfig: {
        ...loadStagingConfig({}),
        smsTestRecipient: '+94770001234',
      },
      smsDispatcher: async (phone, message) => {
        sentSms.push({ phone, message });
        return { status: 'sent', mode: 'live', note: 'Captured by test' };
      },
    });

    const d1 = actorKey('driver-1');
    const g1 = actorKey('guardian-1');
    const g2 = actorKey('guardian-2');
    const gateA = actorKey('gate-a');
    const gateB = actorKey('gate-b');

    // A. Guardian-1 issues a single-child pass for child-1 (v1 -> v2) so child-1 is at v2 while child-2 is at v1!
    const invRes = await app.inject({
      method: 'POST',
      url: '/api/passes/invites',
      headers: { 'x-actor-id': 'guardian-1' },
      payload: {
        tripId: TRIP_ID,
        riderIds: ['child-1'],
        location: 'home_stop',
        stopId: 'home:stop-1',
        collectorName: 'Uncle Nimal',
      },
    });
    expect(invRes.statusCode).toBe(201);
    const invite = invRes.json().invite as { token: string; collectorActorId: string };

    const colKeys = generateKeyPair();
    const colPub = toHex(colKeys.publicKey);
    const passCommit = 'c'.repeat(64);
    const claimSig = signInviteClaim(
      {
        inviteToken: invite.token,
        tripId: TRIP_ID,
        collectorActorId: invite.collectorActorId,
        collectorKeyHex: colPub,
        passCommitmentHex: passCommit,
        claimedAt: now,
      },
      colKeys.secretKey,
    );
    const claimRes = await app.inject({
      method: 'POST',
      url: `/api/passes/invites/${invite.token}/claim`,
      payload: {
        collectorKeyHex: colPub,
        passCommitmentHex: passCommit,
        claimedAt: now,
        signatureHex: claimSig,
      },
    });
    expect(claimRes.statusCode).toBe(201);
    const passId = claimRes.json().pass.passId as string;

    const binding: CollectorBinding = {
      tripId: TRIP_ID,
      planVersion: 2,
      stopId: 'home:stop-1',
      childRefs: [childRefOf('child-1')],
      collectorKey: colPub,
      passCommitment: passCommit,
    };
    const appSig = signPassApproval(
      {
        passId,
        tripId: TRIP_ID,
        riderIds: ['child-1'],
        location: 'home_stop',
        stopId: 'home:stop-1',
        expectedVersion: 1,
        collectorActorId: invite.collectorActorId,
        collectorKeyHex: colPub,
        passCommitmentHex: passCommit,
        approvedByActorId: 'guardian-1',
        approvedAt: now,
      },
      g1.secretKey,
    );
    const approveRes = await app.inject({
      method: 'POST',
      url: `/api/passes/${passId}/approve`,
      headers: { 'x-actor-id': 'guardian-1' },
      payload: {
        expectedVersion: 1,
        guardianKeyHex: g1.publicKeyHex,
        approvedAt: now,
        guardianSignatureHex: appSig,
        collectorBindingSignature: signCollectorBinding(binding, colKeys.secretKey),
        guardianBindingSignature: signCollectorApproval(binding, g1.secretKey),
      },
    });
    expect(approveRes.statusCode).toBe(200);

    // B. School-signed bulk schedule edit across MIXED versions at school-a (child-1 at v2, child-2 at v1)!
    // First check gate-a CANNOT include school-b's child-4 -> 403
    const badBulkPayload = {
      tripId: TRIP_ID,
      schoolId: 'school-a',
      changeKind: 'schedule_edit' as const,
      entries: [{ riderId: 'child-4', expectedVersion: 1 }],
      note: 'Early dismissal',
      signedByActorId: 'gate-a',
      signedAt: now,
    };
    const badBulkRes = await app.inject({
      method: 'POST',
      url: `/api/trips/${TRIP_ID}/schedules/bulk`,
      headers: { 'x-actor-id': 'gate-a' },
      payload: {
        ...badBulkPayload,
        signerPublicKeyHex: gateA.publicKeyHex,
        signatureHex: signBulkScheduleEdit(badBulkPayload, gateA.secretKey),
      },
    });
    expect(badBulkRes.statusCode).toBe(403);
    expect(badBulkRes.json().error).toBe('school_scope_mismatch');

    // Valid school-a bulk schedule across child-1 (v2) and child-2 (v1) -> child-1 v3, child-2 v2
    const bulkPayload = {
      tripId: TRIP_ID,
      schoolId: 'school-a',
      changeKind: 'schedule_edit' as const,
      entries: [
        { riderId: 'child-1', expectedVersion: 2 },
        { riderId: 'child-2', expectedVersion: 1 },
      ],
      note: 'Sports day — early 13:30 pickup',
      signedByActorId: 'gate-a',
      signedAt: now,
    };
    const bulkRes = await app.inject({
      method: 'POST',
      url: `/api/trips/${TRIP_ID}/schedules/bulk`,
      headers: { 'x-actor-id': 'gate-a' },
      payload: {
        ...bulkPayload,
        signerPublicKeyHex: gateA.publicKeyHex,
        signatureHex: signBulkScheduleEdit(bulkPayload, gateA.secretKey),
      },
    });
    expect(bulkRes.statusCode).toBe(200);
    // Superseded pass is marked stale and revoked by bulk schedule edit!
    expect(bulkRes.json().revokedPassIds).toContain(passId);
    expect(bulkRes.json().edit.digest).toMatch(/^[0-9a-f]{64}$/);
    const updatedMap = new Map(
      (bulkRes.json().updatedRiders as { id: string; planVersion: number }[]).map((r) => [r.id, r.planVersion]),
    );
    expect(updatedMap.get('child-1')).toBe(3);
    expect(updatedMap.get('child-2')).toBe(2);

    // Align child-2 to v3 via signed schedule edit, then issue a SIBLING PASS covering BOTH child-1 & child-2 (v3 -> v4)!
    const alignC2Payload = {
      tripId: TRIP_ID,
      riderIds: ['child-2'],
      expectedVersion: 2,
      changeKind: 'schedule_edit' as const,
      note: 'Sync plan version for sibling pass',
      signedByActorId: 'gate-a',
      signedAt: now,
    };
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/api/trips/${TRIP_ID}/plans`,
          headers: { 'x-actor-id': 'gate-a' },
          payload: {
            ...alignC2Payload,
            signerPublicKeyHex: gateA.publicKeyHex,
            signatureHex: signPlanEdit(alignC2Payload, gateA.secretKey),
          },
        })
      ).statusCode,
    ).toBe(200);

    const inv2 = (
      await app.inject({
        method: 'POST',
        url: '/api/passes/invites',
        headers: { 'x-actor-id': 'guardian-1' },
        payload: {
          tripId: TRIP_ID,
          riderIds: ['child-1', 'child-2'],
          location: 'home_stop',
          stopId: 'home:stop-1',
          collectorName: 'Uncle Nimal',
        },
      })
    ).json().invite as { token: string; collectorActorId: string };
    const col2 = generateKeyPair();
    const col2Pub = toHex(col2.publicKey);
    const passCommit2 = 'd'.repeat(64);
    const pass2Id = (
      await app.inject({
        method: 'POST',
        url: `/api/passes/invites/${inv2.token}/claim`,
        payload: {
          collectorKeyHex: col2Pub,
          passCommitmentHex: passCommit2,
          claimedAt: now,
          signatureHex: signInviteClaim(
            {
              inviteToken: inv2.token,
              tripId: TRIP_ID,
              collectorActorId: inv2.collectorActorId,
              collectorKeyHex: col2Pub,
              passCommitmentHex: passCommit2,
              claimedAt: now,
            },
            col2.secretKey,
          ),
        },
      })
    ).json().pass.passId as string;

    const binding2: CollectorBinding = {
      tripId: TRIP_ID,
      planVersion: 4,
      stopId: 'home:stop-1',
      childRefs: [childRefOf('child-1'), childRefOf('child-2')],
      collectorKey: col2Pub,
      passCommitment: passCommit2,
    };
    const app2Res = await app.inject({
      method: 'POST',
      url: `/api/passes/${pass2Id}/approve`,
      headers: { 'x-actor-id': 'guardian-1' },
      payload: {
        expectedVersion: 3,
        guardianKeyHex: g1.publicKeyHex,
        approvedAt: now,
        guardianSignatureHex: signPassApproval(
          {
            passId: pass2Id,
            tripId: TRIP_ID,
            riderIds: ['child-1', 'child-2'],
            location: 'home_stop',
            stopId: 'home:stop-1',
            expectedVersion: 3,
            collectorActorId: inv2.collectorActorId,
            collectorKeyHex: col2Pub,
            passCommitmentHex: passCommit2,
            approvedByActorId: 'guardian-1',
            approvedAt: now,
          },
          g1.secretKey,
        ),
        collectorBindingSignature: signCollectorBinding(binding2, col2.secretKey),
        guardianBindingSignature: signCollectorApproval(binding2, g1.secretKey),
      },
    });
    expect(app2Res.statusCode).toBe(200);
    const proofPass2Id = app2Res.json().pass.proofPassId as string;
    const tag2 = 'e'.repeat(64);
    proofPort.markReadyInService(proofPass2Id, tag2, 'f'.repeat(64));

    // H1 -> H2 -> H3 for child-1 & child-2 on v4, then sibling redeem at H4!
    const h1Sib = makeStopEvidence({
      event: 'H1',
      stopId: 'stop-1',
      planVersion: 4,
      giverRole: 'guardian',
      receiverRole: 'driver',
      giverSecretKey: g1.secretKey,
      giverPublicKey: g1.publicKeyHex,
      receiverSecretKey: d1.secretKey,
      receiverPublicKey: d1.publicKeyHex,
      children: [
        { childRef: childRefOf('child-1'), priorReceipt: null },
        { childRef: childRefOf('child-2'), priorReceipt: null },
      ],
      issuedAt: BASE_TIME,
      capturedAt: BASE_TIME + 5_000,
      nonceByte: 0x51,
    });
    const h1SibReceipt = (
      await app.inject({
        method: 'POST',
        url: '/api/handovers',
        headers: { 'x-actor-id': 'driver-1' },
        payload: h1Sib,
      })
    ).json().receipt as string;

    const h2Sib = makeGateEvidence({
      schoolId: 'school-a',
      phase: 'H2',
      batchId: 'batch-h2-a-sib',
      planVersion: 4,
      roster: SCHOOL_A_ROSTER,
      receiverObserved: SCHOOL_A_ROSTER,
      giverObserved: SCHOOL_A_ROSTER,
      parents: [
        { childRef: childRefOf('child-1'), parentReceipt: h1SibReceipt },
        { childRef: childRefOf('child-2'), parentReceipt: h1SibReceipt },
      ],
      giverSecretKey: d1.secretKey,
      giverPublicKey: d1.publicKeyHex,
      receiverSecretKey: gateA.secretKey,
      receiverPublicKey: gateA.publicKeyHex,
      issuedAt: BASE_TIME + 2_000,
      capturedAt: BASE_TIME + 6_000,
      nonceByte: 0x58,
    });
    const h2SibRes = (
      await app.inject({
        method: 'POST',
        url: '/api/gate-claims',
        headers: { 'x-actor-id': 'gate-a' },
        payload: h2Sib,
      })
    ).json();

    const h3Sib = makeGateEvidence({
      schoolId: 'school-a',
      phase: 'H3',
      batchId: 'batch-h3-a-sib',
      planVersion: 4,
      roster: SCHOOL_A_ROSTER,
      receiverObserved: SCHOOL_A_ROSTER,
      giverObserved: SCHOOL_A_ROSTER,
      parents: [
        { childRef: childRefOf('child-1'), parentReceipt: h2SibRes.riderReceipts['child-1'] },
        { childRef: childRefOf('child-2'), parentReceipt: h2SibRes.riderReceipts['child-2'] },
      ],
      giverSecretKey: gateA.secretKey,
      giverPublicKey: gateA.publicKeyHex,
      receiverSecretKey: d1.secretKey,
      receiverPublicKey: d1.publicKeyHex,
      issuedAt: BASE_TIME + 3_000,
      capturedAt: BASE_TIME + 7_000,
      nonceByte: 0x59,
    });
    const h3SibRes = (
      await app.inject({
        method: 'POST',
        url: '/api/gate-claims',
        headers: { 'x-actor-id': 'driver-1' },
        payload: h3Sib,
      })
    ).json();

    const h4Sib = makeStopEvidence({
      event: 'H4',
      stopId: 'home:stop-1',
      planVersion: 4,
      giverRole: 'driver',
      receiverRole: 'collector',
      giverSecretKey: d1.secretKey,
      giverPublicKey: d1.publicKeyHex,
      receiverSecretKey: col2.secretKey,
      receiverPublicKey: col2Pub,
      children: [
        { childRef: childRefOf('child-1'), priorReceipt: h3SibRes.riderReceipts['child-1'] },
        { childRef: childRefOf('child-2'), priorReceipt: h3SibRes.riderReceipts['child-2'] },
      ],
      issuedAt: BASE_TIME + 5_000,
      capturedAt: BASE_TIME + 9_000,
      nonceByte: 0x52,
    });
    const redeemRes = await app.inject({
      method: 'POST',
      url: '/api/passes/redeem',
      headers: { 'x-actor-id': 'driver-1' },
      payload: { passId: pass2Id, tagHex: tag2, evidence: h4Sib },
    });
    expect(redeemRes.statusCode).toBe(200);
    expect(redeemRes.json().updatedRiders.map((r: { riderId: string }) => r.riderId)).toEqual(['child-1', 'child-2']);

    // C. direct_dropoff -> H3 -> self_release on child-3 (school-b, plan v1 -> v2)
    const directDrop = makeStopEvidence({
      event: 'direct_dropoff',
      stopId: 'gate:school-b',
      planVersion: 1,
      giverRole: 'guardian',
      receiverRole: 'gate_staff',
      giverSecretKey: g2.secretKey,
      giverPublicKey: g2.publicKeyHex,
      receiverSecretKey: gateB.secretKey,
      receiverPublicKey: gateB.publicKeyHex,
      children: [{ childRef: childRefOf('child-3'), priorReceipt: null }],
      issuedAt: BASE_TIME + 6_000,
      capturedAt: BASE_TIME + 9_000,
      nonceByte: 0x53,
    });
    const dropRes = await app.inject({
      method: 'POST',
      url: '/api/handovers',
      headers: { 'x-actor-id': 'gate-b' },
      payload: directDrop,
    });
    expect(dropRes.statusCode).toBe(200);
    const dropReceipt = dropRes.json().receipt as string;

    const h3c3 = makeGateEvidence({
      schoolId: 'school-b',
      phase: 'H3',
      batchId: 'batch-h3-direct-c3',
      planVersion: 1,
      roster: SCHOOL_B_ROSTER,
      receiverObserved: [childRefOf('child-3')],
      giverObserved: [childRefOf('child-3')],
      parents: [{ childRef: childRefOf('child-3'), parentReceipt: dropReceipt }],
      giverSecretKey: gateB.secretKey,
      giverPublicKey: gateB.publicKeyHex,
      receiverSecretKey: d1.secretKey,
      receiverPublicKey: d1.publicKeyHex,
      issuedAt: BASE_TIME + 7_000,
      capturedAt: BASE_TIME + 10_000,
      nonceByte: 0x54,
    });
    const h3c3Res = await app.inject({
      method: 'POST',
      url: '/api/gate-claims',
      headers: { 'x-actor-id': 'driver-1' },
      payload: h3c3,
    });
    expect(h3c3Res.statusCode).toBe(200);
    const h3c3Receipt = h3c3Res.json().riderReceipts['child-3'] as string;

    // Driver tries self_release WITHOUT guardian permission -> 403 self_release_not_authorized!
    const unauthRelease: ReleaseStatement = {
      tripId: TRIP_ID,
      stopId: 'stop-2',
      planVersion: 1,
      driverKey: d1.publicKeyHex,
      children: [{ childRef: childRefOf('child-3'), priorReceipt: h3c3Receipt }],
      capturedAt: now,
    };
    const unauthRelRes = await app.inject({
      method: 'POST',
      url: '/api/handovers/self-release',
      headers: { 'x-actor-id': 'driver-1' },
      payload: {
        statement: unauthRelease,
        driverSignature: signRelease(unauthRelease, d1.secretKey),
      },
    });
    expect(unauthRelRes.statusCode).toBe(403);
    expect(unauthRelRes.json().error).toBe('self_release_not_authorized');

    // Guardian-2 signs explicit self_release plan edit (v1 -> v2), then driver commits ReleaseStatement
    const srEditPayload = {
      tripId: TRIP_ID,
      riderIds: ['child-3'],
      expectedVersion: 1,
      changeKind: 'self_release' as const,
      signedByActorId: 'guardian-2',
      signedAt: now,
    };
    const srEditRes = await app.inject({
      method: 'POST',
      url: `/api/trips/${TRIP_ID}/plans`,
      headers: { 'x-actor-id': 'guardian-2' },
      payload: {
        ...srEditPayload,
        signerPublicKeyHex: g2.publicKeyHex,
        signatureHex: signPlanEdit(srEditPayload, g2.secretKey),
      },
    });
    expect(srEditRes.statusCode).toBe(200);

    const authRelease: ReleaseStatement = {
      tripId: TRIP_ID,
      stopId: 'stop-2',
      planVersion: 2,
      driverKey: d1.publicKeyHex,
      children: [{ childRef: childRefOf('child-3'), priorReceipt: h3c3Receipt }],
      capturedAt: now,
    };
    const authRelRes = await app.inject({
      method: 'POST',
      url: '/api/handovers/self-release',
      headers: { 'x-actor-id': 'driver-1' },
      payload: {
        statement: authRelease,
        driverSignature: signRelease(authRelease, d1.secretKey),
      },
    });
    expect(authRelRes.statusCode).toBe(200);
    expect(authRelRes.json().updatedRiders[0].currentHolder).toBe('released');

    // D. Weak SMS OTP fallback for child-4 (H1)
    const otpReqPayload = {
      tripId: TRIP_ID,
      event: 'H1' as const,
      stopId: 'stop-2',
      planVersion: 1,
      riderIds: ['child-4'],
      driverActorId: 'driver-1',
      driverKeyHex: d1.publicKeyHex,
      requestedAt: now,
    };
    const otpReqRes = await app.inject({
      method: 'POST',
      url: '/api/handovers/sms-fallback/request',
      headers: { 'x-actor-id': 'driver-1' },
      payload: {
        ...otpReqPayload,
        driverSignatureHex: signSmsFallbackRequest(otpReqPayload, d1.secretKey),
      },
    });
    expect(otpReqRes.statusCode).toBe(201);
    const otpReqBody = otpReqRes.json();
    const challengeId = otpReqBody.challengeId as string;

    // Extract raw 6-digit OTP strictly from outbound SMS — NEVER present in HTTP response!
    const smsText = sentSms[sentSms.length - 1]!.message;
    const otpMatch = smsText.match(/OTP:\s*(\d{6})/);
    expect(otpMatch).not.toBeNull();
    const rawOtp = otpMatch![1]!;
    expect(JSON.stringify(otpReqBody)).not.toContain(rawOtp);

    // Wrong OTP rejected (401)
    const badConfirmPayload = {
      challengeId,
      otpCode: rawOtp === '000000' ? '111111' : '000000',
      driverActorId: 'driver-1',
      driverKeyHex: d1.publicKeyHex,
      confirmedAt: now + 1_000,
    };
    const badConfirmRes = await app.inject({
      method: 'POST',
      url: '/api/handovers/sms-fallback/confirm',
      headers: { 'x-actor-id': 'driver-1' },
      payload: {
        ...badConfirmPayload,
        driverSignatureHex: signSmsFallbackConfirm(badConfirmPayload, d1.secretKey),
      },
    });
    expect(badConfirmRes.statusCode).toBe(401);
    expect(badConfirmRes.json().error).toBe('invalid_otp');

    // Valid OTP commits H1 with weaker `sms_otp` attestation
    const okConfirmPayload = {
      challengeId,
      otpCode: rawOtp,
      driverActorId: 'driver-1',
      driverKeyHex: d1.publicKeyHex,
      confirmedAt: now + 2_000,
    };
    const okConfirmRes = await app.inject({
      method: 'POST',
      url: '/api/handovers/sms-fallback/confirm',
      headers: { 'x-actor-id': 'driver-1' },
      payload: {
        ...okConfirmPayload,
        driverSignatureHex: signSmsFallbackConfirm(okConfirmPayload, d1.secretKey),
      },
    });
    expect(okConfirmRes.statusCode).toBe(200);
    expect(okConfirmRes.json().attestation).toBe('sms_otp');

    // Replay of consumed OTP -> 410 otp_already_used
    const replayConfirmRes = await app.inject({
      method: 'POST',
      url: '/api/handovers/sms-fallback/confirm',
      headers: { 'x-actor-id': 'driver-1' },
      payload: {
        ...okConfirmPayload,
        driverSignatureHex: signSmsFallbackConfirm(okConfirmPayload, d1.secretKey),
      },
    });
    expect(replayConfirmRes.statusCode).toBe(410);
    expect(replayConfirmRes.json().error).toBe('otp_already_used');

    // Seal audit view flags the weaker sms_otp attestation for child-4
    const sealForG2 = (
      await app.inject({
        method: 'GET',
        url: `/api/trips/${TRIP_ID}/seals`,
        headers: { 'x-actor-id': 'guardian-2' },
      })
    ).json() as TripSealAuditView;
    expect(sealForG2.weakAttestations.length).toBe(1);
    expect(sealForG2.weakAttestations[0]!.attestation).toBe('sms_otp');

    // Complete child-4 H2 so route can close cleanly without sweep block
    const h2c4 = makeGateEvidence({
      schoolId: 'school-b',
      phase: 'H2',
      batchId: 'batch-h2-b-c4-sms',
      roster: SCHOOL_B_ROSTER,
      receiverObserved: [childRefOf('child-4')],
      giverObserved: [childRefOf('child-4')],
      parents: [{ childRef: childRefOf('child-4'), parentReceipt: okConfirmRes.json().receipt as string }],
      giverSecretKey: d1.secretKey,
      giverPublicKey: d1.publicKeyHex,
      receiverSecretKey: gateB.secretKey,
      receiverPublicKey: gateB.publicKeyHex,
      issuedAt: BASE_TIME + 8_000,
      capturedAt: BASE_TIME + 12_000,
      nonceByte: 0x55,
    });
    await app.inject({
      method: 'POST',
      url: '/api/gate-claims',
      headers: { 'x-actor-id': 'gate-b' },
      payload: h2c4,
    });

    const closeRes = await app.inject({
      method: 'POST',
      url: `/api/trips/${TRIP_ID}/close`,
      headers: { 'x-actor-id': 'driver-1' },
      payload: {
        driverKeyHex: d1.publicKeyHex,
        requestedAt: now + 5_000,
        driverSignatureHex: signRouteClose(
          { tripId: TRIP_ID, driverActorId: 'driver-1', driverKeyHex: d1.publicKeyHex, requestedAt: now + 5_000 },
          d1.secretKey,
        ),
      },
    });
    expect(closeRes.statusCode).toBe(200);
    expect(closeRes.json().closed).toBe(true);

    await app.close();
  });
});

// ============================================================================
// 4. Coordinator-signed Day Manifest, All 3 Seal Outcomes, Family Merkle
//    Inclusion Proofs & Live Preprod Receipt
// ============================================================================

describe('28 Nov — Day Manifest export, Seal outcomes (Complete/Discrepancy/Incomplete), Merkle proofs & Preprod receipts', () => {
  it('exports a protocol-valid Day Manifest (checkDayManifest === []), proves Complete/Incomplete outcomes, enforces guardian privacy on Merkle proofs, and serves live Preprod seal receipts', async () => {
    let now = BASE_TIME + 10_000;
    const app = buildApp({
      clock: () => now,
      watchdogIntervalMs: false,
      fixturesPath: resolve(fixturesDir, 'seed.json'),
      registryFixturePath: resolve(fixturesDir, 'registry.json'),
      preprodSealRunPath: resolve(deployDir, 'preprod-seal-run.json'),
    });

    const d1 = actorKey('driver-1');
    const g1 = actorKey('guardian-1');
    const g2 = actorKey('guardian-2');
    const gateA = actorKey('gate-a');
    const gateB = actorKey('gate-b');

    // Run full clean day for all 4 children (H1 -> H2 -> H3 -> H4)
    const h1f1 = makeStopEvidence({
      event: 'H1',
      stopId: 'stop-1',
      giverRole: 'guardian',
      receiverRole: 'driver',
      giverSecretKey: g1.secretKey,
      giverPublicKey: g1.publicKeyHex,
      receiverSecretKey: d1.secretKey,
      receiverPublicKey: d1.publicKeyHex,
      children: [
        { childRef: childRefOf('child-1'), priorReceipt: null },
        { childRef: childRefOf('child-2'), priorReceipt: null },
      ],
      issuedAt: BASE_TIME,
      capturedAt: BASE_TIME + 4_000,
      nonceByte: 0x61,
    });
    const h1f2 = makeStopEvidence({
      event: 'H1',
      stopId: 'stop-2',
      giverRole: 'guardian',
      receiverRole: 'driver',
      giverSecretKey: g2.secretKey,
      giverPublicKey: g2.publicKeyHex,
      receiverSecretKey: d1.secretKey,
      receiverPublicKey: d1.publicKeyHex,
      children: [
        { childRef: childRefOf('child-3'), priorReceipt: null },
        { childRef: childRefOf('child-4'), priorReceipt: null },
      ],
      issuedAt: BASE_TIME + 2_000,
      capturedAt: BASE_TIME + 6_000,
      nonceByte: 0x62,
    });

    const h1f1R = (
      await app.inject({ method: 'POST', url: '/api/handovers', headers: { 'x-actor-id': 'driver-1' }, payload: h1f1 })
    ).json().receipt as string;
    const h1f2R = (
      await app.inject({ method: 'POST', url: '/api/handovers', headers: { 'x-actor-id': 'driver-1' }, payload: h1f2 })
    ).json().receipt as string;

    // Before H2/H3/H4: trip seal MUST be Incomplete (missing_required)
    const incompleteSeal = (
      await app.inject({ method: 'GET', url: `/api/trips/${TRIP_ID}/seals`, headers: { 'x-actor-id': 'reviewer-1' } })
    ).json() as TripSealAuditView;
    expect(incompleteSeal.outcome).toBe('Incomplete');
    expect(incompleteSeal.faults).toEqual(['missing_required']);
    expect(incompleteSeal.missingRequired.missingGates.length).toBe(4); // H2+H3 at school-a & school-b

    // Commit H2 at school-a (child-1, child-2) & school-b (child-3, child-4)
    const h2a = makeGateEvidence({
      schoolId: 'school-a',
      phase: 'H2',
      batchId: 'h2-a-clean',
      roster: SCHOOL_A_ROSTER,
      receiverObserved: SCHOOL_A_ROSTER,
      giverObserved: SCHOOL_A_ROSTER,
      parents: [
        { childRef: childRefOf('child-1'), parentReceipt: h1f1R },
        { childRef: childRefOf('child-2'), parentReceipt: h1f1R },
      ],
      giverSecretKey: d1.secretKey,
      giverPublicKey: d1.publicKeyHex,
      receiverSecretKey: gateA.secretKey,
      receiverPublicKey: gateA.publicKeyHex,
      issuedAt: BASE_TIME + 3_000,
      capturedAt: BASE_TIME + 8_000,
      nonceByte: 0x63,
    });
    const h2aRes = (
      await app.inject({ method: 'POST', url: '/api/gate-claims', headers: { 'x-actor-id': 'gate-a' }, payload: h2a })
    ).json();

    const h2b = makeGateEvidence({
      schoolId: 'school-b',
      phase: 'H2',
      batchId: 'h2-b-clean',
      roster: SCHOOL_B_ROSTER,
      receiverObserved: SCHOOL_B_ROSTER,
      giverObserved: SCHOOL_B_ROSTER,
      parents: [
        { childRef: childRefOf('child-3'), parentReceipt: h1f2R },
        { childRef: childRefOf('child-4'), parentReceipt: h1f2R },
      ],
      giverSecretKey: d1.secretKey,
      giverPublicKey: d1.publicKeyHex,
      receiverSecretKey: gateB.secretKey,
      receiverPublicKey: gateB.publicKeyHex,
      issuedAt: BASE_TIME + 4_000,
      capturedAt: BASE_TIME + 9_000,
      nonceByte: 0x64,
    });
    const h2bRes = (
      await app.inject({ method: 'POST', url: '/api/gate-claims', headers: { 'x-actor-id': 'gate-b' }, payload: h2b })
    ).json();

    // Commit H3 at school-a & school-b
    const h3a = makeGateEvidence({
      schoolId: 'school-a',
      phase: 'H3',
      batchId: 'h3-a-clean',
      roster: SCHOOL_A_ROSTER,
      receiverObserved: SCHOOL_A_ROSTER,
      giverObserved: SCHOOL_A_ROSTER,
      parents: [
        { childRef: childRefOf('child-1'), parentReceipt: h2aRes.riderReceipts['child-1'] },
        { childRef: childRefOf('child-2'), parentReceipt: h2aRes.riderReceipts['child-2'] },
      ],
      giverSecretKey: gateA.secretKey,
      giverPublicKey: gateA.publicKeyHex,
      receiverSecretKey: d1.secretKey,
      receiverPublicKey: d1.publicKeyHex,
      issuedAt: BASE_TIME + 5_000,
      capturedAt: BASE_TIME + 9_000,
      nonceByte: 0x65,
    });
    const h3aRes = (
      await app.inject({ method: 'POST', url: '/api/gate-claims', headers: { 'x-actor-id': 'driver-1' }, payload: h3a })
    ).json();

    const h3b = makeGateEvidence({
      schoolId: 'school-b',
      phase: 'H3',
      batchId: 'h3-b-clean',
      roster: SCHOOL_B_ROSTER,
      receiverObserved: SCHOOL_B_ROSTER,
      giverObserved: SCHOOL_B_ROSTER,
      parents: [
        { childRef: childRefOf('child-3'), parentReceipt: h2bRes.riderReceipts['child-3'] },
        { childRef: childRefOf('child-4'), parentReceipt: h2bRes.riderReceipts['child-4'] },
      ],
      giverSecretKey: gateB.secretKey,
      giverPublicKey: gateB.publicKeyHex,
      receiverSecretKey: d1.secretKey,
      receiverPublicKey: d1.publicKeyHex,
      issuedAt: BASE_TIME + 6_000,
      capturedAt: BASE_TIME + 10_000,
      nonceByte: 0x66,
    });
    const h3bRes = (
      await app.inject({ method: 'POST', url: '/api/gate-claims', headers: { 'x-actor-id': 'driver-1' }, payload: h3b })
    ).json();

    // Commit H4 for all 4 riders
    const h4f1 = makeStopEvidence({
      event: 'H4',
      stopId: 'stop-1',
      giverRole: 'driver',
      receiverRole: 'guardian',
      giverSecretKey: d1.secretKey,
      giverPublicKey: d1.publicKeyHex,
      receiverSecretKey: g1.secretKey,
      receiverPublicKey: g1.publicKeyHex,
      children: [
        { childRef: childRefOf('child-1'), priorReceipt: h3aRes.riderReceipts['child-1'] },
        { childRef: childRefOf('child-2'), priorReceipt: h3aRes.riderReceipts['child-2'] },
      ],
      issuedAt: BASE_TIME + 7_000,
      capturedAt: BASE_TIME + 10_000,
      nonceByte: 0x67,
    });
    const h4f2 = makeStopEvidence({
      event: 'H4',
      stopId: 'stop-2',
      giverRole: 'driver',
      receiverRole: 'guardian',
      giverSecretKey: d1.secretKey,
      giverPublicKey: d1.publicKeyHex,
      receiverSecretKey: g2.secretKey,
      receiverPublicKey: g2.publicKeyHex,
      children: [
        { childRef: childRefOf('child-3'), priorReceipt: h3bRes.riderReceipts['child-3'] },
        { childRef: childRefOf('child-4'), priorReceipt: h3bRes.riderReceipts['child-4'] },
      ],
      issuedAt: BASE_TIME + 8_000,
      capturedAt: BASE_TIME + 10_000,
      nonceByte: 0x68,
    });
    await app.inject({ method: 'POST', url: '/api/handovers', headers: { 'x-actor-id': 'driver-1' }, payload: h4f1 });
    await app.inject({ method: 'POST', url: '/api/handovers', headers: { 'x-actor-id': 'driver-1' }, payload: h4f2 });

    // 1. Pre-cutoff Day Manifest export MUST be refused (409 before_cutoff)
    const preCutoffRes = await app.inject({
      method: 'POST',
      url: '/api/vans/van-1/manifest',
      headers: { 'x-actor-id': 'reviewer-1' },
      payload: { dayStart: DAY_START, cutoff: now + 60_000 },
    });
    expect(preCutoffRes.statusCode).toBe(409);
    expect(preCutoffRes.json().error).toBe('before_cutoff');

    // 2. Advance past cutoff and export coordinator-signed Day Manifest
    const cutoff = BASE_TIME + 120_000;
    now = cutoff + 5_000;
    const manifestRes = await app.inject({
      method: 'POST',
      url: '/api/vans/van-1/manifest',
      headers: { 'x-actor-id': 'reviewer-1' },
      payload: { dayStart: DAY_START, cutoff },
    });
    expect(manifestRes.statusCode).toBe(201);
    const signedManifest = manifestRes.json().signed as SignedDayManifest;
    const exportedEvidence = manifestRes.json().evidence as TripDayEvidence[];
    expect(exportedEvidence.length).toBe(signedManifest.manifest.trips.length);
    expect(exportedEvidence[0]!.trip.tripRef).toBe(signedManifest.manifest.trips[0]!.tripRef);
    expect(exportedEvidence[0]!.batches.length).toBe(4);
    expect(exportedEvidence[0]!.openCases).toBe(0);

    // Day-export alias also serves both signed manifest and TripDayEvidence[]
    const dayExportRes = await app.inject({
      method: 'GET',
      url: '/api/vans/van-1/day-export',
      headers: { 'x-actor-id': 'reviewer-1' },
    });
    expect(dayExportRes.statusCode).toBe(200);
    expect((dayExportRes.json().evidence as TripDayEvidence[])[0]!.trip.tripRef).toBe(
      signedManifest.manifest.trips[0]!.tripRef,
    );

    // Validate directly against Janitha's protocol manifest & seal builder (same contract as relayer's prepareVanSeal)
    expect(
      checkDayManifest(signedManifest, {
        coordinatorKey: keyFixture.coordinator.publicKeyHex,
        now,
      }),
    ).toEqual([]);
    expect(signedManifest.manifest.trips[0]!.planEditsRoot).toBe(planEditsRoot([]));

    const regDataset = loadRegistryDataset(resolve(fixturesDir, 'registry.json'));
    const rebuiltSeal = buildTripSeal(
      { ...exportedEvidence[0]!, trip: signedManifest.manifest.trips[0]! },
      { dayStart: signedManifest.manifest.dayStart, cutoff: signedManifest.manifest.cutoff, registry: regDataset.registry },
    );
    expect(rebuiltSeal.datum.outcome).toBe('Complete');

    // Guardian cannot read full van manifest (403)
    const g1ManifestRes = await app.inject({
      method: 'GET',
      url: '/api/vans/van-1/manifest',
      headers: { 'x-actor-id': 'guardian-1' },
    });
    expect(g1ManifestRes.statusCode).toBe(403);

    // 3. Complete trip seal + Merkle inclusion proofs verified with Janitha's verifyInclusion
    const completeSeal = (
      await app.inject({ method: 'GET', url: `/api/trips/${TRIP_ID}/seals`, headers: { 'x-actor-id': 'reviewer-1' } })
    ).json() as TripSealAuditView;
    expect(completeSeal.outcome).toBe('Complete');
    expect(completeSeal.faults).toEqual([]);
    expect(completeSeal.missingRequired.missingStops).toBe(0);
    expect(completeSeal.manifestExported).toBe(true);
    expect(completeSeal.inclusionProofs.length).toBeGreaterThan(0);

    for (const p of completeSeal.inclusionProofs) {
      expect(p.verified).toBe(true);
      expect(
        verifyInclusion(
          fromHex(p.receiptHash),
          p.index,
          p.treeSize,
          p.siblings.map((s) => fromHex(s)),
          fromHex(completeSeal.receiptsRoot),
        ),
      ).toBe(true);
    }

    // 4. Strict Guardian Privacy on /seals and /receipts/:hash/inclusion
    const g1Seal = (
      await app.inject({ method: 'GET', url: `/api/trips/${TRIP_ID}/seals`, headers: { 'x-actor-id': 'guardian-1' } })
    ).json() as TripSealAuditView;
    expect(g1Seal.redeemer).toBeUndefined();
    expect(g1Seal.inclusionProofs.every((p) => p.kind !== 'gate_batch')).toBe(true);
    expect(g1Seal.inclusionProofs.every((p) => p.riderIds.every((id) => id === 'child-1' || id === 'child-2'))).toBe(
      true,
    );

    // guardian-1 can fetch their own receipt inclusion proof (200)
    const ownProofRes = await app.inject({
      method: 'GET',
      url: `/api/trips/${TRIP_ID}/receipts/${h1f1R}/inclusion`,
      headers: { 'x-actor-id': 'guardian-1' },
    });
    expect(ownProofRes.statusCode).toBe(200);
    expect(ownProofRes.json().verified).toBe(true);

    // guardian-1 CANNOT fetch guardian-2's receipt inclusion proof (403 forbidden!)
    const otherProofRes = await app.inject({
      method: 'GET',
      url: `/api/trips/${TRIP_ID}/receipts/${h1f2R}/inclusion`,
      headers: { 'x-actor-id': 'guardian-1' },
    });
    expect(otherProofRes.statusCode).toBe(403);

    // 5. Record published Cardano + Midnight seal receipts & verify GET /api/seals/preprod
    const nonRevRecord = await app.inject({
      method: 'POST',
      url: `/api/trips/${TRIP_ID}/seals/record`,
      headers: { 'x-actor-id': 'guardian-1' },
      payload: { cardanoTxHash: '1'.repeat(64) },
    });
    expect(nonRevRecord.statusCode).toBe(403);

    const recordRes = await app.inject({
      method: 'POST',
      url: `/api/trips/${TRIP_ID}/seals/record`,
      headers: { 'x-actor-id': 'reviewer-1' },
      payload: {
        cardanoTxHash: '56450ae42331a57602c7b8d2bea444541ebe7f37fd849a8583762a5838d004ff',
        cardanoPolicyId: '05feef963bba81f0e1e03809a0a4070b80a970bb18b2d33893cda19f',
        midnightContractAddress: 'a0d469a4e49bcebe806ff05a3e040d4a93dd40655316584d9b93a03112ac8ddb',
        midnightIssueTxIds: ['00752505b3a58bcb7549dda7b9ed7ff268fcf53ab4b5da37e18f164851adce1056'],
        midnightSpendTxIds: ['009be2fa1c431d9fc390dddffce9cfde9a7bfa797391a3757a530a306d501f7216'],
      },
    });
    expect(recordRes.statusCode).toBe(201);
    expect(recordRes.json().seal.explorerUrl).toContain('preprod.cardanoscan.io/transaction/56450ae4');

    const preprodRes = await app.inject({
      method: 'GET',
      url: '/api/seals/preprod',
      headers: { 'x-actor-id': 'guardian-1' },
    });
    expect(preprodRes.statusCode).toBe(200);
    expect(preprodRes.json().txHash).toBe('56450ae42331a57602c7b8d2bea444541ebe7f37fd849a8583762a5838d004ff');
    expect(preprodRes.json().trips.map((t: { outcome: string }) => t.outcome)).toEqual([
      'Complete',
      'Discrepancy',
      'Incomplete',
    ]);

    await app.close();
  });

  it('produces Discrepancy outcome (mismatch fault, 0 missingRequired) when all stages are present with a headcount mismatch', async () => {
    const now = BASE_TIME + 10_000;
    const app = buildApp({
      clock: () => now,
      watchdogIntervalMs: false,
      fixturesPath: resolve(fixturesDir, 'seed.json'),
      registryFixturePath: resolve(fixturesDir, 'registry.json'),
    });

    const d1 = actorKey('driver-1');
    const g2 = actorKey('guardian-2');
    const gateA = actorKey('gate-a');
    const gateB = actorKey('gate-b');

    // Mark school-a riders (child-1, child-2) absent so only school-b (child-3, child-4) is required
    const absA = {
      tripId: TRIP_ID,
      schoolId: 'school-a',
      changeKind: 'confirmed_absence' as const,
      entries: [
        { riderId: 'child-1', expectedVersion: 1 },
        { riderId: 'child-2', expectedVersion: 1 },
      ],
      note: 'School-A holiday',
      signedByActorId: 'gate-a',
      signedAt: now,
    };
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/api/trips/${TRIP_ID}/schedules/bulk`,
          headers: { 'x-actor-id': 'gate-a' },
          payload: {
            ...absA,
            signerPublicKeyHex: gateA.publicKeyHex,
            signatureHex: signBulkScheduleEdit(absA, gateA.secretKey),
          },
        })
      ).statusCode,
    ).toBe(200);

    const h1b = makeStopEvidence({
      event: 'H1',
      stopId: 'stop-2',
      giverRole: 'guardian',
      receiverRole: 'driver',
      giverSecretKey: g2.secretKey,
      giverPublicKey: g2.publicKeyHex,
      receiverSecretKey: d1.secretKey,
      receiverPublicKey: d1.publicKeyHex,
      children: [
        { childRef: childRefOf('child-3'), priorReceipt: null },
        { childRef: childRefOf('child-4'), priorReceipt: null },
      ],
      issuedAt: BASE_TIME,
      capturedAt: BASE_TIME + 3_000,
      nonceByte: 0x71,
    });
    const h1R = (
      await app.inject({ method: 'POST', url: '/api/handovers', headers: { 'x-actor-id': 'driver-1' }, payload: h1b })
    ).json().receipt as string;

    // H2 at school-b has MISMATCH (driver observes child-3 & child-4, gate observes only child-3) -> opens gate_mismatch case
    const h2Mismatch = makeGateEvidence({
      schoolId: 'school-b',
      phase: 'H2',
      batchId: 'h2-b-mismatch',
      roster: SCHOOL_B_ROSTER,
      receiverObserved: [childRefOf('child-3')],
      giverObserved: SCHOOL_B_ROSTER,
      parents: [
        { childRef: childRefOf('child-3'), parentReceipt: h1R },
        { childRef: childRefOf('child-4'), parentReceipt: h1R },
      ],
      giverSecretKey: d1.secretKey,
      giverPublicKey: d1.publicKeyHex,
      receiverSecretKey: gateB.secretKey,
      receiverPublicKey: gateB.publicKeyHex,
      issuedAt: BASE_TIME + 2_000,
      capturedAt: BASE_TIME + 6_000,
      nonceByte: 0x72,
    });
    const h2MismatchRes = (
      await app.inject({ method: 'POST', url: '/api/gate-claims', headers: { 'x-actor-id': 'gate-b' }, payload: h2Mismatch })
    ).json();

    // Follow-up H2 confirms child-4 at school-b so H3 & H4 can complete for BOTH riders (0 missingRequired, open mismatch!)
    const h2Followup = makeGateEvidence({
      schoolId: 'school-b',
      phase: 'H2',
      batchId: 'h2-b-followup',
      roster: SCHOOL_B_ROSTER,
      receiverObserved: [childRefOf('child-4')],
      giverObserved: [childRefOf('child-4')],
      parents: [{ childRef: childRefOf('child-4'), parentReceipt: h1R }],
      giverSecretKey: d1.secretKey,
      giverPublicKey: d1.publicKeyHex,
      receiverSecretKey: gateB.secretKey,
      receiverPublicKey: gateB.publicKeyHex,
      issuedAt: BASE_TIME + 2_500,
      capturedAt: BASE_TIME + 6_500,
      nonceByte: 0x75,
    });
    const h2FollowupRes = (
      await app.inject({ method: 'POST', url: '/api/gate-claims', headers: { 'x-actor-id': 'gate-b' }, payload: h2Followup })
    ).json();

    // H3 at school-b boards BOTH child-3 and child-4 cleanly
    const h3b = makeGateEvidence({
      schoolId: 'school-b',
      phase: 'H3',
      batchId: 'h3-b-all',
      roster: SCHOOL_B_ROSTER,
      receiverObserved: SCHOOL_B_ROSTER,
      giverObserved: SCHOOL_B_ROSTER,
      parents: [
        { childRef: childRefOf('child-3'), parentReceipt: h2MismatchRes.riderReceipts['child-3'] },
        { childRef: childRefOf('child-4'), parentReceipt: h2FollowupRes.riderReceipts['child-4'] },
      ],
      giverSecretKey: gateB.secretKey,
      giverPublicKey: gateB.publicKeyHex,
      receiverSecretKey: d1.secretKey,
      receiverPublicKey: d1.publicKeyHex,
      issuedAt: BASE_TIME + 3_000,
      capturedAt: BASE_TIME + 7_000,
      nonceByte: 0x73,
    });
    const h3Res = (
      await app.inject({ method: 'POST', url: '/api/gate-claims', headers: { 'x-actor-id': 'driver-1' }, payload: h3b })
    ).json();

    // H4 returns BOTH child-3 and child-4 cleanly -> missingRequired === 0 while mismatch > 0 => Discrepancy!
    const h4b = makeStopEvidence({
      event: 'H4',
      stopId: 'stop-2',
      giverRole: 'driver',
      receiverRole: 'guardian',
      giverSecretKey: d1.secretKey,
      giverPublicKey: d1.publicKeyHex,
      receiverSecretKey: g2.secretKey,
      receiverPublicKey: g2.publicKeyHex,
      children: [
        { childRef: childRefOf('child-3'), priorReceipt: h3Res.riderReceipts['child-3'] },
        { childRef: childRefOf('child-4'), priorReceipt: h3Res.riderReceipts['child-4'] },
      ],
      issuedAt: BASE_TIME + 4_000,
      capturedAt: BASE_TIME + 8_000,
      nonceByte: 0x74,
    });
    const h4Res = await app.inject({ method: 'POST', url: '/api/handovers', headers: { 'x-actor-id': 'driver-1' }, payload: h4b });
    expect(h4Res.statusCode).toBe(200);

    const discSeal = (
      await app.inject({ method: 'GET', url: `/api/trips/${TRIP_ID}/seals`, headers: { 'x-actor-id': 'reviewer-1' } })
    ).json() as TripSealAuditView;
    expect(discSeal.outcome).toBe('Discrepancy');
    expect(discSeal.faults).toEqual(['mismatch']);
    expect(discSeal.missingRequired.missingGates).toEqual([]);
    expect(discSeal.missingRequired.missingStops).toBe(0);
    expect(discSeal.mismatches.mismatchedBatchIds).toContain('h2-b-mismatch');
    expect(discSeal.mismatches.openCaseCount).toBeGreaterThan(0);

    await app.close();
  });

  it('opens safeguarding cases when /api/sync receives stale plan versions (stop + release) and seals exported TripDayEvidence as Discrepancy', async () => {
    let now = BASE_TIME + 10_000;
    const app = buildApp({
      clock: () => now,
      watchdogIntervalMs: false,
      fixturesPath: resolve(fixturesDir, 'seed.json'),
      registryFixturePath: resolve(fixturesDir, 'registry.json'),
    });

    const d1 = actorKey('driver-1');
    const g2 = actorKey('guardian-2');
    const gateA = actorKey('gate-a');
    const gateB = actorKey('gate-b');

    // Mark school-a absent (v1 -> v2) and complete clean v1 flow (H1 -> H2 -> H3 -> H4) for school-b
    const absA = {
      tripId: TRIP_ID,
      schoolId: 'school-a',
      changeKind: 'confirmed_absence' as const,
      entries: [
        { riderId: 'child-1', expectedVersion: 1 },
        { riderId: 'child-2', expectedVersion: 1 },
      ],
      note: 'School-A closed',
      signedByActorId: 'gate-a',
      signedAt: now,
    };
    await app.inject({
      method: 'POST',
      url: `/api/trips/${TRIP_ID}/schedules/bulk`,
      headers: { 'x-actor-id': 'gate-a' },
      payload: { ...absA, signerPublicKeyHex: gateA.publicKeyHex, signatureHex: signBulkScheduleEdit(absA, gateA.secretKey) },
    });

    const h1b = makeStopEvidence({
      event: 'H1',
      stopId: 'stop-2',
      giverRole: 'guardian',
      receiverRole: 'driver',
      giverSecretKey: g2.secretKey,
      giverPublicKey: g2.publicKeyHex,
      receiverSecretKey: d1.secretKey,
      receiverPublicKey: d1.publicKeyHex,
      children: [
        { childRef: childRefOf('child-3'), priorReceipt: null },
        { childRef: childRefOf('child-4'), priorReceipt: null },
      ],
      issuedAt: BASE_TIME,
      capturedAt: BASE_TIME + 2_000,
      nonceByte: 0x81,
    });
    const h1R = (
      await app.inject({ method: 'POST', url: '/api/handovers', headers: { 'x-actor-id': 'driver-1' }, payload: h1b })
    ).json().receipt as string;

    const h2b = makeGateEvidence({
      schoolId: 'school-b',
      phase: 'H2',
      batchId: 'h2-b-stale-test',
      roster: SCHOOL_B_ROSTER,
      receiverObserved: SCHOOL_B_ROSTER,
      giverObserved: SCHOOL_B_ROSTER,
      parents: [
        { childRef: childRefOf('child-3'), parentReceipt: h1R },
        { childRef: childRefOf('child-4'), parentReceipt: h1R },
      ],
      giverSecretKey: d1.secretKey,
      giverPublicKey: d1.publicKeyHex,
      receiverSecretKey: gateB.secretKey,
      receiverPublicKey: gateB.publicKeyHex,
      issuedAt: BASE_TIME + 3_000,
      capturedAt: BASE_TIME + 5_000,
      nonceByte: 0x82,
    });
    const h2Res = (
      await app.inject({ method: 'POST', url: '/api/gate-claims', headers: { 'x-actor-id': 'gate-b' }, payload: h2b })
    ).json();

    const h3b = makeGateEvidence({
      schoolId: 'school-b',
      phase: 'H3',
      batchId: 'h3-b-stale-test',
      roster: SCHOOL_B_ROSTER,
      receiverObserved: SCHOOL_B_ROSTER,
      giverObserved: SCHOOL_B_ROSTER,
      parents: [
        { childRef: childRefOf('child-3'), parentReceipt: h2Res.riderReceipts['child-3'] },
        { childRef: childRefOf('child-4'), parentReceipt: h2Res.riderReceipts['child-4'] },
      ],
      giverSecretKey: gateB.secretKey,
      giverPublicKey: gateB.publicKeyHex,
      receiverSecretKey: d1.secretKey,
      receiverPublicKey: d1.publicKeyHex,
      issuedAt: BASE_TIME + 4_000,
      capturedAt: BASE_TIME + 6_000,
      nonceByte: 0x83,
    });
    const h3Res = (
      await app.inject({ method: 'POST', url: '/api/gate-claims', headers: { 'x-actor-id': 'driver-1' }, payload: h3b })
    ).json();

    const h4b = makeStopEvidence({
      event: 'H4',
      stopId: 'stop-2',
      giverRole: 'driver',
      receiverRole: 'guardian',
      giverSecretKey: d1.secretKey,
      giverPublicKey: d1.publicKeyHex,
      receiverSecretKey: g2.secretKey,
      receiverPublicKey: g2.publicKeyHex,
      children: [
        { childRef: childRefOf('child-3'), priorReceipt: h3Res.riderReceipts['child-3'] },
        { childRef: childRefOf('child-4'), priorReceipt: h3Res.riderReceipts['child-4'] },
      ],
      issuedAt: BASE_TIME + 5_000,
      capturedAt: BASE_TIME + 7_000,
      nonceByte: 0x84,
    });
    expect(
      (await app.inject({ method: 'POST', url: '/api/handovers', headers: { 'x-actor-id': 'driver-1' }, payload: h4b })).statusCode,
    ).toBe(200);

    // Gate-B bumps child-4 plan v1 -> v2 (stale plan for any v1 offline item)
    const bumpEdit = {
      tripId: TRIP_ID,
      riderIds: ['child-4'],
      expectedVersion: 1,
      changeKind: 'schedule_edit' as const,
      note: 'Late club schedule change',
      signedByActorId: 'gate-b',
      signedAt: now,
    };
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/api/trips/${TRIP_ID}/plans`,
          headers: { 'x-actor-id': 'gate-b' },
          payload: {
            ...bumpEdit,
            signerPublicKeyHex: gateB.publicKeyHex,
            signatureHex: signPlanEdit(bumpEdit, gateB.secretKey),
          },
        })
      ).statusCode,
    ).toBe(200);

    // Stale offline stop + stale offline self-release submitted to /api/sync MUST open safeguarding cases
    const staleH1 = makeStopEvidence({
      event: 'H1',
      stopId: 'stop-2',
      planVersion: 1,
      giverRole: 'guardian',
      receiverRole: 'driver',
      giverSecretKey: g2.secretKey,
      giverPublicKey: g2.publicKeyHex,
      receiverSecretKey: d1.secretKey,
      receiverPublicKey: d1.publicKeyHex,
      children: [{ childRef: childRefOf('child-4'), priorReceipt: null }],
      issuedAt: BASE_TIME + 6_000,
      capturedAt: BASE_TIME + 8_000,
      nonceByte: 0x85,
    });
    const staleRelease: ReleaseStatement = {
      tripId: TRIP_ID,
      stopId: 'stop-2',
      planVersion: 1,
      driverKey: d1.publicKeyHex,
      children: [{ childRef: childRefOf('child-4'), priorReceipt: h3Res.riderReceipts['child-4'] }],
      capturedAt: BASE_TIME + 6_500,
    };
    const syncRes = await app.inject({
      method: 'POST',
      url: '/api/sync',
      headers: { 'x-actor-id': 'driver-1' },
      payload: {
        items: [
          { clientItemId: 'stale-stop', kind: 'stop', evidence: staleH1 },
          {
            clientItemId: 'stale-rel',
            kind: 'release',
            statement: staleRelease,
            driverSignature: signRelease(staleRelease, d1.secretKey),
          },
        ],
      },
    });
    const syncBody = syncRes.json() as SyncOfflineQueueResult;
    expect(syncBody.flaggedForReview).toBe(true);
    expect(syncBody.results[0]!.error).toBe('stale_plan_version');
    expect(syncBody.results[0]!.reviewCaseIds.length).toBe(1);
    expect(syncBody.results[1]!.error).toBe('stale_plan_version');
    expect(syncBody.results[1]!.reviewCaseIds.length).toBe(1);

    // Export manifest + TripDayEvidence after cutoff -> openCases > 0 turns seal into Discrepancy!
    const cutoff = BASE_TIME + 120_000;
    now = cutoff + 2_000;
    const exportRes = await app.inject({
      method: 'POST',
      url: '/api/vans/van-1/day-export',
      headers: { 'x-actor-id': 'reviewer-1' },
      payload: { dayStart: DAY_START, cutoff },
    });
    expect(exportRes.statusCode).toBe(201);
    const signed = exportRes.json().signed as SignedDayManifest;
    const evidence = exportRes.json().evidence as TripDayEvidence[];
    expect(evidence[0]!.openCases).toBe(2);

    const regDataset = loadRegistryDataset(resolve(fixturesDir, 'registry.json'));
    const sealed = buildTripSeal(
      { ...evidence[0]!, trip: signed.manifest.trips[0]! },
      { dayStart: signed.manifest.dayStart, cutoff: signed.manifest.cutoff, registry: regDataset.registry },
    );
    expect(sealed.datum.outcome).toBe('Discrepancy');
    expect(sealed.datum.faults).toEqual(['mismatch']);

    await app.close();
  });
});

// ============================================================================
// 5. Real Outbound Text.lk SMS Delivery + Ack Expiry, Single-Use & Escalation Cancel
// ============================================================================

describe('28 Nov — Real outbound Text.lk SMS dispatch, failure recording, ack expiry, single-use & escalation cancellation', () => {
  it('posts exact Text.lk v3 API payload/headers, records HTTP failure accurately, and enforces single-use & expiry on SMS ack tokens', async () => {
    const fetchCalls: { url: string; init: RequestInit }[] = [];
    const originalFetch = globalThis.fetch;

    try {
      globalThis.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        fetchCalls.push({ url: String(input), init: init ?? {} });
        if (fetchCalls.length === 1) {
          return new Response(JSON.stringify({ status: 'success' }), { status: 200 });
        }
        return new Response('Gateway timeout', { status: 502 });
      }) as typeof fetch;

      const textLkConfig = loadStagingConfig({
        SMS_PROVIDER: 'textlk',
        SMS_API_KEY: 'test-textlk-token-123',
        SMS_SENDER_ID: 'ProofPath',
      });
      const dispatcher = createDefaultSmsDispatcher(textLkConfig);

      const okRes = await dispatcher('+94771234567', 'ProofPath test alert');
      expect(okRes.status).toBe('sent');
      expect(okRes.mode).toBe('live');
      expect(fetchCalls[0]!.url).toBe('https://app.text.lk/api/v3/sms/send');
      const headers = fetchCalls[0]!.init.headers as Record<string, string>;
      expect(headers.Authorization).toBe('Bearer test-textlk-token-123');
      expect(JSON.parse(String(fetchCalls[0]!.init.body))).toEqual({
        recipient: '+94771234567',
        sender_id: 'ProofPath',
        type: 'plain',
        message: 'ProofPath test alert',
      });

      const failRes = await dispatcher('+94771234567', 'ProofPath failing alert');
      expect(failRes.status).toBe('failed');
      expect(failRes.mode).toBe('live');
      expect(failRes.error).toContain('HTTP 502');
    } finally {
      globalThis.fetch = originalFetch;
    }

    // Ack expiry, single-use & escalation cancellation end-to-end
    let now = BASE_TIME;
    const smsLog: { phone: string; message: string }[] = [];
    const app = buildApp({
      clock: () => now,
      watchdogIntervalMs: false,
      alertEscalationMs: 60_000,
      ackTokenTtlMs: 30_000,
      fixturesPath: resolve(fixturesDir, 'seed.json'),
      registryFixturePath: resolve(fixturesDir, 'registry.json'),
      stagingConfig: { ...loadStagingConfig({}), smsTestRecipient: '+94770009999' },
      smsDispatcher: async (phone, message) => {
        smsLog.push({ phone, message });
        return { status: 'sent', mode: 'live', note: 'Dispatched via Text.lk' };
      },
    });

    await app.inject({
      method: 'POST',
      url: `/api/trips/${TRIP_ID}/watchdogs`,
      headers: { 'x-actor-id': 'reviewer-1' },
      payload: {
        windows: [{ phase: 'H1', schoolId: 'school-b', deadlineAtMs: BASE_TIME + 5_000 }],
      },
    });

    now = BASE_TIME + 10_000;
    const tick1 = await app.inject({
      method: 'POST',
      url: '/api/alerts/watchdog/tick',
      headers: { 'x-actor-id': 'reviewer-1' },
    });
    const alertId = tick1.json().missedWindowAlerts[0].id as string;

    const tokenMatch = smsLog[0]!.message.match(/token=([0-9a-f]+)/);
    expect(tokenMatch).not.toBeNull();
    const rawToken = tokenMatch![1]!;

    const ack1 = await app.inject({
      method: 'POST',
      url: `/api/alerts/${alertId}/ack`,
      payload: { channel: 'sms_link', ackToken: rawToken },
    });
    expect(ack1.statusCode).toBe(200);
    expect(ack1.json().escalationCancelled).toBe(true);

    // Second use of same token -> 410 ack_token_already_used
    const ack2 = await app.inject({
      method: 'POST',
      url: `/api/alerts/${alertId}/ack`,
      payload: { channel: 'sms_link', ackToken: rawToken },
    });
    expect(ack2.statusCode).toBe(410);
    expect(ack2.json().error).toBe('ack_token_already_used');

    // Advance past escalation deadline -> NO Tier 3 escalation occurs!
    now = BASE_TIME + 10 * 60_000;
    const tick2 = await app.inject({
      method: 'POST',
      url: '/api/alerts/watchdog/tick',
      headers: { 'x-actor-id': 'reviewer-1' },
    });
    expect(tick2.json().escalatedAlerts).toEqual([]);

    // Trigger a second watchdog alert and let its ack token expire (> 30s TTL) -> 410 ack_token_expired
    await app.inject({
      method: 'POST',
      url: `/api/trips/${TRIP_ID}/watchdogs`,
      headers: { 'x-actor-id': 'reviewer-1' },
      payload: {
        windows: [{ phase: 'H2', schoolId: 'school-b', deadlineAtMs: now - 1_000 }],
      },
    });
    const prevSmsCount = smsLog.length;
    const tick3 = await app.inject({
      method: 'POST',
      url: '/api/alerts/watchdog/tick',
      headers: { 'x-actor-id': 'reviewer-1' },
    });
    const alert2Id = tick3.json().missedWindowAlerts[0].id as string;
    const rawToken2 = smsLog[prevSmsCount]!.message.match(/token=([0-9a-f]+)/)![1]!;

    now += 40_000; // Past 30s ackTokenTtlMs!
    const expiredAck = await app.inject({
      method: 'POST',
      url: `/api/alerts/${alert2Id}/ack`,
      payload: { channel: 'sms_link', ackToken: rawToken2 },
    });
    expect(expiredAck.statusCode).toBe(410);
    expect(expiredAck.json().error).toBe('ack_token_expired');

    await app.close();
  });

  it('immediately removes queued stop and self_release items and opens parent_conflict when a different parent commits', async () => {
    let now = BASE_TIME;
    const app = buildApp({
      clock: () => now,
      watchdogIntervalMs: false,
      fixturesPath: resolve(fixturesDir, 'seed.json'),
      registryFixturePath: resolve(fixturesDir, 'registry.json'),
    });

    const g1 = actorKey('guardian-1');
    const g2 = actorKey('guardian-2');
    const d1 = actorKey('driver-1');
    const sub = actorKey('driver-sub-1');
    const gateA = actorKey('gate-a');

    // Move school-a children (child-1, child-2) to school (H1 -> H2)
    const h1 = makeStopEvidence({
      event: 'H1',
      stopId: 'stop-1',
      giverRole: 'guardian',
      receiverRole: 'driver',
      giverSecretKey: g1.secretKey,
      giverPublicKey: g1.publicKeyHex,
      receiverSecretKey: d1.secretKey,
      receiverPublicKey: d1.publicKeyHex,
      children: [
        { childRef: childRefOf('child-1'), priorReceipt: null },
        { childRef: childRefOf('child-2'), priorReceipt: null },
      ],
      issuedAt: now,
      capturedAt: now + 3_000,
      nonceByte: 0xd1,
    });
    const h1Receipt = (
      await app.inject({ method: 'POST', url: '/api/handovers', headers: { 'x-actor-id': 'driver-1' }, payload: h1 })
    ).json().receipt as string;

    now += 20_000;
    const h2 = makeGateEvidence({
      schoolId: 'school-a',
      phase: 'H2',
      batchId: 'batch-conflict-h2',
      roster: SCHOOL_A_ROSTER,
      receiverObserved: SCHOOL_A_ROSTER,
      giverObserved: SCHOOL_A_ROSTER,
      parents: [
        { childRef: childRefOf('child-1'), parentReceipt: h1Receipt },
        { childRef: childRefOf('child-2'), parentReceipt: h1Receipt },
      ],
      giverSecretKey: d1.secretKey,
      giverPublicKey: d1.publicKeyHex,
      receiverSecretKey: gateA.secretKey,
      receiverPublicKey: gateA.publicKeyHex,
      issuedAt: now,
      capturedAt: now + 4_000,
      nonceByte: 0xd2,
    });
    const h2Res = await app.inject({
      method: 'POST',
      url: '/api/gate-claims',
      headers: { 'x-actor-id': 'gate-a' },
      payload: h2,
    });
    expect(h2Res.statusCode).toBe(200);
    const h2c1 = h2Res.json().riderReceipts['child-1'] as string;
    const h2c2 = h2Res.json().riderReceipts['child-2'] as string;

    // Authorize self_release for child-3 at school-b (guardian-2 signs v1 -> v2), then bring child-3 through H1 -> H2 (v2)
    now += 20_000;
    const srEdit = {
      tripId: TRIP_ID,
      riderIds: ['child-3'],
      expectedVersion: 1,
      changeKind: 'self_release' as const,
      signedByActorId: 'guardian-2',
      signedAt: now,
    };
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/api/trips/${TRIP_ID}/plans`,
          headers: { 'x-actor-id': 'guardian-2' },
          payload: { ...srEdit, signerPublicKeyHex: g2.publicKeyHex, signatureHex: signPlanEdit(srEdit, g2.secretKey) },
        })
      ).statusCode,
    ).toBe(200);

    const h1c3Init = makeStopEvidence({
      event: 'H1',
      stopId: 'stop-2',
      planVersion: 2,
      giverRole: 'guardian',
      receiverRole: 'driver',
      giverSecretKey: g2.secretKey,
      giverPublicKey: g2.publicKeyHex,
      receiverSecretKey: d1.secretKey,
      receiverPublicKey: d1.publicKeyHex,
      children: [{ childRef: childRefOf('child-3'), priorReceipt: null }],
      issuedAt: now,
      capturedAt: now + 2_000,
      nonceByte: 0xda,
    });
    const h1c3Receipt = (
      await app.inject({ method: 'POST', url: '/api/handovers', headers: { 'x-actor-id': 'driver-1' }, payload: h1c3Init })
    ).json().receipt as string;

    now += 10_000;
    const h2bRes = await app.inject({
      method: 'POST',
      url: '/api/gate-claims',
      headers: { 'x-actor-id': 'gate-b' },
      payload: makeGateEvidence({
        schoolId: 'school-b',
        phase: 'H2',
        batchId: 'batch-conflict-h2b',
        planVersion: 2,
        roster: SCHOOL_B_ROSTER,
        receiverObserved: [childRefOf('child-3')],
        giverObserved: [childRefOf('child-3')],
        parents: [{ childRef: childRefOf('child-3'), parentReceipt: h1c3Receipt }],
        giverSecretKey: d1.secretKey,
        giverPublicKey: d1.publicKeyHex,
        receiverSecretKey: actorKey('gate-b').secretKey,
        receiverPublicKey: actorKey('gate-b').publicKeyHex,
        issuedAt: now,
        capturedAt: now + 3_000,
        nonceByte: 0xdb,
      }),
    });
    expect(h2bRes.statusCode).toBe(200);
    const h2c3 = h2bRes.json().riderReceipts['child-3'] as string;

    // Queue offline H4 for child-1 (v1), offline self_release for child-3 (v2), and offline leg-1 driver_transfer for child-4 (v1)
    // with missing upstream receipts before those parents commit
    now += 10_000;
    const queuedH4 = makeStopEvidence({
      event: 'H4',
      stopId: 'stop-1',
      planVersion: 1,
      giverRole: 'driver',
      receiverRole: 'guardian',
      giverSecretKey: d1.secretKey,
      giverPublicKey: d1.publicKeyHex,
      receiverSecretKey: g1.secretKey,
      receiverPublicKey: g1.publicKeyHex,
      children: [{ childRef: childRefOf('child-1'), priorReceipt: 'aa'.repeat(32) }],
      issuedAt: now - 5_000,
      capturedAt: now,
      nonceByte: 0xd3,
    });
    const queuedRelease: ReleaseStatement = {
      tripId: TRIP_ID,
      stopId: 'stop-2',
      planVersion: 2,
      driverKey: d1.publicKeyHex,
      children: [{ childRef: childRefOf('child-3'), priorReceipt: 'bb'.repeat(32) }],
      capturedAt: now,
    };
    const queuedTransfer = makeStopEvidence({
      event: 'driver_transfer',
      stopId: 'breakdown:stop-2',
      planVersion: 1,
      giverRole: 'driver',
      receiverRole: 'driver',
      giverSecretKey: d1.secretKey,
      giverPublicKey: d1.publicKeyHex,
      receiverSecretKey: sub.secretKey,
      receiverPublicKey: sub.publicKeyHex,
      children: [{ childRef: childRefOf('child-4'), priorReceipt: 'cc'.repeat(32) }],
      issuedAt: now - 5_000,
      capturedAt: now,
      nonceByte: 0xd4,
    });

    const syncQueued = await app.inject({
      method: 'POST',
      url: '/api/sync',
      headers: { 'x-actor-id': 'driver-1' },
      payload: {
        deviceClockMs: now,
        items: [
          { clientItemId: 'q-h4', kind: 'stop', evidence: queuedH4 },
          {
            clientItemId: 'q-rel',
            kind: 'release',
            statement: queuedRelease,
            driverSignature: signRelease(queuedRelease, d1.secretKey),
          },
          { clientItemId: 'q-dt', kind: 'stop', evidence: queuedTransfer },
        ],
      },
    });
    expect(syncQueued.statusCode).toBe(200);
    expect(syncQueued.json().results.map((r: { status: string }) => r.status)).toEqual([
      'buffered',
      'buffered',
      'buffered',
    ]);

    const pendingBefore = await app.inject({
      method: 'GET',
      url: `/api/sync/pending?tripId=${TRIP_ID}`,
      headers: { 'x-actor-id': 'reviewer-1' },
    });
    expect(pendingBefore.json().pendingStopParents).toHaveLength(2);
    expect(pendingBefore.json().pendingReleaseParents).toHaveLength(1);

    // Commit DIFFERENT real parents:
    // 1. Real H3 at school-a (v1) for child-1 & child-2 (differs from aa..)
    now += 15_000;
    const h3Real = makeGateEvidence({
      schoolId: 'school-a',
      phase: 'H3',
      batchId: 'batch-conflict-h3',
      planVersion: 1,
      roster: SCHOOL_A_ROSTER,
      receiverObserved: SCHOOL_A_ROSTER,
      giverObserved: SCHOOL_A_ROSTER,
      parents: [
        { childRef: childRefOf('child-1'), parentReceipt: h2c1 },
        { childRef: childRefOf('child-2'), parentReceipt: h2c2 },
      ],
      giverSecretKey: gateA.secretKey,
      giverPublicKey: gateA.publicKeyHex,
      receiverSecretKey: d1.secretKey,
      receiverPublicKey: d1.publicKeyHex,
      issuedAt: now - 5_000,
      capturedAt: now,
      nonceByte: 0xd5,
    });
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/gate-claims',
          headers: { 'x-actor-id': 'gate-a' },
          payload: h3Real,
        })
      ).statusCode,
    ).toBe(200);

    // 2. Real H3 at school-b (v2) for child-3 (differs from bb..)
    const h3c3Real = makeGateEvidence({
      schoolId: 'school-b',
      phase: 'H3',
      batchId: 'batch-conflict-h3b',
      planVersion: 2,
      roster: SCHOOL_B_ROSTER,
      receiverObserved: [childRefOf('child-3')],
      giverObserved: [childRefOf('child-3')],
      parents: [{ childRef: childRefOf('child-3'), parentReceipt: h2c3 }],
      giverSecretKey: actorKey('gate-b').secretKey,
      giverPublicKey: actorKey('gate-b').publicKeyHex,
      receiverSecretKey: d1.secretKey,
      receiverPublicKey: d1.publicKeyHex,
      issuedAt: now - 5_000,
      capturedAt: now,
      nonceByte: 0xdc,
    });
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/gate-claims',
          headers: { 'x-actor-id': 'gate-b' },
          payload: h3c3Real,
        })
      ).statusCode,
    ).toBe(200);

    // 3. Real H1 for child-4 (v1, differs from cc..)
    const h1c4Real = makeStopEvidence({
      event: 'H1',
      stopId: 'stop-2',
      planVersion: 1,
      giverRole: 'guardian',
      receiverRole: 'driver',
      giverSecretKey: g2.secretKey,
      giverPublicKey: g2.publicKeyHex,
      receiverSecretKey: d1.secretKey,
      receiverPublicKey: d1.publicKeyHex,
      children: [{ childRef: childRefOf('child-4'), priorReceipt: null }],
      issuedAt: now - 5_000,
      capturedAt: now,
      nonceByte: 0xd6,
    });
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/handovers',
          headers: { 'x-actor-id': 'driver-1' },
          payload: h1c4Real,
        })
      ).statusCode,
    ).toBe(200);

    // None of the three queued items may remain stuck in pending queues!
    const pendingAfter = await app.inject({
      method: 'GET',
      url: `/api/sync/pending?tripId=${TRIP_ID}`,
      headers: { 'x-actor-id': 'reviewer-1' },
    });
    expect(pendingAfter.json().pendingStopParents).toEqual([]);
    expect(pendingAfter.json().pendingReleaseParents).toEqual([]);

    // Safeguarding parent_conflict cases must be opened for child-1, child-3, and child-4
    const openCasesRes = await app.inject({
      method: 'GET',
      url: `/api/cases?tripId=${TRIP_ID}&status=open`,
      headers: { 'x-actor-id': 'reviewer-1' },
    });
    const openCases = openCasesRes.json().cases as CustodyCase[];
    const conflictRiders = new Set(
      openCases.filter((c) => c.kind === 'parent_conflict').map((c) => c.riderId),
    );
    expect(conflictRiders.has('child-1')).toBe(true);
    expect(conflictRiders.has('child-3')).toBe(true);
    expect(conflictRiders.has('child-4')).toBe(true);

    // Also verify late-arriving conflicting H4 / self_release after a different H3 already committed is rejected immediately (never buffered)
    now += 10_000;
    const lateConflictH4 = makeStopEvidence({
      event: 'H4',
      stopId: 'stop-1',
      planVersion: 1,
      giverRole: 'driver',
      receiverRole: 'guardian',
      giverSecretKey: d1.secretKey,
      giverPublicKey: d1.publicKeyHex,
      receiverSecretKey: g1.secretKey,
      receiverPublicKey: g1.publicKeyHex,
      children: [{ childRef: childRefOf('child-1'), priorReceipt: 'dd'.repeat(32) }],
      issuedAt: now - 5_000,
      capturedAt: now,
      nonceByte: 0xd7,
    });
    const lateConflictRel: ReleaseStatement = {
      tripId: TRIP_ID,
      stopId: 'stop-2',
      planVersion: 2,
      driverKey: d1.publicKeyHex,
      children: [{ childRef: childRefOf('child-3'), priorReceipt: 'ee'.repeat(32) }],
      capturedAt: now,
    };
    const lateSync = await app.inject({
      method: 'POST',
      url: '/api/sync',
      headers: { 'x-actor-id': 'driver-1' },
      payload: {
        deviceClockMs: now,
        items: [
          { clientItemId: 'late-h4', kind: 'stop', evidence: lateConflictH4 },
          {
            clientItemId: 'late-rel',
            kind: 'release',
            statement: lateConflictRel,
            driverSignature: signRelease(lateConflictRel, d1.secretKey),
          },
        ],
      },
    });
    expect(lateSync.statusCode).toBe(200);
    for (const r of lateSync.json().results as { status: string; error?: string; reviewCaseIds: string[] }[]) {
      expect(r.status).toBe('rejected');
      expect(r.error).toBe('parent_receipt_mismatch');
      expect(r.reviewCaseIds.length).toBeGreaterThan(0);
    }
    const pendingEnd = await app.inject({
      method: 'GET',
      url: `/api/sync/pending?tripId=${TRIP_ID}`,
      headers: { 'x-actor-id': 'reviewer-1' },
    });
    expect(pendingEnd.json().pendingStopParents).toEqual([]);
    expect(pendingEnd.json().pendingReleaseParents).toEqual([]);

    await app.close();
  });

  it('covers expectedStages, watchdogWindows deadlines and nextContactPhone under bulk schedule signatures', async () => {
    let now = BASE_TIME;
    const app = buildApp({
      clock: () => now,
      watchdogIntervalMs: false,
      fixturesPath: resolve(fixturesDir, 'seed.json'),
      registryFixturePath: resolve(fixturesDir, 'registry.json'),
    });

    const gateA = actorKey('gate-a');
    const signedPayload = {
      tripId: TRIP_ID,
      schoolId: 'school-a',
      changeKind: 'schedule_edit' as const,
      entries: [
        { riderId: 'child-1', expectedVersion: 1 },
        { riderId: 'child-2', expectedVersion: 1 },
      ],
      expectedStages: ['H1', 'H2'] as ('H1' | 'H2' | 'H3' | 'H4')[],
      watchdogWindows: [
        { phase: 'H1' as const, deadlineAtMs: now + 45_000, nextContactPhone: '+94775551111' },
      ],
      note: 'Afternoon pickup cancelled; escalate to school office',
      signedByActorId: 'gate-a',
      signedAt: now,
    };
    const validSignature = signBulkScheduleEdit(signedPayload, gateA.secretKey);

    // 1. Tampering expectedStages invalidates signature -> 401
    const tamperStages = await app.inject({
      method: 'POST',
      url: `/api/trips/${TRIP_ID}/schedules/bulk`,
      headers: { 'x-actor-id': 'gate-a' },
      payload: {
        ...signedPayload,
        expectedStages: ['H1', 'H2', 'H3', 'H4'],
        signerPublicKeyHex: gateA.publicKeyHex,
        signatureHex: validSignature,
      },
    });
    expect(tamperStages.statusCode).toBe(401);
    expect(tamperStages.json().error).toBe('invalid_signature');

    // 2. Tampering watchdog deadlineAtMs invalidates signature -> 401
    const tamperDeadline = await app.inject({
      method: 'POST',
      url: `/api/trips/${TRIP_ID}/schedules/bulk`,
      headers: { 'x-actor-id': 'gate-a' },
      payload: {
        ...signedPayload,
        watchdogWindows: [
          { phase: 'H1', deadlineAtMs: now + 90_000, nextContactPhone: '+94775551111' },
        ],
        signerPublicKeyHex: gateA.publicKeyHex,
        signatureHex: validSignature,
      },
    });
    expect(tamperDeadline.statusCode).toBe(401);
    expect(tamperDeadline.json().error).toBe('invalid_signature');

    // 3. Tampering nextContactPhone invalidates signature -> 401
    const tamperPhone = await app.inject({
      method: 'POST',
      url: `/api/trips/${TRIP_ID}/schedules/bulk`,
      headers: { 'x-actor-id': 'gate-a' },
      payload: {
        ...signedPayload,
        watchdogWindows: [
          { phase: 'H1', deadlineAtMs: now + 45_000, nextContactPhone: '+94779999999' },
        ],
        signerPublicKeyHex: gateA.publicKeyHex,
        signatureHex: validSignature,
      },
    });
    expect(tamperPhone.statusCode).toBe(401);
    expect(tamperPhone.json().error).toBe('invalid_signature');

    // 4. Negative deadline / blank phone returns clean 400 malformed_request
    const badWatchdogInput = await app.inject({
      method: 'POST',
      url: `/api/trips/${TRIP_ID}/schedules/bulk`,
      headers: { 'x-actor-id': 'gate-a' },
      payload: {
        ...signedPayload,
        watchdogWindows: [{ phase: 'H1', deadlineAtMs: -1, nextContactPhone: '   ' }],
        signerPublicKeyHex: gateA.publicKeyHex,
        signatureHex: validSignature,
      },
    });
    expect(badWatchdogInput.statusCode).toBe(400);
    expect(badWatchdogInput.json().error).toBe('malformed_request');

    // 5. Untampered signed bulk schedule commits cleanly with expectedStages and watchdogWindows
    const okRes = await app.inject({
      method: 'POST',
      url: `/api/trips/${TRIP_ID}/schedules/bulk`,
      headers: { 'x-actor-id': 'gate-a' },
      payload: {
        ...signedPayload,
        signerPublicKeyHex: gateA.publicKeyHex,
        signatureHex: validSignature,
      },
    });
    expect(okRes.statusCode).toBe(200);
    expect(okRes.json().updatedRiders[0].expectedStages).toEqual(['H1', 'H2']);

    now += 50_000;
    const tickRes = await app.inject({
      method: 'POST',
      url: '/api/alerts/watchdog/tick',
      headers: { 'x-actor-id': 'reviewer-1' },
    });
    expect(tickRes.statusCode).toBe(200);
    const missed = tickRes.json().missedWindowAlerts as CustodyAlert[];
    expect(missed.some((a) => a.schoolIds.includes('school-a') && a.nextContactPhone === '+94775551111')).toBe(true);

    await app.close();
  });

  it('routes missed H1 and H3 watchdog alarms to the substitute driver instead of the original driver after a transfer', async () => {
    let now = BASE_TIME;
    const sentPushes: { endpoint: string; alertId: string }[] = [];
    const sentSms: { recipient: string; message: string }[] = [];

    const app = buildApp({
      clock: () => now,
      watchdogIntervalMs: false,
      fixturesPath: resolve(fixturesDir, 'seed.json'),
      registryFixturePath: resolve(fixturesDir, 'registry.json'),
      stagingConfig: { ...loadStagingConfig({}), smsTestRecipient: '+94770009999' },
      pushDispatcher: async (sub, payload) => {
        sentPushes.push({ endpoint: sub.endpoint, alertId: payload.alertId });
        return { status: 'sent', mode: 'live', note: 'Push delivered' };
      },
      smsDispatcher: async (recipient, message) => {
        sentSms.push({ recipient, message });
        return { status: 'sent', mode: 'live', note: 'SMS delivered' };
      },
    });

    // Configure SMS phone and Web Push subscription for original driver-1 upfront
    expect(
      (
        await app.inject({
          method: 'PUT',
          url: '/api/alerts/contacts',
          headers: { 'x-actor-id': 'driver-1' },
          payload: { phone: '94771110001' },
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/alerts/subscribe',
          headers: { 'x-actor-id': 'driver-1' },
          payload: { endpoint: 'https://push.example/sub/driver-1', keys: { p256dh: 'p-d1', auth: 'a-d1' } },
        })
      ).statusCode,
    ).toBe(201);

    const g1 = actorKey('guardian-1');
    const d1 = actorKey('driver-1');
    const sub = actorKey('driver-sub-1');
    const gateA = actorKey('gate-a');

    // driver-1 boards child-1 & child-2 (H1), leaving school-b riders (child-3, child-4) waiting at guardian for H1
    const h1A = makeStopEvidence({
      event: 'H1',
      stopId: 'stop-1',
      giverRole: 'guardian',
      receiverRole: 'driver',
      giverSecretKey: g1.secretKey,
      giverPublicKey: g1.publicKeyHex,
      receiverSecretKey: d1.secretKey,
      receiverPublicKey: d1.publicKeyHex,
      children: [
        { childRef: childRefOf('child-1'), priorReceipt: null },
        { childRef: childRefOf('child-2'), priorReceipt: null },
      ],
      issuedAt: now,
      capturedAt: now + 2_000,
      nonceByte: 0xe1,
    });
    const h1AReceipt = (
      await app.inject({ method: 'POST', url: '/api/handovers', headers: { 'x-actor-id': 'driver-1' }, payload: h1A })
    ).json().receipt as string;

    // Breakdown transfer: driver-1 hands onboard riders (child-1, child-2) to driver-sub-1
    now += 10_000;
    const transfer = makeStopEvidence({
      event: 'driver_transfer',
      stopId: 'breakdown:junction-1',
      giverRole: 'driver',
      receiverRole: 'driver',
      giverSecretKey: d1.secretKey,
      giverPublicKey: d1.publicKeyHex,
      receiverSecretKey: sub.secretKey,
      receiverPublicKey: sub.publicKeyHex,
      children: [
        { childRef: childRefOf('child-1'), priorReceipt: h1AReceipt },
        { childRef: childRefOf('child-2'), priorReceipt: h1AReceipt },
      ],
      issuedAt: now,
      capturedAt: now + 2_000,
      nonceByte: 0xe3,
    });
    const transferRes = await app.inject({
      method: 'POST',
      url: '/api/handovers',
      headers: { 'x-actor-id': 'driver-1' },
      payload: transfer,
    });
    expect(transferRes.statusCode).toBe(200);
    const transferReceipt = transferRes.json().receipt as string;

    // Now that driver-sub-1 has taken over via driver_transfer, register push subscription + SMS phone for driver-sub-1
    expect(
      (
        await app.inject({
          method: 'PUT',
          url: '/api/alerts/contacts',
          headers: { 'x-actor-id': 'driver-sub-1' },
          payload: { phone: '94772220002' },
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/alerts/subscribe',
          headers: { 'x-actor-id': 'driver-sub-1' },
          payload: { endpoint: 'https://push.example/sub/driver-sub-1', keys: { p256dh: 'p-sub', auth: 'a-sub' } },
        })
      ).statusCode,
    ).toBe(201);

    // Substitute driver completes H2 at school-a -> child-1 & child-2 now wait at school for H3
    now += 15_000;
    const h2A = makeGateEvidence({
      schoolId: 'school-a',
      phase: 'H2',
      batchId: 'batch-sub-h2a',
      roster: SCHOOL_A_ROSTER,
      receiverObserved: SCHOOL_A_ROSTER,
      giverObserved: SCHOOL_A_ROSTER,
      parents: [
        { childRef: childRefOf('child-1'), parentReceipt: transferReceipt },
        { childRef: childRefOf('child-2'), parentReceipt: transferReceipt },
      ],
      giverSecretKey: sub.secretKey,
      giverPublicKey: sub.publicKeyHex,
      receiverSecretKey: gateA.secretKey,
      receiverPublicKey: gateA.publicKeyHex,
      issuedAt: now,
      capturedAt: now + 2_000,
      nonceByte: 0xe4,
    });
    const h2ARes = await app.inject({
      method: 'POST',
      url: '/api/gate-claims',
      headers: { 'x-actor-id': 'gate-a' },
      payload: h2A,
    });
    expect(h2ARes.statusCode).toBe(200);

    // Configure overdue H1 (school-b waiting at guardian) and H3 (school-a waiting at school) watchdogs
    await app.inject({
      method: 'POST',
      url: `/api/trips/${TRIP_ID}/watchdogs`,
      headers: { 'x-actor-id': 'reviewer-1' },
      payload: {
        windows: [
          { phase: 'H1', schoolId: 'school-b', deadlineAtMs: now + 10_000 },
          { phase: 'H3', schoolId: 'school-a', deadlineAtMs: now + 10_000 },
        ],
      },
    });

    now += 20_000;
    const tickRes = await app.inject({
      method: 'POST',
      url: '/api/alerts/watchdog/tick',
      headers: { 'x-actor-id': 'reviewer-1' },
    });
    expect(tickRes.statusCode).toBe(200);
    await new Promise((r) => setTimeout(r, 25));

    const missed = tickRes.json().missedWindowAlerts as CustodyAlert[];
    const h1Alert = missed.find((a) => a.event === 'H1' && a.schoolIds.includes('school-b'))!;
    const h3Alert = missed.find((a) => a.event === 'H3' && a.schoolIds.includes('school-a'))!;
    expect(h1Alert).toBeDefined();
    expect(h3Alert).toBeDefined();

    for (const alert of [h1Alert, h3Alert]) {
      expect(alert.expectedReceiverActorIds).toContain('driver-sub-1');
      expect(alert.expectedReceiverActorIds).not.toContain('driver-1');
      expect(alert.targetActorIds).toContain('driver-sub-1');
      expect(alert.targetActorIds).not.toContain('driver-1');

      const alertPushes = sentPushes.filter((p) => p.alertId === alert.id);
      expect(alertPushes.some((p) => p.endpoint.includes('/sub/driver-sub-1'))).toBe(true);
      expect(alertPushes.some((p) => p.endpoint.includes('/sub/driver-1'))).toBe(false);

      const smsToOriginalDriver = sentSms.filter(
        (s) => s.recipient === '94771110001' && s.message.includes(alert.id),
      );
      expect(smsToOriginalDriver).toEqual([]);
      const smsToSubDriver = sentSms.filter(
        (s) => s.recipient === '94772220002' && s.message.includes(alert.id),
      );
      expect(smsToSubDriver).toHaveLength(1);
    }

    // Substitute driver sees both missed-window alarms; original driver does not
    const subAlertsRes = await app.inject({
      method: 'GET',
      url: `/api/alerts?tripId=${TRIP_ID}`,
      headers: { 'x-actor-id': 'driver-sub-1' },
    });
    const subMissedIds = (subAlertsRes.json().alerts as CustodyAlert[])
      .filter((a) => a.kind === 'missed_window')
      .map((a) => a.id);
    expect(subMissedIds).toEqual(expect.arrayContaining([h1Alert.id, h3Alert.id]));

    const origAlertsRes = await app.inject({
      method: 'GET',
      url: `/api/alerts?tripId=${TRIP_ID}`,
      headers: { 'x-actor-id': 'driver-1' },
    });
    const origMissedIds = (origAlertsRes.json().alerts as CustodyAlert[])
      .filter((a) => a.kind === 'missed_window')
      .map((a) => a.id);
    expect(origMissedIds).toEqual([]);

    await app.close();
  });
});