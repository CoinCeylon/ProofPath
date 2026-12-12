import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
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
  type GateOffer,
  type GateReturn,
  type StopOffer,
  type StopReturn,
} from '@proofpath/protocol';
import { buildApp } from './app.js';
import { signCaseResolution } from './signed-actions.js';
import { TripStore, type ChildPlanRead } from './store.js';

interface KeyFixture {
  actors: { actorId: string; role: string; publicKeyHex: string; secretKeyHex: string }[];
}

const fixturesDir = resolve(import.meta.dirname, '../../../fixtures');
const keyFixture = JSON.parse(readFileSync(resolve(fixturesDir, 'keys.json'), 'utf8')) as KeyFixture;
const seedFixture = JSON.parse(readFileSync(resolve(fixturesDir, 'seed.json'), 'utf8')) as {
  trips: { id: string; riders: { id: string; saltedRef: string; schoolId: string }[] }[];
};

const BASE_TIME = 1795650000000;

function actorKey(actorId: string) {
  const entry = keyFixture.actors.find((a) => a.actorId === actorId);
  if (!entry) throw new Error(`Missing fixture key for ${actorId}`);
  return { publicKeyHex: entry.publicKeyHex, secretKey: fromHex(entry.secretKeyHex) };
}

function childRefOf(riderId: string): string {
  const rider = seedFixture.trips[0]?.riders.find((r) => r.id === riderId);
  if (!rider) throw new Error(`Missing rider ${riderId}`);
  return rider.saltedRef;
}

function makeBuiltWebFixture(): string {
  const base = mkdtempSync(join(tmpdir(), 'proofpath-sec-web-'));
  const dist = join(base, 'dist');
  mkdirSync(join(dist, 'assets'), { recursive: true });
  writeFileSync(join(dist, 'index.html'), '<!doctype html><title>ProofPath</title>');
  writeFileSync(join(dist, 'assets', 'index-sec.js'), 'console.log("ok")');
  writeFileSync(join(base, 'secret.txt'), 'secret-outside-dist');
  return dist;
}

describe('Security hardening (OWASP ZAP + Burp Suite regression checks)', () => {
  it('sets defense-in-depth HTTP security headers on HTML, static assets, API JSON, and 404 responses', async () => {
    const app = buildApp({ web: { distPath: makeBuiltWebFixture() }, watchdogIntervalMs: false });

    const targets = [
      { url: '/', expectedStatus: 200, expectedCache: 'no-cache' },
      { url: '/assets/index-sec.js', expectedStatus: 200, expectedCache: 'public, max-age=31536000, immutable' },
      { url: '/api/health', expectedStatus: 200, expectedCache: 'no-store' },
      { url: '/robots.txt', expectedStatus: 404, expectedCache: 'no-store' },
      { url: '/api/does-not-exist', expectedStatus: 404, expectedCache: 'no-store' },
    ];

    for (const target of targets) {
      const res = await app.inject({ method: 'GET', url: target.url });
      expect(res.statusCode, target.url).toBe(target.expectedStatus);
      expect(res.headers['x-content-type-options'], target.url).toBe('nosniff');
      expect(res.headers['x-frame-options'], target.url).toBe('DENY');
      expect(res.headers['referrer-policy'], target.url).toBe('no-referrer');
      expect(res.headers['permissions-policy'], target.url).toBe('camera=(self), microphone=(), geolocation=()');
      expect(res.headers['cross-origin-opener-policy'], target.url).toBe('same-origin');
      expect(res.headers['cross-origin-resource-policy'], target.url).toBe('same-origin');
      expect(res.headers['cross-origin-embedder-policy'], target.url).toBe('credentialless');
      expect(res.headers['cache-control'], target.url).toBe(target.expectedCache);
      expect(res.headers['strict-transport-security'], target.url).toBeUndefined();

      const csp = String(res.headers['content-security-policy'] ?? '');
      expect(csp, target.url).toContain("default-src 'self'");
      expect(csp, target.url).toContain("script-src 'self'");
      expect(csp, target.url).toContain("frame-ancestors 'none'");
      expect(csp, target.url).toContain("object-src 'none'");
      expect(csp, target.url).toContain('https://fonts.googleapis.com');
      expect(csp, target.url).toContain('https://fonts.gstatic.com');
      expect(csp, target.url).not.toContain('unsafe-eval');
    }

    // HSTS is added automatically when served behind HTTPS / reverse proxy
    const httpsRes = await app.inject({
      method: 'GET',
      url: '/',
      headers: { 'x-forwarded-proto': 'https' },
    });
    expect(httpsRes.statusCode).toBe(200);
    expect(httpsRes.headers['strict-transport-security']).toBe('max-age=31536000; includeSubDomains');

    await app.close();
  });

  it('blocks role spoofing, cross-family IDOR, Koios SSRF, path traversal, secret leaks, and malformed payloads', async () => {
    let now = BASE_TIME;
    const app = buildApp({
      clock: () => now,
      web: { distPath: makeBuiltWebFixture() },
      watchdogIntervalMs: false,
    });

    // 1. Role spoofing
    const spoofed = await app.inject({
      method: 'GET',
      url: '/api/trips/trip-demo-1/roster',
      headers: { 'x-actor-id': 'guardian-1', 'x-role': 'reviewer' },
    });
    expect(spoofed.statusCode).toBe(403);
    expect(spoofed.json()).toMatchObject({ error: 'role_mismatch' });

    // 2. Cross-family privacy / IDOR
    const guardianRoster = await app.inject({
      method: 'GET',
      url: '/api/trips/trip-demo-1/roster',
      headers: { 'x-actor-id': 'guardian-1' },
    });
    expect(guardianRoster.statusCode).toBe(200);
    expect(guardianRoster.headers['cache-control']).toBe('no-store');
    const rosterBody = guardianRoster.json() as {
      schools: { id: string }[];
      riders: { id: string }[];
    };
    expect(rosterBody.schools.map((s) => s.id)).toEqual(['school-a']);
    expect(rosterBody.riders.map((r) => r.id).sort()).toEqual(['child-1', 'child-2']);

    // 3. Koios proxy SSRF & path traversal
    const ssrf = await app.inject({
      method: 'POST',
      url: '/chain/koios-preprod/tip',
      payload: {},
    });
    expect(ssrf.statusCode).toBe(404);
    expect(ssrf.json()).toMatchObject({ error: 'not_found' });

    const traversal = await app.inject({
      method: 'GET',
      url: '/..%2F..%2Fpackage.json',
    });
    expect(traversal.statusCode).toBe(404);
    expect(traversal.body).not.toContain('secret-outside-dist');

    // 4. Malformed handover payloads return 400 (never 500)
    const missingSigs = await app.inject({
      method: 'POST',
      url: '/api/handovers',
      headers: { 'x-actor-id': 'driver-1' },
      payload: {
        offer: { children: [null], event: 'H1', tripId: 'trip-demo-1' },
        ret: {},
      },
    });
    expect(missingSigs.statusCode).toBe(400);
    expect(missingSigs.json()).toMatchObject({ error: 'malformed_request' });

    const malformed = await app.inject({
      method: 'POST',
      url: '/api/handovers',
      headers: { 'x-actor-id': 'driver-1' },
      payload: {
        offer: { children: [null], event: 'H1', tripId: 'trip-demo-1' },
        receiverSignature: 'aa',
        ret: {},
        giverSignature: 'bb',
      },
    });
    expect(malformed.statusCode).toBe(400);
    expect(malformed.json()).toMatchObject({ error: 'malformed' });

    // 5. Alert listing never leaks ackToken / secret query tokens
    const alertsRes = await app.inject({
      method: 'GET',
      url: '/api/alerts?tripId=trip-demo-1',
      headers: { 'x-actor-id': 'reviewer-1' },
    });
    expect(alertsRes.statusCode).toBe(200);
    expect(alertsRes.headers['cache-control']).toBe('no-store');
    expect(alertsRes.body).not.toContain('ackToken');
    expect(alertsRes.body).not.toContain('token=');

    await app.close();
  });

  it('updates or clears rider.lastHolderActorId when a reviewer resolves a custody case', async () => {
    let now = BASE_TIME;
    const store = new TripStore({ clock: () => now });
    const app = buildApp({ store, clock: () => now, watchdogIntervalMs: false });

    const driver = actorKey('driver-1');
    const guardian2 = actorKey('guardian-2');
    const gateB = actorKey('gate-b');
    const reviewer = actorKey('reviewer-1');

    // Step 1: H1 home:guardian-2 -> driver takes Child 3 & Child 4
    const h1Offer: StopOffer = {
      event: 'H1',
      attestation: 'two_device',
      tripId: 'trip-demo-1',
      stopId: 'home:guardian-2',
      planVersion: 1,
      giverRole: 'guardian',
      receiverRole: 'driver',
      receiverKey: driver.publicKeyHex,
      children: [
        { childRef: childRefOf('child-3'), priorReceipt: null },
        { childRef: childRefOf('child-4'), priorReceipt: null },
      ],
      nonce: 'aa'.repeat(16),
      issuedAt: now - 5_000,
      expiresAt: now + 25_000,
    };
    const h1ReceiverSignature = signStopOffer(h1Offer, driver.secretKey);
    const h1Ret: StopReturn = {
      offerDigest: stopOfferDigest(h1Offer),
      giverKey: guardian2.publicKeyHex,
      capturedAt: now - 1_000,
    };
    const h1GiverSignature = signStopReturn(h1Ret, guardian2.secretKey);

    const h1Res = await app.inject({
      method: 'POST',
      url: '/api/handovers',
      headers: { 'x-actor-id': 'driver-1' },
      payload: {
        offer: h1Offer,
        receiverSignature: h1ReceiverSignature,
        ret: h1Ret,
        giverSignature: h1GiverSignature,
      },
    });
    expect(h1Res.statusCode).toBe(200);
    const h1Receipt = (h1Res.json() as { receiptHash: string }).receiptHash;

    // Step 2: H2 mismatch at school-b (gate-b observes Child 3 & 4, driver observes only Child 3 -> Child 4 stays on van with open case)
    now += 10_000;
    const roster = [childRefOf('child-3'), childRefOf('child-4')];
    const receiverObserved = [childRefOf('child-3'), childRefOf('child-4')];
    const giverObserved = [childRefOf('child-3')];
    const parents = [{ childRef: childRefOf('child-3'), parentReceipt: h1Receipt }];
    const recSet = observedSet(roster, receiverObserved);
    const givSet = observedSet(roster, giverObserved);
    const pMap = parentMap(parents);

    const h2Offer: GateOffer = {
      scope: {
        tripId: 'trip-demo-1',
        schoolId: 'school-b',
        phase: 'H2',
        batchId: 'batch-sec-1',
        planVersion: 1,
      },
      giverRole: 'driver',
      receiverRole: 'gate_staff',
      receiverKey: gateB.publicKeyHex,
      rosterSize: recSet.rosterSize,
      observedCount: recSet.observedCount,
      observedRoot: recSet.observedRoot,
      nonce: 'bb'.repeat(16),
      issuedAt: now - 5_000,
      expiresAt: now + 25_000,
    };
    const h2ReceiverSignature = signGateOffer(h2Offer, gateB.secretKey);
    const h2Ret: GateReturn = {
      offerDigest: gateOfferDigest(h2Offer),
      giverKey: driver.publicKeyHex,
      capturedAt: now - 1_000,
      rosterSize: givSet.rosterSize,
      observedCount: givSet.observedCount,
      observedRoot: givSet.observedRoot,
      parentCount: pMap.parentCount,
      parentMapRoot: pMap.parentMapRoot,
    };
    const h2GiverSignature = signGateReturn(h2Ret, driver.secretKey);

    const h2Res = await app.inject({
      method: 'POST',
      url: '/api/gate-claims',
      headers: { 'x-actor-id': 'driver-1' },
      payload: {
        offer: h2Offer,
        receiverSignature: h2ReceiverSignature,
        ret: h2Ret,
        giverSignature: h2GiverSignature,
        roster,
        receiverObserved,
        giverObserved,
        parents,
      },
    });
    expect(h2Res.statusCode).toBe(200);
    const caseId = (h2Res.json() as { caseIds: string[] }).caseIds[0];
    expect(caseId).toBeTruthy();

    // Confirm Child 4 is still with driver-1 before resolution
    const beforePlan = await app.inject({
      method: 'GET',
      url: '/api/trips/trip-demo-1/plans',
      headers: { 'x-actor-id': 'guardian-2' },
    });
    expect(beforePlan.statusCode).toBe(200);
    const beforeChild4 = (beforePlan.json() as { plans: ChildPlanRead[] }).plans.find((p) => p.riderId === 'child-4');
    expect(beforeChild4?.currentHolder).toBe('driver');
    expect(beforeChild4?.lastHolderActorId).toBe('driver-1');

    // Step 3: Reviewer resolves case to 'school' -> lastHolderActorId MUST update to 'gate-b' (not stale 'driver-1')
    now += 10_000;
    const resolutionPayload = {
      caseId: caseId!,
      tripId: 'trip-demo-1',
      resolvedHolder: 'school' as const,
      resolutionSummary: 'Child 4 confirmed with school B office',
      reviewerActorId: 'reviewer-1',
      reviewerKeyHex: reviewer.publicKeyHex,
      resolvedAt: now,
    };
    const resolveRes = await app.inject({
      method: 'POST',
      url: `/api/cases/${caseId}/resolve`,
      headers: { 'x-actor-id': 'reviewer-1' },
      payload: {
        resolvedHolder: resolutionPayload.resolvedHolder,
        resolutionSummary: resolutionPayload.resolutionSummary,
        reviewerKeyHex: resolutionPayload.reviewerKeyHex,
        resolvedAt: resolutionPayload.resolvedAt,
        reviewerSignatureHex: signCaseResolution(resolutionPayload, reviewer.secretKey),
      },
    });
    expect(resolveRes.statusCode).toBe(201);

    const afterPlan = await app.inject({
      method: 'GET',
      url: '/api/trips/trip-demo-1/plans',
      headers: { 'x-actor-id': 'guardian-2' },
    });
    expect(afterPlan.statusCode).toBe(200);
    const planAfter = (afterPlan.json() as { plans: ChildPlanRead[] }).plans.find((p) => p.riderId === 'child-4');
    expect(planAfter?.currentHolder).toBe('school');
    expect(planAfter?.lastHolderActorId).toBe('gate-b');

    // Step 4: Verify resolving a case to 'released' clears lastHolderActorId cleanly
    const secondCaseId = store.transact((state) => {
      const id = 'case-manual-release';
      state.cases = state.cases ?? [];
      state.cases.push({
        id,
        tripId: 'trip-demo-1',
        schoolId: 'school-b',
        riderId: 'child-4',
        childRef: childRefOf('child-4'),
        phase: 'self_release',
        kind: 'claim_dispute',
        status: 'open',
        batchReceipt: h1Receipt,
        giverKey: gateB.publicKeyHex,
        giverActorId: 'gate-b',
        receiverKey: guardian2.publicKeyHex,
        receiverActorId: 'guardian-2',
        summary: 'Self-release confirmed by office',
        createdAt: new Date(now).toISOString(),
      });
      return id;
    });

    now += 1_000;
    const releasePayload = {
      caseId: secondCaseId,
      tripId: 'trip-demo-1',
      resolvedHolder: 'released' as const,
      resolutionSummary: 'Child 4 released per verified permission',
      reviewerActorId: 'reviewer-1',
      reviewerKeyHex: reviewer.publicKeyHex,
      resolvedAt: now,
    };
    const releaseRes = await app.inject({
      method: 'POST',
      url: `/api/cases/${secondCaseId}/resolve`,
      headers: { 'x-actor-id': 'reviewer-1' },
      payload: {
        resolvedHolder: releasePayload.resolvedHolder,
        resolutionSummary: releasePayload.resolutionSummary,
        reviewerKeyHex: releasePayload.reviewerKeyHex,
        resolvedAt: releasePayload.resolvedAt,
        reviewerSignatureHex: signCaseResolution(releasePayload, reviewer.secretKey),
      },
    });
    expect(releaseRes.statusCode).toBe(201);

    const afterRelease = await app.inject({
      method: 'GET',
      url: '/api/trips/trip-demo-1/plans',
      headers: { 'x-actor-id': 'guardian-2' },
    });
    expect(afterRelease.statusCode).toBe(200);
    const releasedPlan = (afterRelease.json() as { plans: ChildPlanRead[] }).plans.find((p) => p.riderId === 'child-4');
    expect(releasedPlan?.currentHolder).toBe('released');
    expect(releasedPlan?.lastHolderActorId).toBeNull();

    await app.close();
  });
});
