import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type {
  AppliedAction,
  Attestation,
  EventKind,
  GateEvidence,
  Holder,
  Phase,
  Registry,
  ReleaseStatement,
  Role,
  SealOutcome,
  SignedDayManifest,
  StopEvidence,
  TripDayEvidence,
} from '@proofpath/protocol';

// ============================================================================
// Core Coordinator Store & Seed Types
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
  /** Outbound SMS phone number for critical Tier 2 alerts. */
  phone?: string | undefined;
  /** Escalation next-contact phone number for Tier 3 unacknowledged alerts. */
  nextContactPhone?: string | undefined;
}

/** Optional guardian-approved collector binding on a child's trip plan. */
export interface CollectorAuthorization {
  collectorActorId: string;
  collectorKeyHex: string;
  stopId: string;
  authorizedByActorId: string;
  authorizedAt: string;
}

export type PlanChangeKind =
  | 'gate_pickup'
  | 'home_collector'
  | 'direct_dropoff'
  | 'self_release'
  | 'confirmed_absence'
  | 'schedule_edit';

export type PassLocation = 'school_gate' | 'home_stop';

export type PassLifecycleStatus =
  | 'awaiting_guardian_approval'
  | 'pending'
  | 'ready'
  | 'stale'
  | 'used';

export interface SelfReleasePermission {
  planVersion: number;
  guardianActorId: string;
  guardianKeyHex: string;
  signatureHex: string;
  signedAt: string;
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
  /** Most recent signed plan change kind applied to this rider. */
  planChangeKind?: PlanChangeKind | undefined;
  /** Explicit guardian-signed self-release permission for the current planVersion. */
  selfReleasePermission?: SelfReleasePermission | undefined;
}

export interface Trip {
  id: string;
  date: string;
  vanId: string;
  vanLabel: string;
  driverId: string;
  /** Credentialed substitute drivers who have taken over custody on this trip via driver_transfer. */
  substituteDriverIds?: string[] | undefined;
  schoolIds: string[];
  salt: string;
  status: 'open' | 'closed';
  closedAt?: string | undefined;
  closedByDriverKeyHex?: string | undefined;
  closeSignatureHex?: string | undefined;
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
  /** Set on ephemeral collector pass keys so they are revoked when the pass is used or goes stale. */
  boundPassId?: string | undefined;
  status: 'active' | 'disabled' | 'revoked';
  enrolledAt: string;
  expiresAtMs?: number | undefined;
  disabledAt?: string | undefined;
  replacedByKeyHex?: string | undefined;
}

/** Append-only record of a verified stop handover (H1, H4, gate_pickup, direct_dropoff, driver_transfer, or sms_otp fallback). */
export interface CommittedStopRecord {
  receipt: string;
  tripId: string;
  event: EventKind;
  stopId: string;
  planVersion: number;
  givingActorId: string | null;
  receivingActorId: string | null;
  attestation?: Attestation | undefined;
  committedAt: string;
  evidence: StopEvidence;
  updatedRiders: {
    riderId: string;
    childRef: string;
    currentHolder: Holder;
    lastReceiptHash: string;
  }[];
}

/** Append-only record of a driver-signed self-release executed under guardian-signed permission. */
export interface CommittedReleaseRecord {
  receipt: string;
  tripId: string;
  stopId: string;
  planVersion: number;
  driverActorId: string | null;
  driverKeyHex: string;
  committedAt: string;
  statement: ReleaseStatement;
  driverSignature: string;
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
  givingActorId?: string | null | undefined;
  receivingActorId: string | null;
  giverKey?: string | undefined;
  receiverKey?: string | undefined;
  giverObservedRoot?: string | undefined;
  receiverObservedRoot?: string | undefined;
  planVersion: number;
  createdAt: string;
}

/** Offline-queued stop handover buffered until its required prior parent receipt(s) commit. */
export interface PendingStopParent {
  id: string;
  tripId: string;
  nonce: string;
  event: EventKind;
  stopId: string;
  planVersion: number;
  requiredParents: {
    riderId: string;
    childRef: string;
    requiredParentReceipt: string;
  }[];
  evidence: StopEvidence;
  createdAt: string;
}

/** Offline-queued self-release buffered until its required prior parent receipt(s) commit. */
export interface PendingReleaseParent {
  id: string;
  tripId: string;
  stopId: string;
  planVersion: number;
  requiredParents: {
    riderId: string;
    childRef: string;
    requiredParentReceipt: string;
  }[];
  statement: ReleaseStatement;
  driverSignature: string;
  createdAt: string;
}

/** Single-use guardian OTP challenge for weak `sms_otp` stop handover fallback (stores SHA-256 hash only). */
export interface SmsOtpChallengeRecord {
  challengeId: string;
  tripId: string;
  event: 'H1' | 'H4';
  stopId: string;
  planVersion: number;
  riderIds: string[];
  driverActorId: string;
  driverKeyHex: string;
  guardianActorId: string;
  otpHash: string;
  attempts: number;
  maxAttempts: number;
  expiresAtMs: number;
  used: boolean;
  createdAt: string;
  confirmedAt?: string | undefined;
  receiptHash?: string | undefined;
}

/** Persisted coordinator-signed day manifest and per-trip evidence exported for the Cardano relayer. */
export interface StoredDayManifest {
  vanId: string;
  dayStart: number;
  cutoff: number;
  issuedAt: number;
  manifestDigest: string;
  signed: SignedDayManifest;
  evidence: TripDayEvidence[];
  createdAt: string;
}

/** Recorded Cardano + Midnight end-of-day seal receipts for a trip. */
export interface StoredTripSealRecord {
  tripId: string;
  vanId: string;
  tripRef: string;
  outcome: SealOutcome;
  faults: ('missing_required' | 'mismatch')[];
  receiptsRoot: string;
  manifestDigest: string;
  cardanoTxHash: string;
  cardanoPolicyId?: string | undefined;
  cardanoAddress?: string | undefined;
  cardanoUnit?: string | undefined;
  midnightContractAddress?: string | undefined;
  midnightIssueTxIds: string[];
  midnightSpendTxIds: string[];
  recordedByActorId: string;
  recordedAt: string;
}

/** Append-only reviewer-signed resolution attached to a safeguarding case (Invariant I6). */
export interface CaseResolutionRecord {
  resolutionId: string;
  caseId: string;
  tripId: string;
  schoolId: string;
  riderId: string | null;
  resolvedHolder: Holder;
  resolutionSummary: string;
  reviewerActorId: string;
  reviewerKeyHex: string;
  reviewerSignatureHex: string;
  visibleToGuardian: true;
  resolvedAt: string;
  recordedAt: string;
}

/** Append-only signed plan edit record. */
export interface PlanEditRecord {
  id: string;
  tripId: string;
  riderIds: string[];
  fromVersion: number;
  toVersion: number;
  changeKind: PlanChangeKind;
  stopId?: string | undefined;
  collectorActorId?: string | undefined;
  collectorKeyHex?: string | undefined;
  note?: string | undefined;
  signedByActorId: string;
  signerRole: Role;
  signerPublicKeyHex: string;
  signatureHex: string;
  /** Canonical BLAKE2b-256 digest of the signed plan edit payload, used in `planEditsRoot`. */
  digest?: string | undefined;
  signedAt: string;
  recordedAt: string;
}

/** Web Push subscription registered by an actor's PWA. */
export interface PushSubscriptionRecord {
  id: string;
  actorId: string;
  role: Role;
  endpoint: string;
  p256dh: string;
  auth: string;
  deviceLabel?: string | undefined;
  createdAt: string;
  updatedAt: string;
}

/** Per-recipient hashed single-use SMS acknowledgement token (never exposed in API reads). */
export interface AlertAckTokenRecord {
  recipientActorId: string;
  tokenHash: string;
  expiresAtMs: number;
  used: boolean;
}

/** Recorded delivery attempt for a routine, critical or escalated alert. */
export interface AlertDeliveryRecord {
  id: string;
  channel: 'web_push' | 'sms' | 'duty_alarm' | 'simulated_call';
  recipientActorId: string;
  destination?: string | undefined;
  urgency: 'normal' | 'high';
  ttlSeconds?: number | undefined;
  status: 'pending' | 'sent' | 'failed' | 'simulated' | 'skipped' | 'acknowledged';
  mode: 'live' | 'mock';
  sentAt: string;
  updatedAt?: string | undefined;
  error?: string | undefined;
  note?: string | undefined;
}

/** Tier 1 (routine), Tier 2 (critical) or Tier 3 (escalated) custody alert. */
export interface CustodyAlert {
  id: string;
  tripId: string;
  schoolIds: string[];
  riderIds: string[];
  tier: 1 | 2 | 3;
  kind:
    | 'routine_handover'
    | 'missed_window'
    | 'gate_mismatch'
    | 'parent_conflict'
    | 'sweep_failure'
    | 'substitute_driver'
    | 'clock_skew';
  event?: EventKind | undefined;
  status: 'delivered' | 'open' | 'acknowledged' | 'escalated';
  dutyAlarm: boolean;
  summary: string;
  caseId?: string | undefined;
  targetActorIds: string[];
  ackEligibleActorIds?: string[] | undefined;
  holderActorIds?: string[] | undefined;
  expectedReceiverActorIds?: string[] | undefined;
  guardianActorIds: string[];
  /** Internal SHA-256 hashes of per-recipient SMS ack tokens; stripped from all API responses. */
  ackTokens?: AlertAckTokenRecord[] | undefined;
  ackUsed?: boolean | undefined;
  acknowledgedAt?: string | undefined;
  acknowledgedBy?: string | undefined;
  acknowledgedChannel?: 'in_app' | 'sms_link' | 'case_resolution' | undefined;
  escalationDueAtMs?: number | undefined;
  escalationCancelled?: boolean | undefined;
  escalatedAt?: string | undefined;
  nextContactPhone?: string | undefined;
  deliveries: AlertDeliveryRecord[];
  createdAt: string;
}

/** Server-side watchdog window monitoring an expected handover deadline. */
export interface WatchdogWindow {
  id: string;
  tripId: string;
  phase: Phase;
  schoolId?: string | undefined;
  deadlineAtMs: number;
  nextContactPhone?: string | undefined;
  triggered: boolean;
}

/** Single-use collector invite created by a guardian (delivered as a URL fragment). */
export interface CollectorInvite {
  token: string;
  tripId: string;
  riderIds: string[];
  location: PassLocation;
  stopId: string;
  collectorName: string;
  collectorActorId: string;
  createdByGuardianId: string;
  createdAt: string;
  expiresAtMs: number;
  status: 'open' | 'claimed' | 'expired';
  claimedAt?: string | undefined;
  claimedPassId?: string | undefined;
}

/** Bound one-time collector pass lifecycle record. */
export interface CollectorPassRecord {
  passId: string;
  /** Canonical collectorBindingDigest matching PassProofService when planVersion is assigned. */
  proofPassId?: string | undefined;
  inviteToken: string;
  tripId: string;
  riderIds: string[];
  location: PassLocation;
  stopId: string;
  planVersion: number;
  collectorActorId: string;
  collectorName: string;
  collectorKeyHex: string;
  collectorKeyFingerprint: string;
  passCommitmentHex: string;
  guardianActorId: string;
  guardianKeyHex?: string | undefined;
  guardianSignatureHex?: string | undefined;
  collectorBindingSignature?: string | undefined;
  guardianBindingSignature?: string | undefined;
  status: PassLifecycleStatus;
  tagHex?: string | undefined;
  proofHash?: string | undefined;
  redeemedReceipt?: string | undefined;
  redeemedNonce?: string | undefined;
  createdAt: string;
  approvedAt?: string | undefined;
  readyAt?: string | undefined;
  usedAt?: string | undefined;
}

/** Prepared Midnight one-time tag spend job queued atomically upon signed pickup. */
export interface PreparedSpendJob {
  jobId: string;
  idempotencyKey: string;
  passId: string;
  proofPassId?: string | undefined;
  tripId: string;
  planVersion: number;
  tagHex: string;
  pickupReceiptHash: string;
  status: 'queued' | 'submitted' | 'confirmed' | 'failed';
  txHash?: string | undefined;
  lastError?: string | undefined;
  queuedAt: string;
}

/** Safeguard discrepancy / conflict case opened automatically or from mismatched witness claims. */
export interface CustodyCase {
  id: string;
  tripId: string;
  schoolId: string;
  riderId: string | null;
  childRef: string | null;
  phase: EventKind;
  kind: 'gate_mismatch' | 'parent_conflict' | 'claim_dispute' | 'sweep_blocked' | 'clock_skew';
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
  resolution?: CaseResolutionRecord | undefined;
}

/** Append-only audit record of a rejected handover, gate claim, pass redemption, self-release, sync item, or blocked route close. */
export interface RejectedEventRecord {
  id: string;
  tripId: string | null;
  source:
    | 'handover'
    | 'gate_claim'
    | 'pass_redeem'
    | 'sync'
    | 'self_release'
    | 'sms_fallback'
    | 'route_close';
  event: EventKind | 'route_close' | 'unknown';
  actorId: string | null;
  error: string;
  message: string;
  statusCode: number;
  riderIds: string[];
  schoolIds: string[];
  receiptHash?: string | undefined;
  recordedAt: string;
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
  releaseEvents?: CommittedReleaseRecord[] | undefined;
  gateClaims?: CommittedGateRecord[] | undefined;
  pendingGateParents?: PendingGateParent[] | undefined;
  pendingStopParents?: PendingStopParent[] | undefined;
  pendingReleaseParents?: PendingReleaseParent[] | undefined;
  smsOtpChallenges?: SmsOtpChallengeRecord[] | undefined;
  dayManifests?: StoredDayManifest[] | undefined;
  tripSeals?: StoredTripSealRecord[] | undefined;
  cases?: CustodyCase[] | undefined;
  rejectedEvents?: RejectedEventRecord[] | undefined;
  caseResolutions?: CaseResolutionRecord[] | undefined;
  planEdits?: PlanEditRecord[] | undefined;
  pushSubscriptions?: PushSubscriptionRecord[] | undefined;
  alerts?: CustodyAlert[] | undefined;
  watchdogWindows?: WatchdogWindow[] | undefined;
  collectorInvites?: CollectorInvite[] | undefined;
  collectorPasses?: CollectorPassRecord[] | undefined;
  usedPassTags?: string[] | undefined;
  preparedSpends?: PreparedSpendJob[] | undefined;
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
