import { describe, expect, it } from 'vitest';
import { toHex, type WitnessUploadAuth } from '@proofpath/protocol';
import { buildApp } from './app.js';
import type { PassProofPort } from './routes/pass-proof.js';

// The coordinator's pass proof routes with a stand-in service: the real one
// (contracts/compact) is covered by its own tests on the compiled contract.

const PASS_ID = '11'.repeat(32);
const SECRET = '5e'.repeat(32);
const body = (over: Record<string, unknown> = {}) => ({
  auth: { bindingDigest: PASS_ID, issuedAt: 1_000, nonce: '22'.repeat(16), signature: '33'.repeat(64) },
  secret: SECRET,
  ...over,
});

function standIn() {
  const received: { passId: string; auth: WitnessUploadAuth; secret: string }[] = [];
  const port: PassProofPort = {
    mode: 'local_adapter',
    async acceptWitness(passId, auth, secret) {
      received.push({ passId, auth, secret: toHex(secret) });
      secret.fill(0);
      return passId === PASS_ID ? { ok: true, pass: { passId, status: 'ready' } } : { ok: false, statusCode: 404, error: 'pass_not_found', message: 'none' };
    },
    status: (passId) => (passId === PASS_ID ? { passId, status: 'ready' } : null),
  };
  return { port, received };
}

describe('pass proof routes', () => {
  it('answers 503 when no proof service is attached', async () => {
    const app = buildApp();
    const res = await app.inject({ method: 'POST', url: `/api/passes/${PASS_ID}/witness`, payload: body() });
    expect(res.statusCode).toBe(503);
    await app.close();
  });

  it('hands the witness to the service and never repeats or logs the secret', async () => {
    const lines: string[] = [];
    const { port, received } = standIn();
    const app = buildApp({ passProofs: port, logger: { level: 'trace', stream: { write: (l: string) => void lines.push(l) } } });
    const res = await app.inject({ method: 'POST', url: `/api/passes/${PASS_ID}/witness`, payload: body() });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ pass: { status: 'ready' }, mode: 'local_adapter' });
    expect(received).toEqual([{ passId: PASS_ID, auth: body().auth, secret: SECRET }]);
    expect(res.body).not.toContain(SECRET);
    expect(lines.join('\n')).not.toContain(SECRET);

    // Other routes still log, so the silence is the witness route's own.
    await app.inject({ method: 'GET', url: `/api/passes/${PASS_ID}/proof` });
    expect(lines.length).toBeGreaterThan(0);
    await app.close();
  });

  it('refuses a malformed upload, and plain HTTP from anywhere but this machine', async () => {
    const { port, received } = standIn();
    const app = buildApp({ passProofs: port });
    for (const bad of [body({ secret: 'xyz' }), body({ auth: { ...body().auth, nonce: '22' } }), { secret: SECRET }]) {
      const res = await app.inject({ method: 'POST', url: `/api/passes/${PASS_ID}/witness`, payload: bad });
      expect(res.statusCode).toBe(400);
    }
    const plain = await app.inject({ method: 'POST', url: `/api/passes/${PASS_ID}/witness`, payload: body(), headers: { host: 'staging.example.org' } });
    expect(plain.statusCode).toBe(403);
    const proxied = await app.inject({
      method: 'POST',
      url: `/api/passes/${PASS_ID}/witness`,
      payload: body(),
      headers: { host: 'staging.example.org', 'x-forwarded-proto': 'https' },
    });
    expect(proxied.statusCode).toBe(200);
    expect(received).toHaveLength(1);
    await app.close();
  });

  it('reports a pass the service knows and 404 for one it does not', async () => {
    const { port } = standIn();
    const app = buildApp({ passProofs: port });
    expect((await app.inject({ method: 'GET', url: `/api/passes/${PASS_ID}/proof` })).json()).toMatchObject({ pass: { status: 'ready' } });
    expect((await app.inject({ method: 'GET', url: `/api/passes/${'44'.repeat(32)}/proof` })).statusCode).toBe(404);
    await app.close();
  });
});
