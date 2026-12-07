import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import {
  ACTION_MAX_AGE_MS,
  applyRegistryAction,
  checkGateKeys,
  checkGatePair,
  checkStopKeys,
  CLOCK_SKEW_MS,
  EVENT_RULES,
  fromHex,
  holderAfter,
  KEY_LEN,
  REGISTRY_ROLES,
  registryActionId,
  verifyGateEvidence,
  verifyRegistryAction,
  verifyStopEvidence,
  type EventKind,
  type GateEvidence,
  type GateOffer,
  type GateReturn,
  type Holder,
  type Phase,
  type Registry,
  type RegistryRole,
  type Role,
  type SignedRegistryAction,
  type StopEvidence,
} from '@proofpath/protocol';
import {
  DEFAULT_REGISTRY,
  loadRegistryDataset,
  type Actor,
  type AlertAckTokenRecord,
  type AlertDeliveryRecord,
  type CaseResolutionRecord,
  type CollectorAuthorization,
  type CollectorInvite,
  type CollectorPassRecord,
  type CommittedGateRecord,
  type CommittedReleaseRecord,
  type CommittedStopRecord,
  type CustodyAlert,
  type CustodyCase,
  type EnrolledDeviceKey,
  type LoadedRegistryFixture,
  type PassLifecycleStatus,
  type PassLocation,
  type PendingGateParent,
  type PendingReleaseParent,
  type PendingStopParent,
  type PlanChangeKind,
  type PlanEditRecord,
  type PreparedSpendJob,
  type PushSubscriptionRecord,
  type RejectedEventRecord,
  type Rider,
  type School,
  type SelfReleasePermission,
  type SmsOtpChallengeRecord,
  type StoredDayManifest,
  type StoredTripSealRecord,
  type StoreState,
  type Trip,
  type Van,
  type WatchdogWindow,
} from './seed.js';

export type {
  Actor,
  AlertAckTokenRecord,
  AlertDeliveryRecord,
  CaseResolutionRecord,
  CollectorAuthorization,
  CollectorInvite,
  CollectorPassRecord,
  CommittedGateRecord,
  CommittedReleaseRecord,
  CommittedStopRecord,
  CustodyAlert,
  CustodyCase,
  EnrolledDeviceKey,
  PassLifecycleStatus,
  PassLocation,
  PendingGateParent,
  PendingReleaseParent,
  PendingStopParent,
  PlanChangeKind,
  PlanEditRecord,
  PreparedSpendJob,
  PushSubscriptionRecord,
  RejectedEventRecord,
  Rider,
  School,
  SelfReleasePermission,
  SmsOtpChallengeRecord,
  StoredDayManifest,
  StoredTripSealRecord,
  StoreState,
  Trip,
  Van,
  WatchdogWindow,
} from './seed.js';

export interface PublicTripMeta {
  id: string;
  date: string;
  vanId: string;
  vanLabel: string;
  driverId: string;
  substituteDriverIds?: string[] | undefined;
  schoolIds: string[];
  status: 'open' | 'closed';
}

export interface ScopedTripSummary extends PublicTripMeta {
  riderCount: number;
}

export interface ScopedRoster {
  trip: PublicTripMeta;
  schools: School[];
  riders: Rider[];
}

/** Witness account entry shown in child plan & timeline reads. */
export interface WitnessAccountEntry {
  kind: 'stop' | 'gate' | 'release';
  event: EventKind;
  receiptHash: string;
  riderReceiptHash: string;
  giverRole: Role;
  giverKey: string;
  giverActorId: string | null;
  receiverRole: Role | null;
  receiverKey: string | null;
  receiverActorId: string | null;
  capturedAt: string;
  committedAt: string;
  attestation: string;
}

/** Per-child plan, custody state, witness accounts and active exceptions. */
export interface ChildPlanRead {
  riderId: string;
  saltedRef: string;
  displayName: string;
  grade: string;
  schoolId: string;
  guardianIds: string[];
  planVersion: number;
  expectedStages: Phase[];
  currentHolder: Holder;
  lastReceiptHash: string | null;
  lastEventKind: EventKind | null;
  lastHolderActorId: string | null;
  authorizedCollector: CollectorAuthorization | null;
  witnessAccounts: WitnessAccountEntry[];
  pendingGateBatches: {
    batchId: string;
    phase: 'H2' | 'H3';
    requiredParentReceipt: string;
    targetHolder: Holder;
  }[];
  pendingStopHandovers?: {
    id: string;
    event: EventKind;
    stopId: string;
    requiredParentReceipt: string;
  }[] | undefined;
  openCases: CustodyCase[];
  resolvedCases: CustodyCase[];
  resolutions: CaseResolutionRecord[];
}

export interface CustodyEventHook {
  onStopCommitted?(event: {
    tripId: string;
    event: EventKind;
    riderIds: string[];
    givingActorId: string | null;
    receivingActorId: string | null;
  }): void;
  onGateClaimCommitted?(event: {
    tripId: string;
    schoolId: string;
    phase: 'H2' | 'H3';
    matchedRiderIds: string[];
    mismatchRiderIds: string[];
    conflictRiderIds: string[];
    givingActorId: string | null;
    receivingActorId: string | null;
    caseIds: string[];
  }): void;
  onHookError?(err: unknown): void;
}

export interface StoreErrorResult {
  ok: false;
  statusCode: 400 | 401 | 403 | 404 | 409 | 410 | 422 | 429 | 503;
  error: string;
  message: string;
  details?: Record<string, unknown> | undefined;
}

export interface EnrolDeviceKeyInput {
  actorId: string;
  role: Role;
  publicKeyHex: string;
  deviceLabel: string;
  replacesKeyHex?: string | undefined;
  /** Signed issuer mint action required when minting a new driver or gate_staff key via enrolment. */
  signedAction?: SignedRegistryAction | undefined;
  /** Optional signed issuer burn action when revoking a replaced driver or gate_staff credential. */
  burnReplacedAction?: SignedRegistryAction | undefined;
}

export interface RegistryCredentialView {
  keyId: string;
  actorId: string;
  role: Role;
  issuerId: string;
  operatorId?: string | undefined;
  schoolId?: string | undefined;
  publicKeyHex: string;
  status: 'active' | 'revoked' | 'expired';
  mintedAt: string;
  expiresAt?: string | undefined;
}

export interface RegistrySnapshotView {
  source: 'local';
  issuers: Registry['issuers'];
  approvedOperators: { schoolId: string; operatorId: string; approvedAt: string }[];
  credentials: RegistryCredentialView[];
}

export type CreateCaseInput =
  | {
      kind: 'gate_evidence';
      evidence: GateEvidence;
    }
  | {
      kind: 'gate_qr_pair';
      offer: GateOffer;
      receiverSignature: string;
      ret: GateReturn;
      giverSignature: string;
      riderId?: string | undefined;
    };

interface EncryptedEnvelope {
  version: 1;
  alg: 'aes-256-gcm';
  iv: string;
  tag: string;
  data: string;
}

function deriveKey(secret: string): Buffer {
  return createHash('sha256').update(secret).digest();
}

export function encryptState(state: StoreState, secret: string): string {
  const key = deriveKey(secret);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const plaintext = Buffer.from(JSON.stringify(state), 'utf8');
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const envelope: EncryptedEnvelope = {
    version: 1,
    alg: 'aes-256-gcm',
    iv: iv.toString('hex'),
    tag: cipher.getAuthTag().toString('hex'),
    data: encrypted.toString('hex'),
  };
  return JSON.stringify(envelope);
}

export function decryptState(raw: string, secret: string): StoreState {
  const parsed = JSON.parse(raw) as Partial<EncryptedEnvelope>;
  if (!parsed.iv || !parsed.tag || !parsed.data) {
    throw new Error('Invalid encrypted store format');
  }
  const key = deriveKey(secret);
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(parsed.iv, 'hex'));
  decipher.setAuthTag(Buffer.from(parsed.tag, 'hex'));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(parsed.data, 'hex')),
    decipher.final(),
  ]);
  return JSON.parse(decrypted.toString('utf8')) as StoreState;
}

const EMPTY_STATE: StoreState = {
  schools: [],
  vans: [],
  actors: [],
  trips: [],
  registry: DEFAULT_REGISTRY,
  registryHolders: {},
  registryHistory: [],
  enrolledKeys: [],
  stopEvents: [],
  gateClaims: [],
  pendingGateParents: [],
  cases: [],
  rejectedEvents: [],
  caseResolutions: [],
  planEdits: [],
  pushSubscriptions: [],
  alerts: [],
  watchdogWindows: [],
  collectorInvites: [],
  collectorPasses: [],
  usedPassTags: [],
  preparedSpends: [],
  usedNonces: [],
};

function toPublicTripMeta(trip: Trip): PublicTripMeta {
  return {
    id: trip.id,
    date: trip.date,
    vanId: trip.vanId,
    vanLabel: trip.vanLabel,
    driverId: trip.driverId,
        ...(trip.substituteDriverIds && trip.substituteDriverIds.length > 0
      ? { substituteDriverIds: [...trip.substituteDriverIds] }
      : {}),
    schoolIds: [...trip.schoolIds],
    status: trip.status,
  };
}

function isValidPublicKeyHex(hex: string): boolean {
  if (typeof hex !== 'string' || !/^[0-9a-f]{64}$/.test(hex)) return false;
  try {
    return fromHex(hex, KEY_LEN).length === KEY_LEN;
  } catch {
    return false;
  }
}

const isRegistryRole = (role: Role): role is RegistryRole =>
  (REGISTRY_ROLES as readonly string[]).includes(role);

/** Safely extracts string childRef values from an untrusted/malformed children array without throwing. */
export function extractSafeChildRefs(children: unknown): string[] {
  if (!Array.isArray(children)) return [];
  const refs: string[] = [];
  for (const item of children) {
    if (item && typeof item === 'object' && typeof (item as { childRef?: unknown }).childRef === 'string') {
      refs.push((item as { childRef: string }).childRef);
    }
  }
  return refs;
}

/** Safely extracts a known EventKind (or `'route_close'` / `'unknown'`) from untrusted input. */
export function extractSafeEventKind(value: unknown): RejectedEventRecord['event'] {
  if (value === 'route_close') return 'route_close';
  return typeof value === 'string' && value in EVENT_RULES ? (value as EventKind) : 'unknown';
}

/** Safely extracts a non-empty string (or null) from untrusted input. */
export function extractSafeString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

export class TripStore {
  private state: StoreState;
  private readonly filePath: string | undefined;
  private readonly secret: string;
  private clock: () => number;
  private eventHook: CustodyEventHook | undefined;

  constructor(
    opts: {
      filePath?: string | undefined;
      secret?: string | undefined;
      clock?: (() => number) | undefined;
    } = {},
  ) {
    this.filePath = opts.filePath;
    this.secret = opts.secret ?? process.env.STORE_SECRET ?? 'dev-only-local-secret-change-me';
    this.clock = opts.clock ?? Date.now;
    this.state = this.ensureCollections(this.load());
  }

  /** Registers an observer (e.g. AlertService) notified after custody commits persist. */
  setEventHook(hook: CustodyEventHook | undefined): void {
    this.eventHook = hook;
  }

  /** Returns a defensive snapshot of the encrypted coordinator state for read-only service queries. */
  readState(): StoreState {
    return structuredClone(this.state);
  }

  /** Runs an atomic state mutation and persists the encrypted store on disk. */
  transact<T>(fn: (state: StoreState) => T): T {
    const result = fn(this.state);
    this.save();
    return result;
  }

  /** Verifies that `publicKeyHex` is currently active (not disabled, revoked, or expired) for `(actorId, role)`. */
  isActiveActorKey(actorId: string, role: Role, publicKeyHex: string): boolean {
    if (!isValidPublicKeyHex(publicKeyHex)) return false;
    const now = this.now();
    const enrolled = this.state.enrolledKeys ?? [];
    const matching = enrolled.find(
      (k) => k.actorId === actorId && k.role === role && k.publicKeyHex === publicKeyHex,
    );
    if (matching) {
      if (matching.status !== 'active') return false;
      if (matching.expiresAtMs !== undefined && now >= matching.expiresAtMs) return false;
      return true;
    }
    const actor = this.state.actors.find((a) => a.id === actorId && a.role === role);
    return actor?.publicKeyHex === publicKeyHex && !this.isKeyDisabledOrRevoked(publicKeyHex);
  }

  /** Allows tests to advance the coordinator clock deterministically. */
  setClock(clock: () => number): void {
    this.clock = clock;
  }

  now(): number {
    return this.clock();
  }

  private ensureCollections(s: StoreState): StoreState {
    s.registry ??= structuredClone(DEFAULT_REGISTRY);
    s.registryHolders ??= {};
    s.registryHistory ??= [];
    s.enrolledKeys ??= [];
    s.stopEvents ??= [];
    s.releaseEvents ??= [];
    s.gateClaims ??= [];
    s.pendingGateParents ??= [];
    s.pendingStopParents ??= [];
    s.pendingReleaseParents ??= [];
    s.smsOtpChallenges ??= [];
    s.dayManifests ??= [];
    s.tripSeals ??= [];
    s.cases ??= [];
    s.rejectedEvents ??= [];
    s.caseResolutions ??= [];
    s.planEdits ??= [];
    s.pushSubscriptions ??= [];
    s.alerts ??= [];
    s.watchdogWindows ??= [];
    s.collectorInvites ??= [];
    s.collectorPasses ??= [];
    s.usedPassTags ??= [];
    s.preparedSpends ??= [];
    s.usedNonces ??= [];
    return s;
  }

  private load(): StoreState {
    if (!this.filePath || !existsSync(this.filePath)) {
      return structuredClone(EMPTY_STATE);
    }
    const raw = readFileSync(this.filePath, 'utf8');
    return decryptState(raw, this.secret);
  }

  private save(): void {
    if (!this.filePath) return;
    mkdirSync(dirname(this.filePath), { recursive: true });
    const tmpPath = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
    writeFileSync(tmpPath, encryptState(this.state, this.secret), { encoding: 'utf8', mode: 0o600 });
    renameSync(tmpPath, this.filePath);
  }

  isEmpty(): boolean {
    return this.state.trips.length === 0;
  }

  /**
   * Seeds trip rosters, actors, credential registry and initial enrolled device keys.
   * Remains backward-compatible with unit tests that pass `store.seed(DEFAULT_SEED)`.
   */
  seed(initialState: StoreState, registryFixture?: LoadedRegistryFixture): void {
    const base = this.ensureCollections(structuredClone(initialState));
    const regData = registryFixture ?? (initialState.registry ? undefined : loadRegistryDataset());
    if (regData) {
      base.registry = structuredClone(regData.registry);
      base.registryHolders = { ...regData.holders, ...(base.registryHolders ?? {}) };
    }

    const holders = base.registryHolders ?? {};
    const enrolled: EnrolledDeviceKey[] = [...(base.enrolledKeys ?? [])];
    const enrolledSet = new Set(enrolled.map((k) => k.publicKeyHex));

    // Seed enrolled keys for actors that already carry a publicKeyHex in seed.json
    for (const actor of base.actors) {
      if (actor.publicKeyHex && !enrolledSet.has(actor.publicKeyHex)) {
        holders[actor.publicKeyHex] = actor.id;
        const regCred = base.registry?.credentials.find((c) => c.publicKey === actor.publicKeyHex);
        enrolled.push({
          keyId: `key-${actor.id}-v1`,
          actorId: actor.id,
          role: actor.role,
          publicKeyHex: actor.publicKeyHex,
          deviceLabel: `${actor.displayName} Seeded Phone`,
          ...(regCred ? { issuerId: regCred.issuerId } : {}),
          status: 'active',
          enrolledAt: new Date(regCred?.mintedAt ?? 1795593600000).toISOString(),
          ...(regCred?.expiresAt !== undefined ? { expiresAtMs: regCred.expiresAt } : {}),
        });
        enrolledSet.add(actor.publicKeyHex);
      }
    }

    // Seed registry-only devices (e.g. substitute driver day key `driver-sub-1`, `driver-x`)
    for (const cred of base.registry?.credentials ?? []) {
      if (!enrolledSet.has(cred.publicKey)) {
        const holderId = holders[cred.publicKey] ?? `${cred.role}-${cred.publicKey.slice(0, 8)}`;
        holders[cred.publicKey] = holderId;
        enrolled.push({
          keyId: `key-${holderId}-v1`,
          actorId: holderId,
          role: cred.role,
          publicKeyHex: cred.publicKey,
          deviceLabel: `${holderId} Credentialed Device`,
          issuerId: cred.issuerId,
          status: 'active',
          enrolledAt: new Date(cred.mintedAt).toISOString(),
          ...(cred.expiresAt !== undefined ? { expiresAtMs: cred.expiresAt } : {}),
        });
        enrolledSet.add(cred.publicKey);
      }
    }

    base.registryHolders = holders;
    base.enrolledKeys = enrolled;
    this.state = base;
    this.save();
  }

  getActor(actorId: string): Actor | undefined {
    const actor = this.state.actors.find((a) => a.id === actorId);
    return actor ? structuredClone(actor) : undefined;
  }

  listActors(): Actor[] {
    return structuredClone(this.state.actors);
  }

  getSchools(): School[] {
    return structuredClone(this.state.schools);
  }

  getVans(): Van[] {
    return structuredClone(this.state.vans);
  }
  isTripDriver(trip: Trip, actorId: string): boolean {
    return trip.driverId === actorId || (trip.substituteDriverIds?.includes(actorId) ?? false);
  }

  isDriverOnTrip(tripId: string, actorId: string): boolean {
    const trip = this.state.trips.find((t) => t.id === tripId);
    return trip ? this.isTripDriver(trip, actorId) : false;
  }

  isKeyRevoked(publicKeyHex: string): boolean {
    return this.isKeyDisabledOrRevoked(publicKeyHex);
  }

  lookupRegistryHolder(publicKeyHex: string, fallbackRole: Role): string | null {
    return this.lookupRegistryHolderId(publicKeyHex, fallbackRole);
  }

  promotePendingGateParents(tripId: string, receipt: string, eventKind: EventKind): void {
    const trip = this.state.trips.find((t) => t.id === tripId);
    if (!trip) return;
    this.resolvePendingGateParents(trip, receipt, eventKind);
    this.save();
  }

  openSafeguardingCase(spec: Omit<CustodyCase, 'id' | 'status'>): CustodyCase {
    const created = this.openCaseInternal(spec);
    this.save();
    return structuredClone(created);
  }

  getTripsForActor(actor: Actor): ScopedTripSummary[] {
    const summaries: ScopedTripSummary[] = [];

    for (const trip of this.state.trips) {
      const scopedRiders = this.filterRiders(trip, actor);
      const visible =
        actor.role === 'reviewer' ||
        (actor.role === 'driver' && this.isTripDriver(trip, actor.id)) ||
        scopedRiders.length > 0;

      if (visible) {
        summaries.push({
          ...toPublicTripMeta(trip),
          riderCount: scopedRiders.length,
        });
      }
    }

    return summaries;
  }

  getRosterForActor(tripId: string, actor: Actor): ScopedRoster | undefined {
    const trip = this.state.trips.find((t) => t.id === tripId);
    if (!trip) return undefined;

    const riders = this.filterRiders(trip, actor);
    const visibleSchoolIds =
      actor.role === 'gate_staff' && actor.schoolId
        ? new Set([actor.schoolId])
        : actor.role === 'guardian'
          ? new Set(riders.map((r) => r.schoolId))
          : new Set(trip.schoolIds);

    const schools = this.state.schools.filter((s) => visibleSchoolIds.has(s.id));

    return {
      trip: toPublicTripMeta(trip),
      schools: structuredClone(schools),
      riders: structuredClone(riders),
    };
  }

  private filterRiders(trip: Trip, actor: Actor): Rider[] {
    switch (actor.role) {
      case 'guardian':
        return trip.riders.filter((r) => r.guardianIds.includes(actor.id));
      case 'gate_staff':
        return actor.schoolId ? trip.riders.filter((r) => r.schoolId === actor.schoolId) : [];
      case 'driver':
        return this.isTripDriver(trip, actor.id) ? trip.riders : [];
      case 'reviewer':
        return trip.riders;
      case 'collector':
        return trip.riders.filter(
          (r) => r.authorizedCollector?.collectorActorId === actor.id,
        );
    }
  }

  // Enrolment & credential registry operations

  listKeysForActor(actor: Actor): EnrolledDeviceKey[] {
    const all = this.state.enrolledKeys ?? [];
    const now = this.now();
    const mapped = all.map((k) => {
      if (k.status === 'active' && k.expiresAtMs !== undefined && now >= k.expiresAtMs) {
        return { ...k, status: 'disabled' as const };
      }
      return k;
    });
    if (actor.role === 'reviewer') return structuredClone(mapped);
    return structuredClone(mapped.filter((k) => k.actorId === actor.id));
  }

  /**
   * Pure validation of a signed issuer registry action against a working registry snapshot.
   * Performs no state mutations so multi-step operations (such as device replacement) remain atomic.
   */
  private validateRegistryAction(
    registry: Registry,
    historyIds: ReadonlySet<string>,
    signed: SignedRegistryAction,
    now: number,
  ): { ok: true; actionId: string; nextRegistry: Registry } | StoreErrorResult {
    const sigErr = verifyRegistryAction(registry, signed);
    if (sigErr === 'malformed') {
      return { ok: false, statusCode: 400, error: 'malformed', message: 'Malformed registry action payload' };
    }
    if (sigErr === 'unknown_issuer') {
      return { ok: false, statusCode: 403, error: 'unknown_issuer', message: `Unknown issuer: ${signed.action.issuerId}` };
    }
    if (sigErr === 'bad_signature') {
      return { ok: false, statusCode: 403, error: 'issuer_not_authorized', message: 'Invalid issuer signature on registry action' };
    }

    const actionId = registryActionId(signed.action);
    if (historyIds.has(actionId)) {
      return { ok: false, statusCode: 409, error: 'replayed_action', message: 'Registry action has already been applied' };
    }

    if (Math.abs(now - signed.action.at) > ACTION_MAX_AGE_MS) {
      return {
        ok: false,
        statusCode: 400,
        error: 'stale_action',
        message: 'Registry action timestamp is outside the allowed 10-minute freshness window',
      };
    }

    const applied = applyRegistryAction(registry, signed.action);
    if (!applied.ok) {
      const conflictErrors = new Set(['key_already_registered', 'already_approved', 'not_approved', 'not_registered']);
      const forbiddenErrors = new Set([
        'issuer_cannot_mint_role',
        'not_credential_issuer',
        'approver_not_school',
        'approved_not_operator',
      ]);
      const statusCode = conflictErrors.has(applied.error)
        ? 409
        : forbiddenErrors.has(applied.error)
          ? 403
          : 400;
      return {
        ok: false,
        statusCode,
        error: applied.error,
        message: `Registry rule rejected action: ${applied.error}`,
      };
    }

    return { ok: true, actionId, nextRegistry: applied.registry };
  }

  /**
   * Commits a previously validated issuer registry action into in-memory state (caller persists via `save()`).
   */
    private commitValidatedRegistryAction(
    actionId: string,
    signed: SignedRegistryAction,
    nextRegistry: Registry,
    now: number,
    actorIdOverride?: string,
  ): void {
    const prevRegistry = this.state.registry ?? DEFAULT_REGISTRY;
    this.state.registry = nextRegistry;
    (this.state.registryHistory ??= []).push({ actionId, signed: structuredClone(signed), appliedAt: now });

    const enrolledKeys = (this.state.enrolledKeys ??= []);
    const holders = (this.state.registryHolders ??= {});

    if (signed.action.type === 'mint') {
      // Only bind ownership in enrolledKeys/registryHolders when minted as part of an actor's own enrolment
      // (or when the key already has a known holder). Keys minted standalone via POST /api/registry/actions
      // stay unclaimed in the registry until the real driver or gate staff enrols them via POST /api/keys/enrol.
      const assignedId = actorIdOverride ?? holders[signed.action.publicKey];
      if (assignedId !== undefined) {
        holders[signed.action.publicKey] = assignedId;
        const version = enrolledKeys.filter((k) => k.actorId === assignedId).length + 1;
        enrolledKeys.push({
          keyId: `key-${assignedId}-v${version}`,
          actorId: assignedId,
          role: signed.action.role,
          publicKeyHex: signed.action.publicKey,
          deviceLabel: signed.action.expiresAt !== undefined ? 'Day Credential Device' : 'Issuer Credentialed Device',
          issuerId: signed.action.issuerId,
          status: 'active',
          enrolledAt: new Date(signed.action.at).toISOString(),
          ...(signed.action.expiresAt !== undefined ? { expiresAtMs: signed.action.expiresAt } : {}),
        });
      }
    } else if (signed.action.type === 'burn') {
      const burnedHex = signed.action.publicKey;
      let matchedAny = false;
      for (const rec of enrolledKeys) {
        if (rec.publicKeyHex === burnedHex) {
          matchedAny = true;
          if (rec.status !== 'revoked') {
            rec.status = 'revoked';
            rec.disabledAt = new Date(now).toISOString();
          }
        }
      }
      if (!matchedAny) {
        // Record revocation for keys that were burned before any actor enrolled/claimed them
        const prevCred = prevRegistry.credentials.find((c) => c.publicKey === burnedHex);
        if (prevCred) {
          const fallbackActorId =
            holders[burnedHex] ?? `${prevCred.role}-${burnedHex.slice(0, 8)}`;
          enrolledKeys.push({
            keyId: `key-${fallbackActorId}-v1`,
            actorId: fallbackActorId,
            role: prevCred.role,
            publicKeyHex: burnedHex,
            deviceLabel: prevCred.expiresAt !== undefined ? 'Day Credential Device' : 'Issuer Credentialed Device',
            issuerId: prevCred.issuerId,
            status: 'revoked',
            enrolledAt: new Date(prevCred.mintedAt).toISOString(),
            disabledAt: new Date(now).toISOString(),
            ...(prevCred.expiresAt !== undefined ? { expiresAtMs: prevCred.expiresAt } : {}),
          });
        }
      }
      for (const actor of this.state.actors) {
        if (actor.publicKeyHex === burnedHex) {
          delete actor.publicKeyHex;
        }
      }
    }
  }

  /**
   * Verifies and applies a signed issuer registry action (`mint`, `burn`, `approve`, `remove_approval`).
   * Enforces Ed25519 issuer signature, 10-minute freshness window and replay protection.
   * Only signed fields are accepted; minted keys are assigned a deterministic key-derived holder ID.
   */
  submitRegistryAction(
    signed: SignedRegistryAction,
  ): { ok: true; actionId: string; registry: RegistrySnapshotView } | StoreErrorResult {
    const now = this.now();
    const historyIds = new Set((this.state.registryHistory ?? []).map((h) => h.actionId));
    const validated = this.validateRegistryAction(this.state.registry ?? DEFAULT_REGISTRY, historyIds, signed, now);
    if (!validated.ok) return validated;

    this.commitValidatedRegistryAction(validated.actionId, signed, validated.nextRegistry, now);
    this.save();
    return { ok: true, actionId: validated.actionId, registry: this.getRegistrySnapshot() };
  }

  private checkRegistryIssuerMatchesActor(
    actor: Actor | undefined,
    role: RegistryRole,
    issuerId: string,
  ): StoreErrorResult | null {
    if (!actor) return null;
    if (role === 'gate_staff' && actor.schoolId && issuerId !== actor.schoolId) {
      return {
        ok: false,
        statusCode: 403,
        error: 'issuer_not_authorized',
        message: `Gate staff ${actor.id} belongs to ${actor.schoolId}, not issuer ${issuerId}`,
      };
    }
    if (role === 'driver' && actor.vanId) {
      const van = this.state.vans.find((v) => v.id === actor.vanId);
      if (van && van.operatorId !== issuerId) {
        return {
          ok: false,
          statusCode: 403,
          error: 'issuer_not_authorized',
          message: `Driver ${actor.id} belongs to operator ${van.operatorId}, not issuer ${issuerId}`,
        };
      }
    }
    return null;
  }

  /**
   * Atomically registers or replaces an actor's own Ed25519 device signing key.
   * - Actors may only enrol or replace their own device key.
   * - Drivers and gate staff require either a valid `signedAction` from their issuer or an existing minted credential in the registry.
   * - All validations (including `replacesKeyHex` and dry-run burn/mint verification) complete before any state changes or disk writes occur.
   */
  enrolDeviceKey(
    caller: Actor,
    input: EnrolDeviceKeyInput,
  ):
    | {
        ok: true;
        keyId: string;
        actorId: string;
        role: Role;
        publicKeyHex: string;
        status: 'active';
        enrolledAt: string;
        disabledKeyIds: string[];
      }
    | StoreErrorResult {
    if (!isValidPublicKeyHex(input.publicKeyHex)) {
      return {
        ok: false,
        statusCode: 400,
        error: 'invalid_public_key',
        message: 'Expected 32-byte lowercase hex Ed25519 public key (64 hex chars)',
      };
    }

    if (!input.deviceLabel || input.deviceLabel.trim().length === 0) {
      return {
        ok: false,
        statusCode: 400,
        error: 'invalid_device_label',
        message: 'deviceLabel is required',
      };
    }

    if (caller.id !== input.actorId) {
      return {
        ok: false,
        statusCode: 403,
        error: 'forbidden',
        message: 'Actors may only enrol or replace their own device signing key',
      };
    }

    const targetActor = this.state.actors.find((a) => a.id === input.actorId);
    if (targetActor && targetActor.role !== input.role) {
      return {
        ok: false,
        statusCode: 403,
        error: 'role_mismatch',
        message: `Role ${input.role} does not match actor ${input.actorId} (${targetActor.role})`,
      };
    }

    const enrolledKeys = (this.state.enrolledKeys ??= []);
    const conflictingKey = enrolledKeys.find(
      (k) => k.publicKeyHex === input.publicKeyHex && k.actorId !== input.actorId && k.status === 'active',
    );
    if (conflictingKey) {
      return {
        ok: false,
        statusCode: 409,
        error: 'key_already_registered',
        message: 'Public key is already enrolled for another actor',
      };
    }

    // Validate replacement key ownership BEFORE touching any registry state
    if (input.replacesKeyHex !== undefined) {
      const toReplace = enrolledKeys.find(
        (k) => k.actorId === input.actorId && k.publicKeyHex === input.replacesKeyHex,
      );
      if (!toReplace) {
        return {
          ok: false,
          statusCode: 404,
          error: 'replaced_key_not_found',
          message: 'Specified replacesKeyHex does not belong to this actor',
        };
      }
    }

    const now = this.now();
    let resolvedIssuerId: string | undefined;
    let validatedBurn: { actionId: string; nextRegistry: Registry } | undefined;
    let validatedMint: { actionId: string; nextRegistry: Registry } | undefined;

    // Pure dry-run validation of all registry actions before any state mutation occurs
    if (isRegistryRole(input.role)) {
      let workingRegistry = this.state.registry ?? DEFAULT_REGISTRY;
      const seenActionIds = new Set((this.state.registryHistory ?? []).map((h) => h.actionId));

      if (input.burnReplacedAction) {
        if (input.burnReplacedAction.action.type !== 'burn') {
          return {
            ok: false,
            statusCode: 400,
            error: 'burn_action_mismatch',
            message: 'Provided burnReplacedAction must be a burn action',
          };
        }
        const burnedPub = input.burnReplacedAction.action.publicKey;
        if (input.replacesKeyHex !== undefined && burnedPub !== input.replacesKeyHex) {
          return {
            ok: false,
            statusCode: 400,
            error: 'burn_action_mismatch',
            message: 'burnReplacedAction publicKey must match replacesKeyHex',
          };
        }
        const ownsBurnedKey =
          enrolledKeys.some((k) => k.actorId === input.actorId && k.publicKeyHex === burnedPub) ||
          this.state.registryHolders?.[burnedPub] === input.actorId;
        if (!ownsBurnedKey) {
          return {
            ok: false,
            statusCode: 403,
            error: 'forbidden',
            message: 'burnReplacedAction must target a key belonging to this actor',
          };
        }
        const burnRes = this.validateRegistryAction(workingRegistry, seenActionIds, input.burnReplacedAction, now);
        if (!burnRes.ok) return burnRes;
        validatedBurn = { actionId: burnRes.actionId, nextRegistry: burnRes.nextRegistry };
        workingRegistry = burnRes.nextRegistry;
        seenActionIds.add(burnRes.actionId);
      }

      if (input.signedAction) {
        if (
          input.signedAction.action.type !== 'mint' ||
          input.signedAction.action.publicKey !== input.publicKeyHex ||
          input.signedAction.action.role !== input.role
        ) {
          return {
            ok: false,
            statusCode: 400,
            error: 'mint_action_mismatch',
            message: 'Provided signedAction must mint the exact publicKeyHex and role being enrolled',
          };
        }
        const scopeErr = this.checkRegistryIssuerMatchesActor(
          targetActor,
          input.role,
          input.signedAction.action.issuerId,
        );
        if (scopeErr) return scopeErr;

        const mintRes = this.validateRegistryAction(workingRegistry, seenActionIds, input.signedAction, now);
        if (!mintRes.ok) return mintRes;
        validatedMint = { actionId: mintRes.actionId, nextRegistry: mintRes.nextRegistry };
        workingRegistry = mintRes.nextRegistry;
        seenActionIds.add(mintRes.actionId);
        resolvedIssuerId = input.signedAction.action.issuerId;
      } else {
        const cred = workingRegistry.credentials.find(
          (c) => c.publicKey === input.publicKeyHex && c.role === input.role,
        );
        if (!cred) {
          return {
            ok: false,
            statusCode: 403,
            error: 'issuer_not_authorized',
            message: 'Driver and gate_staff keys require a signed issuer mint action in the registry',
          };
        }
        const scopeErr = this.checkRegistryIssuerMatchesActor(targetActor, input.role, cred.issuerId);
        if (scopeErr) return scopeErr;
        if (cred.expiresAt !== undefined && now >= cred.expiresAt) {
          return {
            ok: false,
            statusCode: 403,
            error: 'credential_expired',
            message: 'Credential in registry has already expired',
          };
        }
        resolvedIssuerId = cred.issuerId;
      }
    }

    // All checks passed: commit registry actions, disable prior keys and enrol new key atomically
    if (validatedBurn && input.burnReplacedAction) {
      this.commitValidatedRegistryAction(validatedBurn.actionId, input.burnReplacedAction, validatedBurn.nextRegistry, now);
    }
    if (validatedMint && input.signedAction) {
      this.commitValidatedRegistryAction(
        validatedMint.actionId,
        input.signedAction,
        validatedMint.nextRegistry,
        now,
        input.actorId,
      );
    }

    const nowIso = new Date(now).toISOString();
    const disabledKeyIds: string[] = [];

    // Disable all previously active keys for this actor (including replacesKeyHex)
    for (const prev of enrolledKeys) {
      if (prev.actorId === input.actorId && prev.publicKeyHex !== input.publicKeyHex && prev.status === 'active') {
        prev.status = 'disabled';
        prev.disabledAt = nowIso;
        prev.replacedByKeyHex = input.publicKeyHex;
        disabledKeyIds.push(prev.keyId);
      }
    }

    let activeRecord = enrolledKeys.find(
      (k) => k.actorId === input.actorId && k.publicKeyHex === input.publicKeyHex && k.status === 'active',
    );

    if (!activeRecord) {
      const nextVer = enrolledKeys.filter((k) => k.actorId === input.actorId).length + 1;
      const regCred = (this.state.registry ?? DEFAULT_REGISTRY).credentials.find(
        (c) => c.publicKey === input.publicKeyHex,
      );
      activeRecord = {
        keyId: `key-${input.actorId}-v${nextVer}`,
        actorId: input.actorId,
        role: input.role,
        publicKeyHex: input.publicKeyHex,
        deviceLabel: input.deviceLabel.trim(),
        ...(resolvedIssuerId !== undefined ? { issuerId: resolvedIssuerId } : {}),
        status: 'active',
        enrolledAt: nowIso,
        ...(regCred?.expiresAt !== undefined ? { expiresAtMs: regCred.expiresAt } : {}),
      };
      enrolledKeys.push(activeRecord);
    } else {
      activeRecord.deviceLabel = input.deviceLabel.trim();
    }

    if (targetActor) {
      targetActor.publicKeyHex = input.publicKeyHex;
    }
    (this.state.registryHolders ??= {})[input.publicKeyHex] = input.actorId;

    this.save();
    return {
      ok: true,
      keyId: activeRecord.keyId,
      actorId: activeRecord.actorId,
      role: activeRecord.role,
      publicKeyHex: activeRecord.publicKeyHex,
      status: 'active',
      enrolledAt: activeRecord.enrolledAt,
      disabledKeyIds,
    };
  }

  /** Returns the current registry snapshot, marking day keys past `now()` as `expired`. */
  getRegistrySnapshot(): RegistrySnapshotView {
    const reg = this.state.registry ?? DEFAULT_REGISTRY;
    const holders = this.state.registryHolders ?? {};
    const enrolled = this.state.enrolledKeys ?? [];
    const now = this.now();

    const activeSet = new Set(reg.credentials.map((c) => c.publicKey));
    const credentials: RegistryCredentialView[] = reg.credentials.map((cred) => {
      const actorId = holders[cred.publicKey] ?? `${cred.role}-${cred.publicKey.slice(0, 8)}`;
      const enrolledRec = enrolled.find((e) => e.publicKeyHex === cred.publicKey);
      const iss = reg.issuers.find((i) => i.id === cred.issuerId);
      const isExpired = cred.expiresAt !== undefined && now >= cred.expiresAt;
      const isDisabled = enrolledRec?.status === 'disabled' || enrolledRec?.status === 'revoked';
      const status: 'active' | 'revoked' | 'expired' = isDisabled
        ? 'revoked'
        : isExpired
          ? 'expired'
          : 'active';

      return {
        keyId: enrolledRec?.keyId ?? `key-${actorId}-v1`,
        actorId,
        role: cred.role,
        issuerId: cred.issuerId,
        ...(iss?.kind === 'operator' ? { operatorId: cred.issuerId } : {}),
        ...(iss?.kind === 'school' ? { schoolId: cred.issuerId } : {}),
        publicKeyHex: cred.publicKey,
        status,
        mintedAt: new Date(cred.mintedAt).toISOString(),
        ...(cred.expiresAt !== undefined ? { expiresAt: new Date(cred.expiresAt).toISOString() } : {}),
      };
    });

    // Include burned registry credentials recorded in enrolledKeys so audit callers can see revocations
    for (const rec of enrolled) {
      if (!activeSet.has(rec.publicKeyHex) && isRegistryRole(rec.role) && rec.status === 'revoked') {
        credentials.push({
          keyId: rec.keyId,
          actorId: rec.actorId,
          role: rec.role,
          issuerId: rec.issuerId ?? 'unknown',
          publicKeyHex: rec.publicKeyHex,
          status: 'revoked',
          mintedAt: rec.enrolledAt,
          ...(rec.expiresAtMs !== undefined ? { expiresAt: new Date(rec.expiresAtMs).toISOString() } : {}),
        });
      }
    }

    return {
      source: 'local',
      issuers: structuredClone(reg.issuers),
      approvedOperators: reg.approvals.map((a) => ({
        schoolId: a.schoolId,
        operatorId: a.operatorId,
        approvedAt: new Date(a.approvedAt).toISOString(),
      })),
      credentials,
    };
  }

  // Live stop handover commit (H1, H4, gate_pickup, direct_dropoff, driver_transfer)

  private isKeyDisabledOrRevoked(publicKeyHex: string): boolean {
    const recs = (this.state.enrolledKeys ?? []).filter((k) => k.publicKeyHex === publicKeyHex);
    if (recs.length === 0) return false;
    return recs.every((k) => k.status === 'disabled' || k.status === 'revoked');
  }

  private resolveNonRegistryActor(
    role: Role,
    publicKeyHex: string,
    riders: Rider[],
    stopId: string,
    planVersion: number,
  ): { ok: true; actorId: string } | StoreErrorResult {
    const enrolled = (this.state.enrolledKeys ?? []).find(
      (k) => k.publicKeyHex === publicKeyHex && k.role === role && k.status === 'active',
    );
    const actor =
      (enrolled ? this.state.actors.find((a) => a.id === enrolled.actorId) : undefined) ??
      this.state.actors.find((a) => a.role === role && a.publicKeyHex === publicKeyHex);

    if (!actor) {
      return {
        ok: false,
        statusCode: 403,
        error: `${role}_key_not_enrolled`,
        message: `No active enrolled ${role} account matches key ${publicKeyHex.slice(0, 12)}…`,
      };
    }

    if (role === 'guardian') {
      const unauthorizedChild = riders.find((r) => !r.guardianIds.includes(actor.id));
      if (unauthorizedChild) {
        return {
          ok: false,
          statusCode: 403,
          error: 'guardian_not_authorized',
          message: `Guardian ${actor.id} is not authorised for rider ${unauthorizedChild.id}`,
        };
      }
    } else if (role === 'collector') {
      const unauthorizedPickup = riders.find(
        (r) =>
          !r.authorizedCollector ||
          r.authorizedCollector.collectorKeyHex !== publicKeyHex ||
          r.authorizedCollector.stopId !== stopId ||
          r.planVersion !== planVersion,
      );
      if (unauthorizedPickup) {
        return {
          ok: false,
          statusCode: 403,
          error: 'collector_not_authorized',
          message: `Collector ${actor.id} is not authorised on plan v${planVersion} at ${stopId} for rider ${unauthorizedPickup.id}`,
        };
      }
    }

    return { ok: true, actorId: actor.id };
  }

  private lookupRegistryHolderId(publicKeyHex: string, fallbackRole: Role): string | null {
    const fromHolders = this.state.registryHolders?.[publicKeyHex];
    if (fromHolders) return fromHolders;
    const fromEnrolled = (this.state.enrolledKeys ?? []).find(
      (k) => k.publicKeyHex === publicKeyHex && k.status === 'active',
    );
    if (fromEnrolled) return fromEnrolled.actorId;
    const fromActors = this.state.actors.find(
      (a) => a.role === fallbackRole && a.publicKeyHex === publicKeyHex,
    );
    return fromActors?.id ?? null;
  }

  /**
   * Verifies roles, Ed25519 signatures, credential registry / guardian authority, plan version,
   * nonce, 30s live expiry and parent receipt rules, then updates custody atomically.
   * Retrying an already-committed pair returns the exact same receipt (`idempotentReplay: true`).
   */
  commitStopHandover(
    evidence: StopEvidence,
    opts: {
      allowOfflineWindow?: boolean | undefined;
      allowCollectorCommit?: boolean | undefined;
    } = {},
  ):
    | {
        ok: true;
        receiptHash: string;
        receipt: string;
        tripId: string;
        event: EventKind;
        committedAt: string;
        givingActorId: string | null;
        receivingActorId: string | null;
        updatedRiders: {
          riderId: string;
          childRef: string;
          currentHolder: Holder;
          lastReceiptHash: string;
        }[];
        idempotentReplay: boolean;
      }
    | StoreErrorResult {
    if (
      (evidence.offer.receiverRole === 'collector' || evidence.offer.giverRole === 'collector') &&
      !opts.allowCollectorCommit
    ) {
      return {
        ok: false,
        statusCode: 403,
        error: 'collector_redemption_required',
        message:
          'Collector pickups must be redeemed via POST /api/passes/redeem so the one-time credential tag is verified and spent',
      };
    }

    const verdict = verifyStopEvidence(evidence);
    if (!verdict.ok || !verdict.receipt) {
      const isSigErr =
        verdict.errors.includes('receiver_signature_invalid') ||
        verdict.errors.includes('giver_signature_invalid');
      return {
        ok: false,
        statusCode: isSigErr ? 401 : 400,
        error: verdict.errors[0] ?? 'invalid_stop_evidence',
        message: `Stop handover verification failed: ${verdict.errors.join(', ')}`,
        details: { errors: verdict.errors },
      };
    }

    // 1. Idempotent retry check: exact same signed evidence returns the exact same receipt
    const existing = (this.state.stopEvents ?? []).find((e) => e.receipt === verdict.receipt);
    if (existing) {
      return {
        ok: true,
        receiptHash: existing.receipt,
        receipt: existing.receipt,
        tripId: existing.tripId,
        event: existing.event,
        committedAt: existing.committedAt,
        givingActorId: existing.givingActorId,
        receivingActorId: existing.receivingActorId,
        updatedRiders: structuredClone(existing.updatedRiders),
        idempotentReplay: true,
      };
    }

    const { offer, ret } = evidence;
    const trip = this.state.trips.find((t) => t.id === offer.tripId);
    if (!trip) {
      return {
        ok: false,
        statusCode: 404,
        error: 'trip_not_found',
        message: `Trip not found: ${offer.tripId}`,
      };
    }
    if (trip.status !== 'open') {
      return {
        ok: false,
        statusCode: 409,
        error: 'trip_closed',
        message: `Trip ${trip.id} is already closed`,
      };
    }

    // 2. Live 30-second offer expiry check (allowing 5s receiver clock skew)
    const now = this.now();
    if (!opts.allowOfflineWindow && (now < offer.issuedAt - CLOCK_SKEW_MS || now > offer.expiresAt)) {
      return {
        ok: false,
        statusCode: 400,
        error: 'expired_offer',
        message: 'Handover offer has expired for live commit; queue offline pairs for sync',
      };
    }

    // 3. Nonce replay check against different payloads
    const nonceKey = `${offer.tripId}:stop:${offer.receiverKey}:${offer.nonce}`;
    if ((this.state.usedNonces ?? []).includes(nonceKey)) {
      return {
        ok: false,
        statusCode: 409,
        error: 'nonce_reused',
        message: 'Offer nonce has already been consumed by a different handover',
      };
    }

    // 4. Disabled / replaced phone key check + Registry credential check
    if (this.isKeyDisabledOrRevoked(offer.receiverKey) || this.isKeyDisabledOrRevoked(ret.giverKey)) {
      return {
        ok: false,
        statusCode: 403,
        error: 'device_key_disabled',
        message: 'One of the signing device keys has been replaced or revoked',
      };
    }

    const reg = this.state.registry ?? DEFAULT_REGISTRY;
    const keyVerdict = checkStopKeys(reg, offer, ret, {
      tripSchoolIds: trip.schoolIds,
      at: opts.allowOfflineWindow ? ret.capturedAt : Math.max(ret.capturedAt, now),
    });
    if (!keyVerdict.ok) {
      const reason =
        keyVerdict.receiver.status === 'invalid'
          ? keyVerdict.receiver.error
          : keyVerdict.giver.status === 'invalid'
            ? keyVerdict.giver.error
            : 'unauthorized_key';
      return {
        ok: false,
        statusCode: 403,
        error: reason,
        message: `Credential registry rejected signer key: ${reason}`,
        details: { receiver: keyVerdict.receiver, giver: keyVerdict.giver },
      };
    }

    // 5. Resolve children on trip
    const matchedRiders: { rider: Rider; priorReceipt: string | null }[] = [];
    for (const childLink of offer.children) {
      const rider = trip.riders.find((r) => r.saltedRef === childLink.childRef);
      if (!rider) {
        return {
          ok: false,
          statusCode: 400,
          error: 'unknown_child_ref',
          message: `Child reference ${childLink.childRef.slice(0, 12)}… is not on trip ${trip.id}`,
        };
      }
      matchedRiders.push({ rider, priorReceipt: childLink.priorReceipt });
    }
    const ridersOnly = matchedRiders.map((m) => m.rider);

    // 6. Verify guardian / collector authority and resolve actual actor IDs
    let givingActorId: string | null;
    if (keyVerdict.giver.status === 'not_in_registry') {
      const gRes = this.resolveNonRegistryActor(
        offer.giverRole,
        ret.giverKey,
        ridersOnly,
        offer.stopId,
        offer.planVersion,
      );
      if (!gRes.ok) return gRes;
      givingActorId = gRes.actorId;
    } else {
      givingActorId = this.lookupRegistryHolderId(ret.giverKey, offer.giverRole);
    }

    let receivingActorId: string | null;
    if (keyVerdict.receiver.status === 'not_in_registry') {
      const rRes = this.resolveNonRegistryActor(
        offer.receiverRole,
        offer.receiverKey,
        ridersOnly,
        offer.stopId,
        offer.planVersion,
      );
      if (!rRes.ok) return rRes;
      receivingActorId = rRes.actorId;
    } else {
      receivingActorId = this.lookupRegistryHolderId(offer.receiverKey, offer.receiverRole);
    }

    // 7. Verify planVersion & parent receipt chain rules for every rider before mutating anything
    const rule = EVENT_RULES[offer.event];
    const expectedCurrentHolder: Holder =
      offer.giverRole === 'gate_staff' ? 'school' : (offer.giverRole as Holder);

    for (const { rider, priorReceipt } of matchedRiders) {
      if (rider.planVersion !== offer.planVersion) {
        return {
          ok: false,
          statusCode: 409,
          error: 'stale_plan_version',
          message: `Rider ${rider.id} is on plan v${rider.planVersion}, but offer signed v${offer.planVersion}`,
        };
      }

      if (rule.parents.length === 0) {
        if (rider.lastReceiptHash !== null || rider.currentHolder !== 'guardian') {
          return {
            ok: false,
            statusCode: 409,
            error: 'parent_receipt_mismatch',
            message: `Rider ${rider.id} has already left initial guardian custody`,
          };
        }
      } else {
        if (rider.lastReceiptHash === null || priorReceipt !== rider.lastReceiptHash) {
          return {
            ok: false,
            statusCode: 409,
            error: 'parent_receipt_mismatch',
            message: `Prior receipt for ${rider.id} does not match current custody receipt`,
          };
        }
        if (rider.lastEventKind !== undefined && !rule.parents.includes(rider.lastEventKind)) {
          return {
            ok: false,
            statusCode: 409,
            error: 'invalid_parent_stage',
            message: `Event ${offer.event} cannot follow ${rider.lastEventKind} for ${rider.id}`,
          };
        }
        if (rider.currentHolder !== expectedCurrentHolder) {
          return {
            ok: false,
            statusCode: 409,
            error: 'holder_mismatch',
            message: `Rider ${rider.id} is currently held by ${rider.currentHolder}, not ${expectedCurrentHolder}`,
          };
        }
        if (
          offer.giverRole === 'driver' &&
          rider.lastHolderActorId !== undefined &&
          givingActorId !== null &&
          rider.lastHolderActorId !== givingActorId
        ) {
          return {
            ok: false,
            statusCode: 409,
            error: 'holder_mismatch',
            message: `Rider ${rider.id} is held by driver ${rider.lastHolderActorId}, not ${givingActorId}`,
          };
        }
      }
    }

    // 8. Atomic custody update + evidence append
    const nextHolder = holderAfter(offer.event, offer.receiverRole);
    const committedAt = new Date(now).toISOString();
    const updatedRiders: CommittedStopRecord['updatedRiders'] = [];

    if (offer.event === 'driver_transfer' && receivingActorId) {
      const subs = (trip.substituteDriverIds ??= []);
      if (receivingActorId !== trip.driverId && !subs.includes(receivingActorId)) {
        subs.push(receivingActorId);
      }
      if (!this.state.actors.some((a) => a.id === receivingActorId)) {
        this.state.actors.push({
          id: receivingActorId,
          role: 'driver',
          displayName: `Substitute Driver (${receivingActorId})`,
          vanId: trip.vanId,
          publicKeyHex: offer.receiverKey,
        });
      }
    }

    for (const { rider } of matchedRiders) {
      rider.currentHolder = nextHolder;
      rider.lastReceiptHash = verdict.receipt;
      rider.lastEventKind = offer.event;
      if (receivingActorId) {
        rider.lastHolderActorId = receivingActorId;
      }
      if (rule.replaces.length > 0) {
        rider.expectedStages = rider.expectedStages.filter(
          (stage) => !(rule.replaces as readonly string[]).includes(stage),
        );
      }
      updatedRiders.push({
        riderId: rider.id,
        childRef: rider.saltedRef,
        currentHolder: rider.currentHolder,
        lastReceiptHash: verdict.receipt,
      });
    }

    // Resolve any pending gate batch entries that were waiting on this exact parent receipt
    this.resolvePendingGateParents(trip, verdict.receipt, offer.event);

    (this.state.stopEvents ??= []).push({
      receipt: verdict.receipt,
      tripId: trip.id,
      event: offer.event,
      stopId: offer.stopId,
      planVersion: offer.planVersion,
      givingActorId,
      receivingActorId,
      committedAt,
      evidence: structuredClone(evidence),
      updatedRiders: structuredClone(updatedRiders),
      attestation: offer.attestation,
    });
    (this.state.usedNonces ??= []).push(nonceKey);

    this.save();
    try {
      this.eventHook?.onStopCommitted?.({
        tripId: trip.id,
        event: offer.event,
        riderIds: updatedRiders.map((r) => r.riderId),
        givingActorId,
        receivingActorId,
      });
    } catch (err) {
      this.eventHook?.onHookError?.(err);
    }
    return {
      ok: true,
      receiptHash: verdict.receipt,
      receipt: verdict.receipt,
      tripId: trip.id,
      event: offer.event,
      committedAt,
      givingActorId,
      receivingActorId,
      updatedRiders,
      idempotentReplay: false,
    };
  }

  private resolvePendingGateParents(trip: Trip, initialReceipt: string, initialEventKind: EventKind): void {
    const newlyCommitted: { receipt: string; eventKind: EventKind }[] = [
      { receipt: initialReceipt, eventKind: initialEventKind },
    ];
    let pendingList = this.state.pendingGateParents ?? [];
    const nowIso = new Date(this.now()).toISOString();

    while (newlyCommitted.length > 0) {
      const current = newlyCommitted.shift()!;
      const remaining: PendingGateParent[] = [];

      for (const pending of pendingList) {
        if (pending.tripId !== trip.id) {
          remaining.push(pending);
          continue;
        }

        const rider = trip.riders.find((r) => r.id === pending.riderId);
        const allowedParents = EVENT_RULES[pending.phase].parents;
        const holderMatches =
          rider !== undefined &&
          (pending.phase === 'H2'
            ? rider.currentHolder === 'driver' &&
              (!pending.givingActorId || !rider.lastHolderActorId || rider.lastHolderActorId === pending.givingActorId)
            : rider.currentHolder === 'school' && rider.schoolId === pending.schoolId);

        if (
          rider &&
          pending.requiredParentReceipt === current.receipt &&
          rider.lastReceiptHash === current.receipt &&
          holderMatches &&
          rider.planVersion === pending.planVersion &&
          rider.expectedStages.includes(pending.phase) &&
          allowedParents.includes(current.eventKind)
        ) {
          rider.currentHolder = pending.targetHolder;
          rider.lastReceiptHash = pending.riderReceiptOnCommit;
          rider.lastEventKind = pending.phase;
          if (pending.receivingActorId) {
            rider.lastHolderActorId = pending.receivingActorId;
          }

          // Update the stored gate claim record so timelines and gate-claim reads reflect promotion
          const storedClaim = (this.state.gateClaims ?? []).find((g) => g.receipt === pending.gateReceipt);
          if (storedClaim) {
            storedClaim.pendingParentRiderIds = storedClaim.pendingParentRiderIds.filter(
              (id) => id !== pending.riderId,
            );
            if (!storedClaim.matchedRiderIds.includes(pending.riderId)) {
              storedClaim.matchedRiderIds.push(pending.riderId);
            }
            storedClaim.riderReceipts[pending.riderId] = pending.riderReceiptOnCommit;
          }

          newlyCommitted.push({ receipt: pending.riderReceiptOnCommit, eventKind: pending.phase });
          continue;
        }

        // If a parent stage just committed for this same rider and holder with a DIFFERENT receipt
        // (or stale plan / wrong driver holder / removed expected stage), or a superseding/terminal stage
        // committed, leave the queued gate batch unresolved and send to review.
        const supersededByCommitted =
          (pending.phase === 'H2' &&
            (current.eventKind === 'direct_dropoff' ||
              current.eventKind === 'H2' ||
              current.eventKind === 'H3' ||
              current.eventKind === 'H4' ||
              current.eventKind === 'gate_pickup' ||
              current.eventKind === 'self_release')) ||
          (pending.phase === 'H3' &&
            (current.eventKind === 'H3' ||
              current.eventKind === 'H4' ||
              current.eventKind === 'gate_pickup' ||
              current.eventKind === 'self_release'));

        if (
          rider &&
          rider.lastReceiptHash === current.receipt &&
          (allowedParents.includes(current.eventKind) || supersededByCommitted)
        ) {
          const isConflict =
            supersededByCommitted ||
            (pending.requiredParentReceipt !== current.receipt && holderMatches) ||
            (pending.requiredParentReceipt === current.receipt &&
              (!holderMatches ||
                rider.planVersion !== pending.planVersion ||
                !rider.expectedStages.includes(pending.phase)));

          if (isConflict) {
            const storedClaim = (this.state.gateClaims ?? []).find((g) => g.receipt === pending.gateReceipt);
            const conflictCase = this.openCaseInternal({
              tripId: trip.id,
              schoolId: pending.schoolId,
              riderId: rider.id,
              childRef: pending.childRef,
              phase: pending.phase,
              kind: 'parent_conflict',
              observedBy: 'both',
              batchReceipt: pending.gateReceipt,
              giverKey: pending.giverKey ?? storedClaim?.evidence.ret.giverKey ?? '',
              giverActorId: pending.givingActorId ?? storedClaim?.givingActorId ?? null,
              ...(pending.giverObservedRoot !== undefined ? { giverObservedRoot: pending.giverObservedRoot } : {}),
              receiverKey: pending.receiverKey ?? storedClaim?.evidence.offer.receiverKey ?? '',
              receiverActorId: pending.receivingActorId,
              ...(pending.receiverObservedRoot !== undefined
                ? { receiverObservedRoot: pending.receiverObservedRoot }
                : {}),
              claimedParentReceipt: pending.requiredParentReceipt,
              currentRiderReceipt: current.receipt,
              summary:
                rider.planVersion !== pending.planVersion
                  ? `Queued ${pending.phase} batch (${pending.schoolId}) for ${rider.id} has stale plan v${pending.planVersion} vs live v${rider.planVersion}`
                  : supersededByCommitted || !rider.expectedStages.includes(pending.phase)
                    ? `Queued ${pending.phase} batch (${pending.schoolId}) for ${rider.id} superseded by ${current.eventKind} (${current.receipt.slice(0, 12)}…)`
                    : !holderMatches
                      ? `Queued ${pending.phase} batch (${pending.schoolId}) for ${rider.id} holder mismatch (expected ${pending.givingActorId ?? pending.schoolId}, held by ${rider.lastHolderActorId ?? rider.currentHolder})`
                      : `Queued ${pending.phase} batch (${pending.schoolId}) for ${rider.id} unresolved: expected parent ${pending.requiredParentReceipt.slice(0, 12)}… but committed ${current.receipt.slice(0, 12)}…`,
              createdAt: nowIso,
            });
            if (storedClaim && !storedClaim.caseIds.includes(conflictCase.id)) {
              storedClaim.caseIds.push(conflictCase.id);
            }
          }
        }

        remaining.push(pending);
      }

      pendingList = remaining;
    }

    this.state.pendingGateParents = pendingList;
  }

  // Gate claim intake (H2 school arrival & H3 afternoon boarding)

  private collectKnownReceiptsOnTrip(tripId: string): Set<string> {
    const known = new Set<string>();
    for (const s of this.state.stopEvents ?? []) {
      if (s.tripId === tripId) known.add(s.receipt);
    }
    for (const r of this.state.releaseEvents ?? []) {
      if (r.tripId === tripId) known.add(r.receipt);
    }
    for (const g of this.state.gateClaims ?? []) {
      if (g.tripId === tripId) {
        known.add(g.receipt);
        for (const rHash of Object.values(g.riderReceipts)) {
          known.add(rHash);
        }
      }
    }
    return known;
  }

  /**
   * Verifies both signed gate observed-set Merkle roots and the giver's signed parent map.
   * - Matched riders with exact committed parent receipts advance custody immediately.
   * - Matched riders whose parent receipt has not arrived yet are held pending.
   * - Differing observed lists or conflicting parent receipts automatically open safeguarding cases.
   */
  submitGateClaim(
    evidence: GateEvidence,
    opts: { allowOfflineWindow?: boolean | undefined } = {},
  ):
    | {
        ok: true;
        claimId: string;
        receipt: string;
        rootsMatch: boolean;
        matchedRiderIds: string[];
        observedBothRiderIds: string[];
        pendingParentRiderIds: string[];
        conflictRiderIds: string[];
        mismatchRiderIds: string[];
        riderReceipts: Record<string, string>;
        mismatchCaseId: string | null;
        caseIds: string[];
        idempotentReplay: boolean;
      }
    | StoreErrorResult {
    const verdict = verifyGateEvidence(evidence);
    if (!verdict.ok || !verdict.receipt) {
      const isSigErr =
        verdict.errors.includes('receiver_signature_invalid') ||
        verdict.errors.includes('giver_signature_invalid');
      return {
        ok: false,
        statusCode: isSigErr ? 401 : 400,
        error: verdict.errors[0] ?? 'invalid_gate_evidence',
        message: `Gate batch verification failed: ${verdict.errors.join(', ')}`,
        details: { errors: verdict.errors },
      };
    }

    // 1. Idempotent retry check
    const existing = (this.state.gateClaims ?? []).find((g) => g.receipt === verdict.receipt);
    if (existing) {
      return {
        ok: true,
        claimId: existing.claimId,
        receipt: existing.receipt,
        rootsMatch: existing.rootsMatch,
        matchedRiderIds: [...existing.matchedRiderIds],
        observedBothRiderIds: [...existing.observedBothRiderIds],
        pendingParentRiderIds: [...existing.pendingParentRiderIds],
        conflictRiderIds: [...existing.conflictRiderIds],
        mismatchRiderIds: [...existing.mismatchRiderIds],
        riderReceipts: { ...existing.riderReceipts },
        mismatchCaseId: existing.caseIds[0] ?? null,
        caseIds: [...existing.caseIds],
        idempotentReplay: true,
      };
    }

    const { offer, ret } = evidence;
    const { scope } = offer;
    const trip = this.state.trips.find((t) => t.id === scope.tripId);
    if (!trip) {
      return {
        ok: false,
        statusCode: 404,
        error: 'trip_not_found',
        message: `Trip not found: ${scope.tripId}`,
      };
    }
    if (trip.status !== 'open') {
      return {
        ok: false,
        statusCode: 409,
        error: 'trip_closed',
        message: `Trip ${trip.id} is already closed`,
      };
    }
    if (!trip.schoolIds.includes(scope.schoolId)) {
      return {
        ok: false,
        statusCode: 400,
        error: 'school_not_on_trip',
        message: `School ${scope.schoolId} is not part of trip ${trip.id}`,
      };
    }

    // 2. Verify submitted school roster matches trip's riders at that school
    const schoolRiders = trip.riders.filter((r) => r.schoolId === scope.schoolId);
    const expectedRosterRefs = new Set(schoolRiders.map((r) => r.saltedRef));
    if (
      evidence.roster.length !== expectedRosterRefs.size ||
      evidence.roster.some((ref) => !expectedRosterRefs.has(ref))
    ) {
      return {
        ok: false,
        statusCode: 400,
        error: 'roster_mismatch',
        message: `Submitted gate roster does not match riders assigned to ${scope.schoolId}`,
      };
    }

    // 3. Live 30s offer window & nonce uniqueness
    const now = this.now();
    if (!opts.allowOfflineWindow && (now < offer.issuedAt - CLOCK_SKEW_MS || now > offer.expiresAt)) {
      return {
        ok: false,
        statusCode: 400,
        error: 'expired_offer',
        message: 'Gate offer has expired for live intake; queue offline claims for sync',
      };
    }

    const nonceKey = `${scope.tripId}:gate:${offer.receiverKey}:${offer.nonce}`;
    if ((this.state.usedNonces ?? []).includes(nonceKey)) {
      return {
        ok: false,
        statusCode: 409,
        error: 'nonce_reused',
        message: 'Gate offer nonce has already been consumed',
      };
    }

    // 4. Disabled key check & Registry role/school credential check
    if (this.isKeyDisabledOrRevoked(offer.receiverKey) || this.isKeyDisabledOrRevoked(ret.giverKey)) {
      return {
        ok: false,
        statusCode: 403,
        error: 'device_key_disabled',
        message: 'One of the gate batch signing keys has been replaced or revoked',
      };
    }

    const reg = this.state.registry ?? DEFAULT_REGISTRY;
    const keyVerdict = checkGateKeys(reg, offer, ret, {
      tripSchoolIds: trip.schoolIds,
      at: opts.allowOfflineWindow ? ret.capturedAt : Math.max(ret.capturedAt, now),
    });
    if (!keyVerdict.ok) {
      const reason =
        keyVerdict.receiver.status === 'invalid'
          ? keyVerdict.receiver.error
          : keyVerdict.giver.status === 'invalid'
            ? keyVerdict.giver.error
            : 'unauthorized_key';
      return {
        ok: false,
        statusCode: 403,
        error: reason === 'wrong_school' ? 'school_scope_mismatch' : reason,
        message: `Gate credential check failed: ${reason}`,
        details: { receiver: keyVerdict.receiver, giver: keyVerdict.giver },
      };
    }

    const givingActorId = this.lookupRegistryHolderId(ret.giverKey, offer.giverRole);
    const receivingActorId = this.lookupRegistryHolderId(offer.receiverKey, offer.receiverRole);

    // 5. Process per-rider intersection, missing parents & mismatch / conflict cases
    const parentByRef = new Map(evidence.parents.map((p) => [p.childRef, p.parentReceipt]));
    const riderByRef = new Map(schoolRiders.map((r) => [r.saltedRef, r]));
    const knownReceipts = this.collectKnownReceiptsOnTrip(trip.id);
    const allowedParentKinds = EVENT_RULES[scope.phase].parents;
    const targetHolder = holderAfter(scope.phase, offer.receiverRole);
    const nowIso = new Date(now).toISOString();

    const matchedRiderIds: string[] = [];
    const observedBothRiderIds: string[] = [];
    const pendingParentRiderIds: string[] = [];
    const conflictRiderIds: string[] = [];
    const mismatchRiderIds: string[] = [];
    const riderReceiptsById: Record<string, string> = {};
    const createdCaseIds: string[] = [];

    for (const childRef of verdict.matched) {
      const rider = riderByRef.get(childRef);
      const claimedParent = parentByRef.get(childRef);
      const riderReceipt = verdict.riderReceipts[childRef];
      if (!rider || !claimedParent || !riderReceipt) continue;

      observedBothRiderIds.push(rider.id);

      const holderMatches =
        scope.phase === 'H2'
          ? rider.currentHolder === 'driver' &&
            (!rider.lastHolderActorId || !givingActorId || rider.lastHolderActorId === givingActorId)
          : rider.currentHolder === 'school' && rider.schoolId === scope.schoolId;

      const exactParentCommitted =
        holderMatches &&
        rider.lastReceiptHash === claimedParent &&
        rider.planVersion === scope.planVersion &&
        rider.expectedStages.includes(scope.phase) &&
        (rider.lastEventKind === undefined || allowedParentKinds.includes(rider.lastEventKind));

      const riderOnMorningLeg =
        rider.lastReceiptHash === null ||
        rider.lastEventKind === 'H1' ||
        (rider.lastEventKind === 'driver_transfer' &&
          this.resolveCommittedTransferLeg(trip.id, rider.lastReceiptHash) === 1);

      const canBufferPendingParent =
        !knownReceipts.has(claimedParent) &&
        rider.planVersion === scope.planVersion &&
        rider.expectedStages.includes(scope.phase) &&
        (scope.phase === 'H2'
          ? rider.lastReceiptHash === null ||
            (riderOnMorningLeg &&
              rider.currentHolder === 'driver' &&
              givingActorId !== null &&
              rider.lastHolderActorId !== undefined &&
              rider.lastHolderActorId !== givingActorId)
          : riderOnMorningLeg);

      if (exactParentCommitted) {
        rider.currentHolder = targetHolder;
        rider.lastReceiptHash = riderReceipt;
        rider.lastEventKind = scope.phase;
        if (receivingActorId) {
          rider.lastHolderActorId = receivingActorId;
        }
        matchedRiderIds.push(rider.id);
        riderReceiptsById[rider.id] = riderReceipt;
      } else if (canBufferPendingParent) {
        // Parent handover happened offline and has not reached the coordinator yet: hold pending
        pendingParentRiderIds.push(rider.id);
        const pendingList = (this.state.pendingGateParents ??= []);
        const alreadyPending = pendingList.some(
          (p) => p.tripId === trip.id && p.gateReceipt === verdict.receipt && p.riderId === rider.id,
        );
        if (!alreadyPending) {
          pendingList.push({
            tripId: trip.id,
            schoolId: scope.schoolId,
            phase: scope.phase,
            batchId: scope.batchId,
            gateReceipt: verdict.receipt,
            riderId: rider.id,
            childRef,
            requiredParentReceipt: claimedParent,
            riderReceiptOnCommit: riderReceipt,
            targetHolder,
            givingActorId,
            receivingActorId,
            giverKey: ret.giverKey,
            receiverKey: offer.receiverKey,
            giverObservedRoot: ret.observedRoot,
            receiverObservedRoot: offer.observedRoot,
            planVersion: scope.planVersion,
            createdAt: nowIso,
          });
        }
      } else {
        // Conflicting parent receipt or stale plan: keep current holder and open a parent_conflict case
        conflictRiderIds.push(rider.id);
        const conflictCase = this.openCaseInternal({
          tripId: trip.id,
          schoolId: scope.schoolId,
          riderId: rider.id,
          childRef,
          phase: scope.phase,
          kind: 'parent_conflict',
          observedBy: 'both',
          batchReceipt: verdict.receipt,
          giverKey: ret.giverKey,
          giverActorId: givingActorId,
          giverObservedRoot: ret.observedRoot,
          receiverKey: offer.receiverKey,
          receiverActorId: receivingActorId,
          receiverObservedRoot: offer.observedRoot,
          claimedParentReceipt: claimedParent,
          currentRiderReceipt: rider.lastReceiptHash,
          summary:
            rider.planVersion !== scope.planVersion
              ? `Stale plan at ${scope.phase} (${scope.schoolId}) for ${rider.id}: batch signed v${scope.planVersion} vs live v${rider.planVersion}`
              : `Parent receipt conflict at ${scope.phase} (${scope.schoolId}) for ${rider.id}: claimed ${claimedParent.slice(0, 12)}… vs current ${(rider.lastReceiptHash ?? 'none').slice(0, 12)}…`,
          createdAt: nowIso,
        });
        createdCaseIds.push(conflictCase.id);
      }
    }

    // Riders observed only by receiver or only by giver stay with their current holder & get a mismatch case
    for (const childRef of verdict.giverOnly) {
      const rider = riderByRef.get(childRef);
      if (!rider) continue;
      mismatchRiderIds.push(rider.id);
      const c = this.openCaseInternal({
        tripId: trip.id,
        schoolId: scope.schoolId,
        riderId: rider.id,
        childRef,
        phase: scope.phase,
        kind: 'gate_mismatch',
        observedBy: 'giver',
        batchReceipt: verdict.receipt,
        giverKey: ret.giverKey,
        giverActorId: givingActorId,
        giverObservedRoot: ret.observedRoot,
        receiverKey: offer.receiverKey,
        receiverActorId: receivingActorId,
        receiverObservedRoot: offer.observedRoot,
        summary: `Gate headcount mismatch at ${scope.phase} (${scope.schoolId}): ${rider.id} observed by ${offer.giverRole} only`,
        createdAt: nowIso,
      });
      createdCaseIds.push(c.id);
    }

    for (const childRef of verdict.receiverOnly) {
      const rider = riderByRef.get(childRef);
      if (!rider) continue;
      mismatchRiderIds.push(rider.id);
      const c = this.openCaseInternal({
        tripId: trip.id,
        schoolId: scope.schoolId,
        riderId: rider.id,
        childRef,
        phase: scope.phase,
        kind: 'gate_mismatch',
        observedBy: 'receiver',
        batchReceipt: verdict.receipt,
        giverKey: ret.giverKey,
        giverActorId: givingActorId,
        giverObservedRoot: ret.observedRoot,
        receiverKey: offer.receiverKey,
        receiverActorId: receivingActorId,
        receiverObservedRoot: offer.observedRoot,
        summary: `Gate headcount mismatch at ${scope.phase} (${scope.schoolId}): ${rider.id} observed by ${offer.receiverRole} only`,
        createdAt: nowIso,
      });
      createdCaseIds.push(c.id);
    }

    const rootsMatch =
      offer.observedRoot === ret.observedRoot && offer.observedCount === ret.observedCount;
    const claimNum = (this.state.gateClaims?.length ?? 0) + 1;
    const claimId = `claim-${scope.phase.toLowerCase()}-${scope.schoolId}-${claimNum}`;

    (this.state.gateClaims ??= []).push({
      claimId,
      receipt: verdict.receipt,
      tripId: trip.id,
      schoolId: scope.schoolId,
      phase: scope.phase,
      batchId: scope.batchId,
      planVersion: scope.planVersion,
      givingActorId,
      receivingActorId,
      rootsMatch,
      matchedRiderIds,
      observedBothRiderIds,
      pendingParentRiderIds,
      conflictRiderIds,
      mismatchRiderIds,
      riderReceipts: riderReceiptsById,
      caseIds: createdCaseIds,
      committedAt: nowIso,
      evidence: structuredClone(evidence),
    });
    (this.state.usedNonces ??= []).push(nonceKey);
    // Promote any downstream queued gate batches (e.g. H3 buffered while waiting for this H2)
    for (const riderReceipt of Object.values(riderReceiptsById)) {
      this.resolvePendingGateParents(trip, riderReceipt, scope.phase);
    }
    this.save();
    try {
      this.eventHook?.onGateClaimCommitted?.({
        tripId: trip.id,
        schoolId: scope.schoolId,
        phase: scope.phase,
        matchedRiderIds: [...matchedRiderIds],
        mismatchRiderIds: [...mismatchRiderIds],
        conflictRiderIds: [...conflictRiderIds],
        givingActorId,
        receivingActorId,
        caseIds: [...createdCaseIds],
      });
    } catch (err) {
      this.eventHook?.onHookError?.(err);
    }
    return {
      ok: true,
      claimId,
      receipt: verdict.receipt,
      rootsMatch,
      matchedRiderIds,
      observedBothRiderIds,
      pendingParentRiderIds,
      conflictRiderIds,
      mismatchRiderIds,
      riderReceipts: riderReceiptsById,
      mismatchCaseId: createdCaseIds[0] ?? null,
      caseIds: createdCaseIds,
      idempotentReplay: false,
    };
  }

  // Plan & case reads + mismatched claim case creation

  private openCaseInternal(
    spec: Omit<CustodyCase, 'id' | 'status'>,
  ): CustodyCase {
    const cases = (this.state.cases ??= []);
    const dup = cases.find(
      (c) => c.batchReceipt === spec.batchReceipt && c.riderId === spec.riderId && c.kind === spec.kind,
    );
    if (dup) return dup;

    const created: CustodyCase = {
      id: `case-${String(cases.length + 1).padStart(4, '0')}`,
      status: 'open',
      ...spec,
    };
    cases.push(created);
    return created;
  }

  /**
   * Authorises a designated collector on a child's plan and increments `planVersion`.
   */
  authorizeCollectorOnPlan(
    caller: Actor,
    input: {
      tripId: string;
      riderIds: string[];
      collectorActorId: string;
      collectorKeyHex: string;
      stopId: string;
      expectedVersion: number;
    },
  ): { ok: true; updatedRiders: Rider[] } | StoreErrorResult {
    if (!isValidPublicKeyHex(input.collectorKeyHex)) {
      return { ok: false, statusCode: 400, error: 'invalid_public_key', message: 'Invalid collector publicKeyHex' };
    }
    const trip = this.state.trips.find((t) => t.id === input.tripId);
    if (!trip) {
      return { ok: false, statusCode: 404, error: 'trip_not_found', message: `Trip not found: ${input.tripId}` };
    }

    const riders: Rider[] = [];
    for (const rId of input.riderIds) {
      const r = trip.riders.find((x) => x.id === rId);
      if (!r) {
        return { ok: false, statusCode: 404, error: 'rider_not_found', message: `Rider not found: ${rId}` };
      }
      if (caller.role !== 'guardian' || !r.guardianIds.includes(caller.id)) {
        return {
          ok: false,
          statusCode: 403,
          error: 'unauthorized_plan_edit',
          message: `Guardian ${caller.id} is not authorised to edit plan for ${r.id}`,
        };
      }
      if (r.planVersion !== input.expectedVersion) {
        return {
          ok: false,
          statusCode: 409,
          error: 'version_conflict',
          message: `Expected plan v${input.expectedVersion} for ${r.id}, found v${r.planVersion}`,
        };
      }
      riders.push(r);
    }

    const nowIso = new Date(this.now()).toISOString();
    const isGatePickup = input.stopId.startsWith('gate:');

    for (const rider of riders) {
      rider.planVersion += 1;
      rider.authorizedCollector = {
        collectorActorId: input.collectorActorId,
        collectorKeyHex: input.collectorKeyHex,
        stopId: input.stopId,
        authorizedByActorId: caller.id,
        authorizedAt: nowIso,
      };
      if (isGatePickup) {
        rider.expectedStages = rider.expectedStages.filter((s) => s !== 'H3' && s !== 'H4');
      }
    }

    this.save();
    return { ok: true, updatedRiders: structuredClone(riders) };
  }

  /**
   * Serves role-scoped, child-specific expected stages, current holder, witness accounts
   * and open mismatch/conflict cases for a trip.
   */
  getPlansForActor(
    tripId: string,
    actor: Actor,
  ): { trip: PublicTripMeta; schools: School[]; plans: ChildPlanRead[] } | undefined {
    const trip = this.state.trips.find((t) => t.id === tripId);
    if (!trip) return undefined;

    const scopedRiders = this.filterRiders(trip, actor);
    const stopEvents = (this.state.stopEvents ?? []).filter((e) => e.tripId === tripId);
    const releaseEvents = (this.state.releaseEvents ?? []).filter((e) => e.tripId === tripId);
    const gateClaims = (this.state.gateClaims ?? []).filter((g) => g.tripId === tripId);
    const pendingGate = (this.state.pendingGateParents ?? []).filter((p) => p.tripId === tripId);
    const pendingStops = (this.state.pendingStopParents ?? []).filter((p) => p.tripId === tripId);
    const openCases = (this.state.cases ?? []).filter((c) => c.tripId === tripId && c.status === 'open');
    const resolvedCases = (this.state.cases ?? []).filter((c) => c.tripId === tripId && c.status === 'resolved');
    const allResolutions = (this.state.caseResolutions ?? []).filter((r) => r.tripId === tripId);

    const plans: ChildPlanRead[] = scopedRiders.map((rider) => {
      const witnessAccounts: WitnessAccountEntry[] = [];

      for (const s of stopEvents) {
        if (s.evidence.offer.children.some((c) => c.childRef === rider.saltedRef)) {
          witnessAccounts.push({
            kind: 'stop',
            event: s.event,
            receiptHash: s.receipt,
            riderReceiptHash: s.receipt,
            giverRole: s.evidence.offer.giverRole,
            giverKey: s.evidence.ret.giverKey,
            giverActorId: s.givingActorId,
            receiverRole: s.evidence.offer.receiverRole,
            receiverKey: s.evidence.offer.receiverKey,
            receiverActorId: s.receivingActorId,
            capturedAt: new Date(s.evidence.ret.capturedAt).toISOString(),
            committedAt: s.committedAt,
            attestation: s.attestation ?? s.evidence.offer.attestation,
          });
        }
      }

      for (const rel of releaseEvents) {
        if (rel.statement.children.some((c) => c.childRef === rider.saltedRef)) {
          witnessAccounts.push({
            kind: 'release',
            event: 'self_release',
            receiptHash: rel.receipt,
            riderReceiptHash: rel.receipt,
            giverRole: 'driver',
            giverKey: rel.statement.driverKey,
            giverActorId: rel.driverActorId,
            receiverRole: null,
            receiverKey: null,
            receiverActorId: null,
            capturedAt: new Date(rel.statement.capturedAt).toISOString(),
            committedAt: rel.committedAt,
            attestation: 'driver_release',
          });
        }
      }

      for (const g of gateClaims) {
        const riderReceiptHash = g.riderReceipts[rider.id];
        if (riderReceiptHash !== undefined) {
          witnessAccounts.push({
            kind: 'gate',
            event: g.phase,
            receiptHash: g.receipt,
            riderReceiptHash,
            giverRole: g.evidence.offer.giverRole,
            giverKey: g.evidence.ret.giverKey,
            giverActorId: g.givingActorId,
            receiverRole: g.evidence.offer.receiverRole,
            receiverKey: g.evidence.offer.receiverKey,
            receiverActorId: g.receivingActorId,
            capturedAt: new Date(g.evidence.ret.capturedAt).toISOString(),
            committedAt: g.committedAt,
            attestation: 'two_device',
          });
        }
      }

      witnessAccounts.sort((a, b) => a.capturedAt.localeCompare(b.capturedAt));

      const riderPending = pendingGate
        .filter((p) => p.riderId === rider.id)
        .map((p) => ({
          batchId: p.batchId,
          phase: p.phase,
          requiredParentReceipt: p.requiredParentReceipt,
          targetHolder: p.targetHolder,
        }));

      const riderPendingStops = pendingStops.flatMap((p) =>
        p.requiredParents
          .filter((req) => req.riderId === rider.id)
          .map((req) => ({
            id: p.id,
            event: p.event,
            stopId: p.stopId,
            requiredParentReceipt: req.requiredParentReceipt,
          })),
      );

      const riderCases = openCases.filter(
        (c) => c.riderId === rider.id || (c.riderId === null && c.schoolId === rider.schoolId),
      );
      const riderResolvedCases = resolvedCases.filter(
        (c) => c.riderId === rider.id || (c.riderId === null && c.schoolId === rider.schoolId),
      );
      const riderResolutions = allResolutions.filter(
        (res) => res.riderId === rider.id || (res.riderId === null && res.schoolId === rider.schoolId),
      );

      return {
        riderId: rider.id,
        saltedRef: rider.saltedRef,
        displayName: rider.displayName,
        grade: rider.grade,
        schoolId: rider.schoolId,
        guardianIds: [...rider.guardianIds],
        planVersion: rider.planVersion,
        expectedStages: [...rider.expectedStages],
        currentHolder: rider.currentHolder,
        lastReceiptHash: rider.lastReceiptHash,
        lastEventKind: rider.lastEventKind ?? null,
        lastHolderActorId: rider.lastHolderActorId ?? null,
        authorizedCollector: rider.authorizedCollector ? structuredClone(rider.authorizedCollector) : null,
        witnessAccounts,
        pendingGateBatches: riderPending,
        ...(riderPendingStops.length > 0 ? { pendingStopHandovers: riderPendingStops } : {}),
        openCases: structuredClone(riderCases),
        resolvedCases: structuredClone(riderResolvedCases),
        resolutions: structuredClone(riderResolutions),
      };
    });

    const visibleSchoolIds =
      actor.role === 'gate_staff' && actor.schoolId
        ? new Set([actor.schoolId])
        : actor.role === 'guardian'
          ? new Set(scopedRiders.map((r) => r.schoolId))
          : new Set(trip.schoolIds);
    const schools = this.state.schools.filter((s) => visibleSchoolIds.has(s.id));

    return {
      trip: toPublicTripMeta(trip),
      schools: structuredClone(schools),
      plans,
    };
  }

  /** Lists safeguarding cases visible to the requesting actor's role scope. */
  listCasesForActor(
    actor: Actor,
    filter: { tripId?: string | undefined; status?: 'open' | 'resolved' | undefined } = {},
  ): CustodyCase[] {
    const all = this.state.cases ?? [];
    const filtered = all.filter((c) => {
      if (filter.tripId !== undefined && c.tripId !== filter.tripId) return false;
      if (filter.status !== undefined && c.status !== filter.status) return false;

      const trip = this.state.trips.find((t) => t.id === c.tripId);
      if (!trip) return false;

      switch (actor.role) {
        case 'reviewer':
          return true;
        case 'driver':
          return this.isTripDriver(trip, actor.id);
        case 'gate_staff':
          return actor.schoolId !== undefined && c.schoolId === actor.schoolId;
        case 'guardian': {
          if (c.riderId === null) {
            return trip.riders.some(
              (r) => r.schoolId === c.schoolId && r.guardianIds.includes(actor.id),
            );
          }
          const rider = trip.riders.find((r) => r.id === c.riderId);
          return rider ? rider.guardianIds.includes(actor.id) : false;
        }
        case 'collector': {
          if (c.riderId === null) return false;
          const rider = trip.riders.find((r) => r.id === c.riderId);
          return rider?.authorizedCollector?.collectorActorId === actor.id;
        }
      }
    });

    return structuredClone(filtered);
  }

  /** Checks that the caller's role scope covers the trip, school and target riders before opening a case. */
  private checkCaseCreationScope(
    caller: Actor,
    trip: Trip,
    schoolId: string,
    targetRiderIds: (string | null)[],
  ): StoreErrorResult | null {
    if (!trip.schoolIds.includes(schoolId)) {
      return {
        ok: false,
        statusCode: 400,
        error: 'school_not_on_trip',
        message: `School ${schoolId} is not part of trip ${trip.id}`,
      };
    }

    switch (caller.role) {
      case 'reviewer':
        return null;
      case 'driver':
        if (!this.isTripDriver(trip, caller.id)) {
          return {
            ok: false,
            statusCode: 403,
            error: 'forbidden',
            message: 'Driver is not assigned to this trip',
          };
        }
        return null;
      case 'gate_staff':
        if (!caller.schoolId || caller.schoolId !== schoolId) {
          return {
            ok: false,
            statusCode: 403,
            error: 'school_scope_mismatch',
            message: 'Gate staff may only open cases for their own school',
          };
        }
        return null;
      case 'guardian': {
        const mySchoolRiders = trip.riders.filter(
          (r) => r.schoolId === schoolId && r.guardianIds.includes(caller.id),
        );
        if (mySchoolRiders.length === 0) {
          return {
            ok: false,
            statusCode: 403,
            error: 'forbidden',
            message: 'Guardian has no children at this school on this trip',
          };
        }
        const myIds = new Set(mySchoolRiders.map((r) => r.id));
        if (targetRiderIds.some((id) => id !== null && !myIds.has(id))) {
          return {
            ok: false,
            statusCode: 403,
            error: 'forbidden',
            message: 'Guardian may only open cases involving their own children',
          };
        }
        return null;
      }
      case 'collector': {
        const myAuthorizedRiders = trip.riders.filter(
          (r) => r.schoolId === schoolId && r.authorizedCollector?.collectorActorId === caller.id,
        );
        const myIds = new Set(myAuthorizedRiders.map((r) => r.id));
        if (
          myIds.size === 0 ||
          targetRiderIds.length === 0 ||
          targetRiderIds.some((id) => id === null || !myIds.has(id))
        ) {
          return {
            ok: false,
            statusCode: 403,
            error: 'forbidden',
            message: 'Collector may only open cases for children they are authorised to collect',
          };
        }
        return null;
      }
    }
  }

  /**
   * Explicitly opens safeguarding case(s) from two verifiable, mismatched witness claims
   * (either full `GateEvidence` or a scanned `gate-offer` + `gate-return` QR pair).
   * Enforces the same role, trip, school and child scope checks as case reads.
   */
  createCaseFromClaims(
    caller: Actor,
    input: CreateCaseInput,
  ): { ok: true; cases: CustodyCase[] } | StoreErrorResult {
    const nowIso = new Date(this.now()).toISOString();

    if (input.kind === 'gate_evidence') {
      const verdict = verifyGateEvidence(input.evidence);
      if (!verdict.ok || !verdict.receipt) {
        return {
          ok: false,
          statusCode: 400,
          error: verdict.errors[0] ?? 'invalid_gate_evidence',
          message: `Cannot open case from invalid gate evidence: ${verdict.errors.join(', ')}`,
        };
      }
      const { offer, ret } = input.evidence;
      const trip = this.state.trips.find((t) => t.id === offer.scope.tripId);
      if (!trip) {
        return { ok: false, statusCode: 404, error: 'trip_not_found', message: `Trip not found: ${offer.scope.tripId}` };
      }

      if (verdict.giverOnly.length === 0 && verdict.receiverOnly.length === 0) {
        return {
          ok: false,
          statusCode: 400,
          error: 'claims_not_mismatched',
          message: 'Both signed gate observed sets match; no mismatch to open a case for',
        };
      }

      const mismatchedRefs = [...verdict.giverOnly, ...verdict.receiverOnly];
      const targetRiderIds = mismatchedRefs.map(
        (ref) => trip.riders.find((r) => r.saltedRef === ref)?.id ?? null,
      );
      const scopeErr = this.checkCaseCreationScope(caller, trip, offer.scope.schoolId, targetRiderIds);
      if (scopeErr) return scopeErr;

      const keyVerdict = checkGateKeys(this.state.registry ?? DEFAULT_REGISTRY, offer, ret, {
        tripSchoolIds: trip.schoolIds,
        at: ret.capturedAt,
      });
      if (!keyVerdict.ok) {
        return {
          ok: false,
          statusCode: 403,
          error: 'unauthorized_signer_key',
          message: 'Gate claim keys are not credentialed for this trip and school',
        };
      }

      const givingActorId = this.lookupRegistryHolderId(ret.giverKey, offer.giverRole);
      const receivingActorId = this.lookupRegistryHolderId(offer.receiverKey, offer.receiverRole);
      const created: CustodyCase[] = [];

      for (const ref of verdict.giverOnly) {
        const rider = trip.riders.find((r) => r.saltedRef === ref);
        created.push(
          this.openCaseInternal({
            tripId: trip.id,
            schoolId: offer.scope.schoolId,
            riderId: rider?.id ?? null,
            childRef: ref,
            phase: offer.scope.phase,
            kind: 'gate_mismatch',
            observedBy: 'giver',
            batchReceipt: verdict.receipt,
            giverKey: ret.giverKey,
            giverActorId: givingActorId,
            giverObservedRoot: ret.observedRoot,
            receiverKey: offer.receiverKey,
            receiverActorId: receivingActorId,
            receiverObservedRoot: offer.observedRoot,
            summary: `Mismatched gate claims at ${offer.scope.phase} (${offer.scope.schoolId}): ${rider?.id ?? ref.slice(0, 8)} observed by ${offer.giverRole} only`,
            createdAt: nowIso,
          }),
        );
      }

      for (const ref of verdict.receiverOnly) {
        const rider = trip.riders.find((r) => r.saltedRef === ref);
        created.push(
          this.openCaseInternal({
            tripId: trip.id,
            schoolId: offer.scope.schoolId,
            riderId: rider?.id ?? null,
            childRef: ref,
            phase: offer.scope.phase,
            kind: 'gate_mismatch',
            observedBy: 'receiver',
            batchReceipt: verdict.receipt,
            giverKey: ret.giverKey,
            giverActorId: givingActorId,
            giverObservedRoot: ret.observedRoot,
            receiverKey: offer.receiverKey,
            receiverActorId: receivingActorId,
            receiverObservedRoot: offer.observedRoot,
            summary: `Mismatched gate claims at ${offer.scope.phase} (${offer.scope.schoolId}): ${rider?.id ?? ref.slice(0, 8)} observed by ${offer.receiverRole} only`,
            createdAt: nowIso,
          }),
        );
      }

      this.save();
      return { ok: true, cases: structuredClone(created) };
    }

    // Compact scanned QR claim pair (`offer` + `ret` + signatures)
    const pairVerdict = checkGatePair(
      input.offer,
      input.receiverSignature,
      input.ret,
      input.giverSignature,
    );
    if (!pairVerdict.ok || !pairVerdict.receipt) {
      return {
        ok: false,
        statusCode: 400,
        error: pairVerdict.errors[0] ?? 'invalid_gate_pair',
        message: `Gate QR claim pair verification failed: ${pairVerdict.errors.join(', ')}`,
      };
    }
    if (pairVerdict.sameSet) {
      return {
        ok: false,
        statusCode: 400,
        error: 'claims_not_mismatched',
        message: 'Both witnesses signed identical observed roots; claims are not mismatched',
      };
    }

    const trip = this.state.trips.find((t) => t.id === input.offer.scope.tripId);
    if (!trip) {
      return {
        ok: false,
        statusCode: 404,
        error: 'trip_not_found',
        message: `Trip not found: ${input.offer.scope.tripId}`,
      };
    }

    const rider = input.riderId ? trip.riders.find((r) => r.id === input.riderId) : undefined;
    if (input.riderId !== undefined && !rider) {
      return { ok: false, statusCode: 404, error: 'rider_not_found', message: `Rider not found: ${input.riderId}` };
    }
    if (rider && rider.schoolId !== input.offer.scope.schoolId) {
      return {
        ok: false,
        statusCode: 400,
        error: 'rider_school_mismatch',
        message: `Rider ${rider.id} does not belong to school ${input.offer.scope.schoolId}`,
      };
    }

    const scopeErr = this.checkCaseCreationScope(
      caller,
      trip,
      input.offer.scope.schoolId,
      [rider?.id ?? null],
    );
    if (scopeErr) return scopeErr;

    const keyVerdict = checkGateKeys(this.state.registry ?? DEFAULT_REGISTRY, input.offer, input.ret, {
      tripSchoolIds: trip.schoolIds,
      at: input.ret.capturedAt,
    });
    if (!keyVerdict.ok) {
      return {
        ok: false,
        statusCode: 403,
        error: 'unauthorized_signer_key',
        message: 'Gate claim keys are not credentialed for this trip and school',
      };
    }

    const givingActorId = this.lookupRegistryHolderId(input.ret.giverKey, input.offer.giverRole);
    const receivingActorId = this.lookupRegistryHolderId(input.offer.receiverKey, input.offer.receiverRole);

    const opened = this.openCaseInternal({
      tripId: trip.id,
      schoolId: input.offer.scope.schoolId,
      riderId: rider?.id ?? null,
      childRef: rider?.saltedRef ?? null,
      phase: input.offer.scope.phase,
      kind: 'claim_dispute',
      batchReceipt: pairVerdict.receipt,
      giverKey: input.ret.giverKey,
      giverActorId: givingActorId,
      giverObservedRoot: input.ret.observedRoot,
      receiverKey: input.offer.receiverKey,
      receiverActorId: receivingActorId,
      receiverObservedRoot: input.offer.observedRoot,
      summary: `Disputed gate batch ${input.offer.scope.batchId} at ${input.offer.scope.phase} (${input.offer.scope.schoolId}): observed counts ${input.ret.observedCount} vs ${input.offer.observedCount}`,
      createdAt: nowIso,
    });

    this.save();
    return { ok: true, cases: [structuredClone(opened)] };
  }

  listStopHandoversForTrip(tripId: string): CommittedStopRecord[] {
    return structuredClone((this.state.stopEvents ?? []).filter((e) => e.tripId === tripId));
  }

  listGateClaimsForTrip(tripId: string): CommittedGateRecord[] {
    return structuredClone((this.state.gateClaims ?? []).filter((g) => g.tripId === tripId));
  }

  private resolveCommittedTransferLeg(tripId: string, receipt: string | null): 1 | 3 | 0 {
    let current = receipt;
    const visited = new Set<string>();
    while (current && !visited.has(current)) {
      visited.add(current);
      const stop = (this.state.stopEvents ?? []).find((s) => s.tripId === tripId && s.receipt === current);
      if (!stop) break;
      if (stop.event === 'H1') return 1;
      if (stop.event === 'H3') return 3;
      if (stop.event !== 'driver_transfer') return 0;
      current = stop.evidence.offer.children[0]?.priorReceipt ?? null;
    }
    return 0;
  }

  /**
   * Appends a safe, non-secret audit record for a rejected handover, gate claim, pass redemption,
   * offline sync item, self-release, SMS fallback attempt, or blocked route close.
   */
  recordRejectedEvent(input: {
    tripId: string | null;
    source: RejectedEventRecord['source'];
    event: RejectedEventRecord['event'];
    actorId: string | null;
    error: string;
    message: string;
    statusCode: number;
    riderIds?: string[] | undefined;
    childRefs?: string[] | undefined;
    schoolIds?: string[] | undefined;
    receiptHash?: string | undefined;
  }): RejectedEventRecord {
    const safeTripId = extractSafeString(input.tripId);
    const safeEvent = extractSafeEventKind(input.event);
    const trip = safeTripId ? this.state.trips.find((t) => t.id === safeTripId) : undefined;
    const resolvedRiderIds = new Set<string>(
      Array.isArray(input.riderIds) ? input.riderIds.filter((id): id is string => typeof id === 'string' && id.length > 0) : [],
    );
    const resolvedSchoolIds = new Set<string>(
      Array.isArray(input.schoolIds) ? input.schoolIds.filter((id): id is string => typeof id === 'string' && id.length > 0) : [],
    );

    if (trip && Array.isArray(input.childRefs)) {
      for (const ref of input.childRefs) {
        if (typeof ref !== 'string') continue;
        const rider = trip.riders.find((r) => r.saltedRef === ref);
        if (rider) {
          resolvedRiderIds.add(rider.id);
          resolvedSchoolIds.add(rider.schoolId);
        }
      }
    }
    if (trip) {
      for (const rId of resolvedRiderIds) {
        const rider = trip.riders.find((r) => r.id === rId);
        if (rider) resolvedSchoolIds.add(rider.schoolId);
      }
    }

    const list = (this.state.rejectedEvents ??= []);
    const record: RejectedEventRecord = {
      id: `rej-${String(list.length + 1).padStart(4, '0')}`,
      tripId: safeTripId,
      source: input.source,
      event: safeEvent,
      actorId: extractSafeString(input.actorId),
      error: input.error,
      message: input.message,
      statusCode: input.statusCode,
      riderIds: [...resolvedRiderIds],
      schoolIds: [...resolvedSchoolIds],
      ...(typeof input.receiptHash === 'string' ? { receiptHash: input.receiptHash } : {}),
      recordedAt: new Date(this.now()).toISOString(),
    };
    list.push(record);
    this.save();
    return structuredClone(record);
  }

  /** Lists persisted rejected events strictly scoped to the caller's role, school, or family. */
  listRejectedEventsForActor(
    actor: Actor,
    filter: { tripId?: string | undefined; source?: RejectedEventRecord['source'] | undefined } = {},
  ): RejectedEventRecord[] {
    const events = this.state.rejectedEvents ?? [];
    const filtered = events.filter((ev) => {
      if (filter.tripId !== undefined && ev.tripId !== filter.tripId) return false;
      if (filter.source !== undefined && ev.source !== filter.source) return false;

      if (actor.role === 'reviewer') return true;
      if (actor.role === 'collector') return ev.actorId === actor.id;

      const trip = ev.tripId ? this.state.trips.find((t) => t.id === ev.tripId) : undefined;
      if (actor.role === 'driver') {
        if (ev.actorId === actor.id) return true;
        return trip !== undefined && this.isTripDriver(trip, actor.id);
      }
      if (actor.role === 'gate_staff') {
        if (!actor.schoolId) return false;
        if (ev.schoolIds.includes(actor.schoolId)) return true;
        return ev.actorId === actor.id;
      }
      if (actor.role === 'guardian') {
        if (!trip || ev.riderIds.length === 0) return false;
        const ownIds = new Set(trip.riders.filter((r) => r.guardianIds.includes(actor.id)).map((r) => r.id));
        return ev.riderIds.every((id) => ownIds.has(id));
      }
      return false;
    });
    return structuredClone(filtered);
  }

  /**
   * True if `publicKeyHex` is an active key of a guardian of every child in
   * `childRefs` (salted refs, so each belongs to one trip). The pass proof
   * service uses it to accept a guardian's approval of a collector pass.
   */
  isGuardianKeyForChildren(publicKeyHex: string, childRefs: readonly string[]): boolean {
    const now = this.now();
    const riders = this.state.trips.flatMap((t) => t.riders);
    const activeFor = (actorId: string): boolean => {
      const rec = (this.state.enrolledKeys ?? []).find(
        (k) => k.actorId === actorId && k.role === 'guardian' && k.publicKeyHex === publicKeyHex,
      );
      if (rec) return rec.status === 'active' && (rec.expiresAtMs === undefined || now < rec.expiresAtMs);
      const actor = this.state.actors.find((a) => a.id === actorId && a.role === 'guardian');
      return actor?.publicKeyHex === publicKeyHex && !this.isKeyDisabledOrRevoked(publicKeyHex);
    };
    return (
      childRefs.length > 0 &&
      childRefs.every((ref) => {
        const rider = riders.find((r) => r.saltedRef === ref);
        return rider !== undefined && rider.guardianIds.some(activeFor);
      })
    );
  }
}
