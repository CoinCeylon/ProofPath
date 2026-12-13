import { describe, expect, it } from 'vitest';
import { buildApp } from './app.js';
import { TripStore } from './store.js';

const CODE = 'demo-reset-code-1234';

function setup(resetCode: string | undefined) {
  const store = new TripStore();
  const app = buildApp({ store, resetCode });
  return { store, app };
}

describe('Developer mode server reset', () => {
  it('is off without a reset code, or with one shorter than 12 characters', async () => {
    for (const code of [undefined, '', 'short-code']) {
      const { app } = setup(code);
      const status = await app.inject({ method: 'GET', url: '/api/dev/reset' });
      expect(status.json()).toEqual({ enabled: false });
      const res = await app.inject({ method: 'POST', url: '/api/dev/reset', payload: { code: code ?? '' } });
      expect(res.statusCode).toBe(404);
      expect(res.json().error).toBe('reset_off');
      await app.close();
    }
  });

  it('puts every handover and linked phone back to the trip seed with the right code', async () => {
    const { store, app } = setup(CODE);
    const seeded = store.readState();
    expect((await app.inject({ method: 'GET', url: '/api/dev/reset' })).json()).toEqual({ enabled: true });

    store.transact((s) => {
      s.trips[0]!.riders[0]!.currentHolder = 'driver';
      s.enrolledKeys = [];
    });
    expect(store.readState().trips).not.toEqual(seeded.trips);

    const res = await app.inject({ method: 'POST', url: '/api/dev/reset', payload: { code: CODE } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ reset: true, trips: seeded.trips.map((t) => t.id) });
    const after = store.readState();
    expect(after.trips).toEqual(seeded.trips);
    expect(after.enrolledKeys).toEqual(seeded.enrolledKeys);
    await app.close();
  });

  it('refuses a wrong code and turns itself off after five', async () => {
    const { store, app } = setup(CODE);
    store.transact((s) => {
      s.trips[0]!.riders[0]!.currentHolder = 'driver';
    });
    for (let i = 0; i < 5; i++) {
      const res = await app.inject({ method: 'POST', url: '/api/dev/reset', payload: { code: `wrong-${i}` } });
      expect(res.statusCode).toBe(403);
    }
    const locked = await app.inject({ method: 'POST', url: '/api/dev/reset', payload: { code: CODE } });
    expect(locked.statusCode).toBe(423);
    expect((await app.inject({ method: 'GET', url: '/api/dev/reset' })).json()).toEqual({ enabled: false });
    expect(store.readState().trips[0]!.riders[0]!.currentHolder).toBe('driver');
    await app.close();
  });

  it('refuses once the trip has a collector pass or a seal, since neither can be redone on chain', async () => {
    for (const add of ['collectorPasses', 'tripSeals'] as const) {
      const { store, app } = setup(CODE);
      store.transact((s) => {
        s.trips[0]!.riders[0]!.currentHolder = 'driver';
        (s[add] as unknown[]).push({ tripId: s.trips[0]!.id });
      });
      const res = await app.inject({ method: 'POST', url: '/api/dev/reset', payload: { code: CODE } });
      expect(res.statusCode).toBe(409);
      expect(res.json().error).toBe('trip_on_chain');
      expect(store.readState().trips[0]!.riders[0]!.currentHolder).toBe('driver');
      await app.close();
    }
  });
});
