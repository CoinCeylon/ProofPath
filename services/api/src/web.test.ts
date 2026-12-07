import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildApp } from './app.js';

// The built PWA and its chain reader served from the coordinator's origin.

function builtApp() {
  const base = mkdtempSync(join(tmpdir(), 'proofpath-web-'));
  const dist = join(base, 'dist');
  mkdirSync(join(dist, 'assets'), { recursive: true });
  writeFileSync(join(dist, 'index.html'), '<!doctype html><title>ProofPath</title>');
  writeFileSync(join(dist, 'sw.js'), 'self.addEventListener("fetch", () => {});');
  writeFileSync(join(dist, 'assets', 'index-abc123.js'), 'console.log(1)');
  writeFileSync(join(base, 'secret.txt'), 'outside the app');
  return dist;
}

function withWeb(chainFetch?: typeof fetch) {
  return buildApp({ web: { distPath: builtApp(), chainFetch } });
}

describe('web app on the coordinator origin', () => {
  it('serves the page fresh, hashed bundles as immutable, and app routes as the page', async () => {
    const app = withWeb();
    const page = await app.inject({ method: 'GET', url: '/' });
    expect(page.statusCode).toBe(200);
    expect(page.headers['content-type']).toMatch(/^text\/html/);
    expect(page.headers['cache-control']).toBe('no-cache');

    const bundle = await app.inject({ method: 'GET', url: '/assets/index-abc123.js' });
    expect(bundle.headers['content-type']).toMatch(/^text\/javascript/);
    expect(bundle.headers['cache-control']).toContain('immutable');

    const sw = await app.inject({ method: 'GET', url: '/sw.js' });
    expect(sw.headers['cache-control']).toBe('no-cache');

    const route = await app.inject({ method: 'GET', url: '/reviewer/audit' });
    expect(route.statusCode).toBe(200);
    expect(route.body).toContain('<title>ProofPath</title>');
    await app.close();
  });

  it('answers 404 for a missing file and never serves a file outside the build', async () => {
    const app = withWeb();
    expect((await app.inject({ method: 'GET', url: '/assets/missing.js' })).statusCode).toBe(404);
    for (const url of ['/../secret.txt', '/..%2fsecret.txt', '/%2e%2e/secret.txt', '/assets/..%2f..%2fsecret.txt']) {
      const res = await app.inject({ method: 'GET', url });
      expect(res.body, url).not.toContain('outside the app');
    }
    await app.close();
  });

  it('leaves the API as it was: its routes answer and unknown API paths are 404, not the page', async () => {
    const app = withWeb();
    expect((await app.inject({ method: 'GET', url: '/api/contracts' })).statusCode).toBe(200);
    const missing = await app.inject({ method: 'GET', url: '/api/contracts/nonexistent' });
    expect(missing.statusCode).toBe(404);
    expect(missing.body).not.toContain('<title>');
    await app.close();
  });

  it('serves nothing extra when no build is given', async () => {
    const app = buildApp();
    expect((await app.inject({ method: 'GET', url: '/' })).statusCode).toBe(404);
    expect((await app.inject({ method: 'POST', url: '/chain/koios-preprod/asset_utxos', payload: {} })).statusCode).toBe(404);
    await app.close();
  });
});

describe('chain reader forward', () => {
  it('forwards the seal read to Koios preprod and returns its answer as is', async () => {
    const calls: { url: string; body: string }[] = [];
    const fake = (async (url: string, init: RequestInit) => {
      calls.push({ url, body: String(init.body) });
      return new Response('[{"tx_hash":"aa"}]', { status: 200, headers: { 'content-type': 'application/json' } });
    }) as typeof fetch;
    const app = withWeb(fake);
    const body = { _asset_list: [['05fe', 'd3c2']], _extended: true };
    const res = await app.inject({ method: 'POST', url: '/chain/koios-preprod/asset_utxos', payload: body });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual([{ tx_hash: 'aa' }]);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(calls).toEqual([{ url: 'https://preprod.koios.rest/api/v1/asset_utxos', body: JSON.stringify(body) }]);
    await app.close();
  });

  it('refuses any other Koios endpoint without calling out, and reports an unreachable chain', async () => {
    let called = 0;
    const app = withWeb((async () => {
      called++;
      throw new Error('offline');
    }) as typeof fetch);
    expect((await app.inject({ method: 'POST', url: '/chain/koios-preprod/tx_info', payload: {} })).statusCode).toBe(404);
    expect(called).toBe(0);
    const res = await app.inject({ method: 'POST', url: '/chain/koios-preprod/asset_utxos', payload: {} });
    expect(res.statusCode).toBe(502);
    expect(res.json()).toMatchObject({ error: 'chain_unreachable' });
    await app.close();
  });
});
