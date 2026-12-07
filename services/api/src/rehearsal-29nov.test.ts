import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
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
  signCollectorApproval,
  signCollectorBinding,
  signGateOffer,
  signGateReturn,
  signRelease,
  signStopOffer,
  signStopReturn,
  stopOfferDigest,
  toHex,
  verifyGateEvidence,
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
import { buildApp } from './app.js';
import { loadStagingConfig } from './config.js';
import type { CoordinatorPassProofPort, PickupSpendRequest, VerifiedPassProofView } from './passes.js';
import { loadRegistryDataset, type CustodyAlert, type CustodyCase, type RejectedEventRecord } from './seed.js';
import {
  signBulkScheduleEdit,
  signInviteClaim,
  signPassApproval,
  signPlanEdit,
  signRouteClose,
  signSmsFallbackConfirm,
  signSmsFallbackRequest,
} from './signed-actions.js';

interface KeyFixture {
  actors: { actorId: string; role: string; publicKeyHex: string; secretKeyHex: string }[];
  devices: { deviceId: string; role: string; publicKeyHex: string; secretKeyHex: string }[];
  coordinator: { coordinatorId: string; publicKeyHex: string; secretKeyHex: string };
}

const fixturesDir = resolve(import.meta.dirname, '../../../fixtures');
const keyFixture = JSON.parse(readFileSync(resolve(fixturesDir, 'keys.json'), 'utf8')) as KeyFixture;
const seedFixture = JSON.parse(readFileSync(resolve(fixturesDir, 'seed.json'), 'utf8')) as {
  trips: { id: string; riders: { id: string; saltedRef: string; schoolId: string }[] }[];
};

const TRIP_ID = seedFixture.trips[0]!.id;
const BASE_TIME = 1795656600000;
const SCHOOL_A_ROSTER = [childRefOf('child-1'), childRefOf('child-2')];
const SCHOOL_B_ROSTER = [childRefOf('child-3'), childRefOf('child-4')];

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

class DelayedMockPassProofPort implements CoordinatorPassProofPort {
  readonly mode = 'local_adapter' as const;
  readonly views = new Map<string, VerifiedPassProofView>();
  readonly submittedSpends: PickupSpendRequest[] = [];
  private readonly spendDelayMs: number;

  constructor(spendDelayMs = 0) {
    this.spendDelayMs = spendDelayMs;
  }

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
      message: 'Use markReadyInService() in DelayedMockPassProofPort',
    };
  }

  status(passId: string) {
    return this.views.get(passId) ?? null;
  }

  async submitSpend(req: PickupSpendRequest) {
    if (this.spendDelayMs > 0) {
      await new Promise((r) => setTimeout(r, this.spendDelayMs));
    }
    this.submittedSpends.push(req);
    for (const [k, v] of this.views.entries()) {
      if (v.tag === req.tag) {
        const updated: VerifiedPassProofView = {
          ...v,
          status: 'used',
          spendTxIds: [...(v.spendTxIds ?? []), 'b'.repeat(64)],
        };
        this.views.set(k, updated);
        return { ok: true as const, pass: updated, idempotencyKey: `${k}:${req.tag}` };
      }
    }
    return { ok: true as const, pass: { passId: req.tag, status: 'used', spendTxIds: ['b'.repeat(64)] }, idempotencyKey: req.tag };
  }
}

async function issueReadyCollectorPass(params: {
  app: ReturnType<typeof buildApp>;
  passProofs: DelayedMockPassProofPort;
  guardianId: string;
  guardianKey: { publicKeyHex: string; secretKey: Uint8Array };
  collectorKey: { publicKeyHex: string; secretKey: Uint8Array };
  collectorName: string;
  riderIds: string[];
  location: 'school_gate' | 'home_stop';
  stopId: string;
  expectedVersion: number;
  now: number;
  commitmentByte: number;
  tagByte: number;
}) {
  const passCommitmentHex = params.commitmentByte.toString(16).padStart(2, '0').repeat(32);
  const tagHex = params.tagByte.toString(16).padStart(2, '0').repeat(32);
  const proofDigest = ((params.tagByte + 1) & 0xff).toString(16).padStart(2, '0').repeat(32);

  const inviteRes = await params.app.inject({
    method: 'POST',
    url: '/api/passes/invites',
    headers: { 'x-actor-id': params.guardianId },
    payload: {
      tripId: TRIP_ID,
      riderIds: params.riderIds,
      location: params.location,
      stopId: params.stopId,
      collectorName: params.collectorName,
    },
  });
  expect(inviteRes.statusCode).toBe(201);
  const invite = inviteRes.json().invite as { token: string; collectorActorId: string };

  const newVersion = params.expectedVersion + 1;
  const binding: CollectorBinding = {
    tripId: TRIP_ID,
    planVersion: newVersion,
    stopId: params.stopId,
    childRefs: params.riderIds.map(childRefOf),
    collectorKey: params.collectorKey.publicKeyHex,
    passCommitment: passCommitmentHex,
  };
  const collectorBindingSignature = signCollectorBinding(binding, params.collectorKey.secretKey);
  const guardianBindingSignature = signCollectorApproval(binding, params.guardianKey.secretKey);

  const claimPayload = {
    inviteToken: invite.token,
    tripId: TRIP_ID,
    collectorActorId: invite.collectorActorId,
    collectorKeyHex: params.collectorKey.publicKeyHex,
    passCommitmentHex,
    claimedAt: params.now,
  };
  const claimRes = await params.app.inject({
    method: 'POST',
    url: `/api/passes/invites/${invite.token}/claim`,
    payload: {
      collectorActorId: invite.collectorActorId,
      collectorKeyHex: params.collectorKey.publicKeyHex,
      passCommitmentHex,
      claimedAt: params.now,
      signatureHex: signInviteClaim(claimPayload, params.collectorKey.secretKey),
      collectorBindingSignature,
    },
  });
  expect(claimRes.statusCode).toBe(201);
  const passId = claimRes.json().pass.passId as string;

  const approvePayload = {
    passId,
    tripId: TRIP_ID,
    riderIds: params.riderIds,
    location: params.location,
    stopId: params.stopId,
    expectedVersion: params.expectedVersion,
    collectorActorId: invite.collectorActorId,
    collectorKeyHex: params.collectorKey.publicKeyHex,
    passCommitmentHex,
    approvedByActorId: params.guardianId,
    approvedAt: params.now,
  };
  const approveRes = await params.app.inject({
    method: 'POST',
    url: `/api/passes/${passId}/approve`,
    headers: { 'x-actor-id': params.guardianId },
    payload: {
      expectedVersion: params.expectedVersion,
      guardianKeyHex: params.guardianKey.publicKeyHex,
      approvedAt: params.now,
      guardianSignatureHex: signPassApproval(approvePayload, params.guardianKey.secretKey),
      collectorBindingSignature,
      guardianBindingSignature,
    },
  });
  expect(approveRes.statusCode).toBe(200);
  const proofPassId = approveRes.json().pass.proofPassId as string;

  params.passProofs.markReadyInService(proofPassId, tagHex, proofDigest);

  return {
    passId,
    proofPassId,
    collectorActorId: invite.collectorActorId,
    tagHex,
    planVersion: newVersion,
  };
}

// ============================================================================
// 1. Custody races (29 Nov Hansaka lane — Box 1)
// ============================================================================

describe('29 Nov — Custody races (gate pickup vs H3, home-stop collector, rejections & concurrent redemptions)', () => {
  it('races gate pickup against H3 boarding concurrently (both directions) without double custody transition or stuck pending H3', async () => {
    const g1 = actorKey('guardian-1');
    const d1 = actorKey('driver-1');
    const gateA = actorKey('gate-a');
    const c1 = actorKey('collector-1');

    // --- Direction A: gate_pickup approved for child-1 (v2); race gate_pickup redemption against H3 boarding concurrently ---
    let now = BASE_TIME;
    const passProofsA = new DelayedMockPassProofPort(15);
    const appA = buildApp({
      clock: () => now,
      watchdogIntervalMs: false,
      fixturesPath: resolve(fixturesDir, 'seed.json'),
      registryFixturePath: resolve(fixturesDir, 'registry.json'),
      passProofs: passProofsA,
    });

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
      capturedAt: now + 2_000,
      nonceByte: 0x11,
    });
    const h1R = (
      await appA.inject({ method: 'POST', url: '/api/handovers', headers: { 'x-actor-id': 'driver-1' }, payload: h1 })
    ).json().receipt as string;

    now += 15_000;
    const h2Res = await appA.inject({
      method: 'POST',
      url: '/api/gate-claims',
      headers: { 'x-actor-id': 'gate-a' },
      payload: makeGateEvidence({
        schoolId: 'school-a',
        phase: 'H2',
        batchId: 'race-h2',
        roster: SCHOOL_A_ROSTER,
        receiverObserved: SCHOOL_A_ROSTER,
        giverObserved: SCHOOL_A_ROSTER,
        parents: [
          { childRef: childRefOf('child-1'), parentReceipt: h1R },
          { childRef: childRefOf('child-2'), parentReceipt: h1R },
        ],
        giverSecretKey: d1.secretKey,
        giverPublicKey: d1.publicKeyHex,
        receiverSecretKey: gateA.secretKey,
        receiverPublicKey: gateA.publicKeyHex,
        issuedAt: now,
        capturedAt: now + 2_000,
        nonceByte: 0x12,
      }),
    });
    expect(h2Res.statusCode).toBe(200);
    const h2c1 = h2Res.json().riderReceipts['child-1'] as string;
    const h2c2 = h2Res.json().riderReceipts['child-2'] as string;

    now += 15_000;
    const gatePass = await issueReadyCollectorPass({
      app: appA,
      passProofs: passProofsA,
      guardianId: 'guardian-1',
      guardianKey: g1,
      collectorKey: c1,
      collectorName: 'Aunt Maya',
      riderIds: ['child-1'],
      location: 'school_gate',
      stopId: 'gate:school-a',
      expectedVersion: 1,
      now,
      commitmentByte: 0x21,
      tagByte: 0x31,
    });

    const gatePickupEvidence = makeStopEvidence({
      event: 'gate_pickup',
      stopId: 'gate:school-a',
      planVersion: 2,
      giverRole: 'gate_staff',
      receiverRole: 'collector',
      giverSecretKey: gateA.secretKey,
      giverPublicKey: gateA.publicKeyHex,
      receiverSecretKey: c1.secretKey,
      receiverPublicKey: c1.publicKeyHex,
      children: [{ childRef: childRefOf('child-1'), priorReceipt: h2c1 }],
      issuedAt: now,
      capturedAt: now + 2_000,
      nonceByte: 0x13,
    });
    const racingH3 = makeGateEvidence({
      schoolId: 'school-a',
      phase: 'H3',
      batchId: 'race-h3-vs-gate-pickup',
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
      issuedAt: now,
      capturedAt: now + 2_000,
      nonceByte: 0x14,
    });

    // Fire gate_pickup redemption and H3 boarding concurrently!
    const [redeemRes, h3Res] = await Promise.all([
      appA.inject({
        method: 'POST',
        url: '/api/passes/redeem',
        headers: { 'x-actor-id': 'gate-a' },
        payload: { passId: gatePass.passId, tagHex: gatePass.tagHex, evidence: gatePickupEvidence },
      }),
      appA.inject({
        method: 'POST',
        url: '/api/gate-claims',
        headers: { 'x-actor-id': 'driver-1' },
        payload: racingH3,
      }),
    ]);

    expect(redeemRes.statusCode).toBe(200);
    expect(redeemRes.json().updatedRiders[0].currentHolder).toBe('collector');
    expect(h3Res.statusCode).toBe(200);
    // child-2 (still v1, normal boarding) boards H3 cleanly; child-1 is HELD/CONFLICTED (never moved to driver!)
    expect(h3Res.json().matchedRiderIds).toEqual(['child-2']);
    expect(h3Res.json().conflictRiderIds).toEqual(['child-1']);
    expect(h3Res.json().pendingParentRiderIds).toEqual([]);

    // Now send a late H3 claim citing an unknown parent for already-collected child-1 -> must CONFLICT immediately (never buffer!)
    now += 5_000;
    const lateBogusH3 = await appA.inject({
      method: 'POST',
      url: '/api/gate-claims',
      headers: { 'x-actor-id': 'driver-1' },
      payload: makeGateEvidence({
        schoolId: 'school-a',
        phase: 'H3',
        batchId: 'late-bogus-h3',
        planVersion: 2,
        roster: SCHOOL_A_ROSTER,
        receiverObserved: [childRefOf('child-1')],
        giverObserved: [childRefOf('child-1')],
        parents: [{ childRef: childRefOf('child-1'), parentReceipt: '99'.repeat(32) }],
        giverSecretKey: gateA.secretKey,
        giverPublicKey: gateA.publicKeyHex,
        receiverSecretKey: d1.secretKey,
        receiverPublicKey: d1.publicKeyHex,
        issuedAt: now,
        capturedAt: now + 2_000,
        nonceByte: 0x15,
      }),
    });
    expect(lateBogusH3.statusCode).toBe(200);
    expect(lateBogusH3.json().pendingParentRiderIds).toEqual([]);
    expect(lateBogusH3.json().conflictRiderIds).toEqual(['child-1']);

    const rosterA = await appA.inject({
      method: 'GET',
      url: `/api/trips/${TRIP_ID}/roster`,
      headers: { 'x-actor-id': 'reviewer-1' },
    });
    const child1AfterA = (rosterA.json().riders as { id: string; currentHolder: string }[]).find(
      (r) => r.id === 'child-1',
    )!;
    const child2AfterA = (rosterA.json().riders as { id: string; currentHolder: string }[]).find(
      (r) => r.id === 'child-2',
    )!;
    expect(child1AfterA.currentHolder).toBe('collector');
    expect(child2AfterA.currentHolder).toBe('driver');
    await appA.close();

    // --- Direction B: H3 boarding commits FIRST (child-1 -> driver), then gate_pickup pass redemption MUST FAIL ---
    now = BASE_TIME;
    const passProofsB = new DelayedMockPassProofPort();
    const appB = buildApp({
      clock: () => now,
      watchdogIntervalMs: false,
      fixturesPath: resolve(fixturesDir, 'seed.json'),
      registryFixturePath: resolve(fixturesDir, 'registry.json'),
      passProofs: passProofsB,
    });

    const h1B = makeStopEvidence({
      event: 'H1',
      stopId: 'stop-1',
      giverRole: 'guardian',
      receiverRole: 'driver',
      giverSecretKey: g1.secretKey,
      giverPublicKey: g1.publicKeyHex,
      receiverSecretKey: d1.secretKey,
      receiverPublicKey: d1.publicKeyHex,
      children: [{ childRef: childRefOf('child-1'), priorReceipt: null }],
      issuedAt: now,
      capturedAt: now + 2_000,
      nonceByte: 0x16,
    });
    const h1BR = (
      await appB.inject({ method: 'POST', url: '/api/handovers', headers: { 'x-actor-id': 'driver-1' }, payload: h1B })
    ).json().receipt as string;

    now += 15_000;
    const h2B = await appB.inject({
      method: 'POST',
      url: '/api/gate-claims',
      headers: { 'x-actor-id': 'gate-a' },
      payload: makeGateEvidence({
        schoolId: 'school-a',
        phase: 'H2',
        batchId: 'dir-b-h2',
        roster: SCHOOL_A_ROSTER,
        receiverObserved: [childRefOf('child-1')],
        giverObserved: [childRefOf('child-1')],
        parents: [{ childRef: childRefOf('child-1'), parentReceipt: h1BR }],
        giverSecretKey: d1.secretKey,
        giverPublicKey: d1.publicKeyHex,
        receiverSecretKey: gateA.secretKey,
        receiverPublicKey: gateA.publicKeyHex,
        issuedAt: now,
        capturedAt: now + 2_000,
        nonceByte: 0x17,
      }),
    });
    const h2Bc1 = h2B.json().riderReceipts['child-1'] as string;

    // H3 boards child-1 onto the van BEFORE any gate pickup happens
    now += 15_000;
    const h3B = await appB.inject({
      method: 'POST',
      url: '/api/gate-claims',
      headers: { 'x-actor-id': 'driver-1' },
      payload: makeGateEvidence({
        schoolId: 'school-a',
        phase: 'H3',
        batchId: 'dir-b-h3',
        roster: SCHOOL_A_ROSTER,
        receiverObserved: [childRefOf('child-1')],
        giverObserved: [childRefOf('child-1')],
        parents: [{ childRef: childRefOf('child-1'), parentReceipt: h2Bc1 }],
        giverSecretKey: gateA.secretKey,
        giverPublicKey: gateA.publicKeyHex,
        receiverSecretKey: d1.secretKey,
        receiverPublicKey: d1.publicKeyHex,
        issuedAt: now,
        capturedAt: now + 2_000,
        nonceByte: 0x18,
      }),
    });
    expect(h3B.statusCode).toBe(200);
    expect(h3B.json().matchedRiderIds).toEqual(['child-1']);

    // Even if a gate_pickup pass is now approved/ready, redemption MUST fail (child is already with driver!)
    now += 15_000;
    const lateGatePass = await issueReadyCollectorPass({
      app: appB,
      passProofs: passProofsB,
      guardianId: 'guardian-1',
      guardianKey: g1,
      collectorKey: c1,
      collectorName: 'Late Collector',
      riderIds: ['child-1'],
      location: 'school_gate',
      stopId: 'gate:school-a',
      expectedVersion: 1,
      now,
      commitmentByte: 0x22,
      tagByte: 0x32,
    });
    const rejectedRedeem = await appB.inject({
      method: 'POST',
      url: '/api/passes/redeem',
      headers: { 'x-actor-id': 'gate-a' },
      payload: {
        passId: lateGatePass.passId,
        tagHex: lateGatePass.tagHex,
        evidence: makeStopEvidence({
          event: 'gate_pickup',
          stopId: 'gate:school-a',
          planVersion: 2,
          giverRole: 'gate_staff',
          receiverRole: 'collector',
          giverSecretKey: gateA.secretKey,
          giverPublicKey: gateA.publicKeyHex,
          receiverSecretKey: c1.secretKey,
          receiverPublicKey: c1.publicKeyHex,
          children: [{ childRef: childRefOf('child-1'), priorReceipt: h2Bc1 }],
          issuedAt: now,
          capturedAt: now + 2_000,
          nonceByte: 0x19,
        }),
      },
    });
    expect(rejectedRedeem.statusCode).toBe(409);
    expect(rejectedRedeem.json().error).toBe('holder_mismatch');
    expect(passProofsB.submittedSpends).toHaveLength(0);

    const auditB = await appB.inject({
      method: 'GET',
      url: `/api/trips/${TRIP_ID}/audit/events`,
      headers: { 'x-actor-id': 'reviewer-1' },
    });
    expect(
      (auditB.json().rejectedEvents as RejectedEventRecord[]).some(
        (e) => e.source === 'pass_redeem' && e.error === 'holder_mismatch',
      ),
    ).toBe(true);
    await appB.close();
  });

  it('permits H3 under home-stop collector pass and rejects wrong location, stale version, wrong key, and concurrent / second redemptions', async () => {
    let now = BASE_TIME;
    const passProofs = new DelayedMockPassProofPort(20);
    const app = buildApp({
      clock: () => now,
      watchdogIntervalMs: false,
      fixturesPath: resolve(fixturesDir, 'seed.json'),
      registryFixturePath: resolve(fixturesDir, 'registry.json'),
      passProofs,
    });

    const g1 = actorKey('guardian-1');
    const g2 = actorKey('guardian-2');
    const d1 = actorKey('driver-1');
    const gateA = actorKey('gate-a');
    const c1 = actorKey('collector-1');
    const strangerKey = g2; // wrong key for collector-1's pass

    // Move child-1 & child-2 through H1 -> H2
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
      capturedAt: now + 2_000,
      nonceByte: 0x21,
    });
    const h1R = (
      await app.inject({ method: 'POST', url: '/api/handovers', headers: { 'x-actor-id': 'driver-1' }, payload: h1 })
    ).json().receipt as string;

    now += 15_000;
    const h2Res = await app.inject({
      method: 'POST',
      url: '/api/gate-claims',
      headers: { 'x-actor-id': 'gate-a' },
      payload: makeGateEvidence({
        schoolId: 'school-a',
        phase: 'H2',
        batchId: 'home-pass-h2',
        roster: SCHOOL_A_ROSTER,
        receiverObserved: SCHOOL_A_ROSTER,
        giverObserved: SCHOOL_A_ROSTER,
        parents: [
          { childRef: childRefOf('child-1'), parentReceipt: h1R },
          { childRef: childRefOf('child-2'), parentReceipt: h1R },
        ],
        giverSecretKey: d1.secretKey,
        giverPublicKey: d1.publicKeyHex,
        receiverSecretKey: gateA.secretKey,
        receiverPublicKey: gateA.publicKeyHex,
        issuedAt: now,
        capturedAt: now + 2_000,
        nonceByte: 0x22,
      }),
    });
    const h2c1 = h2Res.json().riderReceipts['child-1'] as string;
    const h2c2 = h2Res.json().riderReceipts['child-2'] as string;

    // Issue ready home-stop collector pass for child-1 (v1 -> v2) AND a second home-stop pass for child-2 (v1 -> v2)
    now += 15_000;
    const homePass = await issueReadyCollectorPass({
      app,
      passProofs,
      guardianId: 'guardian-1',
      guardianKey: g1,
      collectorKey: c1,
      collectorName: 'Uncle Rohan',
      riderIds: ['child-1'],
      location: 'home_stop',
      stopId: 'home:family-1',
      expectedVersion: 1,
      now,
      commitmentByte: 0x41,
      tagByte: 0x51,
    });
    const c2KeyPair = generateKeyPair();
    const c2Key = { publicKeyHex: toHex(c2KeyPair.publicKey), secretKey: c2KeyPair.secretKey };
    const staleTargetPass = await issueReadyCollectorPass({
      app,
      passProofs,
      guardianId: 'guardian-1',
      guardianKey: g1,
      collectorKey: c2Key,
      collectorName: 'Cousin Nimal',
      riderIds: ['child-2'],
      location: 'home_stop',
      stopId: 'home:family-1',
      expectedVersion: 1,
      now,
      commitmentByte: 0x42,
      tagByte: 0x52,
    });

    // Home-stop designation MUST still permit H3 afternoon boarding (v2)!
    now += 15_000;
    const h3Res = await app.inject({
      method: 'POST',
      url: '/api/gate-claims',
      headers: { 'x-actor-id': 'driver-1' },
      payload: makeGateEvidence({
        schoolId: 'school-a',
        phase: 'H3',
        batchId: 'home-pass-h3',
        planVersion: 2,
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
        issuedAt: now,
        capturedAt: now + 2_000,
        nonceByte: 0x23,
      }),
    });
    expect(h3Res.statusCode).toBe(200);
    expect(h3Res.json().matchedRiderIds.sort()).toEqual(['child-1', 'child-2']);
    const h3c1 = h3Res.json().riderReceipts['child-1'] as string;
    const h3c2 = h3Res.json().riderReceipts['child-2'] as string;

    // 1. Reject WRONG LOCATION (presenting home_stop pass at gate:school-a as gate_pickup)
    now += 10_000;
    const wrongLocRes = await app.inject({
      method: 'POST',
      url: '/api/passes/redeem',
      headers: { 'x-actor-id': 'gate-a' },
      payload: {
        passId: homePass.passId,
        tagHex: homePass.tagHex,
        evidence: makeStopEvidence({
          event: 'gate_pickup',
          stopId: 'gate:school-a',
          planVersion: 2,
          giverRole: 'gate_staff',
          receiverRole: 'collector',
          giverSecretKey: gateA.secretKey,
          giverPublicKey: gateA.publicKeyHex,
          receiverSecretKey: c1.secretKey,
          receiverPublicKey: c1.publicKeyHex,
          children: [{ childRef: childRefOf('child-1'), priorReceipt: h3c1 }],
          issuedAt: now,
          capturedAt: now + 2_000,
          nonceByte: 0x24,
        }),
      },
    });
    expect(wrongLocRes.statusCode).toBe(400);
    expect(wrongLocRes.json().error).toBe('wrong_pickup_location');

    // 2. Reject WRONG COLLECTOR KEY (different key signs the H4 offer)
    const wrongKeyRes = await app.inject({
      method: 'POST',
      url: '/api/passes/redeem',
      headers: { 'x-actor-id': 'driver-1' },
      payload: {
        passId: homePass.passId,
        tagHex: homePass.tagHex,
        evidence: makeStopEvidence({
          event: 'H4',
          stopId: 'home:family-1',
          planVersion: 2,
          giverRole: 'driver',
          receiverRole: 'collector',
          giverSecretKey: d1.secretKey,
          giverPublicKey: d1.publicKeyHex,
          receiverSecretKey: strangerKey.secretKey,
          receiverPublicKey: strangerKey.publicKeyHex,
          children: [{ childRef: childRefOf('child-1'), priorReceipt: h3c1 }],
          issuedAt: now,
          capturedAt: now + 2_000,
          nonceByte: 0x25,
        }),
      },
    });
    expect(wrongKeyRes.statusCode).toBe(403);
    expect(wrongKeyRes.json().error).toBe('collector_key_mismatch');

    // 3. Reject STALE VERSION (bump child-2 v2 -> v3 via self_release edit, then try redeeming v2 pass)
    const bumpEdit = {
      tripId: TRIP_ID,
      riderIds: ['child-2'],
      expectedVersion: 2,
      changeKind: 'self_release' as const,
      signedByActorId: 'guardian-1',
      signedAt: now,
    };
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/api/trips/${TRIP_ID}/plans`,
          headers: { 'x-actor-id': 'guardian-1' },
          payload: { ...bumpEdit, signerPublicKeyHex: g1.publicKeyHex, signatureHex: signPlanEdit(bumpEdit, g1.secretKey) },
        })
      ).statusCode,
    ).toBe(200);

    const staleRes = await app.inject({
      method: 'POST',
      url: '/api/passes/redeem',
      headers: { 'x-actor-id': 'driver-1' },
      payload: {
        passId: staleTargetPass.passId,
        tagHex: staleTargetPass.tagHex,
        evidence: makeStopEvidence({
          event: 'H4',
          stopId: 'home:family-1',
          planVersion: 2,
          giverRole: 'driver',
          receiverRole: 'collector',
          giverSecretKey: d1.secretKey,
          giverPublicKey: d1.publicKeyHex,
          receiverSecretKey: c2Key.secretKey,
          receiverPublicKey: c2Key.publicKeyHex,
          children: [{ childRef: childRefOf('child-2'), priorReceipt: h3c2 }],
          issuedAt: now,
          capturedAt: now + 2_000,
          nonceByte: 0x26,
        }),
      },
    });
    expect(staleRes.statusCode).toBe(409);
    expect(staleRes.json().error).toBe('pass_stale');

    // 4. Race concurrent identical-nonce redemption + concurrent different-nonce second redemption!
    const validH4 = makeStopEvidence({
      event: 'H4',
      stopId: 'home:family-1',
      planVersion: 2,
      giverRole: 'driver',
      receiverRole: 'collector',
      giverSecretKey: d1.secretKey,
      giverPublicKey: d1.publicKeyHex,
      receiverSecretKey: c1.secretKey,
      receiverPublicKey: c1.publicKeyHex,
      children: [{ childRef: childRefOf('child-1'), priorReceipt: h3c1 }],
      issuedAt: now,
      capturedAt: now + 2_000,
      nonceByte: 0x27,
    });
    const secondNonceH4 = makeStopEvidence({
      event: 'H4',
      stopId: 'home:family-1',
      planVersion: 2,
      giverRole: 'driver',
      receiverRole: 'collector',
      giverSecretKey: d1.secretKey,
      giverPublicKey: d1.publicKeyHex,
      receiverSecretKey: c1.secretKey,
      receiverPublicKey: c1.publicKeyHex,
      children: [{ childRef: childRefOf('child-1'), priorReceipt: h3c1 }],
      issuedAt: now,
      capturedAt: now + 3_000,
      nonceByte: 0x28,
    });

    const [r1, r1Dup, r2Second] = await Promise.all([
      app.inject({
        method: 'POST',
        url: '/api/passes/redeem',
        headers: { 'x-actor-id': 'driver-1' },
        payload: { passId: homePass.passId, tagHex: homePass.tagHex, evidence: validH4 },
      }),
      app.inject({
        method: 'POST',
        url: '/api/passes/redeem',
        headers: { 'x-actor-id': 'driver-1' },
        payload: { passId: homePass.passId, tagHex: homePass.tagHex, evidence: validH4 },
      }),
      app.inject({
        method: 'POST',
        url: '/api/passes/redeem',
        headers: { 'x-actor-id': 'driver-1' },
        payload: { passId: homePass.passId, tagHex: homePass.tagHex, evidence: secondNonceH4 },
      }),
    ]);

    expect(r1.statusCode).toBe(200);
    expect(r1Dup.statusCode).toBe(200);
    expect(r1Dup.json().receipt).toBe(r1.json().receipt);
    expect(r2Second.statusCode).toBe(409);
    expect(r2Second.json().error).toBe('pass_already_used');
    // Concurrent idempotent replay must invoke submitSpend ONLY ONCE!
    expect(passProofs.submittedSpends).toHaveLength(1);

    // Every rejection (wrong_pickup_location, collector_key_mismatch, pass_stale, pass_already_used) is recorded
    const audit = await app.inject({
      method: 'GET',
      url: `/api/trips/${TRIP_ID}/audit/events`,
      headers: { 'x-actor-id': 'reviewer-1' },
    });
    const rejErrors = (audit.json().rejectedEvents as RejectedEventRecord[]).map((e) => e.error);
    expect(rejErrors).toEqual(
      expect.arrayContaining([
        'wrong_pickup_location',
        'collector_key_mismatch',
        'pass_stale',
        'pass_already_used',
      ]),
    );

    await app.close();
  });
});

// ============================================================================
// 2. Offline & alarm checks (29 Nov Hansaka lane — Box 2)
// ============================================================================

describe('29 Nov — Offline & alarm checks (unscanned offer, delayed pair, missing parent, skew, duplicate sync, sweep, SMS link & escalation)', () => {
  it('handles unscanned/expired offers without moving custody, accepts delayed offline pairs, flags skew, and deduplicates replay', async () => {
    let now = BASE_TIME;
    const app = buildApp({
      clock: () => now,
      watchdogIntervalMs: false,
      fixturesPath: resolve(fixturesDir, 'seed.json'),
      registryFixturePath: resolve(fixturesDir, 'registry.json'),
    });

    const g1 = actorKey('guardian-1');
    const d1 = actorKey('driver-1');
    const gateA = actorKey('gate-a');

    // 1. Unscanned offer (receiver generated offer without giver scanning/returning it) -> 400, custody unchanged, recorded!
    const unscannedOffer: StopOffer = {
      event: 'H1',
      tripId: TRIP_ID,
      stopId: 'stop-1',
      planVersion: 1,
      giverRole: 'guardian',
      receiverRole: 'driver',
      receiverKey: d1.publicKeyHex,
      children: [{ childRef: childRefOf('child-1'), priorReceipt: null }],
      attestation: 'two_device',
      nonce: makeNonce(0x31),
      issuedAt: now,
      expiresAt: now + 30_000,
    };
    const unscannedRes = await app.inject({
      method: 'POST',
      url: '/api/handovers',
      headers: { 'x-actor-id': 'driver-1' },
      payload: {
        offer: unscannedOffer,
        receiverSignature: signStopOffer(unscannedOffer, d1.secretKey),
      },
    });
    expect(unscannedRes.statusCode).toBe(400);
    expect(unscannedRes.json().error).toBe('malformed_request');

    // 2. Offer expired before giver scanned (>30s gap) -> rejected on /api/sync as capture_outside_offer_window
    const expiredPair = makeStopEvidence({
      event: 'H1',
      stopId: 'stop-1',
      giverRole: 'guardian',
      receiverRole: 'driver',
      giverSecretKey: g1.secretKey,
      giverPublicKey: g1.publicKeyHex,
      receiverSecretKey: d1.secretKey,
      receiverPublicKey: d1.publicKeyHex,
      children: [{ childRef: childRefOf('child-1'), priorReceipt: null }],
      issuedAt: now,
      expiresAt: now + 30_000,
      capturedAt: now + 45_000,
      nonceByte: 0x32,
    });
    const expiredSync = await app.inject({
      method: 'POST',
      url: '/api/sync',
      headers: { 'x-actor-id': 'driver-1' },
      payload: { deviceClockMs: now + 45_000, items: [{ clientItemId: 'exp-1', kind: 'stop', evidence: expiredPair }] },
    });
    expect(expiredSync.statusCode).toBe(200);
    expect(expiredSync.json().results[0]).toMatchObject({
      status: 'rejected',
      error: 'capture_outside_offer_window',
    });

    // Confirm child-1 never moved from guardian
    const rosterCheck = await app.inject({
      method: 'GET',
      url: `/api/trips/${TRIP_ID}/roster`,
      headers: { 'x-actor-id': 'guardian-1' },
    });
    expect(
      (rosterCheck.json().riders as { id: string; currentHolder: string }[]).find((r) => r.id === 'child-1')
        ?.currentHolder,
    ).toBe('guardian');

    // 3. Delayed pair captured offline within 30s window, synced 2 hours later -> live /api/handovers rejects expired, /api/sync commits!
    const delayedH1 = makeStopEvidence({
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
      expiresAt: now + 30_000,
      capturedAt: now + 6_000,
      nonceByte: 0x33,
    });

    now += 2 * 60 * 60 * 1000; // 2 hours offline!
    const liveLate = await app.inject({
      method: 'POST',
      url: '/api/handovers',
      headers: { 'x-actor-id': 'driver-1' },
      payload: delayedH1,
    });
    expect(liveLate.statusCode).toBe(400);
    expect(liveLate.json().error).toBe('expired_offer');

    // Build H2 (missing H1 parent if sent first) and sync with +5 min device clock skew!
    const h1ReceiptExpected = (
      await app.inject({
        method: 'POST',
        url: '/api/sync',
        headers: { 'x-actor-id': 'driver-1' },
        payload: {
          deviceClockMs: now + 5 * 60_000, // +5 min skew -> flags clock_skew!
          items: [{ clientItemId: 'delayed-h1', kind: 'stop', evidence: delayedH1 }],
        },
      })
    );
    expect(h1ReceiptExpected.statusCode).toBe(200);
    expect(h1ReceiptExpected.json().results[0]).toMatchObject({
      status: 'committed',
      flaggedForReview: true,
    });
    expect(h1ReceiptExpected.json().results[0].clockFlags).toContain('device_clock_skew');
    const h1R = h1ReceiptExpected.json().results[0].receipt as string;

    // 4. Duplicate sync of exact same delayed pair -> idempotent_replay (no duplicate event)
    const dupSync = await app.inject({
      method: 'POST',
      url: '/api/sync',
      headers: { 'x-actor-id': 'driver-1' },
      payload: {
        deviceClockMs: now,
        items: [{ clientItemId: 'delayed-h1-dup', kind: 'stop', evidence: delayedH1 }],
      },
    });
    expect(dupSync.json().results[0].status).toBe('idempotent_replay');
    expect(dupSync.json().results[0].receipt).toBe(h1R);

    // 5. Missing parent (queue H3 before H2) -> buffered, then H2 arrives -> promotes H3 once!
    const offlineH2 = makeGateEvidence({
      schoolId: 'school-a',
      phase: 'H2',
      batchId: 'offline-h2-29',
      roster: SCHOOL_A_ROSTER,
      receiverObserved: SCHOOL_A_ROSTER,
      giverObserved: SCHOOL_A_ROSTER,
      parents: [
        { childRef: childRefOf('child-1'), parentReceipt: h1R },
        { childRef: childRefOf('child-2'), parentReceipt: h1R },
      ],
      giverSecretKey: d1.secretKey,
      giverPublicKey: d1.publicKeyHex,
      receiverSecretKey: gateA.secretKey,
      receiverPublicKey: gateA.publicKeyHex,
      issuedAt: now - 30 * 60_000,
      capturedAt: now - 30 * 60_000 + 5_000,
      nonceByte: 0x34,
    });
    // Pre-sync H3 with H2's per-child receipt by syncing H2 + H4-missing-H3 cleanly
    const syncH2 = await app.inject({
      method: 'POST',
      url: '/api/sync',
      headers: { 'x-actor-id': 'gate-a' },
      payload: { deviceClockMs: now, items: [{ clientItemId: 'h2-sync', kind: 'gate', evidence: offlineH2 }] },
    });
    expect(syncH2.json().results[0].status).toBe('committed');
    const h2Claims = (
      await app.inject({
        method: 'GET',
        url: `/api/trips/${TRIP_ID}/gate-claims`,
        headers: { 'x-actor-id': 'gate-a' },
      })
    ).json().gateClaims as { batchId: string; riderReceipts: Record<string, string> }[];
    const h2c1 = h2Claims.find((g) => g.batchId === 'offline-h2-29')!.riderReceipts['child-1']!;

    const offlineH3 = makeGateEvidence({
      schoolId: 'school-a',
      phase: 'H3',
      batchId: 'offline-h3-29',
      roster: SCHOOL_A_ROSTER,
      receiverObserved: [childRefOf('child-1')],
      giverObserved: [childRefOf('child-1')],
      parents: [{ childRef: childRefOf('child-1'), parentReceipt: h2c1 }],
      giverSecretKey: gateA.secretKey,
      giverPublicKey: gateA.publicKeyHex,
      receiverSecretKey: d1.secretKey,
      receiverPublicKey: d1.publicKeyHex,
      issuedAt: now - 10 * 60_000,
      capturedAt: now - 10 * 60_000 + 4_000,
      nonceByte: 0x35,
    });
    // 5. Missing parent (queue offline H4 BEFORE offline H3) -> buffered, then send H3 twice -> H4 promotes ONCE!
    const expectedH3c1 = verifyGateEvidence(offlineH3).riderReceipts[childRefOf('child-1')]!;
    const offlineH4 = makeStopEvidence({
      event: 'H4',
      stopId: 'stop-1',
      giverRole: 'driver',
      receiverRole: 'guardian',
      giverSecretKey: d1.secretKey,
      giverPublicKey: d1.publicKeyHex,
      receiverSecretKey: g1.secretKey,
      receiverPublicKey: g1.publicKeyHex,
      children: [{ childRef: childRefOf('child-1'), priorReceipt: expectedH3c1 }],
      issuedAt: now - 5 * 60_000,
      capturedAt: now - 5 * 60_000 + 3_000,
      nonceByte: 0x36,
    });
    const bufferedH4 = await app.inject({
      method: 'POST',
      url: '/api/sync',
      headers: { 'x-actor-id': 'driver-1' },
      payload: { deviceClockMs: now, items: [{ clientItemId: 'h4-before-h3', kind: 'stop', evidence: offlineH4 }] },
    });
    expect(bufferedH4.json().results[0].status).toBe('buffered');
    expect(bufferedH4.json().results[0].pendingParentRiderIds).toEqual(['child-1']);

    const h3First = await app.inject({
      method: 'POST',
      url: '/api/sync',
      headers: { 'x-actor-id': 'driver-1' },
      payload: { deviceClockMs: now, items: [{ clientItemId: 'h3-sync-1', kind: 'gate', evidence: offlineH3 }] },
    });
    expect(h3First.json().results[0].status).toBe('committed');
    expect(h3First.json().promotedFromBuffer).toHaveLength(1);
    expect(h3First.json().promotedFromBuffer[0].event).toBe('H4');

    const h3Second = await app.inject({
      method: 'POST',
      url: '/api/sync',
      headers: { 'x-actor-id': 'driver-1' },
      payload: { deviceClockMs: now, items: [{ clientItemId: 'h3-sync-2', kind: 'gate', evidence: offlineH3 }] },
    });
    expect(h3Second.json().results[0].status).toBe('idempotent_replay');
    expect(h3Second.json().promotedFromBuffer).toEqual([]);

    const h4Dup = await app.inject({
      method: 'POST',
      url: '/api/sync',
      headers: { 'x-actor-id': 'driver-1' },
      payload: { deviceClockMs: now, items: [{ clientItemId: 'h4-dup', kind: 'stop', evidence: offlineH4 }] },
    });
    expect(h4Dup.json().results[0].status).toBe('idempotent_replay');

    const child1Final = (
      (
        await app.inject({
          method: 'GET',
          url: `/api/trips/${TRIP_ID}/roster`,
          headers: { 'x-actor-id': 'guardian-1' },
        })
      ).json().riders as { id: string; currentHolder: string }[]
    ).find((r) => r.id === 'child-1')!;
    expect(child1Final.currentHolder).toBe('guardian');

    const casesRes = await app.inject({
      method: 'GET',
      url: `/api/cases?tripId=${TRIP_ID}&status=open`,
      headers: { 'x-actor-id': 'reviewer-1' },
    });
    expect((casesRes.json().cases as CustodyCase[]).some((c) => c.kind === 'clock_skew')).toBe(true);

    await app.close();
  });

  it('confirms blocked server sweep, deduplicated Tier 2 alarm, Tier 3 timeout escalation, and single-use SMS ack cancellation', async () => {
    let now = BASE_TIME;
    const sentSms: { recipient: string; message: string }[] = [];
    const app = buildApp({
      clock: () => now,
      watchdogIntervalMs: false,
      alertEscalationMs: 60_000,
      ackTokenTtlMs: 300_000,
      fixturesPath: resolve(fixturesDir, 'seed.json'),
      registryFixturePath: resolve(fixturesDir, 'registry.json'),
      stagingConfig: { ...loadStagingConfig({}), smsTestRecipient: '+94770001234' },
      smsDispatcher: async (recipient, message) => {
        sentSms.push({ recipient, message });
        return { status: 'sent', mode: 'live', note: 'Text.lk mock ok' };
      },
    });

    const g1 = actorKey('guardian-1');
    const d1 = actorKey('driver-1');

    // Configure phones + escalation next-contact phone
    await app.inject({
      method: 'PUT',
      url: '/api/alerts/contacts',
      headers: { 'x-actor-id': 'guardian-1' },
      payload: { phone: '94771112222', nextContactPhone: '94779998888' },
    });
    await app.inject({
      method: 'PUT',
      url: '/api/alerts/contacts',
      headers: { 'x-actor-id': 'driver-1' },
      payload: { phone: '94773334444', nextContactPhone: '94779998888' },
    });

    // Board child-1 onto van (holder = driver) so route close is BLOCKED by server sweep
    const h1 = makeStopEvidence({
      event: 'H1',
      stopId: 'stop-1',
      giverRole: 'guardian',
      receiverRole: 'driver',
      giverSecretKey: g1.secretKey,
      giverPublicKey: g1.publicKeyHex,
      receiverSecretKey: d1.secretKey,
      receiverPublicKey: d1.publicKeyHex,
      children: [{ childRef: childRefOf('child-1'), priorReceipt: null }],
      issuedAt: now,
      capturedAt: now + 2_000,
      nonceByte: 0x41,
    });
    expect(
      (await app.inject({ method: 'POST', url: '/api/handovers', headers: { 'x-actor-id': 'driver-1' }, payload: h1 }))
        .statusCode,
    ).toBe(200);

    // 1. Blocked server sweep (409) + deduplication on retry
    const closePayload = {
      tripId: TRIP_ID,
      driverActorId: 'driver-1',
      driverKeyHex: d1.publicKeyHex,
      requestedAt: now,
    };
    const close1 = await app.inject({
      method: 'POST',
      url: `/api/trips/${TRIP_ID}/close`,
      headers: { 'x-actor-id': 'driver-1' },
      payload: {
        driverKeyHex: d1.publicKeyHex,
        requestedAt: now,
        driverSignatureHex: signRouteClose(closePayload, d1.secretKey),
      },
    });
    expect(close1.statusCode).toBe(409);
    expect(close1.json().error).toBe('end_of_route_sweep_blocked');
    expect(close1.json().details.sweepAlarmTriggered).toBe(true);
    const sweepAlertId = close1.json().details.alertId as string;

    const close2 = await app.inject({
      method: 'POST',
      url: `/api/trips/${TRIP_ID}/close`,
      headers: { 'x-actor-id': 'driver-1' },
      payload: {
        driverKeyHex: d1.publicKeyHex,
        requestedAt: now,
        driverSignatureHex: signRouteClose(closePayload, d1.secretKey),
      },
    });
    expect(close2.statusCode).toBe(409);
    expect(close2.json().details.sweepAlarmTriggered).toBe(false);

    // 2. Unacknowledged sweep alarm escalates to Tier 3 after timeout (simulated_call to nextContactPhone)
    now += 90_000;
    const escTick = await app.inject({
      method: 'POST',
      url: '/api/alerts/watchdog/tick',
      headers: { 'x-actor-id': 'reviewer-1' },
    });
    expect(escTick.statusCode).toBe(200);
    const escalated = (escTick.json().escalatedAlerts as CustodyAlert[]).find((a) => a.id === sweepAlertId);
    expect(escalated).toBeDefined();
    expect(escalated!.tier).toBe(3);
    expect(escalated!.status).toBe('escalated');
    expect(escalated!.deliveries.some((d) => d.channel === 'simulated_call' && d.status === 'simulated')).toBe(true);

    // 3. Missed-window Tier 2 alarm acknowledged via single-use SMS link cancels Tier 3 escalation
    await app.inject({
      method: 'POST',
      url: `/api/trips/${TRIP_ID}/watchdogs`,
      headers: { 'x-actor-id': 'reviewer-1' },
      payload: {
        windows: [{ phase: 'H1', schoolId: 'school-b', deadlineAtMs: now - 1_000, nextContactPhone: '94778887777' }],
      },
    });
    const prevSmsIdx = sentSms.length;
    const wdTick = await app.inject({
      method: 'POST',
      url: '/api/alerts/watchdog/tick',
      headers: { 'x-actor-id': 'reviewer-1' },
    });
    const missedAlert = (wdTick.json().missedWindowAlerts as CustodyAlert[])[0]!;
    expect(missedAlert).toBeDefined();

    const smsEntry = sentSms.slice(prevSmsIdx).find((s) => s.message.includes(missedAlert.id));
    expect(smsEntry).toBeDefined();
    const token = smsEntry!.message.match(/token=([0-9a-f]+)/)![1]!;

    const ackOk = await app.inject({
      method: 'POST',
      url: `/api/alerts/${missedAlert.id}/ack`,
      payload: { channel: 'sms_link', ackToken: token },
    });
    expect(ackOk.statusCode).toBe(200);
    expect(ackOk.json().escalationCancelled).toBe(true);

    // Reusing single-use token -> 410
    const ackReplay = await app.inject({
      method: 'POST',
      url: `/api/alerts/${missedAlert.id}/ack`,
      payload: { channel: 'sms_link', ackToken: token },
    });
    expect(ackReplay.statusCode).toBe(410);
    expect(ackReplay.json().error).toBe('ack_token_already_used');

    // Advancing past timeout MUST NOT escalate the acknowledged alert
    now += 120_000;
    const postAckTick = await app.inject({
      method: 'POST',
      url: '/api/alerts/watchdog/tick',
      headers: { 'x-actor-id': 'reviewer-1' },
    });
    expect((postAckTick.json().escalatedAlerts as CustodyAlert[]).some((a) => a.id === missedAlert.id)).toBe(false);

    await app.close();
  });
});

// ============================================================================
// 3. Exception coverage & recorded rejected/unresolved events (29 Nov Box 3)
// ============================================================================

describe('29 Nov — Exception coverage against expected manifest & recorded rejected / unresolved events', () => {
  it('checks authorised skips, weak SMS OTP evidence, self_release, and substitute driver_transfer against the expected DayManifest and seals Complete', async () => {
    let now = BASE_TIME;
    const smsLog: { recipient: string; message: string }[] = [];
    const passProofs = new DelayedMockPassProofPort();
    const app = buildApp({
      clock: () => now,
      watchdogIntervalMs: false,
      fixturesPath: resolve(fixturesDir, 'seed.json'),
      registryFixturePath: resolve(fixturesDir, 'registry.json'),
      stagingConfig: { ...loadStagingConfig({}), smsTestRecipient: '+94770005555' },
      passProofs,
      smsDispatcher: async (recipient, message) => {
        smsLog.push({ recipient, message });
        return { status: 'sent', mode: 'live', note: 'OTP sent' };
      },
    });

    const g1 = actorKey('guardian-1');
    const g2 = actorKey('guardian-2');
    const d1 = actorKey('driver-1');
    const sub = actorKey('driver-sub-1');
    const gateA = actorKey('gate-a');
    const gateB = actorKey('gate-b');
    const c1 = actorKey('collector-1');

    // --- School A: Authorised skips (child-1 confirmed_absence; child-2 direct_dropoff + gate_pickup) ---
    const absPayload = {
      tripId: TRIP_ID,
      schoolId: 'school-a',
      changeKind: 'confirmed_absence' as const,
      entries: [{ riderId: 'child-1', expectedVersion: 1 }],
      note: 'Child-1 excused medical leave',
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
            ...absPayload,
            signerPublicKeyHex: gateA.publicKeyHex,
            signatureHex: signBulkScheduleEdit(absPayload, gateA.secretKey),
          },
        })
      ).statusCode,
    ).toBe(200);

    // Child-2: guardian signs direct_dropoff (v1 -> v2) and hands child-2 directly to gate-a (skips H1 & H2)
    const ddEdit = {
      tripId: TRIP_ID,
      riderIds: ['child-2'],
      expectedVersion: 1,
      changeKind: 'direct_dropoff' as const,
      signedByActorId: 'guardian-1',
      signedAt: now,
    };
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/api/trips/${TRIP_ID}/plans`,
          headers: { 'x-actor-id': 'guardian-1' },
          payload: { ...ddEdit, signerPublicKeyHex: g1.publicKeyHex, signatureHex: signPlanEdit(ddEdit, g1.secretKey) },
        })
      ).statusCode,
    ).toBe(200);

    const ddRes = await app.inject({
      method: 'POST',
      url: '/api/handovers',
      headers: { 'x-actor-id': 'gate-a' },
      payload: makeStopEvidence({
        event: 'direct_dropoff',
        stopId: 'gate:school-a',
        planVersion: 2,
        giverRole: 'guardian',
        receiverRole: 'gate_staff',
        giverSecretKey: g1.secretKey,
        giverPublicKey: g1.publicKeyHex,
        receiverSecretKey: gateA.secretKey,
        receiverPublicKey: gateA.publicKeyHex,
        children: [{ childRef: childRefOf('child-2'), priorReceipt: null }],
        issuedAt: now,
        capturedAt: now + 2_000,
        nonceByte: 0x51,
      }),
    });
    expect(ddRes.statusCode).toBe(200);
    const ddReceipt = ddRes.json().receipt as string;

    // Child-2 afternoon: guardian approves gate_pickup collector pass (v2 -> v3, skipping H3 & H4), collector redeems at gate-a
    now += 15_000;
    const c2GatePass = await issueReadyCollectorPass({
      app,
      passProofs,
      guardianId: 'guardian-1',
      guardianKey: g1,
      collectorKey: c1,
      collectorName: 'Grandmother Sita',
      riderIds: ['child-2'],
      location: 'school_gate',
      stopId: 'gate:school-a',
      expectedVersion: 2,
      now,
      commitmentByte: 0x61,
      tagByte: 0x71,
    });
    const gpRes = await app.inject({
      method: 'POST',
      url: '/api/passes/redeem',
      headers: { 'x-actor-id': 'gate-a' },
      payload: {
        passId: c2GatePass.passId,
        tagHex: c2GatePass.tagHex,
        evidence: makeStopEvidence({
          event: 'gate_pickup',
          stopId: 'gate:school-a',
          planVersion: 3,
          giverRole: 'gate_staff',
          receiverRole: 'collector',
          giverSecretKey: gateA.secretKey,
          giverPublicKey: gateA.publicKeyHex,
          receiverSecretKey: c1.secretKey,
          receiverPublicKey: c1.publicKeyHex,
          children: [{ childRef: childRefOf('child-2'), priorReceipt: ddReceipt }],
          issuedAt: now,
          capturedAt: now + 2_000,
          nonceByte: 0x52,
        }),
      },
    });
    expect(gpRes.statusCode).toBe(200);

    // --- School B: child-3 weak SMS OTP H1 + self_release; child-4 normal H1 -> BOTH transferred to driver-sub-1 ---
    // Align child-3 (self_release v1 -> v2) and child-4 (schedule_edit v1 -> v2) so school-b gate batches cover both at v2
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

    const alignC4 = {
      tripId: TRIP_ID,
      riderIds: ['child-4'],
      expectedVersion: 1,
      changeKind: 'schedule_edit' as const,
      note: 'Updated school-b afternoon dismissal bell',
      signedByActorId: 'gate-b',
      signedAt: now,
    };
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/api/trips/${TRIP_ID}/plans`,
          headers: { 'x-actor-id': 'gate-b' },
          payload: { ...alignC4, signerPublicKeyHex: gateB.publicKeyHex, signatureHex: signPlanEdit(alignC4, gateB.secretKey) },
        })
      ).statusCode,
    ).toBe(200);

    // Child-3 boards H1 via weak SMS OTP fallback
    const otpReq = {
      tripId: TRIP_ID,
      event: 'H1' as const,
      stopId: 'stop-2',
      planVersion: 2,
      riderIds: ['child-3'],
      driverActorId: 'driver-1',
      driverKeyHex: d1.publicKeyHex,
      requestedAt: now,
    };
    const smsReqRes = await app.inject({
      method: 'POST',
      url: '/api/handovers/sms-fallback/request',
      headers: { 'x-actor-id': 'driver-1' },
      payload: { ...otpReq, driverSignatureHex: signSmsFallbackRequest(otpReq, d1.secretKey) },
    });
    expect(smsReqRes.statusCode).toBe(201);
    const challengeId = smsReqRes.json().challengeId as string;
    const otpCode = smsLog[smsLog.length - 1]!.message.match(/\b(\d{6})\b/)![1]!;

    const otpConfirmPayload = {
      challengeId,
      otpCode,
      driverActorId: 'driver-1',
      driverKeyHex: d1.publicKeyHex,
      confirmedAt: now + 3_000,
    };
    const smsConfirmRes = await app.inject({
      method: 'POST',
      url: '/api/handovers/sms-fallback/confirm',
      headers: { 'x-actor-id': 'driver-1' },
      payload: {
        challengeId,
        otpCode,
        driverKeyHex: d1.publicKeyHex,
        confirmedAt: now + 3_000,
        driverSignatureHex: signSmsFallbackConfirm(otpConfirmPayload, d1.secretKey),
      },
    });
    expect(smsConfirmRes.statusCode).toBe(200);
    const h1c3WeakReceipt = smsConfirmRes.json().receipt as string;

    // Child-4 boards H1 normally with driver-1
    const h1c4Res = await app.inject({
      method: 'POST',
      url: '/api/handovers',
      headers: { 'x-actor-id': 'driver-1' },
      payload: makeStopEvidence({
        event: 'H1',
        stopId: 'stop-2',
        planVersion: 2,
        giverRole: 'guardian',
        receiverRole: 'driver',
        giverSecretKey: g2.secretKey,
        giverPublicKey: g2.publicKeyHex,
        receiverSecretKey: d1.secretKey,
        receiverPublicKey: d1.publicKeyHex,
        children: [{ childRef: childRefOf('child-4'), priorReceipt: null }],
        issuedAt: now,
        capturedAt: now + 4_000,
        nonceByte: 0x53,
      }),
    });
    expect(h1c4Res.statusCode).toBe(200);
    const h1c4Receipt = h1c4Res.json().receipt as string;

    // Breakdown transfer: driver-1 hands child-3 and child-4 to substitute driver-sub-1!
    now += 15_000;
    const transferRes = await app.inject({
      method: 'POST',
      url: '/api/handovers',
      headers: { 'x-actor-id': 'driver-1' },
      payload: makeStopEvidence({
        event: 'driver_transfer',
        stopId: 'breakdown:junction-5',
        planVersion: 2,
        giverRole: 'driver',
        receiverRole: 'driver',
        giverSecretKey: d1.secretKey,
        giverPublicKey: d1.publicKeyHex,
        receiverSecretKey: sub.secretKey,
        receiverPublicKey: sub.publicKeyHex,
        children: [
          { childRef: childRefOf('child-3'), priorReceipt: h1c3WeakReceipt },
          { childRef: childRefOf('child-4'), priorReceipt: h1c4Receipt },
        ],
        issuedAt: now,
        capturedAt: now + 2_000,
        nonceByte: 0x54,
      }),
    });
    expect(transferRes.statusCode).toBe(200);
    const transferReceipt = transferRes.json().receipt as string;

    // Substitute driver completes H2 & H3 at school-b, self_release for child-3, H4 for child-4, and closes route
    now += 15_000;
    const h2bRes = await app.inject({
      method: 'POST',
      url: '/api/gate-claims',
      headers: { 'x-actor-id': 'gate-b' },
      payload: makeGateEvidence({
        schoolId: 'school-b',
        phase: 'H2',
        batchId: 'exc-h2-b',
        planVersion: 2,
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
        issuedAt: now,
        capturedAt: now + 2_000,
        nonceByte: 0x55,
      }),
    });
    expect(h2bRes.statusCode).toBe(200);
    const h2c3 = h2bRes.json().riderReceipts['child-3'] as string;
    const h2c4 = h2bRes.json().riderReceipts['child-4'] as string;

    now += 15_000;
    const h3bRes = await app.inject({
      method: 'POST',
      url: '/api/gate-claims',
      headers: { 'x-actor-id': 'driver-sub-1' },
      payload: makeGateEvidence({
        schoolId: 'school-b',
        phase: 'H3',
        batchId: 'exc-h3-b',
        planVersion: 2,
        roster: SCHOOL_B_ROSTER,
        receiverObserved: SCHOOL_B_ROSTER,
        giverObserved: SCHOOL_B_ROSTER,
        parents: [
          { childRef: childRefOf('child-3'), parentReceipt: h2c3 },
          { childRef: childRefOf('child-4'), parentReceipt: h2c4 },
        ],
        giverSecretKey: gateB.secretKey,
        giverPublicKey: gateB.publicKeyHex,
        receiverSecretKey: sub.secretKey,
        receiverPublicKey: sub.publicKeyHex,
        issuedAt: now,
        capturedAt: now + 2_000,
        nonceByte: 0x56,
      }),
    });
    expect(h3bRes.statusCode).toBe(200);
    const h3c3 = h3bRes.json().riderReceipts['child-3'] as string;
    const h3c4 = h3bRes.json().riderReceipts['child-4'] as string;

    now += 15_000;
    const srStatement: ReleaseStatement = {
      tripId: TRIP_ID,
      stopId: 'stop-2',
      planVersion: 2,
      driverKey: sub.publicKeyHex,
      children: [{ childRef: childRefOf('child-3'), priorReceipt: h3c3 }],
      capturedAt: now,
    };
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/handovers/self-release',
          headers: { 'x-actor-id': 'driver-sub-1' },
          payload: { statement: srStatement, driverSignature: signRelease(srStatement, sub.secretKey) },
        })
      ).statusCode,
    ).toBe(200);

    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/handovers',
          headers: { 'x-actor-id': 'driver-sub-1' },
          payload: makeStopEvidence({
            event: 'H4',
            stopId: 'stop-2',
            planVersion: 2,
            giverRole: 'driver',
            receiverRole: 'guardian',
            giverSecretKey: sub.secretKey,
            giverPublicKey: sub.publicKeyHex,
            receiverSecretKey: g2.secretKey,
            receiverPublicKey: g2.publicKeyHex,
            children: [{ childRef: childRefOf('child-4'), priorReceipt: h3c4 }],
            issuedAt: now,
            capturedAt: now + 2_000,
            nonceByte: 0x57,
          }),
        })
      ).statusCode,
    ).toBe(200);

    // Substitute driver closes route cleanly (all children released / guardian / collector / absent)
    const subClosePayload = {
      tripId: TRIP_ID,
      driverActorId: 'driver-sub-1',
      driverKeyHex: sub.publicKeyHex,
      requestedAt: now + 5_000,
    };
    const closeRes = await app.inject({
      method: 'POST',
      url: `/api/trips/${TRIP_ID}/close`,
      headers: { 'x-actor-id': 'driver-sub-1' },
      payload: {
        driverKeyHex: sub.publicKeyHex,
        requestedAt: now + 5_000,
        driverSignatureHex: signRouteClose(subClosePayload, sub.secretKey),
      },
    });
    expect(closeRes.statusCode).toBe(200);
    expect(closeRes.json().closed).toBe(true);

    // Export signed DayManifest + TripDayEvidence after cutoff and verify EVERY exception matches protocol seal!
    now += 60_000;
    const exportRes = await app.inject({
      method: 'POST',
      url: '/api/vans/van-1/manifest',
      headers: { 'x-actor-id': 'reviewer-1' },
      payload: { dayStart: BASE_TIME - 60_000, cutoff: now - 10_000 },
    });
    expect(exportRes.statusCode).toBe(201);
    const { signed, evidence } = exportRes.json() as {
      signed: SignedDayManifest;
      evidence: TripDayEvidence[];
    };

    expect(
      checkDayManifest(signed, { coordinatorKey: keyFixture.coordinator.publicKeyHex, now }),
    ).toEqual([]);

    const manifestTrip = signed.manifest.trips[0]!;
    // School A has ZERO required gates (child-1 absent; child-2 direct_dropoff + gate_pickup); School B has H2 & H3
    expect(manifestTrip.gates).toEqual([
      { schoolId: 'school-b', phase: 'H2' },
      { schoolId: 'school-b', phase: 'H3' },
    ]);
    // Required stops reflect authorised skips & self_release cleanly (no stops for absent child-1!)
    const stopPairs = manifestTrip.stops.map((s) => `${s.childRef}/${s.kind}`);
    expect(stopPairs).toHaveLength(6);
    expect(stopPairs).toEqual(
      expect.arrayContaining([
        `${childRefOf('child-2')}/direct_dropoff`,
        `${childRefOf('child-2')}/gate_pickup`,
        `${childRefOf('child-3')}/H1`,
        `${childRefOf('child-3')}/self_release`,
        `${childRefOf('child-4')}/H1`,
        `${childRefOf('child-4')}/H4`,
      ]),
    );
    expect(stopPairs.some((p) => p.startsWith(childRefOf('child-1')))).toBe(false);

    // Substitute driver_transfer stays recorded in exported committedStops
    expect(
      evidence[0]!.committedStops.filter((s) => s.kind === 'driver_transfer').map((s) => s.childRef).sort(),
    ).toEqual([childRefOf('child-3'), childRefOf('child-4')].sort());

    // Protocol seal builder against live fixture registry seals COMPLETE with 0 faults and 0 refused batches!
    const { registry } = loadRegistryDataset(resolve(fixturesDir, 'registry.json'));
    const built = buildTripSeal(evidence[0]!, {
      dayStart: signed.manifest.dayStart,
      cutoff: signed.manifest.cutoff,
      registry,
    });
    expect(built.refused).toEqual([]);
    expect(built.redeemer.missingStops).toBe(0);
    expect(built.datum.outcome).toBe('Complete');
    expect(built.datum.faults).toEqual([]);

    // Weak SMS attestation is surfaced strictly by family scope on /api/trips/:tripId/seals
    const revSeal = (
      await app.inject({ method: 'GET', url: `/api/trips/${TRIP_ID}/seals`, headers: { 'x-actor-id': 'reviewer-1' } })
    ).json();
    expect(revSeal.outcome).toBe('Complete');
    expect(revSeal.weakAttestations).toHaveLength(1);
    expect(revSeal.weakAttestations[0]).toMatchObject({
      receiptHash: h1c3WeakReceipt,
      event: 'H1',
      riderIds: ['child-3'],
      attestation: 'sms_otp',
    });

    const g1Seal = (
      await app.inject({ method: 'GET', url: `/api/trips/${TRIP_ID}/seals`, headers: { 'x-actor-id': 'guardian-1' } })
    ).json();
    expect(g1Seal.weakAttestations).toEqual([]);
    expect(g1Seal.inclusionProofs.every((p: { riderIds: string[]; verified: boolean }) => p.verified && p.riderIds.every((id) => id === 'child-2'))).toBe(true);

    const g2Seal = (
      await app.inject({ method: 'GET', url: `/api/trips/${TRIP_ID}/seals`, headers: { 'x-actor-id': 'guardian-2' } })
    ).json();
    expect(g2Seal.weakAttestations).toHaveLength(1);

    await app.close();
  });

  it('records rejected and unresolved events across all intake paths with strict role, school and family isolation and zero OTP leakage', async () => {
    let now = BASE_TIME;
    const smsLog: { recipient: string; message: string }[] = [];
    const app = buildApp({
      clock: () => now,
      watchdogIntervalMs: false,
      fixturesPath: resolve(fixturesDir, 'seed.json'),
      registryFixturePath: resolve(fixturesDir, 'registry.json'),
      stagingConfig: { ...loadStagingConfig({}), smsTestRecipient: '+94770006666' },
      smsDispatcher: async (recipient, message) => {
        smsLog.push({ recipient, message });
        return { status: 'sent', mode: 'live', note: 'OTP sent' };
      },
    });

    const g1 = actorKey('guardian-1');
    const g2 = actorKey('guardian-2');
    const d1 = actorKey('driver-1');
    const gateB = actorKey('gate-b');

    // 1. Rejected handover (expired live offer for child-1 at school-a)
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/handovers',
          headers: { 'x-actor-id': 'driver-1' },
          payload: makeStopEvidence({
            event: 'H1',
            stopId: 'stop-1',
            giverRole: 'guardian',
            receiverRole: 'driver',
            giverSecretKey: g1.secretKey,
            giverPublicKey: g1.publicKeyHex,
            receiverSecretKey: d1.secretKey,
            receiverPublicKey: d1.publicKeyHex,
            children: [{ childRef: childRefOf('child-1'), priorReceipt: null }],
            issuedAt: now - 60_000,
            expiresAt: now - 30_000,
            capturedAt: now - 55_000,
            nonceByte: 0x61,
          }),
        })
      ).statusCode,
    ).toBe(400);

    // 2. Rejected gate claim (gate-a tries submitting school-b batch -> school_scope_mismatch)
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/gate-claims',
          headers: { 'x-actor-id': 'gate-a' },
          payload: makeGateEvidence({
            schoolId: 'school-b',
            phase: 'H2',
            batchId: 'wrong-school-claim',
            roster: SCHOOL_B_ROSTER,
            receiverObserved: SCHOOL_B_ROSTER,
            giverObserved: SCHOOL_B_ROSTER,
            parents: [
              { childRef: childRefOf('child-3'), parentReceipt: '11'.repeat(32) },
              { childRef: childRefOf('child-4'), parentReceipt: '11'.repeat(32) },
            ],
            giverSecretKey: d1.secretKey,
            giverPublicKey: d1.publicKeyHex,
            receiverSecretKey: gateB.secretKey,
            receiverPublicKey: gateB.publicKeyHex,
            issuedAt: now,
            capturedAt: now + 2_000,
            nonceByte: 0x62,
          }),
        })
      ).statusCode,
    ).toBe(403);

    // 3. Rejected self-release (unauthorized self_release for child-3 at school-b)
    const badRel: ReleaseStatement = {
      tripId: TRIP_ID,
      stopId: 'stop-2',
      planVersion: 1,
      driverKey: d1.publicKeyHex,
      children: [{ childRef: childRefOf('child-3'), priorReceipt: '22'.repeat(32) }],
      capturedAt: now,
    };
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/handovers/self-release',
          headers: { 'x-actor-id': 'driver-1' },
          payload: { statement: badRel, driverSignature: signRelease(badRel, d1.secretKey) },
        })
      ).statusCode,
    ).toBe(403);

    // 4. Rejected SMS OTP confirmation (wrong OTP — neither real OTP nor wrong OTP may ever appear in audit response!)
    const smsReqPayload = {
      tripId: TRIP_ID,
      event: 'H1' as const,
      stopId: 'stop-2',
      planVersion: 1,
      riderIds: ['child-4'],
      driverActorId: 'driver-1',
      driverKeyHex: d1.publicKeyHex,
      requestedAt: now,
    };
    const smsReq = await app.inject({
      method: 'POST',
      url: '/api/handovers/sms-fallback/request',
      headers: { 'x-actor-id': 'driver-1' },
      payload: { ...smsReqPayload, driverSignatureHex: signSmsFallbackRequest(smsReqPayload, d1.secretKey) },
    });
    const challengeId = smsReq.json().challengeId as string;
    const realOtp = smsLog[smsLog.length - 1]!.message.match(/\b(\d{6})\b/)![1]!;
    const wrongOtp = realOtp === '999999' ? '888888' : '999999';
    const badConfirmPayload = {
      challengeId,
      otpCode: wrongOtp,
      driverActorId: 'driver-1',
      driverKeyHex: d1.publicKeyHex,
      confirmedAt: now + 2_000,
    };
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/handovers/sms-fallback/confirm',
          headers: { 'x-actor-id': 'driver-1' },
          payload: {
            challengeId,
            otpCode: wrongOtp,
            driverKeyHex: d1.publicKeyHex,
            confirmedAt: now + 2_000,
            driverSignatureHex: signSmsFallbackConfirm(badConfirmPayload, d1.secretKey),
          },
        })
      ).statusCode,
    ).toBe(401);

    // 5. Rejected offline sync item (capture outside offer window for child-2 at school-a) + unresolved buffered stop for child-3
    await app.inject({
      method: 'POST',
      url: '/api/sync',
      headers: { 'x-actor-id': 'driver-1' },
      payload: {
        deviceClockMs: now,
        items: [
          {
            clientItemId: 'bad-sync-window',
            kind: 'stop',
            evidence: makeStopEvidence({
              event: 'H1',
              stopId: 'stop-1',
              giverRole: 'guardian',
              receiverRole: 'driver',
              giverSecretKey: g1.secretKey,
              giverPublicKey: g1.publicKeyHex,
              receiverSecretKey: d1.secretKey,
              receiverPublicKey: d1.publicKeyHex,
              children: [{ childRef: childRefOf('child-2'), priorReceipt: null }],
              issuedAt: now - 40_000,
              expiresAt: now - 10_000,
              capturedAt: now,
              nonceByte: 0x63,
            }),
          },
          {
            clientItemId: 'pending-h4-c3',
            kind: 'stop',
            evidence: makeStopEvidence({
              event: 'H4',
              stopId: 'stop-2',
              giverRole: 'driver',
              receiverRole: 'guardian',
              giverSecretKey: d1.secretKey,
              giverPublicKey: d1.publicKeyHex,
              receiverSecretKey: g2.secretKey,
              receiverPublicKey: g2.publicKeyHex,
              children: [{ childRef: childRefOf('child-3'), priorReceipt: '77'.repeat(32) }],
              issuedAt: now - 5_000,
              capturedAt: now,
              nonceByte: 0x64,
            }),
          },
        ],
      },
    });

    // 6. Commit H1 for child-1 and trigger blocked route close (opens unresolved sweep_blocked case + records rejected close)
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/handovers',
          headers: { 'x-actor-id': 'driver-1' },
          payload: makeStopEvidence({
            event: 'H1',
            stopId: 'stop-1',
            giverRole: 'guardian',
            receiverRole: 'driver',
            giverSecretKey: g1.secretKey,
            giverPublicKey: g1.publicKeyHex,
            receiverSecretKey: d1.secretKey,
            receiverPublicKey: d1.publicKeyHex,
            children: [{ childRef: childRefOf('child-1'), priorReceipt: null }],
            issuedAt: now,
            capturedAt: now + 2_000,
            nonceByte: 0x65,
          }),
        })
      ).statusCode,
    ).toBe(200);

    const closePayload = {
      tripId: TRIP_ID,
      driverActorId: 'driver-1',
      driverKeyHex: d1.publicKeyHex,
      requestedAt: now + 3_000,
    };
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/api/trips/${TRIP_ID}/close`,
          headers: { 'x-actor-id': 'driver-1' },
          payload: {
            driverKeyHex: d1.publicKeyHex,
            requestedAt: now + 3_000,
            driverSignatureHex: signRouteClose(closePayload, d1.secretKey),
          },
        })
      ).statusCode,
    ).toBe(409);

    // Verify Reviewer sees ALL 6 rejected sources + BOTH unresolved items (open sweep_blocked case + pendingStopParents)
    const revAuditRes = await app.inject({
      method: 'GET',
      url: `/api/trips/${TRIP_ID}/audit/events`,
      headers: { 'x-actor-id': 'reviewer-1' },
    });
    expect(revAuditRes.statusCode).toBe(200);
    // Secret hygiene: neither the real OTP nor the wrong OTP appears anywhere in the audit output
    expect(revAuditRes.body).not.toContain(realOtp);
    expect(revAuditRes.body).not.toContain(wrongOtp);

    const revAudit = revAuditRes.json();
    const sources = new Set((revAudit.rejectedEvents as RejectedEventRecord[]).map((e) => e.source));
    expect(sources).toEqual(
      new Set(['handover', 'gate_claim', 'self_release', 'sms_fallback', 'sync', 'route_close']),
    );
    expect(revAudit.counts.rejected).toBe(6);
    expect(revAudit.unresolved.openCases.some((c: CustodyCase) => c.kind === 'sweep_blocked' && c.riderId === 'child-1')).toBe(true);
    expect(revAudit.unresolved.pendingStopParents).toHaveLength(1);
    expect(revAudit.counts.totalUnresolved).toBeGreaterThanOrEqual(2);

    // Verify Guardian-1 sees ONLY child-1 & child-2 events (ZERO leakage of child-3 / child-4 / gate-b)
    const g1Audit = (
      await app.inject({
        method: 'GET',
        url: `/api/trips/${TRIP_ID}/audit/events`,
        headers: { 'x-actor-id': 'guardian-1' },
      })
    ).json();
    expect(
      (g1Audit.rejectedEvents as RejectedEventRecord[]).every(
        (e) => e.riderIds.length > 0 && e.riderIds.every((id) => id === 'child-1' || id === 'child-2'),
      ),
    ).toBe(true);
    expect(g1Audit.unresolved.pendingStopParents).toEqual([]);
    expect(g1Audit.unresolved.openCases.every((c: CustodyCase) => c.riderId === 'child-1' || c.riderId === 'child-2')).toBe(true);

    // Verify Guardian-2 sees ONLY child-3 & child-4 events (ZERO leakage of child-1 / child-2)
    const g2Audit = (
      await app.inject({
        method: 'GET',
        url: `/api/trips/${TRIP_ID}/audit/events`,
        headers: { 'x-actor-id': 'guardian-2' },
      })
    ).json();
    expect(
      (g2Audit.rejectedEvents as RejectedEventRecord[]).every(
        (e) => e.riderIds.length > 0 && e.riderIds.every((id) => id === 'child-3' || id === 'child-4'),
      ),
    ).toBe(true);
    expect(g2Audit.unresolved.pendingStopParents).toHaveLength(1);
    expect(g2Audit.unresolved.openCases).toEqual([]);

    await app.close();
  });

  it('refuses malformed payloads (null/missing children or missing gate scope) cleanly without 500s while safely recording rejected events', async () => {
    let now = BASE_TIME;
    const passProofs = new DelayedMockPassProofPort();
    const app = buildApp({
      clock: () => now,
      watchdogIntervalMs: false,
      fixturesPath: resolve(fixturesDir, 'seed.json'),
      registryFixturePath: resolve(fixturesDir, 'registry.json'),
      passProofs,
    });

    const g1 = actorKey('guardian-1');
    const c1 = actorKey('collector-1');

    // 1. Handover with children: [null] -> 400 (never 500)
    const nullChildHandover = await app.inject({
      method: 'POST',
      url: '/api/handovers',
      headers: { 'x-actor-id': 'driver-1' },
      payload: {
        offer: { tripId: TRIP_ID, event: 'H1', children: [null] },
        receiverSignature: '00'.repeat(64),
        ret: { offerDigest: '00'.repeat(32), giverKey: g1.publicKeyHex, capturedAt: now },
        giverSignature: '00'.repeat(64),
      },
    });
    expect(nullChildHandover.statusCode).toBe(400);

    // 2. Handover with missing offer.children -> 400 (never 500)
    const missingChildrenHandover = await app.inject({
      method: 'POST',
      url: '/api/handovers',
      headers: { 'x-actor-id': 'driver-1' },
      payload: {
        offer: { tripId: TRIP_ID, event: 'H1' },
        receiverSignature: '00'.repeat(64),
        ret: { offerDigest: '00'.repeat(32), giverKey: g1.publicKeyHex, capturedAt: now },
        giverSignature: '00'.repeat(64),
      },
    });
    expect(missingChildrenHandover.statusCode).toBe(400);

    // 3. Unscanned/incomplete handover offer with children: [null] -> 400 (never 500)
    const unscannedNullChildren = await app.inject({
      method: 'POST',
      url: '/api/handovers',
      headers: { 'x-actor-id': 'driver-1' },
      payload: {
        offer: { tripId: TRIP_ID, event: 'H1', children: [null] },
        receiverSignature: '00'.repeat(64),
      },
    });
    expect(unscannedNullChildren.statusCode).toBe(400);

    // 4. Collector bypass on /api/handovers with missing children -> 403 (never 500)
    const collectorBypassNoChildren = await app.inject({
      method: 'POST',
      url: '/api/handovers',
      headers: { 'x-actor-id': 'driver-1' },
      payload: {
        offer: { tripId: TRIP_ID, event: 'H4', receiverRole: 'collector' },
        receiverSignature: '00'.repeat(64),
        ret: { offerDigest: '00'.repeat(32), giverKey: g1.publicKeyHex, capturedAt: now },
        giverSignature: '00'.repeat(64),
      },
    });
    expect(collectorBypassNoChildren.statusCode).toBe(403);
    expect(collectorBypassNoChildren.json().error).toBe('collector_redemption_required');

    // 5. Pass redeem with missing offer.children on unknown pass -> 404 (never 500)
    const redeemMissingChildrenUnknownPass = await app.inject({
      method: 'POST',
      url: '/api/passes/redeem',
      headers: { 'x-actor-id': 'gate-a' },
      payload: {
        passId: 'nonexistent-pass',
        tagHex: '11'.repeat(32),
        evidence: {
          offer: { tripId: TRIP_ID, event: 'gate_pickup' },
          receiverSignature: '00'.repeat(64),
          ret: { offerDigest: '00'.repeat(32), giverKey: g1.publicKeyHex, capturedAt: now },
          giverSignature: '00'.repeat(64),
        },
      },
    });
    expect(redeemMissingChildrenUnknownPass.statusCode).toBe(404);

    // 6. Pass redeem on a READY pass whose offer matches trip/stop/version/key but has missing children or [null] -> 400 (never 500)
    const readyPass = await issueReadyCollectorPass({
      app,
      passProofs,
      guardianId: 'guardian-1',
      guardianKey: g1,
      collectorKey: c1,
      collectorName: 'Collector Test',
      riderIds: ['child-1'],
      location: 'school_gate',
      stopId: 'gate:school-a',
      expectedVersion: 1,
      now,
      commitmentByte: 0x81,
      tagByte: 0x91,
    });
    for (const badChildren of [undefined, [null]]) {
      const badRedeem = await app.inject({
        method: 'POST',
        url: '/api/passes/redeem',
        headers: { 'x-actor-id': 'gate-a' },
        payload: {
          passId: readyPass.passId,
          tagHex: readyPass.tagHex,
          evidence: {
            offer: {
              tripId: TRIP_ID,
              event: 'gate_pickup',
              stopId: 'gate:school-a',
              planVersion: readyPass.planVersion,
              receiverRole: 'collector',
              receiverKey: c1.publicKeyHex,
              ...(badChildren !== undefined ? { children: badChildren } : {}),
            },
            receiverSignature: '00'.repeat(64),
            ret: { offerDigest: '00'.repeat(32), giverKey: actorKey('gate-a').publicKeyHex, capturedAt: now },
            giverSignature: '00'.repeat(64),
          },
        },
      });
      expect(badRedeem.statusCode).toBe(400);
      expect(badRedeem.json().error).toBe('malformed_request');
    }

    // 7. Gate claim with missing offer.scope (as gate_staff and as driver) -> 400 (never 500)
    for (const actorId of ['gate-a', 'driver-1']) {
      const badGate = await app.inject({
        method: 'POST',
        url: '/api/gate-claims',
        headers: { 'x-actor-id': actorId },
        payload: {
          offer: {},
          receiverSignature: '00'.repeat(64),
          ret: {},
          giverSignature: '00'.repeat(64),
          roster: [],
          receiverObserved: [],
          giverObserved: [],
          parents: [],
        },
      });
      expect(badGate.statusCode).toBe(400);
    }

    // 8. Self-release with statement.children: [null] -> 400 (never 500)
    const badSelfRelease = await app.inject({
      method: 'POST',
      url: '/api/handovers/self-release',
      headers: { 'x-actor-id': 'driver-1' },
      payload: {
        statement: { tripId: TRIP_ID, children: [null] },
        driverSignature: '00'.repeat(64),
      },
    });
    expect(badSelfRelease.statusCode).toBe(400);

    // 9. /api/sync with malformed stop (children: [null]), gate (missing scope), and release (children: [null]) -> 200 with rejected outcomes (never 500)
    const badSync = await app.inject({
      method: 'POST',
      url: '/api/sync',
      headers: { 'x-actor-id': 'driver-1' },
      payload: {
        items: [
          {
            clientItemId: 'bad-stop',
            kind: 'stop',
            evidence: {
              offer: { tripId: TRIP_ID, event: 'H1', children: [null] },
              receiverSignature: '00'.repeat(64),
              ret: {},
              giverSignature: '00'.repeat(64),
            },
          },
          {
            clientItemId: 'bad-gate',
            kind: 'gate',
            evidence: {
              offer: {},
              receiverSignature: '00'.repeat(64),
              ret: {},
              giverSignature: '00'.repeat(64),
              roster: [],
              receiverObserved: [],
              giverObserved: [],
              parents: [],
            },
          },
          {
            clientItemId: 'bad-release',
            kind: 'release',
            statement: { tripId: TRIP_ID, children: [null] },
            driverSignature: '00'.repeat(64),
          },
        ],
      },
    });
    expect(badSync.statusCode).toBe(200);
    expect(badSync.json().results.map((r: { status: string; error: string }) => [r.status, r.error])).toEqual([
      ['rejected', 'malformed'],
      ['rejected', 'malformed'],
      ['rejected', 'malformed'],
    ]);

    // All malformed rejections are recorded safely in GET /api/audit/events
    const audit = await app.inject({
      method: 'GET',
      url: '/api/audit/events',
      headers: { 'x-actor-id': 'reviewer-1' },
    });
    expect(audit.statusCode).toBe(200);
    expect(audit.json().counts.rejected).toBeGreaterThanOrEqual(12);

    await app.close();
  });
});
