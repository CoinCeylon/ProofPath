import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { childRef } from '@proofpath/protocol';

// A fresh dated trip for a walkthrough run or the demo day (docs/walkthrough-29nov.md).
//
//   node --import tsx staging/dated-seed.ts                  today, run 1
//   node --import tsx staging/dated-seed.ts 2026-12-13       that day, run 1
//   node --import tsx staging/dated-seed.ts 2026-12-13 2     that day, run 2 (a reset)
//
// It copies fixtures/seed.json with its one trip renamed trip-YYYYMMDD-N, dated
// that day, with a fresh 32-byte salt and each child's reference recomputed from
// it. A trip can be sealed on Cardano only once, so every run gets its own trip
// and trip-demo-1 is never used up. The copy and its store live in
// ~/.proofpath-staging, outside the repo, so staging/start.ps1 still sees a
// clean revision. It prints the two .env lines that point the coordinator at
// them; a new store file is empty, so the coordinator seeds it from the copy.

const ROOT = resolve(import.meta.dirname, '..');
const OUT_DIR = join(homedir(), '.proofpath-staging');

function localToday(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

const [dateArg, runArg] = process.argv.slice(2);
const date = dateArg ?? localToday();
const run = Number(runArg ?? '1');
if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`))) {
  throw new Error(`the date must look like 2026-12-13, not ${date}`);
}
if (!Number.isInteger(run) || run < 1) throw new Error(`the run number must be 1 or more, not ${runArg}`);

interface SeedRider {
  id: string;
  saltedRef: string;
}
interface SeedTrip {
  id: string;
  date: string;
  salt: string;
  status: string;
  riders: SeedRider[];
}
const seed = JSON.parse(readFileSync(resolve(ROOT, 'fixtures/seed.json'), 'utf8')) as { _note?: string; trips: SeedTrip[] };
if (seed.trips.length !== 1) throw new Error(`fixtures/seed.json has ${seed.trips.length} trips; this expects exactly one`);

const trip = seed.trips[0]!;
const tripId = `trip-${date.replaceAll('-', '')}-${run}`;
const seedFile = join(OUT_DIR, `seed-${tripId}.json`);
const storeFile = join(OUT_DIR, `store-${tripId}.enc.db`);
if (existsSync(seedFile) || existsSync(storeFile)) {
  throw new Error(`${tripId} already exists in ${OUT_DIR}: use the next run number for a fresh trip`);
}

const salt = randomBytes(32).toString('hex');
trip.id = tripId;
trip.date = date;
trip.salt = salt;
trip.status = 'open';
for (const rider of trip.riders) rider.saltedRef = childRef(salt, rider.id);
seed._note = `TEST DATA ONLY. A dated copy of fixtures/seed.json made by staging/dated-seed.ts for ${tripId}.`;

mkdirSync(OUT_DIR, { recursive: true });
writeFileSync(seedFile, `${JSON.stringify(seed, null, 2)}\n`);

// Forward slashes work for Node on Windows and need no escaping in .env.
const slash = (p: string) => p.replaceAll('\\', '/');
console.log(`made ${tripId} (salt and child references fresh) in ${slash(OUT_DIR)}`);
console.log('put these two lines in .env, replacing any earlier FIXTURES_PATH and STORE_FILE, then restart staging:');
console.log(`FIXTURES_PATH=${slash(seedFile)}`);
console.log(`STORE_FILE=${slash(storeFile)}`);