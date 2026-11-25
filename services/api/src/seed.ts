import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Holder, Phase, Role } from '@proofpath/protocol';

export interface School {
  id: string;
  name: string;
}

export interface Van {
  id: string;
  label: string;
  operatorId: string;
  driverId: string;
  schoolIds: string[];
}

export interface Actor {
  id: string;
  role: Role;
  displayName: string;
  schoolId?: string | undefined;
  vanId?: string | undefined;
  publicKeyHex?: string | undefined;
}

export interface Rider {
  id: string;
  saltedRef: string;
  displayName: string;
  grade: string;
  schoolId: string;
  guardianIds: string[];
  currentHolder: Holder;
  planVersion: number;
  expectedStages: Phase[];
  lastReceiptHash: string | null;
}

export interface Trip {
  id: string;
  date: string;
  vanId: string;
  vanLabel: string;
  driverId: string;
  schoolIds: string[];
  salt: string;
  status: 'open' | 'closed';
  riders: Rider[];
}

export interface StoreState {
  schools: School[];
  vans: Van[];
  actors: Actor[];
  trips: Trip[];
}

export const DEFAULT_SEED: StoreState = {
  schools: [
    { id: 'school-a', name: 'Demo Primary School A' },
    { id: 'school-b', name: 'Demo College B' },
  ],
  vans: [
    {
      id: 'van-1',
      label: 'Van 01 (Demo Route)',
      operatorId: 'operator-1',
      driverId: 'driver-1',
      schoolIds: ['school-a', 'school-b'],
    },
  ],
  actors: [
    { id: 'guardian-1', role: 'guardian', displayName: 'Test Guardian 1' },
    { id: 'guardian-2', role: 'guardian', displayName: 'Test Guardian 2' },
    { id: 'driver-1', role: 'driver', displayName: 'Test Driver 1', vanId: 'van-1' },
    { id: 'gate-a', role: 'gate_staff', displayName: 'Gate Staff A', schoolId: 'school-a' },
    { id: 'gate-b', role: 'gate_staff', displayName: 'Gate Staff B', schoolId: 'school-b' },
    { id: 'collector-1', role: 'collector', displayName: 'Test Collector 1' },
    { id: 'reviewer-1', role: 'reviewer', displayName: 'Safeguarding Reviewer', schoolId: 'school-a' },
  ],
  trips: [
    {
      id: 'trip-demo-1',
      date: '2026-11-26',
      vanId: 'van-1',
      vanLabel: 'Van 01 (Demo Route)',
      driverId: 'driver-1',
      schoolIds: ['school-a', 'school-b'],
      salt: 'demo-trip-salt-v0',
      status: 'open',
      riders: [
        {
          id: 'child-1',
          saltedRef: 'ref-child-1-demo',
          displayName: 'Test Child 1',
          grade: 'Grade 4A',
          schoolId: 'school-a',
          guardianIds: ['guardian-1'],
          currentHolder: 'guardian',
          planVersion: 1,
          expectedStages: ['H1', 'H2', 'H3', 'H4'],
          lastReceiptHash: null,
        },
        {
          id: 'child-2',
          saltedRef: 'ref-child-2-demo',
          displayName: 'Test Child 2',
          grade: 'Grade 2B',
          schoolId: 'school-a',
          guardianIds: ['guardian-1'],
          currentHolder: 'guardian',
          planVersion: 1,
          expectedStages: ['H1', 'H2', 'H3', 'H4'],
          lastReceiptHash: null,
        },
        {
          id: 'child-3',
          saltedRef: 'ref-child-3-demo',
          displayName: 'Test Child 3',
          grade: 'Grade 6A',
          schoolId: 'school-b',
          guardianIds: ['guardian-2'],
          currentHolder: 'guardian',
          planVersion: 1,
          expectedStages: ['H1', 'H2', 'H3', 'H4'],
          lastReceiptHash: null,
        },
        {
          id: 'child-4',
          saltedRef: 'ref-child-4-demo',
          displayName: 'Test Child 4',
          grade: 'Grade 7C',
          schoolId: 'school-b',
          guardianIds: ['guardian-2'],
          currentHolder: 'guardian',
          planVersion: 1,
          expectedStages: ['H1', 'H2', 'H3', 'H4'],
          lastReceiptHash: null,
        },
      ],
    },
  ],
};

function isValidStoreState(value: unknown): value is StoreState {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<StoreState>;
  return (
    Array.isArray(candidate.schools) &&
    Array.isArray(candidate.vans) &&
    Array.isArray(candidate.actors) &&
    Array.isArray(candidate.trips)
  );
}

export function loadSeedDataset(fixturesPath?: string): StoreState {
  const file = fixturesPath ?? resolve(import.meta.dirname, '../../../fixtures/seed.json');
  if (existsSync(file)) {
    const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'));
    if (!isValidStoreState(parsed)) {
      throw new Error(`Invalid seed fixture format in ${file}`);
    }
    return structuredClone(parsed);
  }
  return structuredClone(DEFAULT_SEED);
}