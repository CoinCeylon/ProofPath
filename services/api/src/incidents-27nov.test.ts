import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  fromHex,
  gateOfferDigest,
  generateKeyPair,
  observedSet,
  parentMap,
  signGateOffer,
  signGateReturn,
  signStopOffer,
  signStopReturn,
  stopOfferDigest,
  toHex,
  type GateEvidence,
  type GateOffer,
  type GateReturn,
  type StopEvidence,
  type StopOffer,
  type StopReturn,
} from '@proofpath/protocol';
import { buildApp } from './app.js';
import { loadStagingConfig } from './config.js';
import {
  signCaseResolution,
  signInviteClaim,
  signPassApproval,
  signPlanEdit,
  signRouteClose,
} from './signed-actions.js';
import type { ChildPlanRead, CollectorPassRecord, CustodyAlert, CustodyCase } from './store.js';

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

describe('27 Nov — Plan & claim (signed, role-authorised plan edits)', () => {
  it('enforces Ed25519 signatures, role boundaries, version bumps, H3 hold for gate pickup and H3 kept for home collector', async () => {
    let now = BASE_TIME;
    const app = buildApp({ clock: () => now });
    const g1 = actorKey('guardian-1');
    const gateA = actorKey('gate-a');
    const col1 = actorKey('collector-1');

    // 1. Guardian signs a gate_pickup plan edit for child-1 (holds H3 + removes H4)
    const gateEditPayload = {
      tripId: 'trip-demo-1',
      riderIds: ['child-1'],
      expectedVersion: 1,
      changeKind: 'gate_pickup' as const,
      stopId: 'gate:school-a',
      collectorActorId: 'collector-1',
      collectorKeyHex: col1.publicKeyHex,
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
    const gateBody = gateEditRes.json() as { updatedRiders: { id: string; planVersion: number; expectedStages: string[] }[] };
    expect(gateBody.updatedRiders[0]?.planVersion).toBe(2);
    expect(gateBody.updatedRiders[0]?.expectedStages).toEqual(['H1', 'H2']); // H3 held!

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

    // 3. Guardian signs home_collector for child-2 (KEEPS H3 boarding, replaces H4 recipient)
    const homeEditPayload = {
      tripId: 'trip-demo-1',
      riderIds: ['child-2'],
      expectedVersion: 1,
      changeKind: 'home_collector' as const,
      stopId: 'home:family-1',
      collectorActorId: 'collector-1',
      collectorKeyHex: col1.publicKeyHex,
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
    const homeBody = homeRes.json() as { updatedRiders: { id: string; planVersion: number; expectedStages: string[] }[] };
    expect(homeBody.updatedRiders[0]?.planVersion).toBe(2);
    expect(homeBody.updatedRiders[0]?.expectedStages).toEqual(['H1', 'H2', 'H3', 'H4']); // H3 still permitted!

    // 4. Gate staff cannot sign self_release (explicit guardian signature required -> 403)
    const illegalSelfRelease = {
      tripId: 'trip-demo-1',
      riderIds: ['child-1'],
      expectedVersion: 2,
      changeKind: 'self_release' as const,
      signedByActorId: 'gate-a',
      signedAt: now,
    };
    const refuseStaff = await app.inject({
      method: 'POST',
      url: '/api/plans',
      headers: { 'x-actor-id': 'gate-a' },
      payload: {
        ...illegalSelfRelease,
        signerPublicKeyHex: gateA.publicKeyHex,
        signatureHex: signPlanEdit(illegalSelfRelease, gateA.secretKey),
      },
    });
    expect(refuseStaff.statusCode).toBe(403);

    // 5. Gate staff CAN sign authorised schedule_edit for their own school
    const schedPayload = {
      tripId: 'trip-demo-1',
      riderIds: ['child-1'],
      expectedVersion: 2,
      changeKind: 'schedule_edit' as const,
      note: 'Early dismissal due to rain at 12:30',
      signedByActorId: 'gate-a',
      signedAt: now,
    };
    const schedRes = await app.inject({
      method: 'POST',
      url: '/api/plans',
      headers: { 'x-actor-id': 'gate-a' },
      payload: {
        ...schedPayload,
        signerPublicKeyHex: gateA.publicKeyHex,
        signatureHex: signPlanEdit(schedPayload, gateA.secretKey),
      },
    });
    expect(schedRes.statusCode).toBe(200);

    // 6. Tampered signature is rejected with 401
    const badSigRes = await app.inject({
      method: 'POST',
      url: '/api/plans',
      headers: { 'x-actor-id': 'guardian-1' },
      payload: {
        ...homeEditPayload,
        expectedVersion: 2,
        signerPublicKeyHex: g1.publicKeyHex,
        signatureHex: '00'.repeat(64),
      },
    });
    expect(badSigRes.statusCode).toBe(401);

    await app.close();
  });
});

describe('27 Nov — Collector invites, pass readiness & atomic redemption', () => {
  it('redeems a single-use invite, verifies readiness leaves tag unused, permits one pickup at signed location, and rejects pending/stale/reused/wrong-location passes', async () => {
    let now = BASE_TIME;
    const app = buildApp({ clock: () => now });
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

    // 1. Guardian 2 creates a single-use invite for child-3 at school-b gate
    const inviteRes = await app.inject({
      method: 'POST',
      url: '/api/passes/invites',
      headers: { 'x-actor-id': 'guardian-2' },
      payload: {
        tripId: 'trip-demo-1',
        riderIds: ['child-3'],
        location: 'school_gate',
        stopId: 'gate:school-b',
        collectorName: 'Aunt Maya',
        collectorActorId: 'collector-1',
      },
    });
    expect(inviteRes.statusCode).toBe(201);
    const { invite, inviteFragment } = inviteRes.json() as { invite: { token: string }; inviteFragment: string };
    expect(inviteFragment).toBe(`#invite=${invite.token}`);

    // 2. Collector generates a device-only keypair & claims invite once
    const colDevice = generateKeyPair();
    const colPubHex = toHex(colDevice.publicKey);
    const commitmentHex = 'ab'.repeat(32);
    const claimPayload = {
      inviteToken: invite.token,
      tripId: 'trip-demo-1',
      collectorActorId: 'collector-1',
      collectorKeyHex: colPubHex,
      passCommitmentHex: commitmentHex,
      claimedAt: now,
    };
    const claimRes = await app.inject({
      method: 'POST',
      url: `/api/passes/invites/${invite.token}/claim`,
      payload: {
        ...claimPayload,
        signatureHex: signInviteClaim(claimPayload, colDevice.secretKey),
      },
    });
    expect(claimRes.statusCode).toBe(201);
    const { pass: claimedPass, fingerprint } = claimRes.json() as { pass: CollectorPassRecord; fingerprint: string };
    expect(claimedPass.status).toBe('awaiting_guardian_approval');
    expect(fingerprint).toMatch(/^[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}$/);

    // Reusing the same single-use invite must fail (410)
    const reuseInvite = await app.inject({
      method: 'POST',
      url: `/api/passes/invites/${invite.token}/claim`,
      payload: { ...claimPayload, signatureHex: signInviteClaim(claimPayload, colDevice.secretKey) },
    });
    expect(reuseInvite.statusCode).toBe(410);

    // 3. Guardian approves the binding (bumps child-3 to planVersion 2, holds H3, sets status=pending)
    const approvalPayload = {
      passId: claimedPass.passId,
      tripId: 'trip-demo-1',
      riderIds: ['child-3'],
      location: 'school_gate' as const,
      stopId: 'gate:school-b',
      expectedVersion: 1,
      collectorActorId: 'collector-1',
      collectorKeyHex: colPubHex,
      passCommitmentHex: commitmentHex,
      approvedByActorId: 'guardian-2',
      approvedAt: now,
    };
    const approveRes = await app.inject({
      method: 'POST',
      url: `/api/passes/${claimedPass.passId}/approve`,
      headers: { 'x-actor-id': 'guardian-2' },
      payload: {
        expectedVersion: 1,
        guardianKeyHex: g2.publicKeyHex,
        approvedAt: now,
        guardianSignatureHex: signPassApproval(approvalPayload, g2.secretKey),
      },
    });
    expect(approveRes.statusCode).toBe(200);
    const { pass: pendingPass, updatedRiders } = approveRes.json() as {
      pass: CollectorPassRecord;
      updatedRiders: { planVersion: number; expectedStages: string[] }[];
    };
    expect(pendingPass.status).toBe('pending');
    expect(updatedRiders[0]?.planVersion).toBe(2);
    expect(updatedRiders[0]?.expectedStages).toEqual(['H1', 'H2']); // H3 held!

    // 4. Attempting pickup while pass is STILL pending must be rejected (409 pass_not_ready)
    const tagHex = 'cd'.repeat(32);
    const pickupEvidence = makeStopEvidence({
      event: 'gate_pickup',
      stopId: 'gate:school-b',
      planVersion: 2,
      giverRole: 'gate_staff',
      receiverRole: 'collector',
      giverSecret: gateB.secretKey,
      giverPub: gateB.publicKeyHex,
      receiverSecret: colDevice.secretKey,
      receiverPub: colPubHex,
      children: [{ childRef: childRefOf('child-3'), priorReceipt: h2Child3Receipt }],
      nonceHex: '33'.repeat(16),
      nowMs: now,
    });
    const pendingRedeem = await app.inject({
      method: 'POST',
      url: '/api/passes/redeem',
      headers: { 'x-actor-id': 'gate-b' },
      payload: { passId: pendingPass.passId, tagHex, evidence: pickupEvidence },
    });
    expect(pendingRedeem.statusCode).toBe(409);
    expect(pendingRedeem.json()).toMatchObject({ error: 'pass_not_ready' });

    // 5. Proof worker marks pass READY — verify readiness leaves tag UNUSED!
    const readyRes = await app.inject({
      method: 'POST',
      url: `/api/passes/${pendingPass.passId}/ready`,
      headers: { 'x-actor-id': 'reviewer-1' },
      payload: { tagHex, proofHash: 'ef'.repeat(32) },
    });
    expect(readyRes.statusCode).toBe(200);
    expect(readyRes.json()).toMatchObject({ tagUnused: true });

    const statusCheck = await app.inject({
      method: 'GET',
      url: `/api/passes/${pendingPass.passId}`,
      headers: { 'x-actor-id': 'gate-b' },
    });
    expect(statusCheck.statusCode).toBe(200);
    expect(statusCheck.json()).toMatchObject({ tagUsed: false, pass: { status: 'ready' } });

    // 6. Wrong pickup location (home_stop / H4 instead of gate_pickup at gate:school-b) is rejected
    const wrongLocEvidence = makeStopEvidence({
      event: 'H4',
      stopId: 'home:family-2',
      planVersion: 2,
      giverRole: 'driver',
      receiverRole: 'collector',
      giverSecret: drv.secretKey,
      giverPub: drv.publicKeyHex,
      receiverSecret: colDevice.secretKey,
      receiverPub: colPubHex,
      children: [{ childRef: childRefOf('child-3'), priorReceipt: h2Child3Receipt }],
      nonceHex: '34'.repeat(16),
      nowMs: now,
    });
    const wrongLocRes = await app.inject({
      method: 'POST',
      url: '/api/passes/redeem',
      headers: { 'x-actor-id': 'driver-1' },
      payload: { passId: pendingPass.passId, tagHex, evidence: wrongLocEvidence },
    });
    expect(wrongLocRes.statusCode).toBe(400);
    expect(wrongLocRes.json()).toMatchObject({ error: 'wrong_pickup_location' });

    // 7. Valid atomic redemption at school-b gate succeeds, transfers custody to collector & queues spend
    const redeemRes = await app.inject({
      method: 'POST',
      url: '/api/passes/redeem',
      headers: { 'x-actor-id': 'gate-b' },
      payload: { passId: pendingPass.passId, tagHex, evidence: pickupEvidence },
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

    // 8. Retrying the EXACT same pickup is idempotent (same receipt, no error)
    const retryRes = await app.inject({
      method: 'POST',
      url: '/api/passes/redeem',
      headers: { 'x-actor-id': 'gate-b' },
      payload: { passId: pendingPass.passId, tagHex, evidence: pickupEvidence },
    });
    expect(retryRes.statusCode).toBe(200);
    expect(retryRes.json()).toMatchObject({ receiptHash: redeemed.receiptHash, idempotentReplay: true });

    // 9. Second pickup with a fresh nonce reusing the same pass/tag (screenshot replay) is rejected (409)
    const replayEvidence = makeStopEvidence({
      event: 'gate_pickup',
      stopId: 'gate:school-b',
      planVersion: 2,
      giverRole: 'gate_staff',
      receiverRole: 'collector',
      giverSecret: gateB.secretKey,
      giverPub: gateB.publicKeyHex,
      receiverSecret: colDevice.secretKey,
      receiverPub: colPubHex,
      children: [{ childRef: childRefOf('child-3'), priorReceipt: h2Child3Receipt }],
      nonceHex: '35'.repeat(16),
      nowMs: now,
    });
    const replayRes = await app.inject({
      method: 'POST',
      url: '/api/passes/redeem',
      headers: { 'x-actor-id': 'gate-b' },
      payload: { passId: pendingPass.passId, tagHex, evidence: replayEvidence },
    });
    expect(replayRes.statusCode).toBe(409);
    expect(replayRes.json()).toMatchObject({ error: 'pass_already_used' });

    // 10. Stale pass check: create & ready a pass for child-4, then bump child-4's plan version -> pass becomes stale & rejected
    const inv4 = await app.inject({
      method: 'POST',
      url: '/api/passes/invites',
      headers: { 'x-actor-id': 'guardian-2' },
      payload: {
        tripId: 'trip-demo-1',
        riderIds: ['child-4'],
        location: 'home_stop',
        stopId: 'home:family-2',
        collectorName: 'Uncle Kamal',
        collectorActorId: 'collector-1',
      },
    });
    const token4 = (inv4.json() as { invite: { token: string } }).invite.token;
    const col4 = generateKeyPair();
    const col4Pub = toHex(col4.publicKey);
    const claim4Payload = {
      inviteToken: token4,
      tripId: 'trip-demo-1',
      collectorActorId: 'collector-1',
      collectorKeyHex: col4Pub,
      passCommitmentHex: '77'.repeat(32),
      claimedAt: now,
    };
    const claim4 = await app.inject({
      method: 'POST',
      url: `/api/passes/invites/${token4}/claim`,
      payload: { ...claim4Payload, signatureHex: signInviteClaim(claim4Payload, col4.secretKey) },
    });
    const pass4Id = (claim4.json() as { pass: CollectorPassRecord }).pass.passId;
    const approve4Payload = {
      passId: pass4Id,
      tripId: 'trip-demo-1',
      riderIds: ['child-4'],
      location: 'home_stop' as const,
      stopId: 'home:family-2',
      expectedVersion: 1,
      collectorActorId: 'collector-1',
      collectorKeyHex: col4Pub,
      passCommitmentHex: '77'.repeat(32),
      approvedByActorId: 'guardian-2',
      approvedAt: now,
    };
    await app.inject({
      method: 'POST',
      url: `/api/passes/${pass4Id}/approve`,
      headers: { 'x-actor-id': 'guardian-2' },
      payload: {
        expectedVersion: 1,
        guardianKeyHex: g2.publicKeyHex,
        approvedAt: now,
        guardianSignatureHex: signPassApproval(approve4Payload, g2.secretKey),
      },
    });
    await app.inject({
      method: 'POST',
      url: `/api/passes/${pass4Id}/ready`,
      headers: { 'x-actor-id': 'reviewer-1' },
      payload: { tagHex: '88'.repeat(32), proofHash: '99'.repeat(32) },
    });
    // Guardian supersedes child-4's plan to v3 -> pass4 (v2) becomes stale!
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
      url: `/api/passes/${pass4Id}`,
      headers: { 'x-actor-id': 'driver-1' },
    });
    expect(staleCheck.json()).toMatchObject({ pass: { status: 'stale' } });

    await app.close();
  });

  it('holds H3 boarding when gate pickup is active, and permits H3 boarding + H4 home-stop redemption for a home collector pass', async () => {
    let now = BASE_TIME;
    const app = buildApp({ clock: () => now });
    const g2 = actorKey('guardian-2');
    const drv = actorKey('driver-1');
    const gateB = actorKey('gate-b');

    // H1 -> H2 for child-3 & child-4 at school-b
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

    // 1. child-3 gets a GATE PICKUP plan (v2 -> holds H3!)
    const gateCol = generateKeyPair();
    const gateEdit = {
      tripId: 'trip-demo-1',
      riderIds: ['child-3'],
      expectedVersion: 1,
      changeKind: 'gate_pickup' as const,
      stopId: 'gate:school-b',
      collectorActorId: 'collector-1',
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

    // 2. child-4 gets a HOME-STOP collector pass via invite -> claim -> approve -> ready (v2 -> keeps H3, replaces H4!)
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
        collectorActorId: 'collector-1',
      },
    });
    const invToken = (invRes.json() as { invite: { token: string } }).invite.token;
    const homeCol = generateKeyPair();
    const homeColPub = toHex(homeCol.publicKey);
    const claimP = {
      inviteToken: invToken,
      tripId: 'trip-demo-1',
      collectorActorId: 'collector-1',
      collectorKeyHex: homeColPub,
      passCommitmentHex: '61'.repeat(32),
      claimedAt: now,
    };
    const homePassId = (
      (
        await app.inject({
          method: 'POST',
          url: `/api/passes/invites/${invToken}/claim`,
          payload: { ...claimP, signatureHex: signInviteClaim(claimP, homeCol.secretKey) },
        })
      ).json() as { pass: CollectorPassRecord }
    ).pass.passId;

    const appP = {
      passId: homePassId,
      tripId: 'trip-demo-1',
      riderIds: ['child-4'],
      location: 'home_stop' as const,
      stopId: 'home:family-2',
      expectedVersion: 1,
      collectorActorId: 'collector-1',
      collectorKeyHex: homeColPub,
      passCommitmentHex: '61'.repeat(32),
      approvedByActorId: 'guardian-2',
      approvedAt: now,
    };
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/api/passes/${homePassId}/approve`,
          headers: { 'x-actor-id': 'guardian-2' },
          payload: {
            expectedVersion: 1,
            guardianKeyHex: g2.publicKeyHex,
            approvedAt: now,
            guardianSignatureHex: signPassApproval(appP, g2.secretKey),
          },
        })
      ).statusCode,
    ).toBe(200);

    const homeTagHex = '62'.repeat(32);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/api/passes/${homePassId}/ready`,
          headers: { 'x-actor-id': 'reviewer-1' },
          payload: { tagHex: homeTagHex, proofHash: '63'.repeat(32) },
        })
      ).statusCode,
    ).toBe(200);

    // 3. Afternoon H3 batch at school-b (planVersion 2) tries to board BOTH child-3 and child-4:
    //    - child-4 (home_stop pass) MUST be permitted onto H3 (moves to driver)
    //    - child-3 (gate_pickup) MUST BE HELD (stays at school, flagged in conflictRiderIds)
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
    const h3Res = await app.inject({
      method: 'POST',
      url: '/api/gate-claims',
      headers: { 'x-actor-id': 'driver-1' },
      payload: h3,
    });
    expect(h3Res.statusCode).toBe(200);
    const h3Body = h3Res.json() as {
      matchedRiderIds: string[];
      conflictRiderIds: string[];
      riderReceipts: Record<string, string>;
    };
    expect(h3Body.matchedRiderIds).toEqual(['child-4']); // Home pickup permits H3!
    expect(h3Body.conflictRiderIds).toEqual(['child-3']); // Gate pickup holds H3 boarding!

    // 4. Now driver hands child-4 to the home-stop collector at H4 via atomic pass redemption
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

describe('27 Nov — End-of-route sweep, route close & reviewer-signed case resolution', () => {
  it('blocks route close while a rider is held by the driver, fires sweep alarm, resolves via reviewer signature visible to guardian, then closes cleanly', async () => {
    let now = BASE_TIME;
    const app = buildApp({ clock: () => now });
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
    const h1Res = await app.inject({ method: 'POST', url: '/api/handovers', headers: { 'x-actor-id': 'driver-1' }, payload: h1 });
    expect(h1Res.statusCode).toBe(200);

    // 1. Sweep endpoint lists child-1 as blocking route close
    const sweepRes = await app.inject({
      method: 'GET',
      url: '/api/trips/trip-demo-1/sweep',
      headers: { 'x-actor-id': 'driver-1' },
    });
    expect(sweepRes.statusCode).toBe(200);
    expect(sweepRes.json()).toMatchObject({ canClose: false, blockedRiderIds: ['child-1'] });

    // 2. Driver attempts to close route -> BLOCKED (409) + sweep alarm + sweep_blocked case opened
    const closePayload = {
      tripId: 'trip-demo-1',
      driverActorId: 'driver-1',
      driverKeyHex: drv.publicKeyHex,
      requestedAt: now,
    };
    const blockedClose = await app.inject({
      method: 'POST',
      url: '/api/trips/trip-demo-1/close',
      headers: { 'x-actor-id': 'driver-1' },
      payload: {
        driverKeyHex: drv.publicKeyHex,
        requestedAt: now,
        driverSignatureHex: signRouteClose(closePayload, drv.secretKey),
      },
    });
    expect(blockedClose.statusCode).toBe(409);
    const blockedBody = blockedClose.json() as {
      error: string;
      details: { blockedRiderIds: string[]; sweepAlarmTriggered: boolean; caseIds: string[]; alertId: string };
    };
    expect(blockedBody.error).toBe('end_of_route_sweep_blocked');
    expect(blockedBody.details.blockedRiderIds).toEqual(['child-1']);
    expect(blockedBody.details.sweepAlarmTriggered).toBe(true);
    const sweepCaseId = blockedBody.details.caseIds[0]!;

    // 3. Non-reviewer cannot resolve the case (403)
    const badActorResolve = await app.inject({
      method: 'POST',
      url: `/api/cases/${sweepCaseId}/resolve`,
      headers: { 'x-actor-id': 'driver-1' },
      payload: {
        resolvedHolder: 'guardian',
        resolutionSummary: 'Driver trying to self-resolve',
        reviewerKeyHex: drv.publicKeyHex,
        resolvedAt: now,
        reviewerSignatureHex: '00'.repeat(64),
      },
    });
    expect(badActorResolve.statusCode).toBe(403);

    // 4. Reviewer signs append-only resolution -> visible on guardian's timeline, updates holder to guardian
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
    expect(resolveRes.json()).toMatchObject({ status: 'resolved', visibleToGuardian: true });

    // Guardian reads their timeline (GET /api/trips/:id/plans) and sees the signed resolution!
    const guardianPlans = await app.inject({
      method: 'GET',
      url: '/api/trips/trip-demo-1/plans',
      headers: { 'x-actor-id': 'guardian-1' },
    });
    expect(guardianPlans.statusCode).toBe(200);
    const child1Plan = (guardianPlans.json() as { plans: ChildPlanRead[] }).plans.find((p) => p.riderId === 'child-1')!;
    expect(child1Plan.currentHolder).toBe('guardian');
    expect(child1Plan.resolutions).toHaveLength(1);
    expect(child1Plan.resolutions[0]?.resolutionSummary).toBe(resPayload.resolutionSummary);
    expect(child1Plan.resolvedCases).toHaveLength(1);

    // Original case record is preserved with embedded resolution (Invariant I6)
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
        driverSignatureHex: signRouteClose({ ...closePayload, requestedAt: now + 20_000 }, drv.secretKey),
      },
    });
    expect(okClose.statusCode).toBe(200);
    expect(okClose.json()).toMatchObject({ closed: true, blockedRiderIds: [], sweepAlarmTriggered: false });

    await app.close();
  });
});

describe('27 Nov — Watchdog timers, tiered alerts & single-use SMS/in-app acknowledgement', () => {
  it('fires missed-window Tier 2 SMS link that cancels Tier 3 escalation when acknowledged once, and escalates unacknowledged alerts to Tier 3 simulated call', async () => {
    let now = BASE_TIME;
    const sentSms: { recipient: string; message: string }[] = [];
    const app = buildApp({
      clock: () => now,
      alertEscalationMs: 3 * 60_000, // 3 minutes
      ackTokenTtlMs: 30 * 60_000, // 30 minutes
      stagingConfig: loadStagingConfig({
        PUBLIC_ORIGIN: 'https://staging.proofpath.example',
        SMS_TEST_RECIPIENT: '94770000001',
      }),
      smsDispatcher: async (recipient, message) => {
        sentSms.push({ recipient, message });
        return { sent: true, mode: 'mock', provider: 'mock' };
      },
    });

    // 1. Register a Web Push subscription
    const subRes = await app.inject({
      method: 'POST',
      url: '/api/alerts/subscribe',
      headers: { 'x-actor-id': 'guardian-1' },
      payload: {
        endpoint: 'https://push.example/sub/guardian-1',
        keys: { p256dh: 'demo-p256dh-key', auth: 'demo-auth-secret' },
      },
    });
    expect(subRes.statusCode).toBe(201);

    // 2. Configure two watchdog windows: H1 for school-a (deadline now + 60s) and school-b (deadline now + 60s)
    const wdRes = await app.inject({
      method: 'POST',
      url: '/api/trips/trip-demo-1/watchdogs',
      headers: { 'x-actor-id': 'reviewer-1' },
      payload: {
        windows: [
          { phase: 'H1', schoolId: 'school-a', deadlineAtMs: now + 60_000, nextContactPhone: '94770000099' },
          { phase: 'H1', schoolId: 'school-b', deadlineAtMs: now + 60_000, nextContactPhone: '94770000088' },
        ],
      },
    });
    expect(wdRes.statusCode).toBe(200);

    // 3. Advance clock past deadline and run watchdog tick -> 2 Tier 2 alerts fire with SMS ack links
    now += 65_000;
    const tick1 = await app.inject({
      method: 'POST',
      url: '/api/alerts/watchdog/tick',
      headers: { 'x-actor-id': 'reviewer-1' },
    });
    expect(tick1.statusCode).toBe(200);
    const { missedWindowAlerts } = tick1.json() as { missedWindowAlerts: CustodyAlert[] };
    expect(missedWindowAlerts).toHaveLength(2);
    const alertA = missedWindowAlerts.find((a) => a.schoolIds.includes('school-a'))!;
    const alertB = missedWindowAlerts.find((a) => a.schoolIds.includes('school-b'))!;
    expect(alertA.tier).toBe(2);
    expect(alertA.dutyAlarm).toBe(true);
    expect(alertA.ackToken).toBeDefined();
    expect(alertA.ackUrl).toContain('https://staging.proofpath.example/ack?');
    expect(sentSms.length).toBeGreaterThanOrEqual(2);

    // 4. Acknowledge Alert A via SMS link (no x-actor-id needed — scoped token authenticates!)
    const ackA = await app.inject({
      method: 'POST',
      url: '/api/alerts/ack',
      payload: { alertId: alertA.id, ackToken: alertA.ackToken, channel: 'sms_link' },
    });
    expect(ackA.statusCode).toBe(200);
    expect(ackA.json()).toMatchObject({ alertId: alertA.id, escalationCancelled: true });

    // Reusing the same ack token fails with 410 (single-use!)
    const reuseAck = await app.inject({
      method: 'POST',
      url: '/api/alerts/ack',
      payload: { alertId: alertA.id, ackToken: alertA.ackToken, channel: 'sms_link' },
    });
    expect(reuseAck.statusCode).toBe(410);
    expect(reuseAck.json()).toMatchObject({ error: 'ack_token_already_used' });

    // 5. Advance clock past Tier 3 escalation timeout (3 minutes) and run watchdog tick:
    //    - Alert A MUST NOT escalate (escalation was cancelled by SMS ack!)
    //    - Alert B (unacknowledged) MUST escalate to Tier 3 (next-contact SMS + simulated call x2)!
    now += 4 * 60_000;
    const tick2 = await app.inject({
      method: 'POST',
      url: '/api/alerts/watchdog/tick',
      headers: { 'x-actor-id': 'reviewer-1' },
    });
    expect(tick2.statusCode).toBe(200);
    const { escalatedAlerts } = tick2.json() as { escalatedAlerts: CustodyAlert[] };
    expect(escalatedAlerts).toHaveLength(1);
    expect(escalatedAlerts[0]?.id).toBe(alertB.id);
    expect(escalatedAlerts[0]?.tier).toBe(3);
    expect(escalatedAlerts[0]?.deliveries.filter((d) => d.channel === 'simulated_call')).toHaveLength(2);

    // 6. Verify role-scoped alert reads (Guardian 1 sees Alert A only, NOT Alert B)
    const g1Alerts = await app.inject({
      method: 'GET',
      url: '/api/alerts?tripId=trip-demo-1',
      headers: { 'x-actor-id': 'guardian-1' },
    });
    const g1List = (g1Alerts.json() as { alerts: CustodyAlert[] }).alerts;
    expect(g1List.some((a) => a.id === alertA.id)).toBe(true);
    expect(g1List.some((a) => a.id === alertB.id)).toBe(false);

    // 7. Expired ack token is rejected with 410
    now += 35 * 60_000;
    const expiredAck = await app.inject({
      method: 'POST',
      url: `/api/alerts/${alertB.id}/ack`,
      payload: { ackToken: alertB.ackToken, channel: 'sms_link' },
    });
    expect(expiredAck.statusCode).toBe(410);
    expect(expiredAck.json()).toMatchObject({ error: 'ack_token_expired' });

    await app.close();
  });
});
