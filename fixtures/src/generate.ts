import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { AIKEN_REGISTRY_FIXTURE, AIKEN_SEAL_FIXTURE, buildAikenRegistryFixture, buildAikenSealFixture, buildAll, serialize } from './build.js';

// Writes every fixture file into fixtures/. Run with `npm run fixtures`.
const outDir = resolve(import.meta.dirname, '..');

for (const [name, value] of Object.entries(buildAll())) {
  writeFileSync(resolve(outDir, name), serialize(value), 'utf8');
  console.log(`wrote fixtures/${name}`);
}

writeFileSync(resolve(outDir, '..', AIKEN_REGISTRY_FIXTURE), buildAikenRegistryFixture(), 'utf8');
console.log(`wrote ${AIKEN_REGISTRY_FIXTURE}`);

writeFileSync(resolve(outDir, '..', AIKEN_SEAL_FIXTURE), buildAikenSealFixture(), 'utf8');
console.log(`wrote ${AIKEN_SEAL_FIXTURE}`);
