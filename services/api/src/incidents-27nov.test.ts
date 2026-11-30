import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  checkCollectorBinding,
  collectorBindingDigest,
  fromHex,
  gateOfferDigest,
  generateKeyPair,
  observedSet,
  parentMap,
  signCollectorApproval,
  signCollectorBinding,
  signGateOffer,
  signGateReturn,
  signStopOffer,
  signStopReturn,
  stopOfferDigest,
  toHex,
  type CollectorBinding,
  type GateEvidence,
  type GateOffer,
  type GateReturn,
  type StopEvidence,
  type StopOffer,
  type StopReturn,
} from '@proofpath/protocol';
import { AlertService } from './alerts.js';
import { buildApp } from './app.js';
import { loadStagingConfig } from './config.js';
import type { CoordinatorPassProofPort, PickupSpendRequest, VerifiedPassProofView } from './passes.js';
import {
  signCaseResolution,
  signInviteClaim,
  signPassApproval,
  signPlanEdit,
  signRouteClose,
} from './signed-actions.js';
import {
  TripStore,
  type ChildPlanRead,
  type CollectorPassRecord,
  type CustodyAlert,
  type CustodyCase,
} from './store.js';

interface KeyFixture {
  actors: { actorId: string; role: string; publicKeyHex: string; secretKeyHex: string }[];
}

const fixturesDir = resolve(import.meta.dirname, '../../../fixtures');
const keyFixture = JSON.parse(readFileSync(resolve(fixturesDir, 'keys.json'), 'utf8')) as KeyFixture;
const seedFixture = JSON.parse(readFileSync(resolve(fixturesDir, 'seed.json'), 'utf8')) as {
  trips: { id: string; riders: { id: string; saltedRef: string; schoolId: string }[] }[];
};

function actorKey(actorId: string) {
  const entry = keyFixture.actors.find((a) => a.actorId === actorId);
  if (!entry) throw new Error(`Missing fixture key for ${actorId}`);
  return {
    publicKeyHex: entry.publicKeyHex,
    secretKey: fromHex(entry.secretKeyHex),
  };
}

function childRefOf(riderId: string): string {
  const rider = seedFixture.trips[0]?.riders.find((r) => r.id === riderId);
  if (!rider) throw new Error(`Missing rider ${riderId}`);
  return rider.saltedRef;
}

const BASE_TIME = 1795650000000; // 2026-11-26 inside demo day

/** In-memory stand-in for Janitha's `PassProofService` implementing `CoordinatorPassProofPort`. */
class MockPassProofPort implements CoordinatorPassProofPort {
  readonly mode = 'local_adapter' as const;
  readonly registered = new Map<string, CollectorBinding>();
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
      return {
        ok: false as const,
        statusCode: errors.includes('malformed_binding') ? 400 : 401,
        error: errors[0]!,
        message: `Binding verification failed: ${errors.join(', ')}`,
      };
    }
    const passId = collectorBindingDigest(input.binding);
    this.registered.set(passId, input.binding);
    const pendingView: VerifiedPassProofView = {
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
    this.views.set(passId, pendingView);
    return { ok: true as const, pass: pendingView };
  }

  setReady(pass: CollectorPassRecord, tag: string, proofDigest: string, overrides: Partial<VerifiedPassProofView> = {}) {
    const key = pass.proofPassId ?? pass.passId;
    this.views.set(key, {
      passId: key,
      status: 'ready',
      mode: 'local_adapter',
      tripId: pass.tripId,
      planVersion: pass.planVersion,
      stopId: pass.stopId,
      childRefs: pass.riderIds.map((rId) => childRefOf(rId)),
      collectorKey: pass.collectorKeyHex,
      tag,
      proofDigest,
      spendTxIds: [],
      ...overrides,
    });
  }

  async acceptWitness() {
    return {
      ok: false as const,
      statusCode: 400 as const,
      error: 'not_implemented_in_mock',
      message: 'Use setReady() in MockPassProofPort',
    };
  }

  status(passId: string) {
    return this.views.get(passId) ?? null;
  }

  async submitSpend(pickup: PickupSpendRequest) {
    this.submittedSpends.push(pickup);
    for (const [k, v] of this.views.entries()) {
      if (v.tag === pickup.tag) {
        const updated: VerifiedPassProofView = {
          ...v,
          status: 'used',
          spendTxIds: [...(v.spendTxIds ?? []), `tx-midnight-spend-${this.submittedSpends.length}`],
        };
        this.views.set(k, updated);
        return { ok: true as const, pass: updated, idempotencyKey: `${k}:${pickup.tag}` };
      }
    }
    return { ok: true as const, pass: { passId: pickup.tag, status: 'used', spendTxIds: ['tx-midnight-spend'] }, idempotencyKey: pickup.tag };
  }
}

function makeStopEvidence(opts: {
  event: StopOffer['event'];
  stopId: string;
  planVersion: number;
  giverRole: StopOffer['giverRole'];
  receiverRole: StopOffer['receiverRole'];
  giverSecret: Uint8Array;
  giverPub: string;
  receiverSecret: Uint8Array;
  receiverPub: string;
  children: { childRef: string; priorReceipt: string | null }[];
  nonceHex: string;
  nowMs: number;
}): StopEvidence {
  const offer: StopOffer = {
    event: opts.event,
    attestation: 'two_device',
    tripId: 'trip-demo-1',
    stopId: opts.stopId,
    planVersion: opts.planVersion,
    giverRole: opts.giverRole,
    receiverRole: opts.receiverRole,
    receiverKey: opts.receiverPub,
    children: opts.children,
    nonce: opts.nonceHex,
    issuedAt: opts.nowMs - 5_000,
    expiresAt: opts.nowMs + 25_000,
  };
  const receiverSignature = signStopOffer(offer, opts.receiverSecret);
  const ret: StopReturn = {
    offerDigest: stopOfferDigest(offer),
    giverKey: opts.giverPub,
    capturedAt: opts.nowMs - 1_000,
  };
  const giverSignature = signStopReturn(ret, opts.giverSecret);
  return { offer, receiverSignature, ret, giverSignature };
}

function makeGateEvidence(opts: {
  schoolId: string;
  phase: 'H2' | 'H3';
  batchId: string;
  planVersion: number;
  giverRole: GateOffer['giverRole'];
  receiverRole: GateOffer['receiverRole'];
  giverSecret: Uint8Array;
  giverPub: string;
  receiverSecret: Uint8Array;
  receiverPub: string;
  roster: string[];
  receiverObserved: string[];
  giverObserved: string[];
  parents: { childRef: string; parentReceipt: string }[];
  nonceHex: string;
  nowMs: number;
}): GateEvidence {
  const recSet = observedSet(opts.roster, opts.receiverObserved);
  const givSet = observedSet(opts.roster, opts.giverObserved);
  const pMap = parentMap(opts.parents);
  const offer: GateOffer = {
    scope: {
      tripId: 'trip-demo-1',
      schoolId: opts.schoolId,
      phase: opts.phase,
      batchId: opts.batchId,
      planVersion: opts.planVersion,
    },
    giverRole: opts.giverRole,
    receiverRole: opts.receiverRole,
    receiverKey: opts.receiverPub,
    rosterSize: recSet.rosterSize,
    observedCount: recSet.observedCount,
    observedRoot: recSet.observedRoot,
    nonce: opts.nonceHex,
    issuedAt: opts.nowMs - 5_000,
    expiresAt: opts.nowMs + 25_000,
  };
  const receiverSignature = signGateOffer(offer, opts.receiverSecret);
  const ret: GateReturn = {
    offerDigest: gateOfferDigest(offer),
    giverKey: opts.giverPub,
    capturedAt: opts.nowMs - 1_000,
    rosterSize: givSet.rosterSize,
    observedCount: givSet.observedCount,
    observedRoot: givSet.observedRoot,
    parentCount: pMap.parentCount,
    parentMapRoot: pMap.parentMapRoot,
  };
  const giverSignature = signGateReturn(ret, opts.giverSecret);
  return {
    offer,
    receiverSignature,
    ret,
    giverSignature,
    roster: opts.roster,
    receiverObserved: opts.receiverObserved,
    giverObserved: opts.giverObserved,
    parents: opts.parents,
  };
}

function extractAckTokenFromSms(message: string): string {
  const match = message.match(/token=([0-9a-f]+)/);
  if (!match?.[1]) throw new Error(`Expected ack token in SMS message: ${message}`);
  return match[1];
}

describe('27 Nov — Plan edits & collector authorisation clearing (Finding #6)', () => {
  it('enforces Ed25519 signatures, role boundaries, version bumps, and ALWAYS clears old collectors on self_release, direct_dropoff & schedule_edit', async () => {
    let now = BASE_TIME;
    const store = new TripStore({ clock: () => now });
    const app = buildApp({ store, clock: () => now, watchdogIntervalMs: false });
    const g1 = actorKey('guardian-1');
    const g2 = actorKey('guardian-2');
    const gateA = actorKey('gate-a');
    const gateB = actorKey('gate-b');
    const col1 = generateKeyPair();
    const col2 = generateKeyPair();
    const col3 = generateKeyPair();

    // 1. Guardian signs gate_pickup on child-1 (holds H3 + removes H4)
    const gateEditPayload = {
      tripId: 'trip-demo-1',
      riderIds: ['child-1'],
      expectedVersion: 1,
      changeKind: 'gate_pickup' as const,
      stopId: 'gate:school-a',
      collectorActorId: 'collector-a1',
      collectorKeyHex: toHex(col1.publicKey),
      signedByActorId: 'guardian-1',
      signedAt: now,
    };
    const gateEditRes = await app.inject({
      method: 'POST',
      url: '/api/plans',
      headers: { 'x-actor-id': 'guardian-1' },
      payload: {
        ...gateEditPayload,
        signerPublicKeyHex: g1.publicKeyHex,
        signatureHex: signPlanEdit(gateEditPayload, g1.secretKey),
      },
    });
    expect(gateEditRes.statusCode).toBe(200);
    const gateBody = gateEditRes.json() as {
      updatedRiders: { id: string; planVersion: number; expectedStages: string[]; authorizedCollector?: unknown }[];
    };
    expect(gateBody.updatedRiders[0]?.planVersion).toBe(2);
    expect(gateBody.updatedRiders[0]?.expectedStages).toEqual(['H1', 'H2']);
    expect(gateBody.updatedRiders[0]?.authorizedCollector).toBeDefined();

    // 2. Stale expectedVersion (still 1) is rejected with 409
    const staleRes = await app.inject({
      method: 'POST',
      url: '/api/plans',
      headers: { 'x-actor-id': 'guardian-1' },
      payload: {
        ...gateEditPayload,
        signerPublicKeyHex: g1.publicKeyHex,
        signatureHex: signPlanEdit(gateEditPayload, g1.secretKey),
      },
    });
    expect(staleRes.statusCode).toBe(409);

    // 3. Guardian signs self_release on child-1 -> MUST CLEAR old authorizedCollector!
    const selfReleasePayload = {
      tripId: 'trip-demo-1',
      riderIds: ['child-1'],
      expectedVersion: 2,
      changeKind: 'self_release' as const,
      signedByActorId: 'guardian-1',
      signedAt: now,
    };
    const selfReleaseRes = await app.inject({
      method: 'POST',
      url: '/api/plans',
      headers: { 'x-actor-id': 'guardian-1' },
      payload: {
        ...selfReleasePayload,
        signerPublicKeyHex: g1.publicKeyHex,
        signatureHex: signPlanEdit(selfReleasePayload, g1.secretKey),
      },
    });
    expect(selfReleaseRes.statusCode).toBe(200);
    const selfBody = selfReleaseRes.json() as { updatedRiders: { authorizedCollector?: unknown; selfReleasePermission?: unknown }[] };
    expect(selfBody.updatedRiders[0]?.authorizedCollector).toBeUndefined();
    expect(selfBody.updatedRiders[0]?.selfReleasePermission).toBeDefined();

    // 4. Guardian signs home_collector on child-2 (KEEPS H3), then direct_dropoff -> MUST CLEAR authorizedCollector!
    const homeEditPayload = {
      tripId: 'trip-demo-1',
      riderIds: ['child-2'],
      expectedVersion: 1,
      changeKind: 'home_collector' as const,
      stopId: 'home:family-1',
      collectorActorId: 'collector-a2',
      collectorKeyHex: toHex(col2.publicKey),
      signedByActorId: 'guardian-1',
      signedAt: now,
    };
    const homeRes = await app.inject({
      method: 'POST',
      url: '/api/plans',
      headers: { 'x-actor-id': 'guardian-1' },
      payload: {
        ...homeEditPayload,
        signerPublicKeyHex: g1.publicKeyHex,
        signatureHex: signPlanEdit(homeEditPayload, g1.secretKey),
      },
    });
    expect(homeRes.statusCode).toBe(200);
    expect(
      (homeRes.json() as { updatedRiders: { expectedStages: string[] }[] }).updatedRiders[0]?.expectedStages,
    ).toEqual(['H1', 'H2', 'H3', 'H4']);

    const dropoffPayload = {
      tripId: 'trip-demo-1',
      riderIds: ['child-2'],
      expectedVersion: 2,
      changeKind: 'direct_dropoff' as const,
      signedByActorId: 'guardian-1',
      signedAt: now,
    };
    const dropoffRes = await app.inject({
      method: 'POST',
      url: '/api/plans',
      headers: { 'x-actor-id': 'guardian-1' },
      payload: {
        ...dropoffPayload,
        signerPublicKeyHex: g1.publicKeyHex,
        signatureHex: signPlanEdit(dropoffPayload, g1.secretKey),
      },
    });
    expect(dropoffRes.statusCode).toBe(200);
    expect(
      (dropoffRes.json() as { updatedRiders: { authorizedCollector?: unknown }[] }).updatedRiders[0]
        ?.authorizedCollector,
    ).toBeUndefined();

    // 5. Guardian-2 authorises collector on child-3, then gate-b applies schedule_edit -> MUST CLEAR authorizedCollector!
    const g2GatePayload = {
      tripId: 'trip-demo-1',
      riderIds: ['child-3'],
      expectedVersion: 1,
      changeKind: 'gate_pickup' as const,
      stopId: 'gate:school-b',
      collectorActorId: 'collector-b3',
      collectorKeyHex: toHex(col3.publicKey),
      signedByActorId: 'guardian-2',
      signedAt: now,
    };
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/plans',
          headers: { 'x-actor-id': 'guardian-2' },
          payload: {
            ...g2GatePayload,
            signerPublicKeyHex: g2.publicKeyHex,
            signatureHex: signPlanEdit(g2GatePayload, g2.secretKey),
          },
        })
      ).statusCode,
    ).toBe(200);

    const schedPayload = {
      tripId: 'trip-demo-1',
      riderIds: ['child-3'],
      expectedVersion: 2,
      changeKind: 'schedule_edit' as const,
      note: 'Early dismissal due to rain at 12:30',
      signedByActorId: 'gate-b',
      signedAt: now,
    };
    const schedRes = await app.inject({
      method: 'POST',
      url: '/api/plans',
      headers: { 'x-actor-id': 'gate-b' },
      payload: {
        ...schedPayload,
        signerPublicKeyHex: gateB.publicKeyHex,
        signatureHex: signPlanEdit(schedPayload, gateB.secretKey),
      },
    });
    expect(schedRes.statusCode).toBe(200);
    expect(
      (schedRes.json() as { updatedRiders: { authorizedCollector?: unknown }[] }).updatedRiders[0]
        ?.authorizedCollector,
    ).toBeUndefined();

    // 6. Gate staff cannot sign self_release (403) and tampered signature is rejected (401)
    const illegalSelfRelease = {
      tripId: 'trip-demo-1',
      riderIds: ['child-1'],
      expectedVersion: 3,
      changeKind: 'self_release' as const,
      signedByActorId: 'gate-a',
      signedAt: now,
    };
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/plans',
          headers: { 'x-actor-id': 'gate-a' },
          payload: {
            ...illegalSelfRelease,
            signerPublicKeyHex: gateA.publicKeyHex,
            signatureHex: signPlanEdit(illegalSelfRelease, gateA.secretKey),
          },
        })
      ).statusCode,
    ).toBe(403);

    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/plans',
          headers: { 'x-actor-id': 'guardian-1' },
          payload: {
            ...dropoffPayload,
            expectedVersion: 3,
            signerPublicKeyHex: g1.publicKeyHex,
            signatureHex: '00'.repeat(64),
          },
        })
      ).statusCode,
    ).toBe(401);

    await app.close();
  });
});

describe('27 Nov — Collector passes, Midnight proof verification, anti-bypass & key revocation (Findings #1, #2, #7)', () => {
  it('removes /ready, checks authoritative PassProofPort, blocks /api/handovers collector bypass, isolates per-invite collector accounts, and revokes pass keys after use or staleness', async () => {
    let now = BASE_TIME;
    const store = new TripStore({ clock: () => now });
    const passProofs = new MockPassProofPort();
    const app = buildApp({ store, clock: () => now, passProofs, watchdogIntervalMs: false });
    const g2 = actorKey('guardian-2');
    const drv = actorKey('driver-1');
    const gateB = actorKey('gate-b');

    // Move child-3 & child-4 from guardian -> driver (H1) -> school-b (H2)
    const h1 = makeStopEvidence({
      event: 'H1',
      stopId: 'home:family-2',
      planVersion: 1,
      giverRole: 'guardian',
      receiverRole: 'driver',
      giverSecret: g2.secretKey,
      giverPub: g2.publicKeyHex,
      receiverSecret: drv.secretKey,
      receiverPub: drv.publicKeyHex,
      children: [
        { childRef: childRefOf('child-3'), priorReceipt: null },
        { childRef: childRefOf('child-4'), priorReceipt: null },
      ],
      nonceHex: '11'.repeat(16),
      nowMs: now,
    });
    const h1Res = await app.inject({ method: 'POST', url: '/api/handovers', headers: { 'x-actor-id': 'driver-1' }, payload: h1 });
    expect(h1Res.statusCode).toBe(200);
    const h1Receipt = (h1Res.json() as { receipt: string }).receipt;

    now += 60_000;
    const rosterB = [childRefOf('child-3'), childRefOf('child-4')];
    const h2 = makeGateEvidence({
      schoolId: 'school-b',
      phase: 'H2',
      batchId: 'b-h2',
      planVersion: 1,
      giverRole: 'driver',
      receiverRole: 'gate_staff',
      giverSecret: drv.secretKey,
      giverPub: drv.publicKeyHex,
      receiverSecret: gateB.secretKey,
      receiverPub: gateB.publicKeyHex,
      roster: rosterB,
      receiverObserved: rosterB,
      giverObserved: rosterB,
      parents: rosterB.map((ref) => ({ childRef: ref, parentReceipt: h1Receipt })),
      nonceHex: '22'.repeat(16),
      nowMs: now,
    });
    const h2Res = await app.inject({ method: 'POST', url: '/api/gate-claims', headers: { 'x-actor-id': 'gate-b' }, payload: h2 });
    expect(h2Res.statusCode).toBe(200);
    const h2Child3Receipt = (h2Res.json() as { riderReceipts: Record<string, string> }).riderReceipts['child-3']!;

    // Finding A (account takeover prevention): inviting with a caller-supplied collectorActorId (e.g. `driver-1`) MUST be refused!
    const driverKeyBefore = store.readState().actors.find((a) => a.id === 'driver-1')?.publicKeyHex;
    const hijackInviteRes = await app.inject({
      method: 'POST',
      url: '/api/passes/invites',
      headers: { 'x-actor-id': 'guardian-2' },
      payload: {
        tripId: 'trip-demo-1',
        riderIds: ['child-3'],
        location: 'school_gate',
        stopId: 'gate:school-b',
        collectorName: 'Impersonator',
        collectorActorId: 'driver-1',
      },
    });
    expect(hijackInviteRes.statusCode).toBe(400);
    expect(hijackInviteRes.json()).toMatchObject({ error: 'collector_id_not_allowed' });
    expect(store.readState().actors.find((a) => a.id === 'driver-1')?.publicKeyHex).toBe(driverKeyBefore);

    // Finding #7: Create TWO invites WITHOUT collectorActorId -> each gets a DISTINCT collector account (NOT shared `collector-1`)
    const inviteResA = await app.inject({
      method: 'POST',
      url: '/api/passes/invites',
      headers: { 'x-actor-id': 'guardian-2' },
      payload: {
        tripId: 'trip-demo-1',
        riderIds: ['child-3'],
        location: 'school_gate',
        stopId: 'gate:school-b',
        collectorName: 'Aunt Maya',
      },
    });
    expect(inviteResA.statusCode).toBe(201);
    const { invite: inviteA, inviteFragment } = inviteResA.json() as {
      invite: { token: string; collectorActorId: string };
      inviteFragment: string;
    };
    expect(inviteFragment).toBe(`#invite=${inviteA.token}`);
    expect(inviteA.collectorActorId).not.toBe('collector-1');
    expect(inviteA.collectorActorId).toMatch(/^collector-[0-9a-f]{12}$/);

    const inviteResB = await app.inject({
      method: 'POST',
      url: '/api/passes/invites',
      headers: { 'x-actor-id': 'guardian-2' },
      payload: {
        tripId: 'trip-demo-1',
        riderIds: ['child-4'],
        location: 'home_stop',
        stopId: 'home:family-2',
        collectorName: 'Uncle Kamal',
      },
    });
    expect(inviteResB.statusCode).toBe(201);
    const { invite: inviteB } = inviteResB.json() as { invite: { token: string; collectorActorId: string } };
    expect(inviteB.collectorActorId).not.toBe('collector-1');
    expect(inviteB.collectorActorId).not.toBe(inviteA.collectorActorId);

    // Collector A claims Invite A with device-only keypair
    const colA = generateKeyPair();
    const colAPub = toHex(colA.publicKey);
    const commitmentA = 'ab'.repeat(32);
    const claimAPayload = {
      inviteToken: inviteA.token,
      tripId: 'trip-demo-1',
      collectorActorId: inviteA.collectorActorId,
      collectorKeyHex: colAPub,
      passCommitmentHex: commitmentA,
      claimedAt: now,
    };
    const claimARes = await app.inject({
      method: 'POST',
      url: `/api/passes/invites/${inviteA.token}/claim`,
      payload: { ...claimAPayload, signatureHex: signInviteClaim(claimAPayload, colA.secretKey) },
    });
    expect(claimARes.statusCode).toBe(201);
    const { pass: claimedPassA, fingerprint } = claimARes.json() as { pass: CollectorPassRecord; fingerprint: string };
    expect(claimedPassA.status).toBe('awaiting_guardian_approval');
    expect(fingerprint).toMatch(/^[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}$/);

    // Reusing single-use invite fails (410)
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/api/passes/invites/${inviteA.token}/claim`,
          payload: { ...claimAPayload, signatureHex: signInviteClaim(claimAPayload, colA.secretKey) },
        })
      ).statusCode,
    ).toBe(410);

    // Finding B: Approving WITHOUT collectorBindingSignature & guardianBindingSignature MUST be rejected (400)
    // and MUST leave planVersion untouched (never stuck pending outside the proof service)!
    const approvalAPayload = {
      passId: claimedPassA.passId,
      tripId: 'trip-demo-1',
      riderIds: ['child-3'],
      location: 'school_gate' as const,
      stopId: 'gate:school-b',
      expectedVersion: 1,
      collectorActorId: inviteA.collectorActorId,
      collectorKeyHex: colAPub,
      passCommitmentHex: commitmentA,
      approvedByActorId: 'guardian-2',
      approvedAt: now,
    };
    const missingBindingSigsRes = await app.inject({
      method: 'POST',
      url: `/api/passes/${claimedPassA.passId}/approve`,
      headers: { 'x-actor-id': 'guardian-2' },
      payload: {
        expectedVersion: 1,
        guardianKeyHex: g2.publicKeyHex,
        approvedAt: now,
        guardianSignatureHex: signPassApproval(approvalAPayload, g2.secretKey),
      },
    });
    expect(missingBindingSigsRes.statusCode).toBe(400);
    expect(missingBindingSigsRes.json()).toMatchObject({ error: 'missing_binding_signatures' });
    expect(store.readState().trips[0]?.riders.find((r) => r.id === 'child-3')?.planVersion).toBe(1);
    expect(passProofs.registered.size).toBe(0);

    // Tampered CollectorBinding signature MUST also be rejected (401) without mutating planVersion
    const bindingA: CollectorBinding = {
      tripId: 'trip-demo-1',
      planVersion: 2,
      stopId: 'gate:school-b',
      childRefs: [childRefOf('child-3')],
      collectorKey: colAPub,
      passCommitment: commitmentA,
    };
    const badBindingSigRes = await app.inject({
      method: 'POST',
      url: `/api/passes/${claimedPassA.passId}/approve`,
      headers: { 'x-actor-id': 'guardian-2' },
      payload: {
        expectedVersion: 1,
        guardianKeyHex: g2.publicKeyHex,
        approvedAt: now,
        collectorBindingSignature: '00'.repeat(64),
        guardianBindingSignature: signCollectorApproval(bindingA, g2.secretKey),
      },
    });
    expect(badBindingSigRes.statusCode).toBe(401);
    expect(badBindingSigRes.json()).toMatchObject({ error: 'collector_signature_invalid' });
    expect(store.readState().trips[0]?.riders.find((r) => r.id === 'child-3')?.planVersion).toBe(1);

    // Guardian approves Pass A WITH both valid CollectorBinding signatures -> registers in PassProofService & bumps child-3 to v2
    const approveARes = await app.inject({
      method: 'POST',
      url: `/api/passes/${claimedPassA.passId}/approve`,
      headers: { 'x-actor-id': 'guardian-2' },
      payload: {
        expectedVersion: 1,
        guardianKeyHex: g2.publicKeyHex,
        approvedAt: now,
        guardianSignatureHex: signPassApproval(approvalAPayload, g2.secretKey),
        collectorBindingSignature: signCollectorBinding(bindingA, colA.secretKey),
        guardianBindingSignature: signCollectorApproval(bindingA, g2.secretKey),
      },
    });
    expect(approveARes.statusCode).toBe(200);
    const { pass: pendingPassA, updatedRiders } = approveARes.json() as {
      pass: CollectorPassRecord;
      updatedRiders: { planVersion: number; expectedStages: string[] }[];
    };
    expect(pendingPassA.status).toBe('pending');
    expect(pendingPassA.proofPassId).toMatch(/^[0-9a-f]{64}$/);
    expect(passProofs.registered.has(pendingPassA.proofPassId!)).toBe(true);
    expect(updatedRiders[0]?.planVersion).toBe(2);
    expect(updatedRiders[0]?.expectedStages).toEqual(['H1', 'H2']);
    // Collector's key MUST NOT pass as an active driver key
    expect(store.isActiveActorKey('driver-1', 'driver', colAPub)).toBe(false);

    // Collector B claims & gets approved on Invite B (supplying collectorBindingSignature on claim!) -> Collector A MUST NOT see Collector B's pass (403)
    const colB = generateKeyPair();
    const colBPub = toHex(colB.publicKey);
    const commitmentB = '77'.repeat(32);
    const bindingB: CollectorBinding = {
      tripId: 'trip-demo-1',
      planVersion: 2,
      stopId: 'home:family-2',
      childRefs: [childRefOf('child-4')],
      collectorKey: colBPub,
      passCommitment: commitmentB,
    };
    const claimBPayload = {
      inviteToken: inviteB.token,
      tripId: 'trip-demo-1',
      collectorActorId: inviteB.collectorActorId,
      collectorKeyHex: colBPub,
      passCommitmentHex: commitmentB,
      claimedAt: now,
    };
    const claimBRes = await app.inject({
      method: 'POST',
      url: `/api/passes/invites/${inviteB.token}/claim`,
      payload: {
        ...claimBPayload,
        signatureHex: signInviteClaim(claimBPayload, colB.secretKey),
        collectorBindingSignature: signCollectorBinding(bindingB, colB.secretKey),
      },
    });
    const passBId = (claimBRes.json() as { pass: CollectorPassRecord }).pass.passId;
    const approveBRes = await app.inject({
      method: 'POST',
      url: `/api/passes/${passBId}/approve`,
      headers: { 'x-actor-id': 'guardian-2' },
      payload: {
        expectedVersion: 1,
        guardianKeyHex: g2.publicKeyHex,
        approvedAt: now,
        guardianBindingSignature: signCollectorApproval(bindingB, g2.secretKey),
      },
    });
    expect(approveBRes.statusCode).toBe(200);
    const approvedPassB = (approveBRes.json() as { pass: CollectorPassRecord }).pass;
    expect(passProofs.registered.has(approvedPassB.proofPassId!)).toBe(true);

    // Account isolation: Collector A sees Pass A (200) but is forbidden from Pass B (403)!
    expect(
      (
        await app.inject({
          method: 'GET',
          url: `/api/passes/${pendingPassA.passId}`,
          headers: { 'x-actor-id': inviteA.collectorActorId },
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await app.inject({
          method: 'GET',
          url: `/api/passes/${passBId}`,
          headers: { 'x-actor-id': inviteA.collectorActorId },
        })
      ).statusCode,
    ).toBe(403);

    // Finding #1: Self-marking `/api/passes/:passId/ready` is COMPLETELY GONE (404)!
    const forgedReadyRes = await app.inject({
      method: 'POST',
      url: `/api/passes/${pendingPassA.passId}/ready`,
      headers: { 'x-actor-id': inviteA.collectorActorId },
      payload: { tagHex: 'cd'.repeat(32), proofHash: 'ef'.repeat(32) },
    });
    expect(forgedReadyRes.statusCode).toBe(404);

    // Finding #1: Redeeming while PassProofPort has NOT verified the Midnight proof fails (409 pass_not_ready)
    const tagA = 'cd'.repeat(32);
    const pickupEvidence = makeStopEvidence({
      event: 'gate_pickup',
      stopId: 'gate:school-b',
      planVersion: 2,
      giverRole: 'gate_staff',
      receiverRole: 'collector',
      giverSecret: gateB.secretKey,
      giverPub: gateB.publicKeyHex,
      receiverSecret: colA.secretKey,
      receiverPub: colAPub,
      children: [{ childRef: childRefOf('child-3'), priorReceipt: h2Child3Receipt }],
      nonceHex: '33'.repeat(16),
      nowMs: now,
    });
    const pendingRedeem = await app.inject({
      method: 'POST',
      url: '/api/passes/redeem',
      headers: { 'x-actor-id': 'gate-b' },
      payload: { passId: pendingPassA.passId, tagHex: tagA, evidence: pickupEvidence },
    });
    expect(pendingRedeem.statusCode).toBe(409);
    expect(pendingRedeem.json()).toMatchObject({ error: 'pass_not_ready' });

    // Finding #2: Collector CANNOT bypass `/api/passes/redeem` via `POST /api/handovers` (403 collector_redemption_required)
    const bypassAttempt = await app.inject({
      method: 'POST',
      url: '/api/handovers',
      headers: { 'x-actor-id': 'gate-b' },
      payload: pickupEvidence,
    });
    expect(bypassAttempt.statusCode).toBe(403);
    expect(bypassAttempt.json()).toMatchObject({ error: 'collector_redemption_required' });
    // Confirm child-3 stayed with school and zero spends were queued
    expect(store.readState().trips[0]?.riders.find((r) => r.id === 'child-3')?.currentHolder).toBe('school');
    expect(passProofs.submittedSpends).toHaveLength(0);

    // Authoritative PassProofPort verifies Midnight proof -> status becomes `ready`, tag still unused
    passProofs.setReady(pendingPassA, tagA, 'ef'.repeat(32));
    const statusCheck = await app.inject({
      method: 'GET',
      url: `/api/passes/${pendingPassA.passId}`,
      headers: { 'x-actor-id': 'gate-b' },
    });
    expect(statusCheck.statusCode).toBe(200);
    expect(statusCheck.json()).toMatchObject({ tagUsed: false, pass: { status: 'ready', tagHex: tagA } });

    // Submitting a mismatched tag fails (400 tag_mismatch)
    const badTagRes = await app.inject({
      method: 'POST',
      url: '/api/passes/redeem',
      headers: { 'x-actor-id': 'gate-b' },
      payload: { passId: pendingPassA.passId, tagHex: 'aa'.repeat(32), evidence: pickupEvidence },
    });
    expect(badTagRes.statusCode).toBe(400);
    expect(badTagRes.json()).toMatchObject({ error: 'tag_mismatch' });

    // Wrong pickup location (home_stop / H4 instead of gate_pickup at gate:school-b) is rejected
    const wrongLocEvidence = makeStopEvidence({
      event: 'H4',
      stopId: 'home:family-2',
      planVersion: 2,
      giverRole: 'driver',
      receiverRole: 'collector',
      giverSecret: drv.secretKey,
      giverPub: drv.publicKeyHex,
      receiverSecret: colA.secretKey,
      receiverPub: colAPub,
      children: [{ childRef: childRefOf('child-3'), priorReceipt: h2Child3Receipt }],
      nonceHex: '34'.repeat(16),
      nowMs: now,
    });
    const wrongLocRes = await app.inject({
      method: 'POST',
      url: '/api/passes/redeem',
      headers: { 'x-actor-id': 'driver-1' },
      payload: { passId: pendingPassA.passId, tagHex: tagA, evidence: wrongLocEvidence },
    });
    expect(wrongLocRes.statusCode).toBe(400);
    expect(wrongLocRes.json()).toMatchObject({ error: 'wrong_pickup_location' });

    // Valid atomic redemption succeeds, transfers custody, submits Midnight spend & REVOKES collector's ephemeral key!
    const redeemRes = await app.inject({
      method: 'POST',
      url: '/api/passes/redeem',
      headers: { 'x-actor-id': 'gate-b' },
      payload: { passId: pendingPassA.passId, tagHex: tagA, evidence: pickupEvidence },
    });
    expect(redeemRes.statusCode).toBe(200);
    const redeemed = redeemRes.json() as {
      status: string;
      receiptHash: string;
      midnightSpendQueued: boolean;
      idempotentReplay: boolean;
      updatedRiders: { riderId: string; currentHolder: string }[];
    };
    expect(redeemed.status).toBe('used');
    expect(redeemed.midnightSpendQueued).toBe(true);
    expect(redeemed.idempotentReplay).toBe(false);
    expect(redeemed.updatedRiders[0]).toMatchObject({ riderId: 'child-3', currentHolder: 'collector' });
    expect(passProofs.submittedSpends).toHaveLength(1);
    expect(passProofs.submittedSpends[0]).toMatchObject({ tag: tagA, pickupReceipt: redeemed.receiptHash });

    // Finding #7: Collector A's ephemeral pass key MUST now be revoked in enrolledKeys and cleared on the actor
    const snapAfterRedeem = store.readState();
    const colAKeys = (snapAfterRedeem.enrolledKeys ?? []).filter((k) => k.publicKeyHex === colAPub);
    expect(colAKeys.length).toBeGreaterThan(0);
    expect(colAKeys.every((k) => k.status === 'revoked')).toBe(true);
    expect(snapAfterRedeem.actors.find((a) => a.id === inviteA.collectorActorId)?.publicKeyHex).toBeUndefined();

    // Idempotent retry returns the same receipt
    const retryRes = await app.inject({
      method: 'POST',
      url: '/api/passes/redeem',
      headers: { 'x-actor-id': 'gate-b' },
      payload: { passId: pendingPassA.passId, tagHex: tagA, evidence: pickupEvidence },
    });
    expect(retryRes.statusCode).toBe(200);
    expect(retryRes.json()).toMatchObject({ receiptHash: redeemed.receiptHash, idempotentReplay: true });

    // Fresh-nonce replay with the same pass/tag fails (409 pass_already_used)
    const replayEvidence = makeStopEvidence({
      event: 'gate_pickup',
      stopId: 'gate:school-b',
      planVersion: 2,
      giverRole: 'gate_staff',
      receiverRole: 'collector',
      giverSecret: gateB.secretKey,
      giverPub: gateB.publicKeyHex,
      receiverSecret: colA.secretKey,
      receiverPub: colAPub,
      children: [{ childRef: childRefOf('child-3'), priorReceipt: h2Child3Receipt }],
      nonceHex: '35'.repeat(16),
      nowMs: now,
    });
    const replayRes = await app.inject({
      method: 'POST',
      url: '/api/passes/redeem',
      headers: { 'x-actor-id': 'gate-b' },
      payload: { passId: pendingPassA.passId, tagHex: tagA, evidence: replayEvidence },
    });
    expect(replayRes.statusCode).toBe(409);
    expect(replayRes.json()).toMatchObject({ error: 'pass_already_used' });

    // Superseding child-4's plan marks Pass B stale AND immediately revokes Collector B's pass key (Finding #6 & #7)
    passProofs.setReady(approvedPassB, '88'.repeat(32), '99'.repeat(32));
    const supersedePayload = {
      tripId: 'trip-demo-1',
      riderIds: ['child-4'],
      expectedVersion: 2,
      changeKind: 'self_release' as const,
      signedByActorId: 'guardian-2',
      signedAt: now,
    };
    const supRes = await app.inject({
      method: 'POST',
      url: '/api/plans',
      headers: { 'x-actor-id': 'guardian-2' },
      payload: {
        ...supersedePayload,
        signerPublicKeyHex: g2.publicKeyHex,
        signatureHex: signPlanEdit(supersedePayload, g2.secretKey),
      },
    });
    expect(supRes.statusCode).toBe(200);

    const staleCheck = await app.inject({
      method: 'GET',
      url: `/api/passes/${passBId}`,
      headers: { 'x-actor-id': 'driver-1' },
    });
    expect(staleCheck.json()).toMatchObject({ pass: { status: 'stale' } });
    const colBKeys = (store.readState().enrolledKeys ?? []).filter((k) => k.publicKeyHex === colBPub);
    expect(colBKeys.length).toBeGreaterThan(0);
    expect(colBKeys.every((k) => k.status === 'revoked')).toBe(true);

    await app.close();

    // Finding #1 & Finding B: Without any PassProofPort attached, BOTH approve and redeem return 503 proof_service_unavailable
    const noProofApp = buildApp({ clock: () => now, watchdogIntervalMs: false });
    const noProofApprove = await noProofApp.inject({
      method: 'POST',
      url: '/api/passes/pass-0001/approve',
      headers: { 'x-actor-id': 'guardian-2' },
      payload: {
        expectedVersion: 1,
        guardianKeyHex: g2.publicKeyHex,
        approvedAt: now,
        collectorBindingSignature: '11'.repeat(64),
        guardianBindingSignature: '22'.repeat(64),
      },
    });
    expect(noProofApprove.statusCode).toBe(503);
    expect(noProofApprove.json()).toMatchObject({ error: 'proof_service_unavailable' });

    const noProofRedeem = await noProofApp.inject({
      method: 'POST',
      url: '/api/passes/redeem',
      headers: { 'x-actor-id': 'gate-b' },
      payload: { passId: 'pass-0001', tagHex: tagA, evidence: pickupEvidence },
    });
    expect(noProofRedeem.statusCode).toBe(503);
    expect(noProofRedeem.json()).toMatchObject({ error: 'proof_service_unavailable' });
    await noProofApp.close();
  });

  it('holds H3 boarding when gate pickup is active, and permits H3 boarding + H4 home-stop redemption for a home collector pass', async () => {
    let now = BASE_TIME;
    const passProofs = new MockPassProofPort();
    const app = buildApp({ clock: () => now, passProofs, watchdogIntervalMs: false });
    const g2 = actorKey('guardian-2');
    const drv = actorKey('driver-1');
    const gateB = actorKey('gate-b');

    const h1 = makeStopEvidence({
      event: 'H1',
      stopId: 'home:family-2',
      planVersion: 1,
      giverRole: 'guardian',
      receiverRole: 'driver',
      giverSecret: g2.secretKey,
      giverPub: g2.publicKeyHex,
      receiverSecret: drv.secretKey,
      receiverPub: drv.publicKeyHex,
      children: [
        { childRef: childRefOf('child-3'), priorReceipt: null },
        { childRef: childRefOf('child-4'), priorReceipt: null },
      ],
      nonceHex: '51'.repeat(16),
      nowMs: now,
    });
    const h1Receipt = (
      (await app.inject({ method: 'POST', url: '/api/handovers', headers: { 'x-actor-id': 'driver-1' }, payload: h1 })).json() as {
        receipt: string;
      }
    ).receipt;

    now += 60_000;
    const rosterB = [childRefOf('child-3'), childRefOf('child-4')];
    const h2 = makeGateEvidence({
      schoolId: 'school-b',
      phase: 'H2',
      batchId: 'b-h2-hold-test',
      planVersion: 1,
      giverRole: 'driver',
      receiverRole: 'gate_staff',
      giverSecret: drv.secretKey,
      giverPub: drv.publicKeyHex,
      receiverSecret: gateB.secretKey,
      receiverPub: gateB.publicKeyHex,
      roster: rosterB,
      receiverObserved: rosterB,
      giverObserved: rosterB,
      parents: rosterB.map((ref) => ({ childRef: ref, parentReceipt: h1Receipt })),
      nonceHex: '52'.repeat(16),
      nowMs: now,
    });
    const h2Receipts = (
      (await app.inject({ method: 'POST', url: '/api/gate-claims', headers: { 'x-actor-id': 'gate-b' }, payload: h2 })).json() as {
        riderReceipts: Record<string, string>;
      }
    ).riderReceipts;

    // 1. child-3 gets GATE PICKUP (v2 -> holds H3)
    const gateCol = generateKeyPair();
    const gateEdit = {
      tripId: 'trip-demo-1',
      riderIds: ['child-3'],
      expectedVersion: 1,
      changeKind: 'gate_pickup' as const,
      stopId: 'gate:school-b',
      collectorActorId: 'collector-gate-3',
      collectorKeyHex: toHex(gateCol.publicKey),
      signedByActorId: 'guardian-2',
      signedAt: now,
    };
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/plans',
          headers: { 'x-actor-id': 'guardian-2' },
          payload: { ...gateEdit, signerPublicKeyHex: g2.publicKeyHex, signatureHex: signPlanEdit(gateEdit, g2.secretKey) },
        })
      ).statusCode,
    ).toBe(200);

    // 2. child-4 gets HOME-STOP collector pass (v2 -> keeps H3, replaces H4)
    const invRes = await app.inject({
      method: 'POST',
      url: '/api/passes/invites',
      headers: { 'x-actor-id': 'guardian-2' },
      payload: {
        tripId: 'trip-demo-1',
        riderIds: ['child-4'],
        location: 'home_stop',
        stopId: 'home:family-2',
        collectorName: 'Home Collector',
      },
    });
    const inv = (invRes.json() as { invite: { token: string; collectorActorId: string } }).invite;
    const homeCol = generateKeyPair();
    const homeColPub = toHex(homeCol.publicKey);
    const claimP = {
      inviteToken: inv.token,
      tripId: 'trip-demo-1',
      collectorActorId: inv.collectorActorId,
      collectorKeyHex: homeColPub,
      passCommitmentHex: '61'.repeat(32),
      claimedAt: now,
    };
    const homePassId = (
      (
        await app.inject({
          method: 'POST',
          url: `/api/passes/invites/${inv.token}/claim`,
          payload: { ...claimP, signatureHex: signInviteClaim(claimP, homeCol.secretKey) },
        })
      ).json() as { pass: CollectorPassRecord }
    ).pass.passId;

    const homeBinding: CollectorBinding = {
      tripId: 'trip-demo-1',
      planVersion: 2,
      stopId: 'home:family-2',
      childRefs: [childRefOf('child-4')],
      collectorKey: homeColPub,
      passCommitment: '61'.repeat(32),
    };
    const appP = {
      passId: homePassId,
      tripId: 'trip-demo-1',
      riderIds: ['child-4'],
      location: 'home_stop' as const,
      stopId: 'home:family-2',
      expectedVersion: 1,
      collectorActorId: inv.collectorActorId,
      collectorKeyHex: homeColPub,
      passCommitmentHex: '61'.repeat(32),
      approvedByActorId: 'guardian-2',
      approvedAt: now,
    };
    const approvedHomeRes = await app.inject({
      method: 'POST',
      url: `/api/passes/${homePassId}/approve`,
      headers: { 'x-actor-id': 'guardian-2' },
      payload: {
        expectedVersion: 1,
        guardianKeyHex: g2.publicKeyHex,
        approvedAt: now,
        guardianSignatureHex: signPassApproval(appP, g2.secretKey),
        collectorBindingSignature: signCollectorBinding(homeBinding, homeCol.secretKey),
        guardianBindingSignature: signCollectorApproval(homeBinding, g2.secretKey),
      },
    });
    expect(approvedHomeRes.statusCode).toBe(200);
    const approvedHomePass = (approvedHomeRes.json() as { pass: CollectorPassRecord }).pass;
    expect(passProofs.registered.has(approvedHomePass.proofPassId!)).toBe(true);

    const homeTagHex = '62'.repeat(32);
    passProofs.setReady(approvedHomePass, homeTagHex, '63'.repeat(32));

    // 3. Afternoon H3 batch at school-b (v2): child-4 boards van, child-3 is HELD
    now += 60_000;
    const h3 = makeGateEvidence({
      schoolId: 'school-b',
      phase: 'H3',
      batchId: 'b-h3-hold-test',
      planVersion: 2,
      giverRole: 'gate_staff',
      receiverRole: 'driver',
      giverSecret: gateB.secretKey,
      giverPub: gateB.publicKeyHex,
      receiverSecret: drv.secretKey,
      receiverPub: drv.publicKeyHex,
      roster: rosterB,
      receiverObserved: rosterB,
      giverObserved: rosterB,
      parents: [
        { childRef: childRefOf('child-3'), parentReceipt: h2Receipts['child-3']! },
        { childRef: childRefOf('child-4'), parentReceipt: h2Receipts['child-4']! },
      ],
      nonceHex: '53'.repeat(16),
      nowMs: now,
    });
    const h3Res = await app.inject({ method: 'POST', url: '/api/gate-claims', headers: { 'x-actor-id': 'driver-1' }, payload: h3 });
    expect(h3Res.statusCode).toBe(200);
    const h3Body = h3Res.json() as { matchedRiderIds: string[]; conflictRiderIds: string[]; riderReceipts: Record<string, string> };
    expect(h3Body.matchedRiderIds).toEqual(['child-4']);
    expect(h3Body.conflictRiderIds).toEqual(['child-3']);

    // 4. H4 home-stop redemption transfers child-4 to collector and queues Midnight spend
    now += 60_000;
    const h4HomeEvidence = makeStopEvidence({
      event: 'H4',
      stopId: 'home:family-2',
      planVersion: 2,
      giverRole: 'driver',
      receiverRole: 'collector',
      giverSecret: drv.secretKey,
      giverPub: drv.publicKeyHex,
      receiverSecret: homeCol.secretKey,
      receiverPub: homeColPub,
      children: [{ childRef: childRefOf('child-4'), priorReceipt: h3Body.riderReceipts['child-4']! }],
      nonceHex: '54'.repeat(16),
      nowMs: now,
    });
    const homeRedeem = await app.inject({
      method: 'POST',
      url: '/api/passes/redeem',
      headers: { 'x-actor-id': 'driver-1' },
      payload: { passId: homePassId, tagHex: homeTagHex, evidence: h4HomeEvidence },
    });
    expect(homeRedeem.statusCode).toBe(200);
    expect(homeRedeem.json()).toMatchObject({
      passId: homePassId,
      status: 'used',
      midnightSpendQueued: true,
      updatedRiders: [{ riderId: 'child-4', currentHolder: 'collector' }],
    });

    await app.close();
  });
});

describe('27 Nov — End-of-route sweep dedup & case-resolution alert closure (Findings #8 & #9)', () => {
  it('deduplicates Tier 2 sweep alarms on repeated blocked closes, closes linked alerts on case resolution to stop Tier 3 escalation, and closes route cleanly', async () => {
    let now = BASE_TIME;
    const app = buildApp({ clock: () => now, alertEscalationMs: 3 * 60_000, watchdogIntervalMs: false });
    const g1 = actorKey('guardian-1');
    const drv = actorKey('driver-1');
    const rev = actorKey('reviewer-1');

    // Board child-1 onto the van (holder becomes driver)
    const h1 = makeStopEvidence({
      event: 'H1',
      stopId: 'home:family-1',
      planVersion: 1,
      giverRole: 'guardian',
      receiverRole: 'driver',
      giverSecret: g1.secretKey,
      giverPub: g1.publicKeyHex,
      receiverSecret: drv.secretKey,
      receiverPub: drv.publicKeyHex,
      children: [{ childRef: childRefOf('child-1'), priorReceipt: null }],
      nonceHex: '44'.repeat(16),
      nowMs: now,
    });
    expect(
      (await app.inject({ method: 'POST', url: '/api/handovers', headers: { 'x-actor-id': 'driver-1' }, payload: h1 })).statusCode,
    ).toBe(200);

    // 1. Sweep endpoint lists child-1 as blocking route close
    const sweepRes = await app.inject({ method: 'GET', url: '/api/trips/trip-demo-1/sweep', headers: { 'x-actor-id': 'driver-1' } });
    expect(sweepRes.statusCode).toBe(200);
    expect(sweepRes.json()).toMatchObject({ canClose: false, blockedRiderIds: ['child-1'] });

    // 2. First blocked close raises ONE Tier 2 sweep alarm
    const closePayload1 = {
      tripId: 'trip-demo-1',
      driverActorId: 'driver-1',
      driverKeyHex: drv.publicKeyHex,
      requestedAt: now,
    };
    const blocked1 = await app.inject({
      method: 'POST',
      url: '/api/trips/trip-demo-1/close',
      headers: { 'x-actor-id': 'driver-1' },
      payload: {
        driverKeyHex: drv.publicKeyHex,
        requestedAt: now,
        driverSignatureHex: signRouteClose(closePayload1, drv.secretKey),
      },
    });
    expect(blocked1.statusCode).toBe(409);
    const body1 = blocked1.json() as {
      error: string;
      details: { blockedRiderIds: string[]; sweepAlarmTriggered: boolean; caseIds: string[]; alertId: string };
    };
    expect(body1.error).toBe('end_of_route_sweep_blocked');
    expect(body1.details.sweepAlarmTriggered).toBe(true);
    const firstAlertId = body1.details.alertId;
    const sweepCaseId = body1.details.caseIds[0]!;

    // Finding #8: Retrying the blocked close MUST reuse the SAME alertId and NOT raise a second Tier 2 alarm!
    const closePayload2 = { ...closePayload1, requestedAt: now + 5_000 };
    const blocked2 = await app.inject({
      method: 'POST',
      url: '/api/trips/trip-demo-1/close',
      headers: { 'x-actor-id': 'driver-1' },
      payload: {
        driverKeyHex: drv.publicKeyHex,
        requestedAt: closePayload2.requestedAt,
        driverSignatureHex: signRouteClose(closePayload2, drv.secretKey),
      },
    });
    expect(blocked2.statusCode).toBe(409);
    const body2 = blocked2.json() as { details: { sweepAlarmTriggered: boolean; alertId: string } };
    expect(body2.details.sweepAlarmTriggered).toBe(false);
    expect(body2.details.alertId).toBe(firstAlertId);

    const tier2AlertsBefore = (
      (await app.inject({ method: 'GET', url: '/api/alerts?tripId=trip-demo-1&tier=2', headers: { 'x-actor-id': 'reviewer-1' } }))
        .json() as { alerts: CustodyAlert[] }
    ).alerts.filter((a) => a.kind === 'sweep_failure');
    expect(tier2AlertsBefore).toHaveLength(1);

    // 3. Non-reviewer cannot resolve case (403)
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/api/cases/${sweepCaseId}/resolve`,
          headers: { 'x-actor-id': 'driver-1' },
          payload: {
            resolvedHolder: 'guardian',
            resolutionSummary: 'Driver self-resolve attempt',
            reviewerKeyHex: drv.publicKeyHex,
            resolvedAt: now,
            reviewerSignatureHex: '00'.repeat(64),
          },
        })
      ).statusCode,
    ).toBe(403);

    // 4. Reviewer resolves the case -> Finding #9: linked alert closes atomically & NEVER escalates to Tier 3!
    const resPayload = {
      caseId: sweepCaseId,
      tripId: 'trip-demo-1',
      resolvedHolder: 'guardian' as const,
      resolutionSummary: 'Confirmed child handed to parent directly; manual check complete.',
      reviewerActorId: 'reviewer-1',
      reviewerKeyHex: rev.publicKeyHex,
      resolvedAt: now + 10_000,
    };
    const resolveRes = await app.inject({
      method: 'POST',
      url: `/api/cases/${sweepCaseId}/resolve`,
      headers: { 'x-actor-id': 'reviewer-1' },
      payload: {
        resolvedHolder: 'guardian',
        resolutionSummary: resPayload.resolutionSummary,
        reviewerKeyHex: rev.publicKeyHex,
        resolvedAt: resPayload.resolvedAt,
        reviewerSignatureHex: signCaseResolution(resPayload, rev.secretKey),
      },
    });
    expect(resolveRes.statusCode).toBe(201);
    expect(resolveRes.json()).toMatchObject({
      status: 'resolved',
      visibleToGuardian: true,
      closedAlertIds: [firstAlertId],
    });

    // Advance past escalation timeout and tick watchdogs -> alert MUST NOT escalate to Tier 3!
    now += 10 * 60_000;
    const tickAfterResolve = await app.inject({
      method: 'POST',
      url: '/api/alerts/watchdog/tick',
      headers: { 'x-actor-id': 'reviewer-1' },
    });
    expect(tickAfterResolve.statusCode).toBe(200);
    expect((tickAfterResolve.json() as { escalatedAlerts: CustodyAlert[] }).escalatedAlerts).toEqual([]);

    const resolvedAlert = (
      (await app.inject({ method: 'GET', url: '/api/alerts?tripId=trip-demo-1', headers: { 'x-actor-id': 'reviewer-1' } }))
        .json() as { alerts: CustodyAlert[] }
    ).alerts.find((a) => a.id === firstAlertId);
    expect(resolvedAlert).toMatchObject({
      status: 'acknowledged',
      dutyAlarm: false,
      escalationCancelled: true,
      acknowledgedChannel: 'case_resolution',
    });

    // Guardian sees the signed resolution on timeline (Invariant I6)
    const guardianPlans = await app.inject({
      method: 'GET',
      url: '/api/trips/trip-demo-1/plans',
      headers: { 'x-actor-id': 'guardian-1' },
    });
    const child1Plan = (guardianPlans.json() as { plans: ChildPlanRead[] }).plans.find((p) => p.riderId === 'child-1')!;
    expect(child1Plan.currentHolder).toBe('guardian');
    expect(child1Plan.resolutions).toHaveLength(1);
    expect(child1Plan.resolvedCases).toHaveLength(1);

    const casesRead = await app.inject({
      method: 'GET',
      url: '/api/cases?tripId=trip-demo-1&status=resolved',
      headers: { 'x-actor-id': 'guardian-1' },
    });
    expect((casesRead.json() as { cases: CustodyCase[] }).cases[0]?.resolution?.visibleToGuardian).toBe(true);

    // 5. Now zero riders remain with driver -> route closes cleanly!
    const okClose = await app.inject({
      method: 'POST',
      url: '/api/trips/trip-demo-1/close',
      headers: { 'x-actor-id': 'driver-1' },
      payload: {
        driverKeyHex: drv.publicKeyHex,
        requestedAt: now + 20_000,
        driverSignatureHex: signRouteClose({ ...closePayload1, requestedAt: now + 20_000 }, drv.secretKey),
      },
    });
    expect(okClose.statusCode).toBe(200);
    expect(okClose.json()).toMatchObject({ closed: true, blockedRiderIds: [], sweepAlarmTriggered: false });

    await app.close();
  });
});

describe('27 Nov — Automatic watchdog timer, real delivery tracking & secret ack tokens (Findings #3, #4, #5)', () => {
  it('routes SMS to per-actor phones, records real push/SMS failures & pending duty alarms, strips ack tokens from all API reads, and enforces scoped acks', async () => {
    let now = BASE_TIME;
    const sentSms: { recipient: string; message: string }[] = [];
    const sentPushes: { endpoint: string; tier: number }[] = [];
    const store = new TripStore({ clock: () => now });

    const app = buildApp({
      store,
      clock: () => now,
      watchdogIntervalMs: false,
      alertEscalationMs: 3 * 60_000,
      ackTokenTtlMs: 30 * 60_000,
      stagingConfig: loadStagingConfig({
        PUBLIC_ORIGIN: 'https://staging.proofpath.example',
        SMS_TEST_RECIPIENT: '94770000001',
      }),
      pushDispatcher: async (sub, payload) => {
        sentPushes.push({ endpoint: sub.endpoint, tier: payload.tier });
        if (sub.endpoint.includes('failing')) {
          return { status: 'failed', mode: 'live', error: '410 Subscription Gone' };
        }
        return { status: 'sent', mode: 'live', note: 'Web Push accepted (201)' };
      },
      smsDispatcher: async (recipient, message) => {
        sentSms.push({ recipient, message });
        if (recipient === '94775555555') {
          throw new Error('Text.lk upstream 503');
        }
        return { status: 'sent', mode: 'live', note: 'Text.lk queued' };
      },
    });

    // Finding #4: Register real per-actor phone numbers (NOT just SMS_TEST_RECIPIENT)
    expect(
      (
        await app.inject({
          method: 'PUT',
          url: '/api/alerts/contacts',
          headers: { 'x-actor-id': 'guardian-1' },
          payload: { phone: '94771111111', nextContactPhone: '94779999999' },
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await app.inject({
          method: 'PUT',
          url: '/api/alerts/contacts',
          headers: { 'x-actor-id': 'driver-1' },
          payload: { phone: '94775555555' }, // injected to fail!
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await app.inject({
          method: 'PUT',
          url: '/api/alerts/contacts',
          headers: { 'x-actor-id': 'guardian-2' },
          payload: { phone: '94772222222' },
        })
      ).statusCode,
    ).toBe(200);

    // Register working push subscription for guardian-1 and failing subscription for guardian-2
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/alerts/subscribe',
          headers: { 'x-actor-id': 'guardian-1' },
          payload: { endpoint: 'https://push.example/sub/guardian-1', keys: { p256dh: 'p1', auth: 'a1' } },
        })
      ).statusCode,
    ).toBe(201);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/alerts/subscribe',
          headers: { 'x-actor-id': 'guardian-2' },
          payload: { endpoint: 'https://push.example/sub/failing-g2', keys: { p256dh: 'p2', auth: 'a2' } },
        })
      ).statusCode,
    ).toBe(201);

    // Configure two watchdog windows (school-a & school-b)
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/trips/trip-demo-1/watchdogs',
          headers: { 'x-actor-id': 'reviewer-1' },
          payload: {
            windows: [
              { phase: 'H1', schoolId: 'school-a', deadlineAtMs: now + 60_000, nextContactPhone: '94770000099' },
              { phase: 'H1', schoolId: 'school-b', deadlineAtMs: now + 60_000, nextContactPhone: '94770000088' },
            ],
          },
        })
      ).statusCode,
    ).toBe(200);

    // Advance past deadline and tick
    now += 65_000;
    const tick1 = await app.inject({
      method: 'POST',
      url: '/api/alerts/watchdog/tick',
      headers: { 'x-actor-id': 'reviewer-1' },
    });
    expect(tick1.statusCode).toBe(200);
    // Allow async dispatch promises to persist their sent/failed outcomes
    await new Promise((r) => setTimeout(r, 25));

    const { missedWindowAlerts } = tick1.json() as { missedWindowAlerts: CustodyAlert[] };
    expect(missedWindowAlerts).toHaveLength(2);
    const alertA = missedWindowAlerts.find((a) => a.schoolIds.includes('school-a'))!;
    const alertB = missedWindowAlerts.find((a) => a.schoolIds.includes('school-b'))!;

    // Finding #5: Ack tokens MUST NEVER appear in tick responses, GET /api/alerts, or deliveries[].note!
    const allAlertsRes = await app.inject({
      method: 'GET',
      url: '/api/alerts?tripId=trip-demo-1',
      headers: { 'x-actor-id': 'reviewer-1' },
    });
    const rawReadBody = allAlertsRes.body;
    expect(rawReadBody).not.toContain('ackTokens');
    expect(rawReadBody).not.toContain('ackToken');
    expect(rawReadBody).not.toContain('?alertId=');
    expect(rawReadBody).not.toContain('token=');

    // Verify per-actor SMS routing (Finding #4) and secret token delivery ONLY via outbound SMS
    const smsToG1 = sentSms.find((s) => s.recipient === '94771111111' && s.message.includes(alertA.id));
    const smsToG2 = sentSms.find((s) => s.recipient === '94772222222' && s.message.includes(alertB.id));
    expect(smsToG1).toBeDefined();
    expect(smsToG2).toBeDefined();
    const secretTokenG1 = extractAckTokenFromSms(smsToG1!.message);
    const secretTokenG2 = extractAckTokenFromSms(smsToG2!.message);
    expect(rawReadBody).not.toContain(secretTokenG1);
    expect(rawReadBody).not.toContain(secretTokenG2);

    // Finding #4: Check real delivery outcomes persisted in alert records
    const persistedAlerts = (allAlertsRes.json() as { alerts: CustodyAlert[] }).alerts;
    const pAlertA = persistedAlerts.find((a) => a.id === alertA.id)!;
    const pAlertB = persistedAlerts.find((a) => a.id === alertB.id)!;

    // Duty alarm starts `pending` (NOT `sent`)
    expect(pAlertA.deliveries.filter((d) => d.channel === 'duty_alarm').every((d) => d.status === 'pending')).toBe(true);
    // Guardian-1 push succeeded (`sent`), driver-1 push was `skipped` (no sub), driver-1 SMS recorded `failed`!
    expect(pAlertA.deliveries.find((d) => d.channel === 'web_push' && d.recipientActorId === 'guardian-1')?.status).toBe('sent');
    expect(pAlertA.deliveries.find((d) => d.channel === 'web_push' && d.recipientActorId === 'driver-1')?.status).toBe('skipped');
    expect(pAlertA.deliveries.find((d) => d.channel === 'sms' && d.recipientActorId === 'guardian-1')?.status).toBe('sent');
    expect(pAlertA.deliveries.find((d) => d.channel === 'sms' && d.recipientActorId === 'driver-1')).toMatchObject({
      status: 'failed',
      error: 'Text.lk upstream 503',
    });
    // Guardian-2 push failure is recorded as `failed` with exact error!
    expect(pAlertB.deliveries.find((d) => d.channel === 'web_push' && d.recipientActorId === 'guardian-2')).toMatchObject({
      status: 'failed',
      error: '410 Subscription Gone',
    });
    expect(sentPushes.length).toBeGreaterThanOrEqual(2);

    // Finding #5: Unrelated actor (`guardian-2`) CANNOT ack Alert A (`403`), and forged token is rejected (`403`)
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/api/alerts/${alertA.id}/ack`,
          headers: { 'x-actor-id': 'guardian-2' },
          payload: { channel: 'in_app' },
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/alerts/ack',
          payload: { alertId: alertA.id, ackToken: '00'.repeat(16), channel: 'sms_link' },
        })
      ).statusCode,
    ).toBe(403);

    // Real secret token from Guardian-1's SMS acks Alert A once & cancels Tier 3 escalation
    const ackA = await app.inject({
      method: 'POST',
      url: '/api/alerts/ack',
      payload: { alertId: alertA.id, ackToken: secretTokenG1, channel: 'sms_link' },
    });
    expect(ackA.statusCode).toBe(200);
    expect(ackA.json()).toMatchObject({ alertId: alertA.id, acknowledgedBy: 'guardian-1', escalationCancelled: true });

    // Reusing token fails (410)
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/alerts/ack',
          payload: { alertId: alertA.id, ackToken: secretTokenG1, channel: 'sms_link' },
        })
      ).statusCode,
    ).toBe(410);

    // Advance past escalation timeout -> ONLY Alert B escalates to Tier 3 (next-contact SMS + simulated call x2)
    now += 4 * 60_000;
    const tick2 = await app.inject({
      method: 'POST',
      url: '/api/alerts/watchdog/tick',
      headers: { 'x-actor-id': 'reviewer-1' },
    });
    const { escalatedAlerts } = tick2.json() as { escalatedAlerts: CustodyAlert[] };
    expect(escalatedAlerts).toHaveLength(1);
    expect(escalatedAlerts[0]?.id).toBe(alertB.id);
    expect(escalatedAlerts[0]?.tier).toBe(3);
    expect(escalatedAlerts[0]?.deliveries.filter((d) => d.channel === 'simulated_call')).toHaveLength(2);

    // Role-scoped alert reads (Guardian 1 sees Alert A only)
    const g1List = (
      (await app.inject({ method: 'GET', url: '/api/alerts?tripId=trip-demo-1', headers: { 'x-actor-id': 'guardian-1' } }))
        .json() as { alerts: CustodyAlert[] }
    ).alerts;
    expect(g1List.some((a) => a.id === alertA.id)).toBe(true);
    expect(g1List.some((a) => a.id === alertB.id)).toBe(false);

    // Expired SMS token fails (410)
    now += 35 * 60_000;
    const expiredAck = await app.inject({
      method: 'POST',
      url: `/api/alerts/${alertB.id}/ack`,
      payload: { ackToken: secretTokenG2, channel: 'sms_link' },
    });
    expect(expiredAck.statusCode).toBe(410);
    expect(expiredAck.json()).toMatchObject({ error: 'ack_token_expired' });

    await app.close();
  });

  it('automatically triggers missed-window Tier 2 alarms and Tier 3 escalations on its server timer WITHOUT calling /watchdog/tick (Finding #3)', async () => {
    let now = BASE_TIME;
    const app = buildApp({
      clock: () => now,
      watchdogIntervalMs: 25, // real periodic server timer running every 25ms
      alertEscalationMs: 2 * 60_000,
    });

    // Configure an H1 watchdog window
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/trips/trip-demo-1/watchdogs',
          headers: { 'x-actor-id': 'reviewer-1' },
          payload: {
            windows: [{ phase: 'H1', schoolId: 'school-a', deadlineAtMs: now + 60_000, nextContactPhone: '94770000099' }],
          },
        })
      ).statusCode,
    ).toBe(200);

    // Advance virtual clock past deadline and let the server-side timer run (NO /watchdog/tick call!)
    now += 65_000;
    await new Promise((r) => setTimeout(r, 90));

    const alertsAfterMiss = (
      (await app.inject({ method: 'GET', url: '/api/alerts?tripId=trip-demo-1', headers: { 'x-actor-id': 'reviewer-1' } }))
        .json() as { alerts: CustodyAlert[] }
    ).alerts;
    expect(alertsAfterMiss.some((a) => a.kind === 'missed_window' && a.tier === 2 && a.status === 'open')).toBe(true);

    // Advance virtual clock past escalation timeout and let timer fire Tier 3 automatically (STILL NO /watchdog/tick call!)
    now += 3 * 60_000;
    await new Promise((r) => setTimeout(r, 90));

    const alertsAfterEsc = (
      (await app.inject({ method: 'GET', url: '/api/alerts?tripId=trip-demo-1', headers: { 'x-actor-id': 'reviewer-1' } }))
        .json() as { alerts: CustodyAlert[] }
    ).alerts;
    expect(alertsAfterEsc.some((a) => a.kind === 'missed_window' && a.tier === 3 && a.status === 'escalated')).toBe(true);

    await app.close();
  });
});

describe('27 Nov — Handover commit resilience when alerting fails (Finding #10)', () => {
  it('still returns 200 and commits custody on POST /api/handovers and POST /api/gate-claims even if AlertService throws synchronously', async () => {
    let now = BASE_TIME;
    const store = new TripStore({ clock: () => now });
    const failingAlerts = new AlertService(store, { stagingConfig: loadStagingConfig() });
    failingAlerts.notifyRoutineHandover = () => {
      throw new Error('Simulated synchronous push/alert subsystem crash');
    };
    failingAlerts.raiseCriticalAlert = () => {
      throw new Error('Simulated synchronous critical alert subsystem crash');
    };

    const app = buildApp({ store, clock: () => now, alertService: failingAlerts, watchdogIntervalMs: false });
    const g1 = actorKey('guardian-1');
    const drv = actorKey('driver-1');
    const gateA = actorKey('gate-a');

    // 1. Live stop handover H1 MUST return 200 (NEVER 500) even though notifyRoutineHandover throws!
    const h1 = makeStopEvidence({
      event: 'H1',
      stopId: 'home:family-1',
      planVersion: 1,
      giverRole: 'guardian',
      receiverRole: 'driver',
      giverSecret: g1.secretKey,
      giverPub: g1.publicKeyHex,
      receiverSecret: drv.secretKey,
      receiverPub: drv.publicKeyHex,
      children: [
        { childRef: childRefOf('child-1'), priorReceipt: null },
        { childRef: childRefOf('child-2'), priorReceipt: null },
      ],
      nonceHex: '91'.repeat(16),
      nowMs: now,
    });
    const h1Res = await app.inject({
      method: 'POST',
      url: '/api/handovers',
      headers: { 'x-actor-id': 'driver-1' },
      payload: h1,
    });
    expect(h1Res.statusCode).toBe(200);
    const h1Receipt = (h1Res.json() as { receipt: string }).receipt;
    expect(store.readState().trips[0]?.riders.find((r) => r.id === 'child-1')?.currentHolder).toBe('driver');

    // 2. Gate claim H2 with mismatch MUST return 200 (NEVER 500) even though both alert hooks throw!
    now += 60_000;
    const rosterA = [childRefOf('child-1'), childRefOf('child-2')];
    const h2Mismatch = makeGateEvidence({
      schoolId: 'school-a',
      phase: 'H2',
      batchId: 'b-h2-alert-crash',
      planVersion: 1,
      giverRole: 'driver',
      receiverRole: 'gate_staff',
      giverSecret: drv.secretKey,
      giverPub: drv.publicKeyHex,
      receiverSecret: gateA.secretKey,
      receiverPub: gateA.publicKeyHex,
      roster: rosterA,
      receiverObserved: [childRefOf('child-1')],
      giverObserved: rosterA,
      parents: rosterA.map((ref) => ({ childRef: ref, parentReceipt: h1Receipt })),
      nonceHex: '92'.repeat(16),
      nowMs: now,
    });
    const h2Res = await app.inject({
      method: 'POST',
      url: '/api/gate-claims',
      headers: { 'x-actor-id': 'gate-a' },
      payload: h2Mismatch,
    });
    expect(h2Res.statusCode).toBe(200);
    expect(h2Res.json()).toMatchObject({
      matchedRiderIds: ['child-1'],
      mismatchRiderIds: ['child-2'],
    });

    await app.close();
  });
});
