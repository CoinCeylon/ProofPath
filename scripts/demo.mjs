// Starts everything needed to try ProofPath on one computer:
//
//   npm run demo               start the coordinator and the app
//   npm run demo -- --fresh    the same, with a brand new trip and no linked accounts
//
// It uses made-up data only: the seeded trip, the compiled Midnight contract in
// memory, and simulated SMS. It ignores a local .env, so it never reaches a real
// network. Other ports: set WEB_PORT or API_PORT.

import { spawn } from 'node:child_process';
import { existsSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const WEB_PORT = Number(process.env.WEB_PORT ?? 5173);
const API_PORT = Number(process.env.API_PORT ?? 8787);
const STORE = resolve(ROOT, 'services/api/demo-store.enc.db');
const HOST = '127.0.0.1';

function fail(message) {
  console.error(`\n${message}\n`);
  process.exit(1);
}

function portFree(port) {
  return new Promise((done) => {
    const probe = createServer();
    probe.once('error', () => done(false));
    probe.listen(port, HOST, () => probe.close(() => done(true)));
  });
}

const vite = [resolve(ROOT, 'node_modules/vite/bin/vite.js'), resolve(ROOT, 'apps/web/node_modules/vite/bin/vite.js')].find(existsSync);
if (!vite) fail('The packages are not installed yet. Run "npm ci" first.');
for (const [name, port] of [['API_PORT', API_PORT], ['WEB_PORT', WEB_PORT]]) {
  if (!(await portFree(port))) fail(`Port ${port} is already in use. Stop what's using it, or set ${name} to another port.`);
}
if (process.argv.includes('--fresh')) rmSync(STORE, { force: true });

const children = [];
let stopping = false;
function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  for (const child of children) child.kill();
  process.exit(code);
}
function start(name, args, options) {
  let output = '';
  const child = spawn(process.execPath, args, { ...options, stdio: ['ignore', 'pipe', 'pipe'] });
  const keep = (chunk) => {
    output = (output + chunk).slice(-4000);
  };
  child.stdout.on('data', keep);
  child.stderr.on('data', keep);
  child.on('exit', (code) => {
    if (stopping) return;
    console.error(`\nThe ${name} stopped (exit ${code}). Its last output:\n\n${output}`);
    stop(1);
  });
  children.push(child);
}
process.on('SIGINT', () => stop());
process.on('SIGTERM', () => stop());

// Values set here win over anything in a local .env.
start('coordinator', ['--import', 'tsx', 'services/api/src/server.ts'], {
  cwd: ROOT,
  env: {
    ...process.env,
    HOST,
    PORT: String(API_PORT),
    STORE_FILE: STORE,
    STORE_SECRET: 'demo-only-made-up-data',
    FIXTURES_PATH: resolve(ROOT, 'fixtures/seed.json'),
    PASS_PROOF_CHAIN: 'local',
    PASS_PROOF_WORKER_MS: '3000',
    SMS_PROVIDER: 'mock',
    RESET_CODE: '',
    PUBLIC_ORIGIN: '',
  },
});
start('app', [vite, '--host', HOST, '--port', String(WEB_PORT), '--strictPort'], {
  cwd: resolve(ROOT, 'apps/web'),
  env: { ...process.env, API_URL: `http://${HOST}:${API_PORT}` },
});

async function waitFor(url) {
  for (let i = 0; i < 120; i++) {
    try {
      if ((await fetch(url)).ok) return;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  console.error(`\n${url} did not answer within a minute.`);
  stop(1);
}

console.log('Starting ProofPath...');
await waitFor(`http://${HOST}:${WEB_PORT}/api/health`);
const link = (name) => `http://${name}.localhost:${WEB_PORT}`;
console.log(`
ProofPath is running, with made-up data.

Open each person in their own tab, in Chrome, Edge or Firefox:

  Parent         ${link('parent')}
  Driver         ${link('driver')}
  School gate    ${link('gate')}
  Safeguarding   ${link('safeguarding')}
  Collector      ${link('collector')}

Each address keeps its own account, as if it were a separate phone.
The README shows how to do a handover. Press Ctrl+C to stop.
`);
