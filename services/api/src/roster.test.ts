import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from './app.js';
import { DEFAULT_SEED, loadSeedDataset, type Rider } from './seed.js';
import { TripStore, type PublicTripMeta, type ScopedTripSummary } from './store.js';

interface RosterResponse {
  actor: { id: string; role: string; schoolId?: string | undefined };
  trip: PublicTripMeta & { salt?: string | undefined };
  schools: { id: string; name: string }[];
  riders: Rider[];
}

interface TripsResponse {
  trips: (ScopedTripSummary & { riders?: unknown; salt?: string | undefined })[];
}

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'proofpath-api-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('encrypted trip store and seed loader', () => {
  it('encrypts roster data at rest and reloads cleanly with the same secret', () => {
    const dir = makeTempDir();
    const filePath = join(dir, 'trip-store.enc.db');
    const secret = 'test-encryption-secret-123';

    const store = new TripStore({ filePath, secret });
    expect(store.isEmpty()).toBe(true);
    store.seed(DEFAULT_SEED);

    const rawOnDisk = readFileSync(filePath, 'utf8');
    expect(rawOnDisk).not.toContain('Test Child 1');
    expect(rawOnDisk).not.toContain('guardian-1');
    expect(rawOnDisk).not.toContain('Demo Primary School A');

    const reloaded = new TripStore({ filePath, secret });
    expect(reloaded.isEmpty()).toBe(false);
    const driver = reloaded.getActor('driver-1');
    expect(driver).toBeDefined();
    if (!driver) throw new Error('expected seeded driver-1');

    const roster = reloaded.getRosterForActor('trip-demo-1', driver);
    expect(roster?.riders).toHaveLength(4);
    expect(roster?.schools.map((s) => s.id)).toEqual(['school-a', 'school-b']);

    expect(() => new TripStore({ filePath, secret: 'wrong-secret' })).toThrow();
  });

  it('loads shared seed data from a fixtures file when present', () => {
    const dir = makeTempDir();
    const customFixture = join(dir, 'seed.json');
    const customSeed = structuredClone(DEFAULT_SEED);
    const firstTrip = customSeed.trips[0];
    if (!firstTrip) throw new Error('expected default trip');
    firstTrip.id = 'trip-from-fixture';
    writeFileSync(customFixture, JSON.stringify(customSeed), 'utf8');

    const loaded = loadSeedDataset(customFixture);
    expect(loaded.trips[0]?.id).toBe('trip-from-fixture');
  });
});

describe('role-scoped rosters and trips API', () => {
  it('lets Guardian 1 see only their own children, not Guardian 2’s children', async () => {
    const app = buildApp();

    const res = await app.inject({
      method: 'GET',
      url: '/api/trips/trip-demo-1/roster',
      headers: {
        'x-actor-id': 'guardian-1',
        'x-role': 'guardian',
      },
    });

    expect(res.statusCode).toBe(200);
    const body = res.json() as RosterResponse;
    expect(body.riders.map((r) => r.id)).toEqual(['child-1', 'child-2']);
    expect(body.riders.every((r) => r.guardianIds.includes('guardian-1'))).toBe(true);
    expect(body.riders.some((r) => r.guardianIds.includes('guardian-2'))).toBe(false);
    expect(body.schools.map((s) => s.id)).toEqual(['school-a']);
    expect(body.trip.salt).toBeUndefined();

    await app.close();
  });

  it('lets Guardian 2 see only their own children at School B', async () => {
    const app = buildApp();

    const res = await app.inject({
      method: 'GET',
      url: '/api/trips/trip-demo-1/roster',
      headers: {
        'x-actor-id': 'guardian-2',
        'x-role': 'guardian',
      },
    });

    expect(res.statusCode).toBe(200);
    const body = res.json() as RosterResponse;
    expect(body.riders.map((r) => r.id)).toEqual(['child-3', 'child-4']);
    expect(body.schools.map((s) => s.id)).toEqual(['school-b']);

    await app.close();
  });

  it('scopes School A and School B gate staff strictly to their own school', async () => {
    const app = buildApp();

    const resA = await app.inject({
      method: 'GET',
      url: '/api/trips/trip-demo-1/roster',
      headers: { 'x-actor-id': 'gate-a', 'x-role': 'gate_staff' },
    });
    expect(resA.statusCode).toBe(200);
    const bodyA = resA.json() as RosterResponse;
    expect(bodyA.riders.map((r) => r.id)).toEqual(['child-1', 'child-2']);
    expect(bodyA.riders.every((r) => r.schoolId === 'school-a')).toBe(true);
    expect(bodyA.schools.map((s) => s.id)).toEqual(['school-a']);

    const resB = await app.inject({
      method: 'GET',
      url: '/api/trips/trip-demo-1/roster',
      headers: { 'x-actor-id': 'gate-b', 'x-role': 'gate_staff' },
    });
    expect(resB.statusCode).toBe(200);
    const bodyB = resB.json() as RosterResponse;
    expect(bodyB.riders.map((r) => r.id)).toEqual(['child-3', 'child-4']);
    expect(bodyB.riders.every((r) => r.schoolId === 'school-b')).toBe(true);
    expect(bodyB.schools.map((s) => s.id)).toEqual(['school-b']);

    await app.close();
  });

  it('lets the van driver and reviewer see all riders across both schools', async () => {
    const app = buildApp();

    for (const headers of [
      { 'x-actor-id': 'driver-1', 'x-role': 'driver' },
      { 'x-actor-id': 'reviewer-1', 'x-role': 'reviewer' },
    ]) {
      const res = await app.inject({
        method: 'GET',
        url: '/api/trips/trip-demo-1/roster',
        headers,
      });

      expect(res.statusCode).toBe(200);
      const body = res.json() as RosterResponse;
      expect(body.riders).toHaveLength(4);
      expect(new Set(body.riders.map((r) => r.schoolId))).toEqual(new Set(['school-a', 'school-b']));
      expect(body.schools.map((s) => s.id)).toEqual(['school-a', 'school-b']);
    }

    await app.close();
  });

  it('returns an empty roster for a collector without an active pass', async () => {
    const app = buildApp();

    const res = await app.inject({
      method: 'GET',
      url: '/api/trips/trip-demo-1/roster',
      headers: { 'x-actor-id': 'collector-1', 'x-role': 'collector' },
    });

    expect(res.statusCode).toBe(200);
    const body = res.json() as RosterResponse;
    expect(body.riders).toEqual([]);

    await app.close();
  });

  it('returns role-scoped trip summaries without leaking riders or salt on GET /api/trips', async () => {
    const app = buildApp();

    const guardianRes = await app.inject({
      method: 'GET',
      url: '/api/trips',
      headers: { 'x-actor-id': 'guardian-1' },
    });
    expect(guardianRes.statusCode).toBe(200);
    const guardianTrips = guardianRes.json() as TripsResponse;
    expect(guardianTrips.trips).toHaveLength(1);
    expect(guardianTrips.trips[0]?.riderCount).toBe(2);
    expect(guardianTrips.trips[0]?.riders).toBeUndefined();
    expect(guardianTrips.trips[0]?.salt).toBeUndefined();

    const driverRes = await app.inject({
      method: 'GET',
      url: '/api/trips',
      headers: { 'x-actor-id': 'driver-1' },
    });
    expect(driverRes.statusCode).toBe(200);
    const driverTrips = driverRes.json() as TripsResponse;
    expect(driverTrips.trips[0]?.riderCount).toBe(4);

    await app.close();
  });

  it('rejects unauthenticated requests, unknown actors, spoofed roles/schools and missing trips', async () => {
    const app = buildApp();

    const noAuth = await app.inject({ method: 'GET', url: '/api/trips/trip-demo-1/roster' });
    expect(noAuth.statusCode).toBe(401);

    const unknownActor = await app.inject({
      method: 'GET',
      url: '/api/trips/trip-demo-1/roster',
      headers: { 'x-actor-id': 'ghost-user' },
    });
    expect(unknownActor.statusCode).toBe(401);

    const spoofedRole = await app.inject({
      method: 'GET',
      url: '/api/trips/trip-demo-1/roster',
      headers: { 'x-actor-id': 'guardian-1', 'x-role': 'driver' },
    });
    expect(spoofedRole.statusCode).toBe(403);

    const spoofedSchool = await app.inject({
      method: 'GET',
      url: '/api/trips/trip-demo-1/roster',
      headers: { 'x-actor-id': 'gate-a', 'x-role': 'gate_staff', 'x-school-id': 'school-b' },
    });
    expect(spoofedSchool.statusCode).toBe(403);

    const missingTrip = await app.inject({
      method: 'GET',
      url: '/api/trips/does-not-exist/roster',
      headers: { 'x-actor-id': 'driver-1' },
    });
    expect(missingTrip.statusCode).toBe(404);

    await app.close();
  });

  it('lists seeded demo actors, schools, and vans for the web shell role switcher', async () => {
    const app = buildApp();

    const res = await app.inject({ method: 'GET', url: '/api/demo/actors' });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { actors: { id: string }[]; schools: { id: string }[]; vans: { id: string }[] };
    expect(body.schools).toHaveLength(2);
    expect(body.vans).toHaveLength(1);
    expect(body.actors.length).toBeGreaterThanOrEqual(7);

    await app.close();
  });
});