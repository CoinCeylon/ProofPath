import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type {
  AppliedAction,
  EventKind,
  GateEvidence,
  Holder,
  Phase,
  Registry,
  Role,
  StopEvidence,
} from '@proofpath/protocol';

// ============================================================================
// Core Coordinator Store & Seed Types (25 Nov + 26 Nov Custody & Registry)
// ============================================================================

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

/** Optional guardian-approved collector binding on a child's trip plan. */
export interface CollectorAuthorization {
  collectorActorId: string;
  collectorKeyHex: string;
  stopId: string;
  authorizedByActorId: string;
  authorizedAt: string;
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
  /** Event kind that produced `lastReceiptHash`, used to enforce EVENT_RULES parent transitions. */
  lastEventKind?: EventKind | undefined;
  /** Specific actor ID who last received custody (e.g. driver-1, gate-a, guardian-1, collector-1). */
  lastHolderActorId?: string | undefined;
  /** Active collector designation for the current planVersion, if any. */
  authorizedCollector?: CollectorAuthorization | undefined;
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

/** Coordinator record of an enrolled, replaced, or revoked Ed25519 device signing key. */
export interface EnrolledDeviceKey {
  keyId: string;
  actorId: string;
  role: Role;
  publicKeyHex: string;
  deviceLabel: string;
  issuerId?: string | undefined;
  status: 'active' | 'disabled' | 'revoked';
  enrolledAt: string;
  expiresAtMs?: number | undefined;
  disabledAt?: string | undefined;
  replacedByKeyHex?: string | undefined;
}

/** Append-only record of a verified two-witness stop handover (H1, H4, gate_pickup, etc.). */
export interface CommittedStopRecord {
  receipt: string;
  tripId: string;
  event: EventKind;
  stopId: string;
  planVersion: number;
  givingActorId: string | null;
  receivingActorId: string | null;
  committedAt: string;
  evidence: StopEvidence;
  updatedRiders: {
    riderId: string;
    childRef: string;
    currentHolder: Holder;
    lastReceiptHash: string;
  }[];
}

/** Append-only record of a verified gate batch claim (H2 school arrival or H3 afternoon boarding). */
export interface CommittedGateRecord {
  claimId: string;
  receipt: string;
  tripId: string;
  schoolId: string;
  phase: 'H2' | 'H3';
  batchId: string;
  planVersion: number;
  givingActorId: string | null;
  receivingActorId: string | null;
  rootsMatch: boolean;
  matchedRiderIds: string[];
  observedBothRiderIds: string[];
  pendingParentRiderIds: string[];
  conflictRiderIds: string[];
  mismatchRiderIds: string[];
  riderReceipts: Record<string, string>;
  caseIds: string[];
  committedAt: string;
  evidence: GateEvidence;
}

/** Rider observed by both sides at a gate whose prior receipt has not yet synced to the coordinator. */
export interface PendingGateParent {
  tripId: string;
  schoolId: string;
  phase: 'H2' | 'H3';
  batchId: string;
  gateReceipt: string;
  riderId: string;
  childRef: string;
  requiredParentReceipt: string;
  riderReceiptOnCommit: string;
  targetHolder: Holder;
  receivingActorId: string | null;
  planVersion: number;
  createdAt: string;
}

/** Safeguard discrepancy / conflict case opened automatically or from mismatched witness claims. */
export interface CustodyCase {
  id: string;
  tripId: string;
  schoolId: string;
  riderId: string | null;
  childRef: string | null;
  phase: EventKind;
  kind: 'gate_mismatch' | 'parent_conflict' | 'claim_dispute';
  status: 'open' | 'resolved';
  observedBy?: 'giver' | 'receiver' | 'both' | undefined;
  batchReceipt: string;
  giverKey: string;
  giverActorId: string | null;
  giverObservedRoot?: string | undefined;
  receiverKey: string;
  receiverActorId: string | null;
  receiverObservedRoot?: string | undefined;
  claimedParentReceipt?: string | undefined;
  currentRiderReceipt?: string | null | undefined;
  summary: string;
  createdAt: string;
}

export interface StoreState {
  schools: School[];
  vans: Van[];
  actors: Actor[];
  trips: Trip[];
  registry?: Registry | undefined;
  registryHolders?: Record<string, string> | undefined;
  registryHistory?: AppliedAction[] | undefined;
  enrolledKeys?: EnrolledDeviceKey[] | undefined;
  stopEvents?: CommittedStopRecord[] | undefined;
  gateClaims?: CommittedGateRecord[] | undefined;
  pendingGateParents?: PendingGateParent[] | undefined;
  cases?: CustodyCase[] | undefined;
  usedNonces?: string[] | undefined;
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

export const DEFAULT_REGISTRY: Registry = {
  issuers: [
    { id: 'operator-1', kind: 'operator', publicKey: 'be'.repeat(32) },
    { id: 'school-a', kind: 'school', publicKey: '96'.repeat(32) },
    { id: 'school-b', kind: 'school', publicKey: '1a'.repeat(32) },
  ],
  credentials: [],
  approvals: [
    { schoolId: 'school-a', operatorId: 'operator-1', approvedAt: 1795593600000 },
    { schoolId: 'school-b', operatorId: 'operator-1', approvedAt: 1795593900000 },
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

export interface LoadedRegistryFixture {
  registry: Registry;
  holders: Record<string, string>;
}

/** Loads the shared credential registry (`fixtures/registry.json`) for driver and gate-staff checks. */
export function loadRegistryDataset(registryFixturePath?: string): LoadedRegistryFixture {
  const file = registryFixturePath ?? resolve(import.meta.dirname, '../../../fixtures/registry.json');
  if (existsSync(file)) {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as {
      registry?: Registry;
      holders?: Record<string, string>;
    };
    if (parsed && parsed.registry && Array.isArray(parsed.registry.issuers)) {
      return {
        registry: structuredClone(parsed.registry),
        holders: structuredClone(parsed.holders ?? {}),
      };
    }
  }
  return {
    registry: structuredClone(DEFAULT_REGISTRY),
    holders: {},
  };
}