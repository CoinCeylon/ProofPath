import { describe, expect, it } from 'vitest';
import { PROTOCOL_VERSION } from '@proofpath/protocol';
import { buildApp } from './app.js';

describe('coordinator api', () => {
  it('reports health and the shared protocol version', async () => {
    const app = buildApp();
    const res = await app.inject({ method: 'GET', url: '/api/health' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ ok: true, protocolVersion: PROTOCOL_VERSION });
    await app.close();
  });

  it('serves the four handover phases from the protocol package', async () => {
    const app = buildApp();
    const res = await app.inject({ method: 'GET', url: '/api/phases' });
    expect(Object.keys(res.json())).toEqual(['H1', 'H2', 'H3', 'H4']);
    await app.close();
  });
});
