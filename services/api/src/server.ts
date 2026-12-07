import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { buildApp } from './app.js';
import { attachPassProofs } from './pass-proofs.js';
import { TripStore } from './store.js';

const rootEnvPath = resolve(import.meta.dirname, '../../../.env');
if (existsSync(rootEnvPath)) {
  process.loadEnvFile(rootEnvPath);
}

const port = Number(process.env.PORT ?? 8787);
const host = process.env.HOST ?? '127.0.0.1';
const storeFilePath = process.env.STORE_FILE ?? resolve(import.meta.dirname, '../trip-store.enc.db');
// The built PWA (npm run build), served on this origin with its chain reader when it's there.
const webDist = process.env.WEB_DIST ?? resolve(import.meta.dirname, '../../../apps/web/dist');
const web = existsSync(resolve(webDist, 'index.html')) ? { distPath: webDist } : undefined;

// The store is made here, not inside buildApp, so the pass proof service can check guardian keys against it.
const store = new TripStore({ filePath: storeFilePath, secret: process.env.STORE_SECRET });
const proofs = await attachPassProofs(store, process.env, (message) => console.log(message));

const app = buildApp({
  logger: true,
  store,
  fixturesPath: process.env.FIXTURES_PATH,
  passProofs: proofs?.port,
  web,
});
if (!web) console.log(`No built web app at ${webDist}: serving the API only (run npm run build to serve the app too)`);
app.addHook('onClose', async () => {
  await proofs?.stop();
});

try {
  await app.listen({ port, host });
} catch (err) {
  app.log.error(err);
  process.exit(1);
}
