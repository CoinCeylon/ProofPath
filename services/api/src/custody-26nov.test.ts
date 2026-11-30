import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  collectorBindingDigest,
  fromHex,
  generateKeyPair,
  newNonce,
  offerWindow,
  signCollectorApproval,
  signCollectorBinding,
  signRegistryAction,
  signStopOffer,
  signStopReturn,
  stopReturnFor,
  toHex,
  type CollectorBinding,
  type GateEvidence,
  type StopEvidence,
  type StopOffer,
} from '@proofpath/protocol';
import { describe, expect, it } from 'vitest';
import { buildApp } from './app.js';
import type { CoordinatorPassProofPort, VerifiedPassProofView } from './passes.js';
import { loadRegistryDataset, loadSeedDataset } from './seed.js';
import { signInviteClaim, signPassApproval } from './signed-actions.js';
import {
  TripStore,
  type ChildPlanRead,
  type CollectorPassRecord,
  type CommittedGateRecord,
  type CustodyCase,
  type RegistrySnapshotView,
} from './store.js';

interface FixtureExample {
  name: string;
  chain: boolean;
  kind: 'stop' | 'gate' | 'release';
  submittedAt: number;
  evidence: StopEvidence | GateEvidence;
  expected: {
    ok: boolean;
    errors: string[];
    receipt: string | null;
    liveAtSubmit: boolean;
    holders: Record<string, string>;
    gate?: {
      rootsMatch: boolean;
      matched: string[];
      receiverOnly: string[];
      giverOnly: string[];
      riderReceipts: Record<string, string>;
    };
  };
}

interface ExamplesFile {
  tripId: string;
  children: Record<string, string>;
  examples: FixtureExample[];
  endOfDay: {
    holders: Record<string, string>;
    openCases: string[];
  };
}

interface KeysFile {
  actors: { actorId: string; role: string; publicKeyHex: string; secretKeyHex: string }[];
  issuers: { issuerId: string; kind: string; publicKeyHex: string; secretKeyHex: string }[];
  devices: { deviceId: string; role: string; publicKeyHex: string; secretKeyHex: string }[];
}

const EXAMPLES_DATA = JSON.parse(
  readFileSync(resolve(import.meta.dirname, '../../../fixtures/examples.json'), 'utf8'),
) as ExamplesFile;

const KEYS_DATA = JSON.parse(
  readFileSync(resolve(import.meta.dirname, '../../../fixtures/keys.json'), 'utf8'),
) as KeysFile;

function getExample(name: string): FixtureExample {
  const found = EXAMPLES_DATA.examples.find((e) => e.name === name);
  if (!found) throw new Error(`Missing fixture example: ${name}`);
  return found;
}

function getActorKeys(actorId: string) {
  const found = KEYS_DATA.actors.find((a) => a.actorId === actorId);
  if (!found) throw new Error(`Missing actor key: ${actorId}`);
  return found;
}

function getIssuerKeys(issuerId: string) {
  const found = KEYS_DATA.issuers.find((i) => i.issuerId === issuerId);
  if (!found) throw new Error(`Missing issuer key: ${issuerId}`);
  return found;
}

describe('Enrolment & Credential Registry Endpoints', () => {
  it('enrols and replaces a guardian device key and blocks the disabled old phone from signing handovers', async () => {
    let now = 1795654800000;
    const store = new TripStore({ clock: () => now });
    const app = buildApp({ store, clock: () => now });

    const oldGuardian = getActorKeys('guardian-1');
    const driver = getActorKeys('driver-1');
    const newPair = generateKeyPair();
    const newPubHex = toHex(newPair.publicKey);

    // Reviewers cannot overwrite another actor's signing key
    const reviewerAttempt = await app.inject({
      method: 'POST',
      url: '/api/keys/enrol',
      headers: { 'x-actor-id': 'reviewer-1', 'x-role': 'reviewer' },
      payload: {
        actorId: 'guardian-1',
        role: 'guardian',
        publicKeyHex: newPubHex,
        deviceLabel: 'Reviewer Overwrite Attempt',
      },
    });
    expect(reviewerAttempt.statusCode).toBe(403);
    expect(reviewerAttempt.json()).toMatchObject({ error: 'forbidden' });

    // Replace guardian-1's seeded phone key with a fresh device key
    const enrolRes = await app.inject({
      method: 'POST',
      url: '/api/keys/enrol',
      headers: { 'x-actor-id': 'guardian-1', 'x-role': 'guardian' },
      payload: {
        actorId: 'guardian-1',
        role: 'guardian',
        publicKeyHex: newPubHex,
        deviceLabel: 'Guardian 1 Replacement Phone',
        replacesKeyHex: oldGuardian.publicKeyHex,
      },
    });
    expect(enrolRes.statusCode).toBe(201);
    expect(enrolRes.json()).toMatchObject({
      actorId: 'guardian-1',
      role: 'guardian',
      publicKeyHex: newPubHex,
      status: 'active',
    });
    expect((enrolRes.json() as { disabledKeyIds: string[] }).disabledKeyIds.length).toBeGreaterThan(0);

    // Attempting H1 with guardian-1's disabled old phone (`h1-family-1` fixture) must now fail with 403
    const h1Old = getExample('h1-family-1');
    now = h1Old.submittedAt;
    const rejectedOld = await app.inject({
      method: 'POST',
      url: '/api/handovers',
      headers: { 'x-actor-id': 'driver-1', 'x-role': 'driver' },
      payload: h1Old.evidence,
    });
    expect(rejectedOld.statusCode).toBe(403);
    expect(rejectedOld.json()).toMatchObject({ error: 'device_key_disabled' });

    // Signing a fresh H1 with the new guardian-1 device key succeeds cleanly
    const template = (h1Old.evidence as StopEvidence).offer;
    const freshOffer: StopOffer = {
      ...template,
      nonce: newNonce(),
      ...offerWindow(now),
    };
    const receiverSignature = signStopOffer(freshOffer, fromHex(driver.secretKeyHex));
    const ret = stopReturnFor(freshOffer, newPubHex, now + 2_000);
    const giverSignature = signStopReturn(ret, newPair.secretKey);
    now += 3_000;

    const acceptedNew = await app.inject({
      method: 'POST',
      url: '/api/handovers',
      headers: { 'x-actor-id': 'driver-1', 'x-role': 'driver' },
      payload: { offer: freshOffer, receiverSignature, ret, giverSignature },
    });
    expect(acceptedNew.statusCode).toBe(200);
    expect((acceptedNew.json() as { updatedRiders: { currentHolder: string }[] }).updatedRiders[0]?.currentHolder).toBe(
      'driver',
    );

    await app.close();
  });

  it('enforces issuer signatures, ignores unsigned holderActorId, keeps failed enrolments atomic, and expires day keys', async () => {
    let now = 1795656600000;
    const store = new TripStore({ clock: () => now });
    const app = buildApp({ store, clock: () => now });

    const driver1 = getActorKeys('driver-1');
    const op1 = getIssuerKeys('operator-1');
    const newDriverPair = generateKeyPair();
    const newDriverPub = toHex(newDriverPair.publicKey);

    // Unminted driver key without issuer signature is rejected with 403
    const unauthEnrol = await app.inject({
      method: 'POST',
      url: '/api/keys/enrol',
      headers: { 'x-actor-id': 'driver-1', 'x-role': 'driver' },
      payload: {
        actorId: 'driver-1',
        role: 'driver',
        publicKeyHex: newDriverPub,
        deviceLabel: 'Unauthorised Driver Phone',
      },
    });
    expect(unauthEnrol.statusCode).toBe(403);
    expect(unauthEnrol.json()).toMatchObject({ error: 'issuer_not_authorized' });

    // Failed enrolment (bad replacesKeyHex) must leave the registry untouched (neither burned nor minted)
    const atomicBurn = signRegistryAction(
      {
        type: 'burn',
        issuerId: 'operator-1',
        nonce: newNonce(),
        at: now,
        publicKey: driver1.publicKeyHex,
      },
      fromHex(op1.secretKeyHex),
    );
    const atomicMint = signRegistryAction(
      {
        type: 'mint',
        issuerId: 'operator-1',
        nonce: newNonce(),
        at: now,
        role: 'driver',
        publicKey: newDriverPub,
      },
      fromHex(op1.secretKeyHex),
    );
    const failedReplace = await app.inject({
      method: 'POST',
      url: '/api/keys/enrol',
      headers: { 'x-actor-id': 'driver-1', 'x-role': 'driver' },
      payload: {
        actorId: 'driver-1',
        role: 'driver',
        publicKeyHex: newDriverPub,
        deviceLabel: 'Driver 1 New Phone',
        replacesKeyHex: 'ab'.repeat(32), // does not belong to driver-1
        burnReplacedAction: atomicBurn,
        signedAction: atomicMint,
      },
    });
    expect(failedReplace.statusCode).toBe(404);
    expect(failedReplace.json()).toMatchObject({ error: 'replaced_key_not_found' });

    // Confirm driver-1's existing key is still active and newDriverPub was NOT minted
    const snapUnchanged = await app.inject({
      method: 'GET',
      url: '/api/registry',
      headers: { 'x-actor-id': 'reviewer-1' },
    });
    const credsUnchanged = (snapUnchanged.json() as RegistrySnapshotView).credentials;
    expect(credsUnchanged.find((c) => c.publicKeyHex === driver1.publicKeyHex)?.status).toBe('active');
    expect(credsUnchanged.find((c) => c.publicKeyHex === newDriverPub)).toBeUndefined();

    // Failed mint after valid burn must ALSO keep driver-1's key unburned (fully atomic)
    const failedMintAfterBurn = await app.inject({
      method: 'POST',
      url: '/api/keys/enrol',
      headers: { 'x-actor-id': 'driver-1', 'x-role': 'driver' },
      payload: {
        actorId: 'driver-1',
        role: 'driver',
        publicKeyHex: newDriverPub,
        deviceLabel: 'Driver 1 New Phone',
        replacesKeyHex: driver1.publicKeyHex,
        burnReplacedAction: atomicBurn,
        signedAction: {
          ...atomicMint,
          signature: '00'.repeat(64), // invalid signature
        },
      },
    });
    expect(failedMintAfterBurn.statusCode).toBe(403);
    const snapStillUnchanged = await app.inject({
      method: 'GET',
      url: '/api/registry',
      headers: { 'x-actor-id': 'reviewer-1' },
    });
    expect(
      (snapStillUnchanged.json() as RegistrySnapshotView).credentials.find(
        (c) => c.publicKeyHex === driver1.publicKeyHex,
      )?.status,
    ).toBe('active');

    // Operator-1 signs a 4-hour day credential mint action; unsigned holderActorId in body is ignored
    const expiresAt = now + 4 * 60 * 60 * 1000;
    const signedMint = signRegistryAction(
      {
        type: 'mint',
        issuerId: 'operator-1',
        nonce: newNonce(),
        at: now,
        role: 'driver',
        publicKey: newDriverPub,
        expiresAt,
      },
      fromHex(op1.secretKeyHex),
    );

    const mintRes = await app.inject({
      method: 'POST',
      url: '/api/registry/actions',
      payload: { signedAction: signedMint, holderActorId: 'driver-1' },
    });
    expect(mintRes.statusCode).toBe(200);

    // Replaying the exact same issuer action is rejected with 409
    const replayRes = await app.inject({
      method: 'POST',
      url: '/api/registry/actions',
      payload: { signedAction: signedMint },
    });
    expect(replayRes.statusCode).toBe(409);
    expect(replayRes.json()).toMatchObject({ error: 'replayed_action' });

    // Before expiry: day key is active and derives its actorId from the key, NOT the spoofed body field
    const snapBefore = await app.inject({
      method: 'GET',
      url: '/api/registry',
      headers: { 'x-actor-id': 'reviewer-1' },
    });
    const credBefore = (snapBefore.json() as RegistrySnapshotView).credentials.find(
      (c) => c.publicKeyHex === newDriverPub,
    );
    expect(credBefore?.status).toBe('active');
    expect(credBefore?.actorId).toBe(`driver-${newDriverPub.slice(0, 8)}`);

    // Advance clock past day-credential expiry: automatically reported as `expired`
    now = expiresAt + 1_000;
    const snapAfter = await app.inject({
      method: 'GET',
      url: '/api/registry',
      headers: { 'x-actor-id': 'reviewer-1' },
    });
    const credAfter = (snapAfter.json() as RegistrySnapshotView).credentials.find(
      (c) => c.publicKeyHex === newDriverPub,
    );
    expect(credAfter?.status).toBe('expired');

    // School A approves operator-2, then burns newDriverPub via operator-1
    const schoolA = getIssuerKeys('school-a');
    const approveOp2 = signRegistryAction(
      {
        type: 'approve',
        issuerId: 'school-a',
        nonce: newNonce(),
        at: now,
        operatorId: 'operator-2',
      },
      fromHex(schoolA.secretKeyHex),
    );
    const approveRes = await app.inject({
      method: 'POST',
      url: '/api/registry/actions',
      payload: approveOp2,
    });
    expect(approveRes.statusCode).toBe(200);
    expect(
      (approveRes.json() as { registry: RegistrySnapshotView }).registry.approvedOperators.some(
        (a) => a.schoolId === 'school-a' && a.operatorId === 'operator-2',
      ),
    ).toBe(true);

    const burnMint = signRegistryAction(
      {
        type: 'burn',
        issuerId: 'operator-1',
        nonce: newNonce(),
        at: now,
        publicKey: newDriverPub,
      },
      fromHex(op1.secretKeyHex),
    );
    const burnRes = await app.inject({
      method: 'POST',
      url: '/api/registry/actions',
      payload: burnMint,
    });
    expect(burnRes.statusCode).toBe(200);
    const credBurned = (burnRes.json() as { registry: RegistrySnapshotView }).registry.credentials.find(
      (c) => c.publicKeyHex === newDriverPub,
    );
    expect(credBurned?.status).toBe('revoked');
    // A fresh key minted via POST /api/registry/actions can be claimed by the real driver via POST /api/keys/enrol
    const claimedDriverPair = generateKeyPair();
    const claimedDriverPub = toHex(claimedDriverPair.publicKey);
    const mintForClaim = signRegistryAction(
      {
        type: 'mint',
        issuerId: 'operator-1',
        nonce: newNonce(),
        at: now,
        role: 'driver',
        publicKey: claimedDriverPub,
      },
      fromHex(op1.secretKeyHex),
    );
    const mintClaimRes = await app.inject({
      method: 'POST',
      url: '/api/registry/actions',
      payload: mintForClaim,
    });
    expect(mintClaimRes.statusCode).toBe(200);

    const claimEnrolRes = await app.inject({
      method: 'POST',
      url: '/api/keys/enrol',
      headers: { 'x-actor-id': 'driver-1', 'x-role': 'driver' },
      payload: {
        actorId: 'driver-1',
        role: 'driver',
        publicKeyHex: claimedDriverPub,
        deviceLabel: 'Driver 1 Claimed Phone',
        replacesKeyHex: driver1.publicKeyHex,
      },
    });
    expect(claimEnrolRes.statusCode).toBe(201);
    expect(claimEnrolRes.json()).toMatchObject({
      actorId: 'driver-1',
      role: 'driver',
      publicKeyHex: claimedDriverPub,
      status: 'active',
    });

    const snapClaimed = await app.inject({
      method: 'GET',
      url: '/api/registry',
      headers: { 'x-actor-id': 'reviewer-1' },
    });
    const credClaimed = (snapClaimed.json() as RegistrySnapshotView).credentials.find(
      (c) => c.publicKeyHex === claimedDriverPub,
    );
    expect(credClaimed?.actorId).toBe('driver-1');
    expect(credClaimed?.status).toBe('active');
    await app.close();
  });
});

describe('Live Handover Commit, Gate Claim Intake & Full Fixture Chain', () => {
  it('executes the entire signed fixture chain (H1, H2, parent conflict, H3, collector gate pickup, H4) with exact receipts and idempotent retries', async () => {
    let now = 1795654800000;
    const readyProofs = new Map<string, VerifiedPassProofView>();
    const passProofs: CoordinatorPassProofPort = {
      mode: 'local_adapter',
      acceptWitness: async () => ({ ok: false, statusCode: 400, error: 'not_used', message: 'not used in fixture chain test' }),
      status: (passId) => readyProofs.get(passId) ?? null,
      registerPass: ({ binding }) => ({
        ok: true,
        pass: { passId: collectorBindingDigest(binding), status: 'pending' },
      }),
      submitSpend: async (pickup) => ({ ok: true, pass: { passId: pickup.tag, status: 'used', spendTxIds: ['tx-demo-spend-1'] }, idempotencyKey: pickup.tag }),
    };
    const store = new TripStore({ clock: () => now });
    const app = buildApp({ store, clock: () => now, passProofs, watchdogIntervalMs: false });

    // 1. Live H1 for Family 1 (child-1, child-2) + idempotent retry check
    const exH1Fam1 = getExample('h1-family-1');
    now = exH1Fam1.submittedAt;
    const resH1 = await app.inject({
      method: 'POST',
      url: '/api/handovers',
      headers: { 'x-actor-id': 'driver-1', 'x-role': 'driver' },
      payload: exH1Fam1.evidence,
    });
    expect(resH1.statusCode).toBe(200);
    expect(resH1.json()).toMatchObject({
      receiptHash: exH1Fam1.expected.receipt,
      idempotentReplay: false,
      givingActorId: 'guardian-1',
      receivingActorId: 'driver-1',
    });

    // Retry of the exact same signed handover returns the exact same receipt (even past live window)
    now += 60_000;
    const retryH1 = await app.inject({
      method: 'POST',
      url: '/api/handovers',
      headers: { 'x-actor-id': 'driver-1', 'x-role': 'driver' },
      payload: exH1Fam1.evidence,
    });
    expect(retryH1.statusCode).toBe(200);
    expect(retryH1.json()).toMatchObject({
      receiptHash: exH1Fam1.expected.receipt,
      idempotentReplay: true,
    });

    // 2. Expired capture (`h1-family-1-expired`) and late live submit (`h1-family-2-offline`) are rejected on live endpoint
    const exExpired = getExample('h1-family-1-expired');
    now = exExpired.submittedAt;
    const resExpired = await app.inject({
      method: 'POST',
      url: '/api/handovers',
      headers: { 'x-actor-id': 'driver-1' },
      payload: exExpired.evidence,
    });
    expect(resExpired.statusCode).toBe(400);
    expect(resExpired.json()).toMatchObject({ error: 'capture_outside_offer_window' });

    const exFam2Offline = getExample('h1-family-2-offline');
    now = exFam2Offline.submittedAt; // 27 minutes past offer expiry
    const resLateLive = await app.inject({
      method: 'POST',
      url: '/api/handovers',
      headers: { 'x-actor-id': 'driver-1' },
      payload: exFam2Offline.evidence,
    });
    expect(resLateLive.statusCode).toBe(400);
    expect(resLateLive.json()).toMatchObject({ error: 'expired_offer' });

    // Commit Family 2's H1 within its live window so we can test School B's wrong-parent gate batch
    now = (exFam2Offline.evidence as StopEvidence).ret.capturedAt + 1_000;
    const resH1Fam2 = await app.inject({
      method: 'POST',
      url: '/api/handovers',
      headers: { 'x-actor-id': 'driver-1' },
      payload: exFam2Offline.evidence,
    });
    expect(resH1Fam2.statusCode).toBe(200);
    expect(resH1Fam2.json()).toMatchObject({ receiptHash: exFam2Offline.expected.receipt });

    // 3. H2 at School A (`h2-school-a`): equal roots, exact parents -> child-1 & child-2 move to school
    const exH2A = getExample('h2-school-a');
    now = exH2A.submittedAt;
    const resH2A = await app.inject({
      method: 'POST',
      url: '/api/gate-claims',
      headers: { 'x-actor-id': 'gate-a', 'x-role': 'gate_staff' },
      payload: exH2A.evidence,
    });
    expect(resH2A.statusCode).toBe(200);
    expect(resH2A.json()).toMatchObject({
      receipt: exH2A.expected.receipt,
      rootsMatch: true,
      mismatchCaseId: null,
      riderReceipts: exH2A.expected.gate?.riderReceipts,
    });

    // 4. H2 at School B with wrong parent (`h2-school-b-wrong-parent`):
    //    child-3 moves to school, child-4 stays with driver and gets a `parent_conflict` case
    const exH2BWrong = getExample('h2-school-b-wrong-parent');
    now = exH2BWrong.submittedAt;
    const resH2B = await app.inject({
      method: 'POST',
      url: '/api/gate-claims',
      headers: { 'x-actor-id': 'gate-b', 'x-role': 'gate_staff' },
      payload: exH2BWrong.evidence,
    });
    expect(resH2B.statusCode).toBe(200);
    expect(resH2B.json()).toMatchObject({
      receipt: exH2BWrong.expected.receipt,
      matchedRiderIds: ['child-3'],
      conflictRiderIds: ['child-4'],
    });
    expect((resH2B.json() as { mismatchCaseId: string | null }).mismatchCaseId).toBeTruthy();

    // 5. H3 Afternoon Boarding at School A (`h3-school-a`): child-1 & child-2 move back to driver
    const exH3A = getExample('h3-school-a');
    now = exH3A.submittedAt;
    const resH3A = await app.inject({
      method: 'POST',
      url: '/api/gate-claims',
      headers: { 'x-actor-id': 'driver-1', 'x-role': 'driver' },
      payload: exH3A.evidence,
    });
    expect(resH3A.statusCode).toBe(200);
    expect(resH3A.json()).toMatchObject({
      receipt: exH3A.expected.receipt,
      riderReceipts: exH3A.expected.gate?.riderReceipts,
    });

    // 6. Guardian-2 issues & approves a collector pass for collector-1 on plan v2 for child-3 at `gate:school-b`,
    //    verifies direct `POST /api/handovers` refuses collector pickups (403), then redeems `gate-pickup-school-b` via `/api/passes/redeem`
    const collector = getActorKeys('collector-1');
    const guardian2 = getActorKeys('guardian-2');
    const exGatePickup = getExample('gate-pickup-school-b');
    now = exGatePickup.submittedAt;

    const inviteRes = await app.inject({
      method: 'POST',
      url: '/api/passes/invites',
      headers: { 'x-actor-id': 'guardian-2', 'x-role': 'guardian' },
      payload: {
        tripId: 'trip-demo-1',
        riderIds: ['child-3'],
        location: 'school_gate',
        stopId: 'gate:school-b',
        collectorName: 'Collector 1',
      },
    });
    expect(inviteRes.statusCode).toBe(201);
    const createdInvite = (inviteRes.json() as { invite: { token: string; collectorActorId: string } }).invite;
    const inviteToken = createdInvite.token;

    const commitmentHex = '11'.repeat(32);
    const claimPayload = {
      inviteToken,
      tripId: 'trip-demo-1',
      collectorActorId: createdInvite.collectorActorId,
      collectorKeyHex: collector.publicKeyHex,
      passCommitmentHex: commitmentHex,
      claimedAt: now,
    };
    const claimRes = await app.inject({
      method: 'POST',
      url: `/api/passes/invites/${inviteToken}/claim`,
      payload: {
        ...claimPayload,
        signatureHex: signInviteClaim(claimPayload, fromHex(collector.secretKeyHex)),
      },
    });
    expect(claimRes.statusCode).toBe(201);
    const claimedPass = (claimRes.json() as { pass: CollectorPassRecord }).pass;

    const binding: CollectorBinding = {
      tripId: 'trip-demo-1',
      planVersion: 2,
      stopId: 'gate:school-b',
      childRefs: [EXAMPLES_DATA.children['child-3']!],
      collectorKey: collector.publicKeyHex,
      passCommitment: commitmentHex,
    };
    const approvalPayload = {
      passId: claimedPass.passId,
      tripId: 'trip-demo-1',
      riderIds: ['child-3'],
      location: 'school_gate' as const,
      stopId: 'gate:school-b',
      expectedVersion: 1,
      collectorActorId: createdInvite.collectorActorId,
      collectorKeyHex: collector.publicKeyHex,
      passCommitmentHex: commitmentHex,
      approvedByActorId: 'guardian-2',
      approvedAt: now,
    };
    const approveRes = await app.inject({
      method: 'POST',
      url: `/api/passes/${claimedPass.passId}/approve`,
      headers: { 'x-actor-id': 'guardian-2', 'x-role': 'guardian' },
      payload: {
        expectedVersion: 1,
        guardianKeyHex: guardian2.publicKeyHex,
        approvedAt: now,
        guardianSignatureHex: signPassApproval(approvalPayload, fromHex(guardian2.secretKeyHex)),
        collectorBindingSignature: signCollectorBinding(binding, fromHex(collector.secretKeyHex)),
        guardianBindingSignature: signCollectorApproval(binding, fromHex(guardian2.secretKeyHex)),
      },
    });
    expect(approveRes.statusCode).toBe(200);
    const approvedPass = (approveRes.json() as { pass: CollectorPassRecord }).pass;

    // Direct handover route MUST refuse collector pickups so the one-time credential tag cannot be bypassed
    const bypassRes = await app.inject({
      method: 'POST',
      url: '/api/handovers',
      headers: { 'x-actor-id': 'gate-b', 'x-role': 'gate_staff' },
      payload: exGatePickup.evidence,
    });
    expect(bypassRes.statusCode).toBe(403);
    expect(bypassRes.json()).toMatchObject({ error: 'collector_redemption_required' });

    // Authoritative Midnight proof becomes ready -> redeem via POST /api/passes/redeem
    const gateTagHex = '22'.repeat(32);
    const proofKey = approvedPass.proofPassId ?? approvedPass.passId;
    readyProofs.set(proofKey, {
      passId: proofKey,
      status: 'ready',
      mode: 'local_adapter',
      tripId: 'trip-demo-1',
      planVersion: 2,
      stopId: 'gate:school-b',
      childRefs: [EXAMPLES_DATA.children['child-3']!],
      collectorKey: collector.publicKeyHex,
      tag: gateTagHex,
      proofDigest: '33'.repeat(32),
    });

    const resGatePickup = await app.inject({
      method: 'POST',
      url: '/api/passes/redeem',
      headers: { 'x-actor-id': 'gate-b', 'x-role': 'gate_staff' },
      payload: {
        passId: approvedPass.passId,
        tagHex: gateTagHex,
        evidence: exGatePickup.evidence,
      },
    });
    expect(resGatePickup.statusCode).toBe(200);
    expect(resGatePickup.json()).toMatchObject({
      receiptHash: exGatePickup.expected.receipt,
      status: 'used',
      midnightSpendQueued: true,
    });

    // 7. H4 Home Pickup for Family 1 (`h4-family-1`): child-1 & child-2 return to guardian
    const exH4Fam1 = getExample('h4-family-1');
    now = exH4Fam1.submittedAt;
    const resH4 = await app.inject({
      method: 'POST',
      url: '/api/handovers',
      headers: { 'x-actor-id': 'guardian-1', 'x-role': 'guardian' },
      payload: exH4Fam1.evidence,
    });
    expect(resH4.statusCode).toBe(200);
    expect(resH4.json()).toMatchObject({
      receiptHash: exH4Fam1.expected.receipt,
    });

    // 8. Verify end-of-day holders & witness accounts via GET /api/trips/trip-demo-1/plans and GET /api/cases
    const plansRes = await app.inject({
      method: 'GET',
      url: '/api/trips/trip-demo-1/plans',
      headers: { 'x-actor-id': 'reviewer-1', 'x-role': 'reviewer' },
    });
    expect(plansRes.statusCode).toBe(200);
    const { plans } = plansRes.json() as { plans: ChildPlanRead[] };
    const holdersByChild = Object.fromEntries(plans.map((p) => [p.riderId, p.currentHolder]));
    expect(holdersByChild).toEqual(EXAMPLES_DATA.endOfDay.holders);

    // Child-1 has all 4 witness accounts recorded (H1 -> H2 -> H3 -> H4)
    const child1Plan = plans.find((p) => p.riderId === 'child-1');
    expect(child1Plan?.witnessAccounts.map((w) => w.event)).toEqual(['H1', 'H2', 'H3', 'H4']);

    // Child-3 expectedStages replaced H3 & H4 after gate_pickup
    const child3Plan = plans.find((p) => p.riderId === 'child-3');
    expect(child3Plan?.expectedStages).toEqual(['H1', 'H2']);

    // Guardian-1 sees 0 open cases, Guardian-2 sees child-4's open parent_conflict case
    const g1Cases = await app.inject({
      method: 'GET',
      url: '/api/cases',
      headers: { 'x-actor-id': 'guardian-1' },
    });
    expect((g1Cases.json() as { cases: CustodyCase[] }).cases).toEqual([]);

    const g2Cases = await app.inject({
      method: 'GET',
      url: '/api/cases',
      headers: { 'x-actor-id': 'guardian-2' },
    });
    const openG2 = (g2Cases.json() as { cases: CustodyCase[] }).cases;
    expect(openG2).toHaveLength(1);
    expect(openG2[0]).toMatchObject({
      riderId: 'child-4',
      kind: 'parent_conflict',
      status: 'open',
    });

    await app.close();
  });

  it('promotes pending gate claims onto timelines, scopes gate-claim reads and case creation by role', async () => {
    let now = 1795659610000;
    const seed = loadSeedDataset();
    // Add an unassigned driver to verify unassigned-driver isolation
    seed.actors.push({ id: 'driver-unassigned', role: 'driver', displayName: 'Other Van Driver' });
    const store = new TripStore({ clock: () => now });
    store.seed(seed, loadRegistryDataset());
    const app = buildApp({ store, clock: () => now });

    // 1. Submit `h2-school-a` BEFORE `h1-family-1` has synced: both matched riders are held pending
    const exH2A = getExample('h2-school-a');
    const pendingRes = await app.inject({
      method: 'POST',
      url: '/api/gate-claims',
      headers: { 'x-actor-id': 'gate-a', 'x-role': 'gate_staff' },
      payload: exH2A.evidence,
    });
    expect(pendingRes.statusCode).toBe(200);
    expect(pendingRes.json()).toMatchObject({
      matchedRiderIds: [],
      pendingParentRiderIds: ['child-2', 'child-1'],
      mismatchCaseId: null,
    });

    // Once `h1-family-1` commits its exact parent receipt, pending H2 riders promote to `school`
    // AND both the child timeline and stored gate claim record update cleanly
    const exH1Fam1 = getExample('h1-family-1');
    now = exH1Fam1.submittedAt;
    const commitH1 = await app.inject({
      method: 'POST',
      url: '/api/handovers',
      headers: { 'x-actor-id': 'driver-1' },
      payload: exH1Fam1.evidence,
    });
    expect(commitH1.statusCode).toBe(200);

    const g1Plans = await app.inject({
      method: 'GET',
      url: '/api/trips/trip-demo-1/plans',
      headers: { 'x-actor-id': 'guardian-1' },
    });
    const plansList = (g1Plans.json() as { plans: ChildPlanRead[] }).plans;
    expect(plansList.map((p) => p.currentHolder)).toEqual(['school', 'school']);
    expect(plansList.every((p) => p.pendingGateBatches.length === 0)).toBe(true);
    // Both H1 and the promoted H2 step appear in each child's witness timeline
    for (const plan of plansList) {
      expect(plan.witnessAccounts.map((w) => w.event)).toEqual(['H1', 'H2']);
    }

    // Stored gate claim record reflects promotion for authorised readers (`gate-a`, `driver-1`, `reviewer-1`)
    const gateAClaimsRes = await app.inject({
      method: 'GET',
      url: '/api/trips/trip-demo-1/gate-claims',
      headers: { 'x-actor-id': 'gate-a', 'x-role': 'gate_staff' },
    });
    expect(gateAClaimsRes.statusCode).toBe(200);
    const gateAClaims = (gateAClaimsRes.json() as { gateClaims: CommittedGateRecord[] }).gateClaims;
    expect(gateAClaims).toHaveLength(1);
    expect(gateAClaims[0]?.pendingParentRiderIds).toEqual([]);
    expect(new Set(gateAClaims[0]?.matchedRiderIds)).toEqual(new Set(['child-1', 'child-2']));
    expect(gateAClaims[0]?.riderReceipts['child-1']).toBe(exH2A.expected.gate?.riderReceipts['child-1']);
    expect(gateAClaims[0]?.riderReceipts['child-2']).toBe(exH2A.expected.gate?.riderReceipts['child-2']);

    // Gate claim reads are strictly role-scoped: guardians, collectors, and unassigned drivers are blocked (403),
    // and gate-b sees zero school-a claims
    for (const headers of [
      { 'x-actor-id': 'guardian-1', 'x-role': 'guardian' },
      { 'x-actor-id': 'guardian-2', 'x-role': 'guardian' },
      { 'x-actor-id': 'collector-1', 'x-role': 'collector' },
      { 'x-actor-id': 'driver-unassigned', 'x-role': 'driver' },
    ]) {
      const blocked = await app.inject({
        method: 'GET',
        url: '/api/trips/trip-demo-1/gate-claims',
        headers,
      });
      expect(blocked.statusCode).toBe(403);
    }

    const gateBClaimsRes = await app.inject({
      method: 'GET',
      url: '/api/trips/trip-demo-1/gate-claims',
      headers: { 'x-actor-id': 'gate-b', 'x-role': 'gate_staff' },
    });
    expect(gateBClaimsRes.statusCode).toBe(200);
    expect((gateBClaimsRes.json() as { gateClaims: CommittedGateRecord[] }).gateClaims).toEqual([]);

    // 2. Test unticked afternoon gate (`h3-school-a-unticked`): child-1 moves to driver, child-2 stays school + mismatch case
    const exH3Unticked = getExample('h3-school-a-unticked');
    now = exH3Unticked.submittedAt;
    const untickedRes = await app.inject({
      method: 'POST',
      url: '/api/gate-claims',
      headers: { 'x-actor-id': 'driver-1' },
      payload: exH3Unticked.evidence,
    });
    expect(untickedRes.statusCode).toBe(200);
    expect(untickedRes.json()).toMatchObject({
      rootsMatch: false,
      matchedRiderIds: ['child-1'],
      mismatchRiderIds: ['child-2'],
    });
    expect((untickedRes.json() as { mismatchCaseId: string | null }).mismatchCaseId).toBeTruthy();

    // 3. POST /api/cases enforces caller scope: unrelated roles/schools cannot open cases on school-a / child-2
    const exH2Unticked = getExample('h2-school-a-unticked').evidence as GateEvidence;
    const qrPayload = {
      offer: exH2Unticked.offer,
      receiverSignature: exH2Unticked.receiverSignature,
      ret: exH2Unticked.ret,
      giverSignature: exH2Unticked.giverSignature,
      riderId: 'child-2',
    };

    for (const headers of [
      { 'x-actor-id': 'gate-b', 'x-role': 'gate_staff' },
      { 'x-actor-id': 'guardian-2', 'x-role': 'guardian' },
      { 'x-actor-id': 'collector-1', 'x-role': 'collector' },
      { 'x-actor-id': 'driver-unassigned', 'x-role': 'driver' },
    ]) {
      const deniedCase = await app.inject({
        method: 'POST',
        url: '/api/cases',
        headers,
        payload: qrPayload,
      });
      expect(deniedCase.statusCode).toBe(403);
    }

    // Authorised gate-a staff CAN open the case from the scanned QR pair
    const qrCaseRes = await app.inject({
      method: 'POST',
      url: '/api/cases',
      headers: { 'x-actor-id': 'gate-a', 'x-role': 'gate_staff' },
      payload: qrPayload,
    });
    expect(qrCaseRes.statusCode).toBe(201);
    const createdCases = (qrCaseRes.json() as { cases: CustodyCase[] }).cases;
    expect(createdCases).toHaveLength(1);
    expect(createdCases[0]).toMatchObject({
      riderId: 'child-2',
      kind: 'claim_dispute',
      status: 'open',
    });

    await app.close();
  });
});
