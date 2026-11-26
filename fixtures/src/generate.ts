import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { buildAll, serialize } from './build.js';

// Writes every fixture file into fixtures/. Run with `npm run fixtures`.
const outDir = resolve(import.meta.dirname, '..');

for (const [name, value] of Object.entries(buildAll())) {
  writeFileSync(resolve(outDir, name), serialize(value), 'utf8');
  console.log(`wrote fixtures/${name}`);
}
