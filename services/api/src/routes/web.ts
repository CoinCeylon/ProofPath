import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname, resolve, sep } from 'node:path';
import type { FastifyInstance } from 'fastify';

// The released PWA and its chain reader on the coordinator's own origin, so a
// phone only ever talks to one HTTPS origin (what `vite dev` does with its
// proxy, for staging):
//   - GET of any other path serves the built app (apps/web/dist); a path
//     with no file extension gets index.html, so the app can route it.
//   - POST /chain/koios-preprod/asset_utxos goes to Koios's public preprod
//     API, which browsers can't call themselves (no CORS). Only that one
//     endpoint, the only one the app reads seals with, and only to Koios:
//     the forward checks nothing, the app checks every answer
//     (apps/web/src/audit/chainSeal.ts).

const KOIOS_PREPROD = 'https://preprod.koios.rest/api/v1';
const CHAIN_PREFIX = '/chain/koios-preprod/';
const CHAIN_ENDPOINTS = new Set(['asset_utxos']);
const CHAIN_TIMEOUT_MS = 15_000;

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

export function registerWebRoutes(app: FastifyInstance, distPath: string): void {
  const root = resolve(distPath);
  if (!existsSync(resolve(root, 'index.html'))) throw new Error(`no built web app at ${root}: run npm run build`);

  app.get('/*', async (req, reply) => {
    let path: string;
    try {
      path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    } catch {
      return reply.code(400).send({ error: 'malformed_request', message: 'Bad path' });
    }
    if (path.startsWith('/api/') || path.startsWith('/chain/')) {
      return reply.code(404).send({ error: 'not_found', message: `Route GET:${path} not found` });
    }
    const file = resolve(root, `.${path}`);
    const inside = file === root || file.startsWith(root + sep);
    const isFile = inside && !path.includes('\0') && existsSync(file) && statSync(file).isFile();
    if (!isFile && (extname(path) !== '' || !inside)) return reply.code(404).send({ error: 'not_found', message: 'No such file' });

    const served = isFile ? file : resolve(root, 'index.html');
    // Hashed bundles never change; the page and the service worker must always be fresh.
    const immutable = served.startsWith(resolve(root, 'assets') + sep);
    return reply
      .header('cache-control', immutable ? 'public, max-age=31536000, immutable' : 'no-cache')
      .type(TYPES[extname(served)] ?? 'application/octet-stream')
      .send(readFileSync(served));
  });
}

export function registerChainForward(app: FastifyInstance, fetchImpl: typeof fetch = fetch): void {
  app.post(`${CHAIN_PREFIX}:endpoint`, async (req, reply) => {
    const { endpoint } = req.params as { endpoint: string };
    if (!CHAIN_ENDPOINTS.has(endpoint)) return reply.code(404).send({ error: 'not_found', message: 'Not a chain read the app makes' });
    let res: Response;
    try {
      res = await fetchImpl(`${KOIOS_PREPROD}/${endpoint}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(req.body ?? {}),
        signal: AbortSignal.timeout(CHAIN_TIMEOUT_MS),
      });
    } catch {
      return reply.code(502).send({ error: 'chain_unreachable', message: 'Koios preprod could not be reached' });
    }
    return reply
      .code(res.status)
      .header('cache-control', 'no-store')
      .type(res.headers.get('content-type') ?? 'application/json')
      .send(await res.text());
  });
}
