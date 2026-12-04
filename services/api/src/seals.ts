import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  buildTripSeal,
  checkDayManifest,
  dayManifestDigest,
  fromHex,
  hash,
  HASH_LEN,
  KEY_LEN,
  MANIFEST_DAY_MAX_MS,
  planEditsRoot,
  POLICY_ID_LEN,
  receiptInclusion,
  receiptsRoot,
  signDayManifest,
  sortStops,
  toHex,
  tripRef,
  utf8,
  verifyInclusion,
  type DayManifest,
  type GateStage,
  type ManifestTrip,
  type SealBatchInput,
  type SealOutcome,
  type SignedDayManifest,
  type StopStage,
  type TripDayEvidence,
  type TripSealDatum,
  type TripSealRedeemer,
} from '@proofpath/protocol';
import { DEFAULT_REGISTRY } from './seed.js';
import type {
  Actor,
  Rider,
  StoredDayManifest,
  StoredTripSealRecord,
  StoreErrorResult,
  StoreState,
  Trip,
  TripStore,
} from './store.js';

// ============================================================================
// Day Manifest Export, Trip Seal Builder & Role-Scoped Merkle Inclusion Proofs
// ============================================================================

export interface CoordinatorKeyPair {
  publicKeyHex: string;
  secretKeyHex: string;
}

export interface PreprodSealRunRecord {
  network: string;
  seal: {
    policyId: string;
    address: string;
  };
  manifestDigest: string;
  dayStart: number;
  cutoff: number;
  txHash: string;
  trips: {
    tripId: string;
    tripRef: string;
    unit: string;
    outcome: SealOutcome;
    faults: ('missing_required' | 'mismatch')[];
    batches: number;
    receiptsRoot: string;
  }[];
  midnight?: {
    contractAddress: string;
    issueTxIds: string[];
    spendTxIds: string[];
  } | undefined;
  ranAt: string;
}

export interface SealServiceOptions {
  coordinatorKey?: CoordinatorKeyPair | undefined;
  schoolPolicyIds?: Record<string, string> | undefined;
  keysFixturePath?: string | undefined;
  preprodPlanPath?: string | undefined;
  preprodSealRunPath?: string | undefined;
}

export interface ExportManifestInput {
  vanId: string;
  dayStart?: number | undefined;
  cutoff?: number | undefined;
  tripIds?: string[] | undefined;
}

export interface RecordTripSealInput {
  tripId: string;
  cardanoTxHash: string;
  cardanoPolicyId?: string | undefined;
  cardanoAddress?: string | undefined;
  cardanoUnit?: string | undefined;
  midnightContractAddress?: string | undefined;
  midnightIssueTxIds?: string[] | undefined;
  midnightSpendTxIds?: string[] | undefined;
}

export interface FamilyInclusionProofView {
  receiptHash: string;
  kind: 'stop' | 'gate_rider' | 'gate_batch' | 'release';
  event: string;
  riderIds: string[];
  attestation: string;
  index: number;
  treeSize: number;
  siblings: string[];
  receiptsRoot: string;
  verified: boolean;
}

export interface TripSealAuditView {
  tripId: string;
  vanId: string;
  date: string;
  tripRef: string;
  dayStart: number;
  cutoff: number;
  outcome: SealOutcome;
  faults: ('missing_required' | 'mismatch')[];
  missingRequired: {
    missingGates: GateStage[];
    missingStops: number;
  };
  mismatches: {
    mismatchedBatchIds: string[];
    openCaseIds: string[];
    openCaseCount: number;
    refusedBatches: { batchId: string; phase: 'H2' | 'H3'; schoolId: string; reasons: string[] }[];
  };
  weakAttestations: {
    receiptHash: string;
    event: string;
    riderIds: string[];
    attestation: 'sms_otp';
    committedAt: string;
  }[];
  receiptsRoot: string;
  totalReceiptsCount: number;
  planVersion: number;
  planEditsRoot: string;
  manifestDigest: string | null;
  manifestExported: boolean;
  datum: TripSealDatum;
  redeemer?: TripSealRedeemer | undefined;
  inclusionProofs: FamilyInclusionProofView[];
  publishedSeal: (StoredTripSealRecord & { explorerUrl: string }) | null;
  midnightSummary: {
    contractAddress: string | null;
    spentPassCount: number;
    pendingSpendCount: number;
    issueTxIds: string[];
    spendTxIds: string[];
  };
}

interface ScopedReceiptEntry {
  receiptHash: string;
  kind: 'stop' | 'gate_rider' | 'gate_batch' | 'release';
  event: string;
  riderIds: string[];
  schoolIds: string[];
  guardianIds: string[];
  collectorActorIds: string[];
  attestation: string;
}

function findExistingPath(candidates: string[]): string | null {
  for (const p of candidates) {
    if (existsSync(p)) return p;
  }
  return null;
}

function loadDefaultCoordinatorKey(explicitPath?: string): CoordinatorKeyPair | null {
  if (process.env.COORDINATOR_PUBLIC_KEY_HEX && process.env.COORDINATOR_SECRET_KEY_HEX) {
    return {
      publicKeyHex: process.env.COORDINATOR_PUBLIC_KEY_HEX.trim(),
      secretKeyHex: process.env.COORDINATOR_SECRET_KEY_HEX.trim(),
    };
  }
  const candidates = [
    ...(explicitPath ? [explicitPath] : []),
    resolve(process.cwd(), 'fixtures/keys.json'),
    resolve(process.cwd(), '../../fixtures/keys.json'),
  ];
  const filePath = findExistingPath(candidates);
  if (!filePath) return null;
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as {
      coordinator?: { publicKeyHex?: string; secretKeyHex?: string };
    };
    if (parsed.coordinator?.publicKeyHex && parsed.coordinator?.secretKeyHex) {
      return {
        publicKeyHex: parsed.coordinator.publicKeyHex,
        secretKeyHex: parsed.coordinator.secretKeyHex,
      };
    }
  } catch {
    return null;
  }
  return null;
}

function loadDefaultSchoolPolicyIds(explicitPath?: string): Record<string, string> {
  const candidates = [
    ...(explicitPath ? [explicitPath] : []),
    resolve(process.cwd(), 'contracts/deploy/preprod-plan.json'),
    resolve(process.cwd(), '../../contracts/deploy/preprod-plan.json'),
  ];
  const filePath = findExistingPath(candidates);
  if (!filePath) return {};
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as {
      issuers?: { id?: string; kind?: string; policyId?: string }[];
    };
    const map: Record<string, string> = {};
    for (const issuer of parsed.issuers ?? []) {
      if (issuer.kind === 'school' && issuer.id && issuer.policyId) {
        map[issuer.id] = issuer.policyId;
      }
    }
    return map;
  } catch {
    return {};
  }
}

function loadPreprodSealRun(explicitPath?: string): PreprodSealRunRecord | null {
  const candidates = [
    ...(explicitPath ? [explicitPath] : []),
    resolve(process.cwd(), 'contracts/deploy/preprod-seal-run.json'),
    resolve(process.cwd(), '../../contracts/deploy/preprod-seal-run.json'),
  ];
  const filePath = findExistingPath(candidates);
  if (!filePath) return null;
  try {
    return JSON.parse(readFileSync(filePath, 'utf8')) as PreprodSealRunRecord;
  } catch {
    return null;
  }
}

function tripSaltHex(salt: string): string {
  if (/^[0-9a-f]{64}$/i.test(salt)) {
    return salt.toLowerCase();
  }
  return toHex(hash(utf8('proofpath/trip-salt/v1\n'), utf8(salt)));
}

function isValidHexLen(value: string, byteLen: number): boolean {
  return typeof value === 'string' && new RegExp(`^[0-9a-f]{${byteLen * 2}}$`).test(value);
}

export class SealService {
  private readonly store: TripStore;
  private readonly coordinatorKey: CoordinatorKeyPair | null;
  private readonly schoolPolicyIds: Record<string, string>;
  private readonly preprodSealRunPath: string | undefined;

  constructor(store: TripStore, opts: SealServiceOptions = {}) {
    this.store = store;
    this.coordinatorKey = opts.coordinatorKey ?? loadDefaultCoordinatorKey(opts.keysFixturePath);
    this.schoolPolicyIds = {
      ...loadDefaultSchoolPolicyIds(opts.preprodPlanPath),
      ...(opts.schoolPolicyIds ?? {}),
    };
    this.preprodSealRunPath = opts.preprodSealRunPath;
  }

  private resolveSchoolPolicyId(schoolId: string): string {
    const known = this.schoolPolicyIds[schoolId];
    if (known && isValidHexLen(known, POLICY_ID_LEN)) {
      return known;
    }
    // Deterministic 28-byte fallback policy id for custom schools in isolated tests
    return toHex(hash(utf8('proofpath/school-policy/v1\n'), utf8(schoolId))).slice(0, POLICY_ID_LEN * 2);
  }

  private collectPlanEditDigests(state: StoreState, tripId: string): string[] {
    const entries: { ts: string; digest: string }[] = [];

    for (const edit of state.planEdits ?? []) {
      if (edit.tripId !== tripId) continue;
      const digest =
        edit.digest && isValidHexLen(edit.digest, HASH_LEN)
          ? edit.digest
          : toHex(hash(utf8('proofpath/plan-edit-record/v1\n'), utf8(edit.id), utf8(edit.signatureHex)));
      entries.push({ ts: edit.recordedAt, digest });
    }

    for (const pass of state.collectorPasses ?? []) {
      if (pass.tripId !== tripId) continue;
      if (pass.approvedAt && pass.proofPassId && isValidHexLen(pass.proofPassId, HASH_LEN)) {
        entries.push({ ts: pass.approvedAt, digest: pass.proofPassId });
      }
    }

    entries.sort((a, b) => a.ts.localeCompare(b.ts));
    return entries.map((e) => e.digest);
  }

  private buildManifestTrip(state: StoreState, trip: Trip): ManifestTrip {
    const planVersion = Math.max(1, ...trip.riders.map((r) => r.planVersion));
    const editsRoot = planEditsRoot(this.collectPlanEditDigests(state, trip.id));

    const schools = trip.schoolIds.map((schoolId) => ({
      schoolId,
      policyId: this.resolveSchoolPolicyId(schoolId),
    }));

    const gates: GateStage[] = [];
    for (const schoolId of trip.schoolIds) {
      const schoolRiders = trip.riders.filter((r) => r.schoolId === schoolId);
      if (schoolRiders.some((r) => r.expectedStages.includes('H2'))) {
        gates.push({ schoolId, phase: 'H2' });
      }
      if (schoolRiders.some((r) => r.expectedStages.includes('H3'))) {
        gates.push({ schoolId, phase: 'H3' });
      }
    }

    const rawStops: StopStage[] = [];
    const seenStopKeys = new Set<string>();
    const addStop = (childRef: string, kind: StopStage['kind']) => {
      const key = `${childRef}/${kind}`;
      if (!seenStopKeys.has(key)) {
        seenStopKeys.add(key);
        rawStops.push({ childRef, kind });
      }
    };

    const hasCommittedEvent = (childRef: string, event: StopStage['kind']): boolean => {
      if (event === 'self_release') {
        return (state.releaseEvents ?? []).some(
          (r) => r.tripId === trip.id && r.statement.children.some((c) => c.childRef === childRef),
        );
      }
      return (state.stopEvents ?? []).some(
        (s) =>
          s.tripId === trip.id &&
          s.event === event &&
          s.evidence.offer.children.some((c) => c.childRef === childRef),
      );
    };

    for (const rider of trip.riders) {
      if (rider.expectedStages.includes('H1')) {
        addStop(rider.saltedRef, 'H1');
      }
      if (rider.expectedStages.includes('H4')) {
        addStop(rider.saltedRef, 'H4');
      }
      if (rider.planChangeKind === 'direct_dropoff' || hasCommittedEvent(rider.saltedRef, 'direct_dropoff')) {
        addStop(rider.saltedRef, 'direct_dropoff');
      }
      if (rider.planChangeKind === 'gate_pickup' || hasCommittedEvent(rider.saltedRef, 'gate_pickup')) {
        addStop(rider.saltedRef, 'gate_pickup');
      }
      if (rider.planChangeKind === 'self_release' || hasCommittedEvent(rider.saltedRef, 'self_release')) {
        addStop(rider.saltedRef, 'self_release');
      }
    }

    return {
      tripId: trip.id,
      tripRef: tripRef(tripSaltHex(trip.salt), trip.id),
      planVersion,
      planEditsRoot: editsRoot,
      schools,
      gates,
      stops: sortStops(rawStops),
    };
  }

  private collectScopedReceipts(state: StoreState, trip: Trip): ScopedReceiptEntry[] {
    const entries: ScopedReceiptEntry[] = [];
    const riderByRef = new Map(trip.riders.map((r) => [r.saltedRef, r]));
    const riderById = new Map(trip.riders.map((r) => [r.id, r]));

    for (const s of state.stopEvents ?? []) {
      if (s.tripId !== trip.id) continue;
      const riders = s.evidence.offer.children
        .map((c) => riderByRef.get(c.childRef))
        .filter((r): r is Rider => r !== undefined);
      entries.push({
        receiptHash: s.receipt,
        kind: 'stop',
        event: s.event,
        riderIds: riders.map((r) => r.id),
        schoolIds: [...new Set(riders.map((r) => r.schoolId))],
        guardianIds: [...new Set(riders.flatMap((r) => r.guardianIds))],
        collectorActorIds: [
          ...new Set([
            ...(s.receivingActorId ? [s.receivingActorId] : []),
            ...riders
              .map((r) => r.authorizedCollector?.collectorActorId)
              .filter((id): id is string => id !== undefined),
          ]),
        ],
        attestation: s.attestation ?? s.evidence.offer.attestation,
      });
    }

    for (const rel of state.releaseEvents ?? []) {
      if (rel.tripId !== trip.id) continue;
      const riders = rel.statement.children
        .map((c) => riderByRef.get(c.childRef))
        .filter((r): r is Rider => r !== undefined);
      entries.push({
        receiptHash: rel.receipt,
        kind: 'release',
        event: 'self_release',
        riderIds: riders.map((r) => r.id),
        schoolIds: [...new Set(riders.map((r) => r.schoolId))],
        guardianIds: [...new Set(riders.flatMap((r) => r.guardianIds))],
        collectorActorIds: [],
        attestation: 'driver_release',
      });
    }

    for (const g of state.gateClaims ?? []) {
      if (g.tripId !== trip.id) continue;
      // Batch-level gate receipt (school/driver/reviewer scope)
      entries.push({
        receiptHash: g.receipt,
        kind: 'gate_batch',
        event: g.phase,
        riderIds: [...g.matchedRiderIds],
        schoolIds: [g.schoolId],
        guardianIds: [],
        collectorActorIds: [],
        attestation: 'two_device',
      });
      // Per-child matched receipts inside the gate batch (guardian-visible for their own children only)
      for (const [rId, rReceipt] of Object.entries(g.riderReceipts)) {
        const rider = riderById.get(rId);
        if (!rider) continue;
        entries.push({
          receiptHash: rReceipt,
          kind: 'gate_rider',
          event: g.phase,
          riderIds: [rider.id],
          schoolIds: [rider.schoolId],
          guardianIds: [...rider.guardianIds],
          collectorActorIds: rider.authorizedCollector ? [rider.authorizedCollector.collectorActorId] : [],
          attestation: 'two_device',
        });
      }
    }

    return entries;
  }

  private canActorSeeReceipt(actor: Actor, trip: Trip, entry: ScopedReceiptEntry): boolean {
    switch (actor.role) {
      case 'reviewer':
        return true;
      case 'driver':
        return this.store.isTripDriver(trip, actor.id);
      case 'gate_staff':
        return actor.schoolId !== undefined && entry.schoolIds.includes(actor.schoolId);
      case 'guardian':
        return entry.kind !== 'gate_batch' && entry.guardianIds.includes(actor.id);
      case 'collector':
        return entry.kind !== 'gate_batch' && entry.collectorActorIds.includes(actor.id);
    }
  }

  private resolveDayWindow(state: StoreState, trip: Trip, storedManifest?: StoredDayManifest): { dayStart: number; cutoff: number } {
    if (storedManifest) {
      return { dayStart: storedManifest.dayStart, cutoff: storedManifest.cutoff };
    }
    const now = this.store.now();
    const timestamps: number[] = [];
    for (const g of state.gateClaims ?? []) {
      if (g.tripId === trip.id) {
        timestamps.push(g.evidence.offer.issuedAt, g.evidence.offer.expiresAt);
      }
    }
    for (const s of state.stopEvents ?? []) {
      if (s.tripId === trip.id) {
        timestamps.push(s.evidence.offer.issuedAt, s.evidence.ret.capturedAt);
      }
    }
    for (const r of state.releaseEvents ?? []) {
      if (r.tripId === trip.id) {
        timestamps.push(r.statement.capturedAt);
      }
    }

    if (timestamps.length === 0) {
      const parsedDate = Date.parse(`${trip.date}T00:00:00.000Z`);
      const dayStart = Number.isFinite(parsedDate) ? parsedDate : now - 12 * 60 * 60 * 1000;
      const cutoff = Math.min(dayStart + MANIFEST_DAY_MAX_MS, Math.max(now, dayStart + 60_000));
      return { dayStart, cutoff };
    }

    const earliest = Math.min(...timestamps);
    const latest = Math.max(...timestamps);
    const dayStart = earliest - 60_000;
    const desiredCutoff = Math.max(latest + 60_000, now);
    const cutoff = Math.min(desiredCutoff, dayStart + MANIFEST_DAY_MAX_MS);
    return { dayStart, cutoff };
  }

  private buildTripDayEvidence(
    state: StoreState,
    trip: Trip,
    manifestTripOverride?: ManifestTrip,
  ): TripDayEvidence {
    const manifestTrip = manifestTripOverride ?? this.buildManifestTrip(state, trip);
    const tripGateClaims = (state.gateClaims ?? []).filter((g) => g.tripId === trip.id);
    const batches: SealBatchInput[] = tripGateClaims.map((g) => ({
      offer: g.evidence.offer,
      receiverSignature: g.evidence.receiverSignature,
      giver: {
        ret: g.evidence.ret,
        signature: g.evidence.giverSignature,
      },
    }));

    const committedStops: StopStage[] = [];
    for (const s of state.stopEvents ?? []) {
      if (s.tripId !== trip.id) continue;
      if (s.event === 'H2' || s.event === 'H3') continue;
      for (const child of s.evidence.offer.children) {
        committedStops.push({ childRef: child.childRef, kind: s.event });
      }
    }
    for (const rel of state.releaseEvents ?? []) {
      if (rel.tripId !== trip.id) continue;
      for (const child of rel.statement.children) {
        committedStops.push({ childRef: child.childRef, kind: 'self_release' });
      }
    }

    const openMismatchCases = (state.cases ?? []).filter(
      (c) =>
        c.tripId === trip.id &&
        c.status === 'open' &&
        (c.kind === 'gate_mismatch' ||
          c.kind === 'parent_conflict' ||
          c.kind === 'claim_dispute' ||
          c.kind === 'clock_skew'),
    );

    const scopedEntries = this.collectScopedReceipts(state, trip);
    const allReceipts = [...new Set(scopedEntries.map((e) => e.receiptHash))];

    return {
      trip: manifestTrip,
      batches,
      committedStops,
      openCases: openMismatchCases.length,
      receipts: allReceipts,
    };
  }

  /**
   * Builds, signs, verifies (via `@proofpath/protocol`'s `checkDayManifest`), and persists
   * a coordinator-signed Day Manifest plus per-trip `TripDayEvidence[]` for one van after the cutoff.
   */
  exportDayManifest(
    caller: Actor,
    input: ExportManifestInput,
  ):
    | {
        ok: true;
        record: StoredDayManifest;
        manifest: DayManifest;
        signed: SignedDayManifest;
        evidence: TripDayEvidence[];
      }
    | StoreErrorResult {
    if (caller.role !== 'reviewer' && caller.role !== 'driver') {
      return {
        ok: false,
        statusCode: 403,
        error: 'forbidden',
        message: 'Only a reviewer or the van driver may export a coordinator-signed day manifest',
      };
    }

    if (!this.coordinatorKey) {
      return {
        ok: false,
        statusCode: 503,
        error: 'coordinator_key_not_configured',
        message: 'Coordinator signing key is not configured for Day Manifest export',
      };
    }

    const snap = this.store.readState();
    const vanTrips = snap.trips.filter(
      (t) =>
        t.vanId === input.vanId &&
        (input.tripIds === undefined || input.tripIds.includes(t.id)),
    );
    if (vanTrips.length === 0) {
      return {
        ok: false,
        statusCode: 404,
        error: 'van_trips_not_found',
        message: `No trips found for van ${input.vanId}`,
      };
    }

    if (caller.role === 'driver' && !vanTrips.some((t) => this.store.isTripDriver(t, caller.id))) {
      return {
        ok: false,
        statusCode: 403,
        error: 'forbidden',
        message: `Driver ${caller.id} is not assigned to van ${input.vanId}`,
      };
    }

    const now = this.store.now();
    const derivedWindow = this.resolveDayWindow(snap, vanTrips[0]!);
    const dayStart = input.dayStart ?? derivedWindow.dayStart;
    const cutoff = input.cutoff ?? now;

    if (!(cutoff > dayStart) || cutoff - dayStart > MANIFEST_DAY_MAX_MS) {
      return {
        ok: false,
        statusCode: 400,
        error: 'day_too_long',
        message: 'Manifest window must satisfy 0 < cutoff - dayStart <= 24 hours',
      };
    }

    if (now < cutoff) {
      return {
        ok: false,
        statusCode: 409,
        error: 'before_cutoff',
        message: 'Cannot export a day manifest before its cutoff time has passed',
      };
    }

    const manifestTrips = vanTrips.map((trip) => this.buildManifestTrip(snap, trip));
    const manifest: DayManifest = {
      vanId: input.vanId,
      dayStart,
      cutoff,
      issuedAt: now,
      coordinatorKey: this.coordinatorKey.publicKeyHex,
      trips: manifestTrips,
    };

    const secretKeyBytes = fromHex(this.coordinatorKey.secretKeyHex, KEY_LEN);
    const signed = signDayManifest(manifest, secretKeyBytes);
    const checkErrors = checkDayManifest(signed, {
      coordinatorKey: this.coordinatorKey.publicKeyHex,
      now,
    });
    if (checkErrors.length > 0) {
      return {
        ok: false,
        statusCode: 400,
        error: checkErrors[0] ?? 'invalid_manifest',
        message: `Generated Day Manifest failed protocol validation: ${checkErrors.join(', ')}`,
        details: { errors: checkErrors },
      };
    }

    const digest = dayManifestDigest(manifest);
    const evidence = vanTrips.map((trip, idx) =>
      this.buildTripDayEvidence(snap, trip, manifestTrips[idx]!),
    );
    const nowIso = new Date(now).toISOString();
    const record: StoredDayManifest = {
      vanId: input.vanId,
      dayStart,
      cutoff,
      issuedAt: now,
      manifestDigest: digest,
      signed,
      evidence,
      createdAt: nowIso,
    };

    this.store.transact((state) => {
      const list = (state.dayManifests ??= []);
      const idx = list.findIndex((m) => m.manifestDigest === digest);
      if (idx >= 0) {
        list[idx] = record;
      } else {
        list.push(record);
      }
    });

    return { ok: true, record: structuredClone(record), manifest, signed, evidence: structuredClone(evidence) };
  }

  getLatestDayManifest(
    caller: Actor,
    vanId: string,
  ): { ok: true; record: StoredDayManifest; signed: SignedDayManifest; evidence: TripDayEvidence[] } | StoreErrorResult {
    const snap = this.store.readState();
    const vanTrips = snap.trips.filter((t) => t.vanId === vanId);
    if (caller.role === 'guardian' || caller.role === 'collector') {
      return {
        ok: false,
        statusCode: 403,
        error: 'forbidden',
        message: 'Day manifests contain full van stage rosters and are restricted to drivers, gate staff, and reviewers',
      };
    }
    if (caller.role === 'driver' && !vanTrips.some((t) => this.store.isTripDriver(t, caller.id))) {
      return { ok: false, statusCode: 403, error: 'forbidden', message: `Driver is not assigned to van ${vanId}` };
    }
    if (
      caller.role === 'gate_staff' &&
      (!caller.schoolId || !vanTrips.some((t) => t.schoolIds.includes(caller.schoolId!)))
    ) {
      return { ok: false, statusCode: 403, error: 'school_scope_mismatch', message: 'Gate staff not scoped to this van' };
    }

    const manifests = (snap.dayManifests ?? []).filter((m) => m.vanId === vanId);
    const latest = manifests[manifests.length - 1];
    if (!latest) {
      return {
        ok: false,
        statusCode: 404,
        error: 'manifest_not_found',
        message: `No exported day manifest found for van ${vanId}`,
      };
    }
    const evidence =
      latest.evidence ??
      latest.signed.manifest.trips.map((mt) => {
        const trip = snap.trips.find((t) => t.id === mt.tripId);
        return trip
          ? this.buildTripDayEvidence(snap, trip, mt)
          : { trip: mt, batches: [], committedStops: [], openCases: 0, receipts: [] };
      });
    return {
      ok: true,
      record: structuredClone(latest),
      signed: structuredClone(latest.signed),
      evidence: structuredClone(evidence),
    };
  }

  /**
   * Computes a trip's exact Cardano seal datum via `@proofpath/protocol`'s `buildTripSeal`,
   * separating missing required stages from mismatches, flagging weak `sms_otp` attestations,
   * attaching Cardano + Midnight seal receipts, and building role-scoped family Merkle inclusion proofs.
   */
  getTripSealView(
    caller: Actor,
    tripId: string,
  ): { ok: true; seal: TripSealAuditView } | StoreErrorResult {
    const snap = this.store.readState();
    const trip = snap.trips.find((t) => t.id === tripId);
    if (!trip) {
      return { ok: false, statusCode: 404, error: 'trip_not_found', message: `Trip not found: ${tripId}` };
    }

    // Strict role scoping for trip visibility
    if (caller.role === 'driver' && !this.store.isTripDriver(trip, caller.id)) {
      return { ok: false, statusCode: 403, error: 'forbidden', message: 'Driver is not assigned to this trip' };
    }
    if (caller.role === 'gate_staff' && (!caller.schoolId || !trip.schoolIds.includes(caller.schoolId))) {
      return { ok: false, statusCode: 403, error: 'school_scope_mismatch', message: 'Gate staff not scoped to this trip' };
    }
    if (caller.role === 'guardian' && !trip.riders.some((r) => r.guardianIds.includes(caller.id))) {
      return { ok: false, statusCode: 403, error: 'forbidden', message: 'Guardian has no children on this trip' };
    }
    if (
      caller.role === 'collector' &&
      !trip.riders.some((r) => r.authorizedCollector?.collectorActorId === caller.id)
    ) {
      return { ok: false, statusCode: 403, error: 'forbidden', message: 'Collector is not authorised on this trip' };
    }

    const storedManifest = [...(snap.dayManifests ?? [])]
      .reverse()
      .find((m) => m.vanId === trip.vanId && m.signed.manifest.trips.some((mt) => mt.tripId === trip.id));

    const manifestTrip =
      storedManifest?.signed.manifest.trips.find((mt) => mt.tripId === trip.id) ??
      this.buildManifestTrip(snap, trip);

    const { dayStart, cutoff } = this.resolveDayWindow(snap, trip, storedManifest);

    const tripGateClaims = (snap.gateClaims ?? []).filter((g) => g.tripId === trip.id);
    const openMismatchCases = (snap.cases ?? []).filter(
      (c) =>
        c.tripId === trip.id &&
        c.status === 'open' &&
        (c.kind === 'gate_mismatch' ||
          c.kind === 'parent_conflict' ||
          c.kind === 'claim_dispute' ||
          c.kind === 'clock_skew'),
    );
    const scopedEntries = this.collectScopedReceipts(snap, trip);
    const evidence = this.buildTripDayEvidence(snap, trip, manifestTrip);
    const allReceipts = evidence.receipts;

    const built = buildTripSeal(evidence, {
      dayStart,
      cutoff,
      registry: snap.registry ?? DEFAULT_REGISTRY,
    });

    // Identify missing required gates cleanly
    const refusedBatchIds = new Set(built.refused.map((r) => r.batchId));
    const keptBatches = tripGateClaims.filter((g) => !refusedBatchIds.has(g.batchId));
    const missingGates = manifestTrip.gates.filter(
      (reqGate) => !keptBatches.some((b) => b.schoolId === reqGate.schoolId && b.phase === reqGate.phase),
    );
    const mismatchedBatchIds = keptBatches.filter((b) => !b.rootsMatch).map((b) => b.batchId);

    // Weak attestations (sms_otp), strictly scoped to caller visibility
    const weakAttestations = (snap.stopEvents ?? [])
      .filter((s) => {
        if (s.tripId !== trip.id) return false;
        if ((s.attestation ?? s.evidence.offer.attestation) !== 'sms_otp') return false;
        const entry = scopedEntries.find((e) => e.receiptHash === s.receipt);
        return entry ? this.canActorSeeReceipt(caller, trip, entry) : false;
      })
      .map((s) => ({
        receiptHash: s.receipt,
        event: s.event,
        riderIds: s.updatedRiders.map((r) => r.riderId),
        attestation: 'sms_otp' as const,
        committedAt: s.committedAt,
      }));

    // Role-scoped Merkle inclusion proofs verified against built.datum.receiptsRoot
    const visibleEntries = scopedEntries.filter((e) => this.canActorSeeReceipt(caller, trip, e));
    const rootBytes = fromHex(built.datum.receiptsRoot, HASH_LEN);
    const inclusionProofs: FamilyInclusionProofView[] = visibleEntries.map((entry) => {
      const proof = receiptInclusion(allReceipts, entry.receiptHash);
      const verified = verifyInclusion(
        fromHex(entry.receiptHash, HASH_LEN),
        proof.index,
        proof.treeSize,
        proof.siblings.map((s) => fromHex(s, HASH_LEN)),
        rootBytes,
      );
      return {
        receiptHash: entry.receiptHash,
        kind: entry.kind,
        event: entry.event,
        riderIds: entry.riderIds,
        attestation: entry.attestation,
        index: proof.index,
        treeSize: proof.treeSize,
        siblings: proof.siblings,
        receiptsRoot: built.datum.receiptsRoot,
        verified,
      };
    });

    // Published Cardano + Midnight seal receipt (either stored directly or matched in preprod-seal-run.json)
    const storedSeal = (snap.tripSeals ?? []).find((s) => s.tripId === trip.id);
    const preprodRun = loadPreprodSealRun(this.preprodSealRunPath);
    const matchedPreprodTrip = preprodRun?.trips.find(
      (pt) => pt.tripId === trip.id || pt.tripRef === manifestTrip.tripRef,
    );

    const publishedSeal: (StoredTripSealRecord & { explorerUrl: string }) | null = storedSeal
      ? {
          ...structuredClone(storedSeal),
          explorerUrl: `https://preprod.cardanoscan.io/transaction/${storedSeal.cardanoTxHash}`,
        }
      : matchedPreprodTrip && preprodRun
        ? {
            tripId: trip.id,
            vanId: trip.vanId,
            tripRef: matchedPreprodTrip.tripRef,
            outcome: matchedPreprodTrip.outcome,
            faults: [...matchedPreprodTrip.faults],
            receiptsRoot: matchedPreprodTrip.receiptsRoot,
            manifestDigest: preprodRun.manifestDigest,
            cardanoTxHash: preprodRun.txHash,
            cardanoPolicyId: preprodRun.seal.policyId,
            cardanoAddress: preprodRun.seal.address,
            cardanoUnit: matchedPreprodTrip.unit,
            ...(preprodRun.midnight?.contractAddress
              ? { midnightContractAddress: preprodRun.midnight.contractAddress }
              : {}),
            midnightIssueTxIds: [...(preprodRun.midnight?.issueTxIds ?? [])],
            midnightSpendTxIds: [...(preprodRun.midnight?.spendTxIds ?? [])],
            recordedByActorId: 'preprod-relayer',
            recordedAt: preprodRun.ranAt,
            explorerUrl: `https://preprod.cardanoscan.io/transaction/${preprodRun.txHash}`,
          }
        : null;

    // Scoped Midnight pass summary
    const tripPasses = (snap.collectorPasses ?? []).filter((p) => {
      if (p.tripId !== trip.id) return false;
      if (caller.role === 'reviewer' || caller.role === 'driver') return true;
      if (caller.role === 'guardian') return p.guardianActorId === caller.id;
      if (caller.role === 'collector') return p.collectorActorId === caller.id;
      if (caller.role === 'gate_staff') {
        return p.riderIds.some((rId) => trip.riders.find((r) => r.id === rId)?.schoolId === caller.schoolId);
      }
      return false;
    });
    const spentPassCount = tripPasses.filter((p) => p.status === 'used').length;
    const pendingSpendCount = (snap.preparedSpends ?? []).filter(
      (job) => job.tripId === trip.id && job.status !== 'confirmed' && tripPasses.some((p) => p.passId === job.passId),
    ).length;

    // Scope visible open case IDs so guardians never see another family's case IDs
    const visibleOpenCaseIds = openMismatchCases
      .filter((c) => {
        if (caller.role === 'reviewer' || caller.role === 'driver') return true;
        if (caller.role === 'gate_staff') return c.schoolId === caller.schoolId;
        if (caller.role === 'guardian') {
          if (!c.riderId) return trip.riders.some((r) => r.schoolId === c.schoolId && r.guardianIds.includes(caller.id));
          return trip.riders.find((r) => r.id === c.riderId)?.guardianIds.includes(caller.id) ?? false;
        }
        return false;
      })
      .map((c) => c.id);

    const scopedMissingGates =
      caller.role === 'gate_staff' && caller.schoolId
        ? missingGates.filter((g) => g.schoolId === caller.schoolId)
        : missingGates;

    const scopedMismatchedBatchIds =
      caller.role === 'guardian' || caller.role === 'collector'
        ? []
        : caller.role === 'gate_staff' && caller.schoolId
          ? keptBatches.filter((b) => !b.rootsMatch && b.schoolId === caller.schoolId).map((b) => b.batchId)
          : mismatchedBatchIds;

    const scopedRefusedBatches =
      caller.role === 'guardian' || caller.role === 'collector'
        ? []
        : caller.role === 'gate_staff' && caller.schoolId
          ? built.refused.filter((r) => r.schoolId === caller.schoolId)
          : built.refused;

    return {
      ok: true,
      seal: {
        tripId: trip.id,
        vanId: trip.vanId,
        date: trip.date,
        tripRef: manifestTrip.tripRef,
        dayStart,
        cutoff,
        outcome: built.datum.outcome,
        faults: built.datum.faults,
        missingRequired: {
          missingGates: scopedMissingGates,
          missingStops: built.redeemer.missingStops,
        },
        mismatches: {
          mismatchedBatchIds: scopedMismatchedBatchIds,
          openCaseIds: visibleOpenCaseIds,
          openCaseCount: openMismatchCases.length,
          refusedBatches: scopedRefusedBatches,
        },
        weakAttestations,
        receiptsRoot: built.datum.receiptsRoot,
        totalReceiptsCount: allReceipts.length,
        planVersion: manifestTrip.planVersion,
        planEditsRoot: manifestTrip.planEditsRoot,
        manifestDigest: storedManifest?.manifestDigest ?? null,
        manifestExported: Boolean(storedManifest),
        datum: built.datum,
        // Only reviewers and drivers receive the full relayer redeemer (contains school-wide batch payloads)
        ...(caller.role === 'reviewer' || caller.role === 'driver' ? { redeemer: built.redeemer } : {}),
        inclusionProofs,
        publishedSeal,
        midnightSummary: {
          contractAddress: publishedSeal?.midnightContractAddress ?? preprodRun?.midnight?.contractAddress ?? null,
          spentPassCount,
          pendingSpendCount,
          issueTxIds: publishedSeal?.midnightIssueTxIds ?? [],
          spendTxIds: publishedSeal?.midnightSpendTxIds ?? [],
        },
      },
    };
  }

  /**
   * Returns a single role-scoped Merkle inclusion proof proving `receiptHash` is included
   * in the trip's sealed `receiptsRoot`. Refuses `403` if a guardian/actor requests another family's receipt.
   */
  getReceiptInclusionProof(
    caller: Actor,
    tripId: string,
    receiptHash: string,
  ): { ok: true; proof: FamilyInclusionProofView } | StoreErrorResult {
    const snap = this.store.readState();
    const trip = snap.trips.find((t) => t.id === tripId);
    if (!trip) {
      return { ok: false, statusCode: 404, error: 'trip_not_found', message: `Trip not found: ${tripId}` };
    }

    const entries = this.collectScopedReceipts(snap, trip);
    const target = entries.find((e) => e.receiptHash === receiptHash);
    if (!target) {
      return {
        ok: false,
        statusCode: 404,
        error: 'receipt_not_found',
        message: `Receipt ${receiptHash.slice(0, 12)}… not found on trip ${tripId}`,
      };
    }

    if (!this.canActorSeeReceipt(caller, trip, target)) {
      return {
        ok: false,
        statusCode: 403,
        error: 'forbidden',
        message: 'Actor is not authorised to retrieve an inclusion proof for this receipt',
      };
    }

    const allReceipts = [...new Set(entries.map((e) => e.receiptHash))];
    const root = receiptsRoot(allReceipts);
    const proof = receiptInclusion(allReceipts, receiptHash);
    const verified = verifyInclusion(
      fromHex(receiptHash, HASH_LEN),
      proof.index,
      proof.treeSize,
      proof.siblings.map((s) => fromHex(s, HASH_LEN)),
      fromHex(root, HASH_LEN),
    );

    return {
      ok: true,
      proof: {
        receiptHash: target.receiptHash,
        kind: target.kind,
        event: target.event,
        riderIds: target.riderIds,
        attestation: target.attestation,
        index: proof.index,
        treeSize: proof.treeSize,
        siblings: proof.siblings,
        receiptsRoot: root,
        verified,
      },
    };
  }

  /**
   * Records published Cardano + Midnight seal transaction receipts for a trip (reviewer-only).
   */
  recordPublishedSeal(
    caller: Actor,
    input: RecordTripSealInput,
  ): { ok: true; record: StoredTripSealRecord & { explorerUrl: string } } | StoreErrorResult {
    if (caller.role !== 'reviewer') {
      return {
        ok: false,
        statusCode: 403,
        error: 'reviewer_role_required',
        message: 'Only a reviewer/relayer operator may record published on-chain seal receipts',
      };
    }

    if (!isValidHexLen(input.cardanoTxHash, HASH_LEN)) {
      return {
        ok: false,
        statusCode: 400,
        error: 'invalid_tx_hash',
        message: 'cardanoTxHash must be a 64-character lowercase hex transaction hash',
      };
    }
    if (input.cardanoPolicyId !== undefined && !isValidHexLen(input.cardanoPolicyId, POLICY_ID_LEN)) {
      return {
        ok: false,
        statusCode: 400,
        error: 'invalid_policy_id',
        message: 'cardanoPolicyId must be a 56-character lowercase hex policy ID',
      };
    }
    const isValidMidnightTxId = (id: string) =>
      typeof id === 'string' && /^[0-9a-f]{64,128}$/.test(id) && id.length % 2 === 0;
    if (
      (input.midnightIssueTxIds ?? []).some((id) => !isValidMidnightTxId(id)) ||
      (input.midnightSpendTxIds ?? []).some((id) => !isValidMidnightTxId(id))
    ) {
      return {
        ok: false,
        statusCode: 400,
        error: 'invalid_midnight_tx_id',
        message: 'Every Midnight issue/spend tx ID must be an even-length lowercase hex string (64–128 chars)',
      };
    }

    const sealView = this.getTripSealView(caller, input.tripId);
    if (!sealView.ok) return sealView;

    const nowIso = new Date(this.store.now()).toISOString();
    const record: StoredTripSealRecord = {
      tripId: sealView.seal.tripId,
      vanId: sealView.seal.vanId,
      tripRef: sealView.seal.tripRef,
      outcome: sealView.seal.outcome,
      faults: [...sealView.seal.faults],
      receiptsRoot: sealView.seal.receiptsRoot,
      manifestDigest: sealView.seal.manifestDigest ?? '',
      cardanoTxHash: input.cardanoTxHash,
      ...(input.cardanoPolicyId !== undefined ? { cardanoPolicyId: input.cardanoPolicyId } : {}),
      ...(input.cardanoAddress !== undefined ? { cardanoAddress: input.cardanoAddress } : {}),
      ...(input.cardanoUnit !== undefined ? { cardanoUnit: input.cardanoUnit } : {}),
      ...(input.midnightContractAddress !== undefined
        ? { midnightContractAddress: input.midnightContractAddress }
        : {}),
      midnightIssueTxIds: [...(input.midnightIssueTxIds ?? [])],
      midnightSpendTxIds: [...(input.midnightSpendTxIds ?? [])],
      recordedByActorId: caller.id,
      recordedAt: nowIso,
    };

    this.store.transact((state) => {
      const list = (state.tripSeals ??= []);
      const idx = list.findIndex((s) => s.tripId === record.tripId);
      if (idx >= 0) {
        list[idx] = record;
      } else {
        list.push(record);
      }
    });

    return {
      ok: true,
      record: {
        ...structuredClone(record),
        explorerUrl: `https://preprod.cardanoscan.io/transaction/${record.cardanoTxHash}`,
      },
    };
  }

  /** Returns the recorded live Cardano Preprod + Midnight rehearsal seal run (`contracts/deploy/preprod-seal-run.json`). */
  getPreprodSealRun(): (PreprodSealRunRecord & { explorerUrl: string }) | null {
    const run = loadPreprodSealRun(this.preprodSealRunPath);
    if (!run) return null;
    return {
      ...run,
      explorerUrl: `https://preprod.cardanoscan.io/transaction/${run.txHash}`,
    };
  }
}