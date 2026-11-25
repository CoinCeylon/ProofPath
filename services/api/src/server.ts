import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { buildApp } from './app.js';

const rootEnvPath = resolve(import.meta.dirname, '../../../.env');
if (existsSync(rootEnvPath)) {
  process.loadEnvFile(rootEnvPath);
}

const port = Number(process.env.PORT ?? 8787);
const host = process.env.HOST ?? '127.0.0.1';
const storeFilePath = process.env.STORE_FILE ?? resolve(import.meta.dirname, '../trip-store.enc.db');

const app = buildApp({
  logger: true,
  storeFilePath,
  storeSecret: process.env.STORE_SECRET,
  fixturesPath: process.env.FIXTURES_PATH,
});

try {
  await app.listen({ port, host });
} catch (err) {
  app.log.error(err);
  process.exit(1);
}