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

// The store is made here, not inside buildApp, so the pass proof service can check guardian keys against it.
const store = new TripStore({ filePath: storeFilePath, secret: process.env.STORE_SECRET });
const proofs = await attachPassProofs(store, process.env, (message) => console.log(message));

const app = buildApp({
  logger: true,
  store,
  fixturesPath: process.env.FIXTURES_PATH,
  passProofs: proofs?.port,
});
app.addHook('onClose', async () => {
  await proofs?.stop();
});

try {
  await app.listen({ port, host });
} catch (err) {
  app.log.error(err);
  process.exit(1);
}
