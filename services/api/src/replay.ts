import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import {
  checkKey,
  CLOCK_SKEW_MS,
  EVENT_RULES,
  hash,
  holderAfter,
  toHex,
  utf8,
  verifyGateEvidence,
  verifyReleaseEvidence,
  verifyStopEvidence,
  type EventKind,
  type GateEvidence,
  type Holder,
  type ReleaseStatement,
  type Role,
  type StopEvidence,
} from '@proofpath/protocol';
import type { AlertService, OutboundDeliveryOutcome } from './alerts.js';
import {
  verifySmsFallbackConfirm,
  verifySmsFallbackRequest,
  type SmsFallbackConfirmPayload,
  type SmsFallbackRequestPayload,
} from './signed-actions.js';
import {
  extractSafeChildRefs,
  extractSafeEventKind,
  extractSafeString,
  type Actor,
  type CommittedReleaseRecord,
  type CommittedStopRecord,
  type PendingGateParent,
  type PendingReleaseParent,
  type PendingStopParent,
  type Rider,
  type SmsOtpChallengeRecord,
  type StoreErrorResult,
  type StoreState,
  type Trip,
  type TripStore,
} from './store.js';

// ============================================================================
// Capture-Time Validation, Offline Dependency Replay & Exceptional Routes
// ============================================================================

/** Maximum allowed future capture timestamp ahead of coordinator sync time before flagging review. */
export const MAX_FUTURE_CAPTURE_SKEW_MS = 60_000;
/** Maximum allowed difference between reporting device clock and coordinator sync time before flagging review. */
export const MAX_DEVICE_CLOCK_SKEW_MS = 120_000;
/** Maximum offline age of a queued capture before flagging review (matches 24h trip-day window). */
export const MAX_OFFLINE_BACKDATE_MS = 24 * 60 * 60 * 1000;

const SMS_OTP_TTL_MS = 5 * 60_000;
const SMS_OTP_MAX_ATTEMPTS = 3;

export type OfflineSyncItem =
  | {
      clientItemId?: string | undefined;
      kind: 'stop';
      evidence: StopEvidence;
      deviceClockMs?: number | undefined;
    }
  | {
      clientItemId?: string | undefined;
      kind: 'gate';
      evidence: GateEvidence;
      deviceClockMs?: number | undefined;
    }
  | {
      clientItemId?: string | undefined;
      kind: 'release';
      statement: ReleaseStatement;
      driverSignature: string;
      deviceClockMs?: number | undefined;
    };

export interface SyncOfflineQueueInput {
  deviceClockMs?: number | undefined;
  items: OfflineSyncItem[];
}

export interface SyncItemOutcome {
  clientItemId: string;
  kind: 'stop' | 'gate' | 'release';
  status: 'committed' | 'idempotent_replay' | 'buffered' | 'rejected';
  receipt?: string | undefined;
  claimId?: string | undefined;
  pendingId?: string | undefined;
  pendingParentRiderIds?: string[] | undefined;
  matchedRiderIds?: string[] | undefined;
  conflictRiderIds?: string[] | undefined;
  mismatchRiderIds?: string[] | undefined;
  error?: string | undefined;
  message?: string | undefined;
  flaggedForReview: boolean;
  clockFlags: string[];
  reviewCaseIds: string[];
}

export interface PromotedPendingItem {
  pendingId: string;
  kind: 'stop' | 'release';
  receipt: string;
  event: EventKind;
  riderIds: string[];
}

export interface SyncOfflineQueueResult {
  ok: true;
  syncTimeMs: number;
  deviceClockSkewMs: number | null;
  flaggedForReview: boolean;
  results: SyncItemOutcome[];
  promotedFromBuffer: PromotedPendingItem[];
}

export interface SelfReleaseInput {
  statement: ReleaseStatement;
  driverSignature: string;
  allowOfflineWindow?: boolean | undefined;
}

export interface SmsFallbackRequestInput {
  tripId: string;
  event: 'H1' | 'H4';
  stopId: string;
  planVersion: number;
  riderIds: string[];
  guardianActorId?: string | undefined;
  driverKeyHex: string;
  requestedAt: number;
  driverSignatureHex: string;
}

export interface SmsFallbackConfirmInput {
  challengeId: string;
  otpCode: string;
  driverKeyHex: string;
  confirmedAt: number;
  driverSignatureHex: string;
}

function hashOtpCode(challengeId: string, otpCode: string): string {
  return createHash('sha256')
    .update(`proofpath/sms-otp/v1\n${challengeId}\n${otpCode.trim()}`)
    .digest('hex');
}

function constantTimeHexEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  return timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
}

const EVENT_STAGE: Readonly<Record<EventKind, number>> = {
  H1: 1,
  H2: 2,
  direct_dropoff: 2,
  H3: 3,
  H4: 4,
  gate_pickup: 4,
  self_release: 4,
  driver_transfer: 0,
};

type PendingConflictError =
  | 'stale_plan_version'
  | 'parent_receipt_mismatch'
  | 'holder_mismatch'
  | 'self_release_not_authorized';

function resolveCommittedTransferStage(state: StoreState, tripId: string, receipt: string | null): number {
  let current = receipt;
  const visited = new Set<string>();
  while (current && !visited.has(current)) {
    visited.add(current);
    const stop = (state.stopEvents ?? []).find((s) => s.tripId === tripId && s.receipt === current);
    if (!stop) break;
    if (stop.event !== 'driver_transfer') {
      return EVENT_STAGE[stop.event];
    }
    current = stop.evidence.offer.children[0]?.priorReceipt ?? null;
  }
  return 0;
}

function resolveRiderEffectiveStage(state: StoreState, tripId: string, rider: Rider): number {
  if (!rider.lastEventKind) return 0;
  if (rider.lastEventKind === 'driver_transfer') {
    return resolveCommittedTransferStage(state, tripId, rider.lastReceiptHash);
  }
  return EVENT_STAGE[rider.lastEventKind];
}

function resolveActiveDriverFromState(state: StoreState, trip: Trip, rider: Rider): string {
  const transfer = [...(state.stopEvents ?? [])]
    .reverse()
    .find(
      (s) =>
        s.tripId === trip.id &&
        s.event === 'driver_transfer' &&
        s.updatedRiders.some((u) => u.riderId === rider.id),
    );
  if (transfer?.receivingActorId) return transfer.receivingActorId;
  if (trip.substituteDriverIds && trip.substituteDriverIds.length > 0) {
    return trip.substituteDriverIds[trip.substituteDriverIds.length - 1]!;
  }
  return trip.driverId;
}

/**
 * Returns a conflict error when a queued stop/self-release item's expected parent can no longer
 * commit cleanly (because a different parent already committed, the rider moved to the same or
 * later stage, the plan changed, or self-release permission was invalidated). Returns null only
 * when the queued item may still legitimately promote once its upstream event syncs.
 */
function classifyPendingParentConflict(
  state: StoreState,
  trip: Trip,
  known: ReadonlySet<string>,
  pendingEvent: EventKind,
  pendingPlanVersion: number,
  pendingGiverActorId: string | null,
  req: { riderId: string; requiredParentReceipt: string },
): PendingConflictError | null {
  const rider = trip.riders.find((r) => r.id === req.riderId);
  if (!rider || rider.planVersion !== pendingPlanVersion) {
    return 'stale_plan_version';
  }

  if (pendingEvent === 'self_release') {
    if (!rider.selfReleasePermission || rider.selfReleasePermission.planVersion !== pendingPlanVersion) {
      return 'self_release_not_authorized';
    }
  } else if (pendingEvent === 'H4' && !rider.expectedStages.includes('H4')) {
    return 'holder_mismatch';
  }

  if (rider.lastReceiptHash === req.requiredParentReceipt) {
    return null;
  }

  // Expected parent already committed earlier and rider moved past it onto a different receipt
  if (known.has(req.requiredParentReceipt)) {
    return 'parent_receipt_mismatch';
  }

  // Rider already reached a terminal state without going through this queued event
  if (
    rider.currentHolder === 'released' ||
    rider.lastEventKind === 'H4' ||
    rider.lastEventKind === 'gate_pickup' ||
    rider.lastEventKind === 'self_release'
  ) {
    return 'parent_receipt_mismatch';
  }

  // Rider has not had any custody handover committed yet; upstream event has not arrived
  if (rider.lastReceiptHash === null || !rider.lastEventKind) {
    return null;
  }

  const pendingStage = EVENT_STAGE[pendingEvent];
  const currentStage = resolveRiderEffectiveStage(state, trip.id, rider);

  // Rider is already at or beyond this fixed stage on another receipt
  if (pendingStage > 0 && currentStage >= pendingStage) {
    return 'parent_receipt_mismatch';
  }

  // A parent stage of this event is already committed with a different receipt
  if (EVENT_RULES[pendingEvent].parents.includes(rider.lastEventKind)) {
    const currentDriverId =
      rider.lastHolderActorId ??
      (rider.currentHolder === 'driver' ? resolveActiveDriverFromState(state, trip, rider) : undefined);

    const canBeInterveningTransfer =
      (pendingEvent === 'H2' || pendingEvent === 'H4' || pendingEvent === 'self_release') &&
      pendingGiverActorId !== null &&
      currentDriverId !== undefined &&
      pendingGiverActorId !== currentDriverId &&
      rider.lastEventKind !== 'driver_transfer' &&
      !(pendingGiverActorId === trip.driverId && currentDriverId !== trip.driverId);

    if (!canBeInterveningTransfer) {
      return 'parent_receipt_mismatch';
    }
  }

  return null;
}

function collectKnownReceipts(state: StoreState, tripId: string): Set<string> {
  const known = new Set<string>();
  for (const s of state.stopEvents ?? []) {
    if (s.tripId === tripId) known.add(s.receipt);
  }
  for (const r of state.releaseEvents ?? []) {
    if (r.tripId === tripId) known.add(r.receipt);
  }
  for (const g of state.gateClaims ?? []) {
    if (g.tripId === tripId) {
      known.add(g.receipt);
      for (const rHash of Object.values(g.riderReceipts)) {
        known.add(rHash);
      }
    }
  }
  return known;
}

function lookupReceiptCapturedAt(state: StoreState, tripId: string, receipt: string): number | null {
  const stop = (state.stopEvents ?? []).find((s) => s.tripId === tripId && s.receipt === receipt);
  if (stop) return stop.evidence.ret.capturedAt;

  const rel = (state.releaseEvents ?? []).find((r) => r.tripId === tripId && r.receipt === receipt);
  if (rel) return rel.statement.capturedAt;

  for (const g of state.gateClaims ?? []) {
    if (g.tripId !== tripId) continue;
    if (g.receipt === receipt || Object.values(g.riderReceipts).includes(receipt)) {
      return g.evidence.ret.capturedAt;
    }
  }
  return null;
}

export class ReplayService {
  private readonly store: TripStore;
  private readonly alerts: AlertService;
  private readonly drainingTrips = new Set<string>();
  private inSyncBatch = false;

  constructor(store: TripStore, alerts: AlertService) {
    this.store = store;
    this.alerts = alerts;
  }

  /**
   * Evaluates device clock vs coordinator sync time, capture-time freshness/future bounds,
   * and monotonicity against already-committed parent receipt capture timestamps.
   */
  private evaluateClockFlags(params: {
    tripId: string;
    capturedAt: number;
    syncNow: number;
    deviceClockMs: number | undefined;
    parentReceipts: readonly (string | null)[];
  }): string[] {
    const flags: string[] = [];
    if (params.deviceClockMs !== undefined && Math.abs(params.deviceClockMs - params.syncNow) > MAX_DEVICE_CLOCK_SKEW_MS) {
      flags.push('device_clock_skew');
    }
    if (params.capturedAt > params.syncNow + MAX_FUTURE_CAPTURE_SKEW_MS) {
      flags.push('future_capture_time');
    }
    if (params.syncNow - params.capturedAt > MAX_OFFLINE_BACKDATE_MS) {
      flags.push('stale_offline_capture');
    }

    const snap = this.store.readState();
    for (const parent of params.parentReceipts) {
      if (!parent) continue;
      const parentTime = lookupReceiptCapturedAt(snap, params.tripId, parent);
      if (parentTime !== null && params.capturedAt + CLOCK_SKEW_MS < parentTime) {
        if (!flags.includes('before_parent_capture_time')) {
          flags.push('before_parent_capture_time');
        }
      }
    }
    return flags;
  }

  private recordClockSkewReviewCases(params: {
    trip: Trip;
    receipt: string;
    phase: 'H1' | 'H2' | 'H3' | 'H4';
    riderIds: string[];
    giverKey: string;
    giverActorId: string | null;
    receiverKey: string;
    receiverActorId: string | null;
    capturedAt: number;
    syncNow: number;
    deviceClockMs: number | undefined;
    clockFlags: string[];
  }): string[] {
    const nowIso = new Date(params.syncNow).toISOString();
    const caseIds: string[] = [];
    const skewText =
      params.deviceClockMs !== undefined
        ? `deviceClockSkew=${params.deviceClockMs - params.syncNow}ms`
        : 'deviceClock=unspecified';

    for (const rId of params.riderIds) {
      const rider = params.trip.riders.find((r) => r.id === rId);
      if (!rider) continue;
      const opened = this.store.openSafeguardingCase({
        tripId: params.trip.id,
        schoolId: rider.schoolId,
        riderId: rider.id,
        childRef: rider.saltedRef,
        phase: params.phase,
        kind: 'clock_skew',
        batchReceipt: params.receipt,
        giverKey: params.giverKey,
        giverActorId: params.giverActorId,
        receiverKey: params.receiverKey,
        receiverActorId: params.receiverActorId,
        summary: `Suspect capture timing flagged for review (${params.clockFlags.join(', ')}): capturedAt=${new Date(params.capturedAt).toISOString()}, syncAt=${nowIso}, ${skewText}`,
        createdAt: nowIso,
      });
      caseIds.push(opened.id);
    }
    return caseIds;
  }

  private checkSyncCallerScope(
    caller: Actor,
    trip: Trip,
    item: OfflineSyncItem,
  ): StoreErrorResult | null {
    if (caller.role === 'reviewer') return null;

    if (item.kind === 'gate') {
      if (caller.role === 'gate_staff') {
        if (caller.schoolId !== item.evidence.offer.scope.schoolId) {
          return {
            ok: false,
            statusCode: 403,
            error: 'school_scope_mismatch',
            message: 'Gate staff may only sync gate claims for their own school',
          };
        }
        return null;
      }
      if (caller.role === 'driver') {
        const giverHolder = this.store.lookupRegistryHolder(item.evidence.ret.giverKey, 'driver');
        const receiverHolder = this.store.lookupRegistryHolder(item.evidence.offer.receiverKey, 'driver');
        if (
          this.store.isTripDriver(trip, caller.id) ||
          giverHolder === caller.id ||
          receiverHolder === caller.id
        ) {
          return null;
        }
        return {
          ok: false,
          statusCode: 403,
          error: 'forbidden',
          message: 'Driver is not assigned to this trip',
        };
      }
      return {
        ok: false,
        statusCode: 403,
        error: 'forbidden',
        message: 'Only drivers, gate staff, or reviewers may sync gate batch claims',
      };
    }

    if (item.kind === 'release') {
      if (caller.role !== 'driver') {
        return {
          ok: false,
          statusCode: 403,
          error: 'driver_role_required',
          message: 'Only the holding driver or a reviewer may submit self-release statements',
        };
      }
      const signerHolder = this.store.lookupRegistryHolder(item.statement.driverKey, 'driver');
      if (!this.store.isTripDriver(trip, caller.id) && signerHolder !== caller.id) {
        return {
          ok: false,
          statusCode: 403,
          error: 'forbidden',
          message: 'Driver is not assigned to this trip',
        };
      }
      return null;
    }

    // item.kind === 'stop'
    const riders = item.evidence.offer.children
      .map((c) => trip.riders.find((r) => r.saltedRef === c.childRef))
      .filter((r): r is Rider => r !== undefined);

    if (caller.role === 'driver') {
      const receiverHolder =
        item.evidence.offer.receiverRole === 'driver'
          ? this.store.lookupRegistryHolder(item.evidence.offer.receiverKey, 'driver')
          : null;
      const giverHolder =
        item.evidence.offer.giverRole === 'driver'
          ? this.store.lookupRegistryHolder(item.evidence.ret.giverKey, 'driver')
          : null;
      if (
        this.store.isTripDriver(trip, caller.id) ||
        (item.evidence.offer.event === 'driver_transfer' && receiverHolder === caller.id) ||
        giverHolder === caller.id
      ) {
        return null;
      }
      return {
        ok: false,
        statusCode: 403,
        error: 'forbidden',
        message: 'Driver is not assigned to this trip',
      };
    }

    if (caller.role === 'gate_staff') {
      if (riders.length === 0 || riders.some((r) => r.schoolId !== caller.schoolId)) {
        return {
          ok: false,
          statusCode: 403,
          error: 'school_scope_mismatch',
          message: 'Gate staff may only sync stop handovers for children at their own school',
        };
      }
      return null;
    }

    if (caller.role === 'guardian') {
      if (riders.length === 0 || riders.some((r) => !r.guardianIds.includes(caller.id))) {
        return {
          ok: false,
          statusCode: 403,
          error: 'forbidden',
          message: 'Guardians may only sync handovers for their own children',
        };
      }
      return null;
    }

    return {
      ok: false,
      statusCode: 403,
      error: 'forbidden',
      message: 'Collector pickups must be redeemed via POST /api/passes/redeem',
    };
  }

  /**
   * Commits a driver-signed `self_release` statement under an active guardian-signed permission.
   * Safe for both live (`POST /api/handovers/self-release`) and offline replay (`POST /api/sync`).
   */
  commitSelfRelease(
    caller: Actor,
    input: SelfReleaseInput,
  ):
    | {
        ok: true;
        receiptHash: string;
        receipt: string;
        tripId: string;
        event: 'self_release';
        driverActorId: string | null;
        committedAt: string;
        updatedRiders: {
          riderId: string;
          childRef: string;
          currentHolder: Holder;
          lastReceiptHash: string;
        }[];
        idempotentReplay: boolean;
      }
    | StoreErrorResult {
    if (caller.role !== 'driver' && caller.role !== 'reviewer') {
      return {
        ok: false,
        statusCode: 403,
        error: 'driver_role_required',
        message: 'Only the holding driver or a reviewer may commit a self-release statement',
      };
    }

    const verdict = verifyReleaseEvidence(input.statement, input.driverSignature);
    if (!verdict.ok || !verdict.receipt) {
      const isSigErr = verdict.errors.includes('giver_signature_invalid');
      return {
        ok: false,
        statusCode: isSigErr ? 401 : 400,
        error: verdict.errors[0] ?? 'invalid_release_evidence',
        message: `Self-release verification failed: ${verdict.errors.join(', ')}`,
        details: { errors: verdict.errors },
      };
    }

    const receipt = verdict.receipt;
    const snap = this.store.readState();

    // 1. Idempotent retry
    const existing = (snap.releaseEvents ?? []).find((e) => e.receipt === receipt);
    if (existing) {
      return {
        ok: true,
        receiptHash: existing.receipt,
        receipt: existing.receipt,
        tripId: existing.tripId,
        event: 'self_release',
        driverActorId: existing.driverActorId,
        committedAt: existing.committedAt,
        updatedRiders: structuredClone(existing.updatedRiders),
        idempotentReplay: true,
      };
    }

    const { statement } = input;
    const trip = snap.trips.find((t) => t.id === statement.tripId);
    if (!trip) {
      return { ok: false, statusCode: 404, error: 'trip_not_found', message: `Trip not found: ${statement.tripId}` };
    }
    if (trip.status !== 'open') {
      return { ok: false, statusCode: 409, error: 'trip_closed', message: `Trip ${trip.id} is already closed` };
    }

    const now = this.store.now();
    if (this.store.isKeyRevoked(statement.driverKey)) {
      return {
        ok: false,
        statusCode: 403,
        error: 'device_key_disabled',
        message: 'Driver signing key has been replaced or revoked',
      };
    }

    if (snap.registry) {
      const keyVerdict = checkKey(snap.registry, {
        publicKey: statement.driverKey,
        role: 'driver',
        schoolIds: trip.schoolIds,
        at: input.allowOfflineWindow ? statement.capturedAt : Math.max(statement.capturedAt, now),
      });
      if (!keyVerdict.ok) {
        return {
          ok: false,
          statusCode: 403,
          error: keyVerdict.error,
          message: `Driver credential rejected by registry: ${keyVerdict.error}`,
        };
      }
    }

    const driverActorId = this.store.lookupRegistryHolder(statement.driverKey, 'driver');
    if (caller.role === 'driver' && driverActorId !== null && caller.id !== driverActorId) {
      return {
        ok: false,
        statusCode: 403,
        error: 'signer_mismatch',
        message: 'Authenticated driver does not match the self-release signing key',
      };
    }

    const allowedParents = EVENT_RULES.self_release.parents;
    const nowIso = new Date(now).toISOString();

    const txRes = this.store.transact<
      | {
          ok: true;
          updatedRiders: CommittedReleaseRecord['updatedRiders'];
        }
      | StoreErrorResult
    >((state) => {
      const liveTrip = state.trips.find((t) => t.id === statement.tripId);
      if (!liveTrip) {
        return { ok: false, statusCode: 404, error: 'trip_not_found', message: `Trip not found: ${statement.tripId}` };
      }
      if (liveTrip.status !== 'open') {
        return { ok: false, statusCode: 409, error: 'trip_closed', message: `Trip ${liveTrip.id} is already closed` };
      }

      const matched: { rider: Rider; priorReceipt: string | null }[] = [];
      for (const link of statement.children) {
        const rider = liveTrip.riders.find((r) => r.saltedRef === link.childRef);
        if (!rider) {
          return {
            ok: false,
            statusCode: 400,
            error: 'unknown_child_ref',
            message: `Child reference ${link.childRef.slice(0, 12)}… is not on trip ${liveTrip.id}`,
          };
        }
        matched.push({ rider, priorReceipt: link.priorReceipt });
      }

      for (const { rider, priorReceipt } of matched) {
        if (rider.planVersion !== statement.planVersion) {
          return {
            ok: false,
            statusCode: 409,
            error: 'stale_plan_version',
            message: `Rider ${rider.id} is on plan v${rider.planVersion}, but self-release signed v${statement.planVersion}`,
          };
        }
        if (
          !rider.selfReleasePermission ||
          rider.selfReleasePermission.planVersion !== statement.planVersion
        ) {
          return {
            ok: false,
            statusCode: 403,
            error: 'self_release_not_authorized',
            message: `Rider ${rider.id} does not carry a guardian-signed self-release permission for plan v${statement.planVersion}`,
          };
        }
        if (rider.lastReceiptHash === null || priorReceipt !== rider.lastReceiptHash) {
          return {
            ok: false,
            statusCode: 409,
            error: 'parent_receipt_mismatch',
            message: `Prior receipt for ${rider.id} does not match current custody receipt`,
          };
        }
        if (rider.lastEventKind !== undefined && !allowedParents.includes(rider.lastEventKind)) {
          return {
            ok: false,
            statusCode: 409,
            error: 'invalid_parent_stage',
            message: `self_release cannot follow ${rider.lastEventKind} for ${rider.id}`,
          };
        }
        if (rider.currentHolder !== 'driver') {
          return {
            ok: false,
            statusCode: 409,
            error: 'holder_mismatch',
            message: `Rider ${rider.id} is currently held by ${rider.currentHolder}, not driver`,
          };
        }
        if (
          rider.lastHolderActorId !== undefined &&
          driverActorId !== null &&
          rider.lastHolderActorId !== driverActorId
        ) {
          return {
            ok: false,
            statusCode: 409,
            error: 'holder_mismatch',
            message: `Rider ${rider.id} is held by driver ${rider.lastHolderActorId}, not ${driverActorId}`,
          };
        }
      }

      const updatedRiders: CommittedReleaseRecord['updatedRiders'] = [];
      for (const { rider } of matched) {
        rider.currentHolder = 'released';
        rider.lastReceiptHash = receipt;
        rider.lastEventKind = 'self_release';
        delete rider.lastHolderActorId;
        rider.expectedStages = rider.expectedStages.filter((s) => s !== 'H4');
        updatedRiders.push({
          riderId: rider.id,
          childRef: rider.saltedRef,
          currentHolder: 'released',
          lastReceiptHash: receipt,
        });
      }

      (state.releaseEvents ??= []).push({
        receipt,
        tripId: liveTrip.id,
        stopId: statement.stopId,
        planVersion: statement.planVersion,
        driverActorId,
        driverKeyHex: statement.driverKey,
        committedAt: nowIso,
        statement: structuredClone(statement),
        driverSignature: input.driverSignature,
        updatedRiders: structuredClone(updatedRiders),
      });

      return { ok: true, updatedRiders };
    });

    if (!txRes.ok) return txRes;

    try {
      this.alerts.notifyRoutineHandover({
        tripId: statement.tripId,
        event: 'self_release',
        riderIds: txRes.updatedRiders.map((r) => r.riderId),
        summary: `Self-release confirmed at ${statement.stopId} for ${txRes.updatedRiders.map((r) => r.riderId).join(', ')}`,
      });
    } catch {
      // Alert failure must never fail an already-committed release.
    }

    this.drainPendingQueues(statement.tripId);

    return {
      ok: true,
      receiptHash: receipt,
      receipt,
      tripId: statement.tripId,
      event: 'self_release',
      driverActorId,
      committedAt: nowIso,
      updatedRiders: txRes.updatedRiders,
      idempotentReplay: false,
    };
  }

  /**
   * Synchronizes an offline queue of stop handovers, gate batch claims, and self-releases:
   * - Validates capture-time 30s offer windows (rejecting pairs signed outside their offer window).
   * - Compares device clock vs sync time and parent capture timestamps, flagging suspect timing for review.
   * - Refuses collector pickups on /api/sync (must redeem via POST /api/passes/redeem).
   * - Buffers items whose exact parent receipt has not yet arrived, and replays buffered items once
   *   idempotently as soon as their exact parent commits (sending conflicting parents or stale plans to review).
   */
  syncOfflineQueue(caller: Actor, input: SyncOfflineQueueInput): SyncOfflineQueueResult {
    const syncNow = this.store.now();
    const deviceClockSkewMs =
      input.deviceClockMs !== undefined ? input.deviceClockMs - syncNow : null;
    const results: SyncItemOutcome[] = [];
    const touchedTripIds = new Set<string>();

    this.inSyncBatch = true;
    try {
      for (let idx = 0; idx < input.items.length; idx++) {
        const item = input.items[idx]!;
        const clientItemId = item.clientItemId ?? `item-${idx + 1}`;
        const effectiveDeviceClock = item.deviceClockMs ?? input.deviceClockMs;

        if (item.kind === 'stop') {
          const outcome = this.processOfflineStopItem(caller, clientItemId, item.evidence, syncNow, effectiveDeviceClock);
          results.push(outcome);
          if (outcome.status === 'committed' || outcome.status === 'buffered') {
            touchedTripIds.add(item.evidence.offer.tripId);
          } else if (outcome.status === 'rejected') {
            this.store.recordRejectedEvent({
              tripId: extractSafeString(item.evidence.offer?.tripId),
              source: 'sync',
              event: extractSafeEventKind(item.evidence.offer?.event),
              actorId: caller.id,
              error: outcome.error ?? 'sync_rejected',
              message: outcome.message ?? 'Offline stop handover rejected during sync',
              statusCode: 409,
              childRefs: extractSafeChildRefs(item.evidence.offer?.children),
              ...(outcome.receipt !== undefined ? { receiptHash: outcome.receipt } : {}),
            });
          }
        } else if (item.kind === 'gate') {
          const outcome = this.processOfflineGateItem(caller, clientItemId, item.evidence, syncNow, effectiveDeviceClock);
          results.push(outcome);
          if (outcome.status === 'committed' || outcome.status === 'buffered') {
            touchedTripIds.add(item.evidence.offer.scope.tripId);
          } else if (outcome.status === 'rejected') {
            const scope =
              item.evidence.offer?.scope && typeof item.evidence.offer.scope === 'object'
                ? item.evidence.offer.scope
                : null;
            const scopeSchoolId = extractSafeString(scope?.schoolId);
            this.store.recordRejectedEvent({
              tripId: extractSafeString(scope?.tripId),
              source: 'sync',
              event: extractSafeEventKind(scope?.phase),
              actorId: caller.id,
              error: outcome.error ?? 'sync_rejected',
              message: outcome.message ?? 'Offline gate batch rejected during sync',
              statusCode: 409,
              schoolIds: scopeSchoolId ? [scopeSchoolId] : [],
              ...(outcome.receipt !== undefined ? { receiptHash: outcome.receipt } : {}),
            });
          }
        } else {
          const outcome = this.processOfflineReleaseItem(
            caller,
            clientItemId,
            item.statement,
            item.driverSignature,
            syncNow,
            effectiveDeviceClock,
          );
          results.push(outcome);
          if (outcome.status === 'committed' || outcome.status === 'buffered') {
            touchedTripIds.add(item.statement.tripId);
          } else if (outcome.status === 'rejected') {
            this.store.recordRejectedEvent({
              tripId: extractSafeString(item.statement?.tripId),
              source: 'sync',
              event: 'self_release',
              actorId: caller.id,
              error: outcome.error ?? 'sync_rejected',
              message: outcome.message ?? 'Offline self-release rejected during sync',
              statusCode: 409,
              childRefs: extractSafeChildRefs(item.statement?.children),
              ...(outcome.receipt !== undefined ? { receiptHash: outcome.receipt } : {}),
            });
          }
        }
      }
    } finally {
      this.inSyncBatch = false;
    }

    // Drain buffered stop/release queues across touched trips in fixed-point dependency order
    const promotedFromBuffer: PromotedPendingItem[] = [];
    for (const tripId of touchedTripIds) {
      promotedFromBuffer.push(...this.drainPendingQueues(tripId));
    }

    return {
      ok: true,
      syncTimeMs: syncNow,
      deviceClockSkewMs,
      flaggedForReview: results.some((r) => r.flaggedForReview),
      results,
      promotedFromBuffer,
    };
  }

  private processOfflineStopItem(
    caller: Actor,
    clientItemId: string,
    evidence: StopEvidence,
    syncNow: number,
    deviceClockMs: number | undefined,
  ): SyncItemOutcome {
    if (evidence.offer.receiverRole === 'collector' || evidence.offer.giverRole === 'collector') {
      return {
        clientItemId,
        kind: 'stop',
        status: 'rejected',
        error: 'collector_redemption_required',
        message: 'Collector pickups must be redeemed via POST /api/passes/redeem so the one-time tag is verified and spent',
        flaggedForReview: false,
        clockFlags: [],
        reviewCaseIds: [],
      };
    }

    const verdict = verifyStopEvidence(evidence);
    if (!verdict.ok || !verdict.receipt) {
      return {
        clientItemId,
        kind: 'stop',
        status: 'rejected',
        error: verdict.errors[0] ?? 'invalid_stop_evidence',
        message: `Offline stop handover verification failed: ${verdict.errors.join(', ')}`,
        flaggedForReview: false,
        clockFlags: [],
        reviewCaseIds: [],
      };
    }

    const snap = this.store.readState();
    const trip = snap.trips.find((t) => t.id === evidence.offer.tripId);
    if (!trip) {
      return {
        clientItemId,
        kind: 'stop',
        status: 'rejected',
        error: 'trip_not_found',
        message: `Trip not found: ${evidence.offer.tripId}`,
        flaggedForReview: false,
        clockFlags: [],
        reviewCaseIds: [],
      };
    }

    const scopeErr = this.checkSyncCallerScope(caller, trip, { kind: 'stop', evidence });
    if (scopeErr) {
      return {
        clientItemId,
        kind: 'stop',
        status: 'rejected',
        error: scopeErr.error,
        message: scopeErr.message,
        flaggedForReview: false,
        clockFlags: [],
        reviewCaseIds: [],
      };
    }

    const clockFlags = this.evaluateClockFlags({
      tripId: trip.id,
      capturedAt: evidence.ret.capturedAt,
      syncNow,
      deviceClockMs,
      parentReceipts: evidence.offer.children.map((c) => c.priorReceipt),
    });

    const commitRes = this.store.commitStopHandover(evidence, { allowOfflineWindow: true });
    if (commitRes.ok) {
      let reviewCaseIds: string[] = [];
      if (clockFlags.length > 0) {
        const phase: 'H1' | 'H4' = evidence.offer.event === 'H1' || evidence.offer.event === 'direct_dropoff' ? 'H1' : 'H4';
        reviewCaseIds = this.recordClockSkewReviewCases({
          trip,
          receipt: commitRes.receipt,
          phase,
          riderIds: commitRes.updatedRiders.map((r) => r.riderId),
          giverKey: evidence.ret.giverKey,
          giverActorId: commitRes.givingActorId,
          receiverKey: evidence.offer.receiverKey,
          receiverActorId: commitRes.receivingActorId,
          capturedAt: evidence.ret.capturedAt,
          syncNow,
          deviceClockMs,
          clockFlags,
        });
      }
      return {
        clientItemId,
        kind: 'stop',
        status: commitRes.idempotentReplay ? 'idempotent_replay' : 'committed',
        receipt: commitRes.receipt,
        flaggedForReview: clockFlags.length > 0,
        clockFlags,
        reviewCaseIds,
      };
    }

    // Decide whether to buffer (missing offline parent) vs reject/flag conflict
    if (commitRes.error === 'parent_receipt_mismatch' || commitRes.error === 'holder_mismatch') {
      const latestSnap = this.store.readState();
      const liveTrip = latestSnap.trips.find((t) => t.id === trip.id)!;
      const known = collectKnownReceipts(latestSnap, trip.id);
      const requiredParents: PendingStopParent['requiredParents'] = [];
      let canBuffer = EVENT_RULES[evidence.offer.event].parents.length > 0;
      let hasStalePlan = false;

      const pendingGiverActorId = this.store.lookupRegistryHolder(
        evidence.ret.giverKey,
        evidence.offer.giverRole,
      );

      for (const link of evidence.offer.children) {
        const rider = liveTrip.riders.find((r) => r.saltedRef === link.childRef);
        if (!rider || !link.priorReceipt) {
          canBuffer = false;
          break;
        }
        const conflict = classifyPendingParentConflict(
          latestSnap,
          liveTrip,
          known,
          evidence.offer.event,
          evidence.offer.planVersion,
          pendingGiverActorId,
          { riderId: rider.id, requiredParentReceipt: link.priorReceipt },
        );
        if (conflict) {
          if (conflict === 'stale_plan_version') hasStalePlan = true;
          canBuffer = false;
          break;
        }
        requiredParents.push({
          riderId: rider.id,
          childRef: link.childRef,
          requiredParentReceipt: link.priorReceipt,
        });
      }

      if (canBuffer && requiredParents.length > 0) {
        const nowIso = new Date(syncNow).toISOString();
        const pendingId = this.store.transact((state) => {
          const list = (state.pendingStopParents ??= []);
          const dup = list.find((p) => p.id === `pending-stop-${verdict.receipt!.slice(0, 16)}`);
          if (dup) return dup.id;
          const entry: PendingStopParent = {
            id: `pending-stop-${verdict.receipt!.slice(0, 16)}`,
            tripId: trip.id,
            nonce: evidence.offer.nonce,
            event: evidence.offer.event,
            stopId: evidence.offer.stopId,
            planVersion: evidence.offer.planVersion,
            requiredParents,
            evidence: structuredClone(evidence),
            createdAt: nowIso,
          };
          list.push(entry);
          return entry.id;
        });

        let reviewCaseIds: string[] = [];
        if (clockFlags.length > 0) {
          const phase: 'H1' | 'H4' = evidence.offer.event === 'H1' || evidence.offer.event === 'direct_dropoff' ? 'H1' : 'H4';
          reviewCaseIds = this.recordClockSkewReviewCases({
            trip: liveTrip,
            receipt: verdict.receipt,
            phase,
            riderIds: requiredParents.map((r) => r.riderId),
            giverKey: evidence.ret.giverKey,
            giverActorId: this.store.lookupRegistryHolder(evidence.ret.giverKey, evidence.offer.giverRole),
            receiverKey: evidence.offer.receiverKey,
            receiverActorId: this.store.lookupRegistryHolder(evidence.offer.receiverKey, evidence.offer.receiverRole),
            capturedAt: evidence.ret.capturedAt,
            syncNow,
            deviceClockMs,
            clockFlags,
          });
        }

        return {
          clientItemId,
          kind: 'stop',
          status: 'buffered',
          receipt: verdict.receipt,
          pendingId,
          pendingParentRiderIds: requiredParents.map((r) => r.riderId),
          flaggedForReview: clockFlags.length > 0,
          clockFlags,
          reviewCaseIds,
        };
      }

      // Send conflicting parent or stale plan to review
      const reviewCaseIds = this.openStopConflictCases(
        liveTrip,
        verdict.receipt,
        evidence,
        hasStalePlan ? 'stale_plan_version' : commitRes.error,
        syncNow,
      );
      return {
        clientItemId,
        kind: 'stop',
        status: 'rejected',
        receipt: verdict.receipt,
        error: hasStalePlan ? 'stale_plan_version' : commitRes.error,
        message: commitRes.message,
        flaggedForReview: true,
        clockFlags,
        reviewCaseIds,
      };
    }

    if (commitRes.error === 'stale_plan_version' || commitRes.error === 'invalid_parent_stage') {
      const reviewCaseIds = this.openStopConflictCases(trip, verdict.receipt, evidence, commitRes.error, syncNow);
      return {
        clientItemId,
        kind: 'stop',
        status: 'rejected',
        receipt: verdict.receipt,
        error: commitRes.error,
        message: commitRes.message,
        flaggedForReview: true,
        clockFlags,
        reviewCaseIds,
      };
    }

    return {
      clientItemId,
      kind: 'stop',
      status: 'rejected',
      error: commitRes.error,
      message: commitRes.message,
      flaggedForReview: false,
      clockFlags,
      reviewCaseIds: [],
    };
  }

  private openConflictCases(params: {
    trip: Trip;
    receipt: string;
    phase: 'H1' | 'H4';
    eventLabel: string;
    planVersion: number;
    children: readonly { childRef: string; priorReceipt: string | null }[];
    giverKey: string;
    giverActorId: string | null;
    receiverKey: string;
    receiverActorId: string | null;
    reason: string;
    nowMs: number;
  }): string[] {
    const nowIso = new Date(params.nowMs).toISOString();
    const ids: string[] = [];

    for (const link of params.children) {
      const rider = params.trip.riders.find((r) => r.saltedRef === link.childRef);
      if (!rider) continue;
      const opened = this.store.openSafeguardingCase({
        tripId: params.trip.id,
        schoolId: rider.schoolId,
        riderId: rider.id,
        childRef: rider.saltedRef,
        phase: params.phase,
        kind: 'parent_conflict',
        batchReceipt: params.receipt,
        giverKey: params.giverKey,
        giverActorId: params.giverActorId,
        receiverKey: params.receiverKey,
        receiverActorId: params.receiverActorId,
        ...(link.priorReceipt !== null ? { claimedParentReceipt: link.priorReceipt } : {}),
        currentRiderReceipt: rider.lastReceiptHash,
        summary: `Offline ${params.eventLabel} rejected (${params.reason}) for ${rider.id}: plan v${params.planVersion} vs live v${rider.planVersion}`,
        createdAt: nowIso,
      });
      ids.push(opened.id);
    }
    return ids;
  }

  private openStopConflictCases(
    trip: Trip,
    receipt: string,
    evidence: StopEvidence,
    reason: string,
    nowMs: number,
  ): string[] {
    const phase: 'H1' | 'H4' = evidence.offer.event === 'H1' || evidence.offer.event === 'direct_dropoff' ? 'H1' : 'H4';
    return this.openConflictCases({
      trip,
      receipt,
      phase,
      eventLabel: evidence.offer.event,
      planVersion: evidence.offer.planVersion,
      children: evidence.offer.children,
      giverKey: evidence.ret.giverKey,
      giverActorId: this.store.lookupRegistryHolder(evidence.ret.giverKey, evidence.offer.giverRole),
      receiverKey: evidence.offer.receiverKey,
      receiverActorId: this.store.lookupRegistryHolder(evidence.offer.receiverKey, evidence.offer.receiverRole),
      reason,
      nowMs,
    });
  }

  private openReleaseConflictCases(
    trip: Trip,
    receipt: string,
    statement: ReleaseStatement,
    reason: string,
    nowMs: number,
  ): string[] {
    const driverActorId = this.store.lookupRegistryHolder(statement.driverKey, 'driver');
    return this.openConflictCases({
      trip,
      receipt,
      phase: 'H4',
      eventLabel: 'self_release',
      planVersion: statement.planVersion,
      children: statement.children,
      giverKey: statement.driverKey,
      giverActorId: driverActorId,
      receiverKey: statement.driverKey,
      receiverActorId: null,
      reason,
      nowMs,
    });
  }

  private processOfflineGateItem(
    caller: Actor,
    clientItemId: string,
    evidence: GateEvidence,
    syncNow: number,
    deviceClockMs: number | undefined,
  ): SyncItemOutcome {
    const verdict = verifyGateEvidence(evidence);
    if (!verdict.ok || !verdict.receipt) {
      return {
        clientItemId,
        kind: 'gate',
        status: 'rejected',
        error: verdict.errors[0] ?? 'invalid_gate_evidence',
        message: `Offline gate claim verification failed: ${verdict.errors.join(', ')}`,
        flaggedForReview: false,
        clockFlags: [],
        reviewCaseIds: [],
      };
    }

    const snap = this.store.readState();
    const trip = snap.trips.find((t) => t.id === evidence.offer.scope.tripId);
    if (!trip) {
      return {
        clientItemId,
        kind: 'gate',
        status: 'rejected',
        error: 'trip_not_found',
        message: `Trip not found: ${evidence.offer.scope.tripId}`,
        flaggedForReview: false,
        clockFlags: [],
        reviewCaseIds: [],
      };
    }

    const scopeErr = this.checkSyncCallerScope(caller, trip, { kind: 'gate', evidence });
    if (scopeErr) {
      return {
        clientItemId,
        kind: 'gate',
        status: 'rejected',
        error: scopeErr.error,
        message: scopeErr.message,
        flaggedForReview: false,
        clockFlags: [],
        reviewCaseIds: [],
      };
    }

    const clockFlags = this.evaluateClockFlags({
      tripId: trip.id,
      capturedAt: evidence.ret.capturedAt,
      syncNow,
      deviceClockMs,
      parentReceipts: evidence.parents.map((p) => p.parentReceipt),
    });

    const res = this.store.submitGateClaim(evidence, { allowOfflineWindow: true });
    if (!res.ok) {
      return {
        clientItemId,
        kind: 'gate',
        status: 'rejected',
        error: res.error,
        message: res.message,
        flaggedForReview: false,
        clockFlags,
        reviewCaseIds: [],
      };
    }

    const reviewCaseIds = [...res.caseIds];
    if (clockFlags.length > 0) {
      const targetRiderIds = [
        ...new Set([...res.matchedRiderIds, ...res.pendingParentRiderIds, ...res.observedBothRiderIds]),
      ];
      const skewCases = this.recordClockSkewReviewCases({
        trip,
        receipt: res.receipt,
        phase: evidence.offer.scope.phase,
        riderIds: targetRiderIds,
        giverKey: evidence.ret.giverKey,
        giverActorId: this.store.lookupRegistryHolder(evidence.ret.giverKey, evidence.offer.giverRole),
        receiverKey: evidence.offer.receiverKey,
        receiverActorId: this.store.lookupRegistryHolder(evidence.offer.receiverKey, evidence.offer.receiverRole),
        capturedAt: evidence.ret.capturedAt,
        syncNow,
        deviceClockMs,
        clockFlags,
      });
      reviewCaseIds.push(...skewCases);
    }

    const status: SyncItemOutcome['status'] = res.idempotentReplay
      ? 'idempotent_replay'
      : res.matchedRiderIds.length === 0 && res.pendingParentRiderIds.length > 0
        ? 'buffered'
        : 'committed';

    return {
      clientItemId,
      kind: 'gate',
      status,
      receipt: res.receipt,
      claimId: res.claimId,
      matchedRiderIds: res.matchedRiderIds,
      pendingParentRiderIds: res.pendingParentRiderIds,
      conflictRiderIds: res.conflictRiderIds,
      mismatchRiderIds: res.mismatchRiderIds,
      flaggedForReview:
        clockFlags.length > 0 || res.conflictRiderIds.length > 0 || res.mismatchRiderIds.length > 0,
      clockFlags,
      reviewCaseIds,
    };
  }

  private processOfflineReleaseItem(
    caller: Actor,
    clientItemId: string,
    statement: ReleaseStatement,
    driverSignature: string,
    syncNow: number,
    deviceClockMs: number | undefined,
  ): SyncItemOutcome {
    const verdict = verifyReleaseEvidence(statement, driverSignature);
    if (!verdict.ok || !verdict.receipt) {
      return {
        clientItemId,
        kind: 'release',
        status: 'rejected',
        error: verdict.errors[0] ?? 'invalid_release_evidence',
        message: `Offline self-release verification failed: ${verdict.errors.join(', ')}`,
        flaggedForReview: false,
        clockFlags: [],
        reviewCaseIds: [],
      };
    }

    const snap = this.store.readState();
    const trip = snap.trips.find((t) => t.id === statement.tripId);
    if (!trip) {
      return {
        clientItemId,
        kind: 'release',
        status: 'rejected',
        error: 'trip_not_found',
        message: `Trip not found: ${statement.tripId}`,
        flaggedForReview: false,
        clockFlags: [],
        reviewCaseIds: [],
      };
    }

    const scopeErr = this.checkSyncCallerScope(caller, trip, {
      kind: 'release',
      statement,
      driverSignature,
    });
    if (scopeErr) {
      return {
        clientItemId,
        kind: 'release',
        status: 'rejected',
        error: scopeErr.error,
        message: scopeErr.message,
        flaggedForReview: false,
        clockFlags: [],
        reviewCaseIds: [],
      };
    }

    const clockFlags = this.evaluateClockFlags({
      tripId: trip.id,
      capturedAt: statement.capturedAt,
      syncNow,
      deviceClockMs,
      parentReceipts: statement.children.map((c) => c.priorReceipt),
    });

    const commitRes = this.commitSelfRelease(caller, {
      statement,
      driverSignature,
      allowOfflineWindow: true,
    });

    if (commitRes.ok) {
      let reviewCaseIds: string[] = [];
      if (clockFlags.length > 0) {
        reviewCaseIds = this.recordClockSkewReviewCases({
          trip,
          receipt: commitRes.receipt,
          phase: 'H4',
          riderIds: commitRes.updatedRiders.map((r) => r.riderId),
          giverKey: statement.driverKey,
          giverActorId: commitRes.driverActorId,
          receiverKey: statement.driverKey,
          receiverActorId: null,
          capturedAt: statement.capturedAt,
          syncNow,
          deviceClockMs,
          clockFlags,
        });
      }
      return {
        clientItemId,
        kind: 'release',
        status: commitRes.idempotentReplay ? 'idempotent_replay' : 'committed',
        receipt: commitRes.receipt,
        flaggedForReview: clockFlags.length > 0,
        clockFlags,
        reviewCaseIds,
      };
    }

    if (commitRes.error === 'parent_receipt_mismatch') {
      const latestSnap = this.store.readState();
      const liveTrip = latestSnap.trips.find((t) => t.id === trip.id)!;
      const known = collectKnownReceipts(latestSnap, trip.id);
      const requiredParents: PendingReleaseParent['requiredParents'] = [];
      let canBuffer = true;

      const pendingDriverActorId = this.store.lookupRegistryHolder(statement.driverKey, 'driver');

      for (const link of statement.children) {
        const rider = liveTrip.riders.find((r) => r.saltedRef === link.childRef);
        if (!rider || !link.priorReceipt) {
          canBuffer = false;
          break;
        }
        const conflict = classifyPendingParentConflict(
          latestSnap,
          liveTrip,
          known,
          'self_release',
          statement.planVersion,
          pendingDriverActorId,
          { riderId: rider.id, requiredParentReceipt: link.priorReceipt },
        );
        if (conflict) {
          canBuffer = false;
          break;
        }
        requiredParents.push({
          riderId: rider.id,
          childRef: link.childRef,
          requiredParentReceipt: link.priorReceipt,
        });
      }

      if (canBuffer && requiredParents.length > 0) {
        const nowIso = new Date(syncNow).toISOString();
        const pendingId = this.store.transact((state) => {
          const list = (state.pendingReleaseParents ??= []);
          const id = `pending-rel-${verdict.receipt!.slice(0, 16)}`;
          if (!list.some((p) => p.id === id)) {
            list.push({
              id,
              tripId: trip.id,
              stopId: statement.stopId,
              planVersion: statement.planVersion,
              requiredParents,
              statement: structuredClone(statement),
              driverSignature,
              createdAt: nowIso,
            });
          }
          return id;
        });

        return {
          clientItemId,
          kind: 'release',
          status: 'buffered',
          receipt: verdict.receipt,
          pendingId,
          pendingParentRiderIds: requiredParents.map((r) => r.riderId),
          flaggedForReview: clockFlags.length > 0,
          clockFlags,
          reviewCaseIds: [],
        };
      }
    }

    const releaseConflictErrors = new Set([
      'parent_receipt_mismatch',
      'stale_plan_version',
      'holder_mismatch',
      'invalid_parent_stage',
      'self_release_not_authorized',
    ]);
    const isConflict = releaseConflictErrors.has(commitRes.error);
    const reviewCaseIds = isConflict
      ? this.openReleaseConflictCases(
          this.store.readState().trips.find((t) => t.id === trip.id) ?? trip,
          verdict.receipt,
          statement,
          commitRes.error,
          syncNow,
        )
      : [];

    return {
      clientItemId,
      kind: 'release',
      status: 'rejected',
      receipt: verdict.receipt,
      error: commitRes.error,
      message: commitRes.message,
      flaggedForReview: isConflict,
      clockFlags,
      reviewCaseIds,
    };
  }

  /**
   * Replays buffered `pendingStopParents` and `pendingReleaseParents` for a trip until fixed point
   * whenever their exact required parent receipts have committed.
   */
  drainPendingQueues(tripId: string): PromotedPendingItem[] {
    if (this.inSyncBatch || this.drainingTrips.has(tripId)) return [];
    this.drainingTrips.add(tripId);
    const promoted: PromotedPendingItem[] = [];
    const systemReviewer: Actor = {
      id: 'system-replay',
      role: 'reviewer',
      displayName: 'Dependency Replay',
    };

    try {
      let progress = true;
      while (progress) {
        progress = false;
        const snap = this.store.readState();
        const trip = snap.trips.find((t) => t.id === tripId);
        if (!trip || trip.status !== 'open') break;

        const known = collectKnownReceipts(snap, tripId);

        // 1. Check buffered stop handovers
        const pendingStops = (snap.pendingStopParents ?? []).filter((p) => p.tripId === tripId);
        for (const pending of pendingStops) {
          const pendingGiverActorId = this.store.lookupRegistryHolder(
            pending.evidence.ret.giverKey,
            pending.evidence.offer.giverRole,
          );
          let conflictErr: PendingConflictError | null = null;
          for (const req of pending.requiredParents) {
            conflictErr = classifyPendingParentConflict(
              snap,
              trip,
              known,
              pending.evidence.offer.event,
              pending.planVersion,
              pendingGiverActorId,
              req,
            );
            if (conflictErr) break;
          }

          if (conflictErr) {
            this.store.transact((state) => {
              state.pendingStopParents = (state.pendingStopParents ?? []).filter((p) => p.id !== pending.id);
            });
            this.openStopConflictCases(trip, pending.id, pending.evidence, conflictErr, this.store.now());
            this.store.recordRejectedEvent({
              tripId: trip.id,
              source: 'sync',
              event: pending.evidence.offer.event,
              actorId: pendingGiverActorId,
              error: conflictErr,
              message: `Buffered ${pending.evidence.offer.event} rejected during dependency replay (${conflictErr})`,
              statusCode: 409,
              riderIds: pending.requiredParents.map((r) => r.riderId),
            });
            progress = true;
            break;
          }

          const allParentsMatch = pending.requiredParents.every((req) => {
            const rider = trip.riders.find((r) => r.id === req.riderId);
            return rider !== undefined && rider.lastReceiptHash === req.requiredParentReceipt;
          });

          if (allParentsMatch) {
            const commitRes = this.store.commitStopHandover(pending.evidence, { allowOfflineWindow: true });
            this.store.transact((state) => {
              state.pendingStopParents = (state.pendingStopParents ?? []).filter((p) => p.id !== pending.id);
            });
            if (commitRes.ok) {
              promoted.push({
                pendingId: pending.id,
                kind: 'stop',
                receipt: commitRes.receipt,
                event: commitRes.event,
                riderIds: commitRes.updatedRiders.map((r) => r.riderId),
              });
            } else {
              // Exact parent committed, but stale plan or wrong holder blocked promotion -> send to review once
              this.openStopConflictCases(trip, pending.id, pending.evidence, commitRes.error, this.store.now());
              this.store.recordRejectedEvent({
                tripId: trip.id,
                source: 'sync',
                event: pending.evidence.offer.event,
                actorId: pendingGiverActorId,
                error: commitRes.error,
                message: commitRes.message,
                statusCode: commitRes.statusCode,
                riderIds: pending.requiredParents.map((r) => r.riderId),
              });
            }
            progress = true;
            break;
          }
        }

        if (progress) continue;

        // 2. Check buffered self-releases
        const pendingReleases = (snap.pendingReleaseParents ?? []).filter((p) => p.tripId === tripId);
        for (const pending of pendingReleases) {
          const pendingDriverActorId = this.store.lookupRegistryHolder(pending.statement.driverKey, 'driver');
          let conflictErr: PendingConflictError | null = null;
          for (const req of pending.requiredParents) {
            conflictErr = classifyPendingParentConflict(
              snap,
              trip,
              known,
              'self_release',
              pending.planVersion,
              pendingDriverActorId,
              req,
            );
            if (conflictErr) break;
          }

          if (conflictErr) {
            this.store.transact((state) => {
              state.pendingReleaseParents = (state.pendingReleaseParents ?? []).filter((p) => p.id !== pending.id);
            });
            this.openReleaseConflictCases(trip, pending.id, pending.statement, conflictErr, this.store.now());
            this.store.recordRejectedEvent({
              tripId: trip.id,
              source: 'sync',
              event: 'self_release',
              actorId: pendingDriverActorId,
              error: conflictErr,
              message: `Buffered self_release rejected during dependency replay (${conflictErr})`,
              statusCode: 409,
              riderIds: pending.requiredParents.map((r) => r.riderId),
            });
            progress = true;
            break;
          }

          const allParentsMatch = pending.requiredParents.every((req) => {
            const rider = trip.riders.find((r) => r.id === req.riderId);
            return rider !== undefined && rider.lastReceiptHash === req.requiredParentReceipt;
          });

          if (allParentsMatch) {
            const commitRes = this.commitSelfRelease(systemReviewer, {
              statement: pending.statement,
              driverSignature: pending.driverSignature,
              allowOfflineWindow: true,
            });
            this.store.transact((state) => {
              state.pendingReleaseParents = (state.pendingReleaseParents ?? []).filter((p) => p.id !== pending.id);
            });
            if (commitRes.ok) {
              promoted.push({
                pendingId: pending.id,
                kind: 'release',
                receipt: commitRes.receipt,
                event: 'self_release',
                riderIds: commitRes.updatedRiders.map((r) => r.riderId),
              });
            } else {
              this.openReleaseConflictCases(trip, pending.id, pending.statement, commitRes.error, this.store.now());
              this.store.recordRejectedEvent({
                tripId: trip.id,
                source: 'sync',
                event: 'self_release',
                actorId: pendingDriverActorId,
                error: commitRes.error,
                message: commitRes.message,
                statusCode: commitRes.statusCode,
                riderIds: pending.requiredParents.map((r) => r.riderId),
              });
            }
            progress = true;
            break;
          }
        }
      }
    } finally {
      this.drainingTrips.delete(tripId);
    }

    return promoted;
  }

  /**
   * Lists role-scoped buffered offline items waiting on their exact signed parent receipts.
   */
  listPendingSyncForActor(
    actor: Actor,
    tripId?: string | undefined,
  ): {
    pendingGateParents: PendingGateParent[];
    pendingStopParents: PendingStopParent[];
    pendingReleaseParents: PendingReleaseParent[];
  } {
    const snap = this.store.readState();

    const canSeeRider = (trip: Trip, riderId: string): boolean => {
      if (actor.role === 'reviewer') return true;
      if (actor.role === 'driver') return this.store.isTripDriver(trip, actor.id);
      const rider = trip.riders.find((r) => r.id === riderId);
      if (!rider) return false;
      if (actor.role === 'gate_staff') return actor.schoolId === rider.schoolId;
      if (actor.role === 'guardian') return rider.guardianIds.includes(actor.id);
      if (actor.role === 'collector') return rider.authorizedCollector?.collectorActorId === actor.id;
      return false;
    };

    const pendingGateParents = (snap.pendingGateParents ?? []).filter((p) => {
      if (tripId !== undefined && p.tripId !== tripId) return false;
      const trip = snap.trips.find((t) => t.id === p.tripId);
      return trip !== undefined && canSeeRider(trip, p.riderId);
    });

    const pendingStopParents = (snap.pendingStopParents ?? []).filter((p) => {
      if (tripId !== undefined && p.tripId !== tripId) return false;
      const trip = snap.trips.find((t) => t.id === p.tripId);
      return (
        trip !== undefined &&
        p.requiredParents.length > 0 &&
        p.requiredParents.every((req) => canSeeRider(trip, req.riderId))
      );
    });

    const pendingReleaseParents = (snap.pendingReleaseParents ?? []).filter((p) => {
      if (tripId !== undefined && p.tripId !== tripId) return false;
      const trip = snap.trips.find((t) => t.id === p.tripId);
      return (
        trip !== undefined &&
        p.requiredParents.length > 0 &&
        p.requiredParents.every((req) => canSeeRider(trip, req.riderId))
      );
    });

    return {
      pendingGateParents: structuredClone(pendingGateParents),
      pendingStopParents: structuredClone(pendingStopParents),
      pendingReleaseParents: structuredClone(pendingReleaseParents),
    };
  }

  /**
   * Weak fallback (SMS OTP): driver signs a fallback request for H1 or H4 when a guardian cannot
   * scan two-device QR. Generates a single-use 6-digit OTP, persists ONLY its SHA-256 hash,
   * and dispatches the raw OTP strictly via outbound SMS (never returned in the HTTP response).
   */
  async requestSmsFallback(
    caller: Actor,
    input: SmsFallbackRequestInput,
  ): Promise<
    | {
        ok: true;
        challengeId: string;
        tripId: string;
        event: 'H1' | 'H4';
        stopId: string;
        riderIds: string[];
        guardianActorId: string;
        attestation: 'sms_otp';
        expiresAt: string;
        maskedPhone: string | null;
        smsDelivery: OutboundDeliveryOutcome;
      }
    | StoreErrorResult
  > {
    if (caller.role !== 'driver') {
      return {
        ok: false,
        statusCode: 403,
        error: 'driver_role_required',
        message: 'Only the trip driver may initiate an SMS OTP fallback handover',
      };
    }

    if (input.event !== 'H1' && input.event !== 'H4') {
      return {
        ok: false,
        statusCode: 400,
        error: 'malformed_request',
        message: 'SMS OTP fallback is only supported for H1 (morning boarding) or H4 (home return)',
      };
    }

    if (!Array.isArray(input.riderIds) || input.riderIds.length === 0) {
      return {
        ok: false,
        statusCode: 400,
        error: 'malformed_request',
        message: 'riderIds must be a non-empty array',
      };
    }

    const now = this.store.now();
    if (!this.store.isActiveActorKey(caller.id, 'driver', input.driverKeyHex)) {
      return {
        ok: false,
        statusCode: 403,
        error: 'driver_key_not_active',
        message: 'Driver signing key is not active',
      };
    }

    const snap = this.store.readState();
    const trip = snap.trips.find((t) => t.id === input.tripId);
    if (!trip) {
      return { ok: false, statusCode: 404, error: 'trip_not_found', message: `Trip not found: ${input.tripId}` };
    }
    if (!this.store.isTripDriver(trip, caller.id)) {
      return { ok: false, statusCode: 403, error: 'forbidden', message: 'Driver is not assigned to this trip' };
    }
    if (trip.status !== 'open') {
      return { ok: false, statusCode: 409, error: 'trip_closed', message: `Trip ${trip.id} is already closed` };
    }

    if (snap.registry) {
      const regVerdict = checkKey(snap.registry, {
        publicKey: input.driverKeyHex,
        role: 'driver',
        schoolIds: trip.schoolIds,
        at: now,
      });
      if (!regVerdict.ok) {
        return {
          ok: false,
          statusCode: 403,
          error: regVerdict.error,
          message: `Driver credential rejected by registry: ${regVerdict.error}`,
        };
      }
    }

    const reqPayload: SmsFallbackRequestPayload = {
      tripId: input.tripId,
      event: input.event,
      stopId: input.stopId,
      planVersion: input.planVersion,
      riderIds: input.riderIds,
      driverActorId: caller.id,
      driverKeyHex: input.driverKeyHex,
      requestedAt: input.requestedAt,
    };
    if (!verifySmsFallbackRequest(reqPayload, input.driverSignatureHex)) {
      return {
        ok: false,
        statusCode: 401,
        error: 'invalid_signature',
        message: 'Invalid driver Ed25519 signature on SMS fallback request',
      };
    }

    const riders: Rider[] = [];
    for (const rId of input.riderIds) {
      const rider = trip.riders.find((r) => r.id === rId);
      if (!rider) {
        return { ok: false, statusCode: 404, error: 'rider_not_found', message: `Rider not found: ${rId}` };
      }
      if (rider.planVersion !== input.planVersion) {
        return {
          ok: false,
          statusCode: 409,
          error: 'stale_plan_version',
          message: `Rider ${rider.id} is on plan v${rider.planVersion}, requested v${input.planVersion}`,
        };
      }
      if (!rider.expectedStages.includes(input.event)) {
        return {
          ok: false,
          statusCode: 409,
          error: 'stage_not_expected',
          message: `Stage ${input.event} is not in rider ${rider.id}'s expected stages for plan v${rider.planVersion}`,
        };
      }
      if (input.event === 'H1') {
        if (rider.currentHolder !== 'guardian' || rider.lastReceiptHash !== null) {
          return {
            ok: false,
            statusCode: 409,
            error: 'holder_mismatch',
            message: `Rider ${rider.id} is not at initial guardian custody for H1`,
          };
        }
      } else {
        if (rider.currentHolder !== 'driver' || rider.lastReceiptHash === null) {
          return {
            ok: false,
            statusCode: 409,
            error: 'holder_mismatch',
            message: `Rider ${rider.id} is not held by a driver for H4`,
          };
        }
        if (rider.lastHolderActorId && rider.lastHolderActorId !== caller.id) {
          return {
            ok: false,
            statusCode: 409,
            error: 'holder_mismatch',
            message: `Rider ${rider.id} is held by driver ${rider.lastHolderActorId}, not ${caller.id}`,
          };
        }
        if (rider.lastEventKind && !EVENT_RULES.H4.parents.includes(rider.lastEventKind)) {
          return {
            ok: false,
            statusCode: 409,
            error: 'invalid_parent_stage',
            message: `H4 cannot follow ${rider.lastEventKind} for ${rider.id}`,
          };
        }
      }
      riders.push(rider);
    }

    // Resolve guardian covering every requested rider
    const commonGuardians = riders[0]!.guardianIds.filter((gid) =>
      riders.every((r) => r.guardianIds.includes(gid)),
    );
    const guardianActorId = input.guardianActorId
      ? commonGuardians.includes(input.guardianActorId)
        ? input.guardianActorId
        : null
      : (commonGuardians[0] ?? null);

    if (!guardianActorId) {
      return {
        ok: false,
        statusCode: 403,
        error: 'guardian_not_authorized',
        message: 'Requested riders do not share the specified guardian for SMS OTP confirmation',
      };
    }

    const challengeId = `otp-${randomBytes(8).toString('hex')}`;
    const rawOtp = String(randomInt(100_000, 1_000_000));
    const expiresAtMs = now + SMS_OTP_TTL_MS;
    const nowIso = new Date(now).toISOString();

    const record: SmsOtpChallengeRecord = {
      challengeId,
      tripId: trip.id,
      event: input.event,
      stopId: input.stopId,
      planVersion: input.planVersion,
      riderIds: riders.map((r) => r.id),
      driverActorId: caller.id,
      driverKeyHex: input.driverKeyHex,
      guardianActorId,
      otpHash: hashOtpCode(challengeId, rawOtp),
      attempts: 0,
      maxAttempts: SMS_OTP_MAX_ATTEMPTS,
      expiresAtMs,
      used: false,
      createdAt: nowIso,
    };

    this.store.transact((state) => {
      (state.smsOtpChallenges ??= []).push(record);
    });

    const childNames = riders.map((r) => r.displayName).join(', ');
    const { outcome, maskedPhone } = await this.alerts.sendGuardianOtpSms({
      guardianActorId,
      message: `ProofPath ${input.event} fallback OTP: ${rawOtp} for ${childNames} at ${input.stopId}. Share with driver ${caller.id} only in person. Expires in 5 min.`,
    });

    return {
      ok: true,
      challengeId,
      tripId: trip.id,
      event: input.event,
      stopId: input.stopId,
      riderIds: riders.map((r) => r.id),
      guardianActorId,
      attestation: 'sms_otp',
      expiresAt: new Date(expiresAtMs).toISOString(),
      maskedPhone,
      smsDelivery: outcome,
    };
  }

  /**
   * Confirms a driver-signed `sms_otp` challenge and commits custody with weaker `attestation: 'sms_otp'`
   * (clearly flagged in child timelines and end-of-day audit views).
   */
  confirmSmsFallback(
    caller: Actor,
    input: SmsFallbackConfirmInput,
  ):
    | {
        ok: true;
        receiptHash: string;
        receipt: string;
        tripId: string;
        event: 'H1' | 'H4';
        attestation: 'sms_otp';
        committedAt: string;
        updatedRiders: CommittedStopRecord['updatedRiders'];
      }
    | StoreErrorResult {
    if (caller.role !== 'driver') {
      return {
        ok: false,
        statusCode: 403,
        error: 'driver_role_required',
        message: 'Only the requesting driver may confirm an SMS OTP fallback handover',
      };
    }

    const now = this.store.now();
    if (!this.store.isActiveActorKey(caller.id, 'driver', input.driverKeyHex)) {
      return {
        ok: false,
        statusCode: 403,
        error: 'driver_key_not_active',
        message: 'Driver signing key is not active',
      };
    }

    const confirmPayload: SmsFallbackConfirmPayload = {
      challengeId: input.challengeId,
      otpCode: input.otpCode,
      driverActorId: caller.id,
      driverKeyHex: input.driverKeyHex,
      confirmedAt: input.confirmedAt,
    };
    if (!verifySmsFallbackConfirm(confirmPayload, input.driverSignatureHex)) {
      return {
        ok: false,
        statusCode: 401,
        error: 'invalid_signature',
        message: 'Invalid driver Ed25519 signature on SMS OTP confirmation',
      };
    }

    const nowIso = new Date(now).toISOString();
    const txRes = this.store.transact<
      | {
          ok: true;
          receipt: string;
          tripId: string;
          event: 'H1' | 'H4';
          updatedRiders: CommittedStopRecord['updatedRiders'];
        }
      | StoreErrorResult
    >((state) => {
      const challenge = (state.smsOtpChallenges ?? []).find((c) => c.challengeId === input.challengeId);
      if (!challenge) {
        return {
          ok: false,
          statusCode: 404,
          error: 'otp_challenge_not_found',
          message: `SMS OTP challenge not found: ${input.challengeId}`,
        };
      }
      if (challenge.driverActorId !== caller.id || challenge.driverKeyHex !== input.driverKeyHex) {
        return {
          ok: false,
          statusCode: 403,
          error: 'forbidden',
          message: 'Only the driver and key that initiated this SMS OTP challenge may confirm it',
        };
      }
      if (challenge.used) {
        return {
          ok: false,
          statusCode: 410,
          error: 'otp_already_used',
          message: 'SMS OTP challenge has already been consumed',
        };
      }
      if (now > challenge.expiresAtMs) {
        return {
          ok: false,
          statusCode: 410,
          error: 'otp_expired',
          message: 'SMS OTP challenge has expired',
        };
      }
      if (challenge.attempts >= challenge.maxAttempts) {
        return {
          ok: false,
          statusCode: 429,
          error: 'otp_max_attempts_exceeded',
          message: 'Maximum OTP verification attempts exceeded; request a new OTP challenge',
        };
      }

      const providedHash = hashOtpCode(challenge.challengeId, input.otpCode);
      if (!constantTimeHexEqual(providedHash, challenge.otpHash)) {
        challenge.attempts += 1;
        return {
          ok: false,
          statusCode: 401,
          error: 'invalid_otp',
          message: 'Incorrect guardian OTP code',
          details: { attemptsRemaining: Math.max(0, challenge.maxAttempts - challenge.attempts) },
        };
      }

      const trip = state.trips.find((t) => t.id === challenge.tripId);
      if (!trip) {
        return { ok: false, statusCode: 404, error: 'trip_not_found', message: `Trip not found: ${challenge.tripId}` };
      }
      if (trip.status !== 'open') {
        return { ok: false, statusCode: 409, error: 'trip_closed', message: `Trip ${trip.id} is already closed` };
      }

      if (state.registry) {
        const regVerdict = checkKey(state.registry, {
          publicKey: input.driverKeyHex,
          role: 'driver',
          schoolIds: trip.schoolIds,
          at: now,
        });
        if (!regVerdict.ok) {
          return {
            ok: false,
            statusCode: 403,
            error: regVerdict.error,
            message: `Driver credential rejected by registry: ${regVerdict.error}`,
          };
        }
      }

      const riders: Rider[] = [];
      for (const rId of challenge.riderIds) {
        const rider = trip.riders.find((r) => r.id === rId);
        if (!rider) {
          return { ok: false, statusCode: 404, error: 'rider_not_found', message: `Rider not found: ${rId}` };
        }
        if (rider.planVersion !== challenge.planVersion) {
          return {
            ok: false,
            statusCode: 409,
            error: 'stale_plan_version',
            message: `Rider ${rider.id} plan changed to v${rider.planVersion} after OTP was issued for v${challenge.planVersion}`,
          };
        }
        if (!rider.expectedStages.includes(challenge.event)) {
          return {
            ok: false,
            statusCode: 409,
            error: 'stage_not_expected',
            message: `Stage ${challenge.event} is no longer in rider ${rider.id}'s expected stages`,
          };
        }
        if (challenge.event === 'H1') {
          if (rider.currentHolder !== 'guardian' || rider.lastReceiptHash !== null) {
            return {
              ok: false,
              statusCode: 409,
              error: 'holder_mismatch',
              message: `Rider ${rider.id} is no longer at initial guardian custody`,
            };
          }
        } else {
          if (
            rider.currentHolder !== 'driver' ||
            rider.lastReceiptHash === null ||
            (rider.lastHolderActorId !== undefined && rider.lastHolderActorId !== caller.id)
          ) {
            return {
              ok: false,
              statusCode: 409,
              error: 'holder_mismatch',
              message: `Rider ${rider.id} is no longer held by driver ${caller.id}`,
            };
          }
        }
        riders.push(rider);
      }

      const receipt = toHex(
        hash(
          utf8('proofpath/sms-otp-receipt/v1\n'),
          utf8(`${challenge.challengeId}\n`),
          utf8(`${trip.id}\n`),
          utf8(`${challenge.event}\n`),
          utf8(`${challenge.stopId}\n`),
          utf8(`${challenge.riderIds.join(',')}\n`),
          utf8(`${input.confirmedAt}`),
        ),
      );

      const giverRole: Role = challenge.event === 'H1' ? 'guardian' : 'driver';
      const receiverRole: Role = challenge.event === 'H1' ? 'driver' : 'guardian';
      const givingActorId = challenge.event === 'H1' ? challenge.guardianActorId : caller.id;
      const receivingActorId = challenge.event === 'H1' ? caller.id : challenge.guardianActorId;
      const guardianActor = state.actors.find((a) => a.id === challenge.guardianActorId);
      const guardianKeyHex = guardianActor?.publicKeyHex ?? '0'.repeat(64);
      const nextHolder = holderAfter(challenge.event, receiverRole);

      const childrenLinks = riders.map((r) => ({
        childRef: r.saltedRef,
        priorReceipt: r.lastReceiptHash,
      }));

      const updatedRiders: CommittedStopRecord['updatedRiders'] = [];
      for (const rider of riders) {
        rider.currentHolder = nextHolder;
        rider.lastReceiptHash = receipt;
        rider.lastEventKind = challenge.event;
        rider.lastHolderActorId = receivingActorId;
        updatedRiders.push({
          riderId: rider.id,
          childRef: rider.saltedRef,
          currentHolder: nextHolder,
          lastReceiptHash: receipt,
        });
      }

      const fallbackEvidence: StopEvidence = {
        offer: {
          event: challenge.event,
          tripId: trip.id,
          stopId: challenge.stopId,
          planVersion: challenge.planVersion,
          giverRole,
          receiverRole,
          receiverKey: receiverRole === 'driver' ? input.driverKeyHex : guardianKeyHex,
          children: childrenLinks,
          attestation: 'sms_otp',
          nonce: challenge.otpHash.slice(0, 32),
          issuedAt: Date.parse(challenge.createdAt),
          expiresAt: challenge.expiresAtMs,
        },
        receiverSignature: receiverRole === 'driver' ? input.driverSignatureHex : challenge.otpHash,
        ret: {
          offerDigest: receipt,
          giverKey: giverRole === 'driver' ? input.driverKeyHex : guardianKeyHex,
          capturedAt: input.confirmedAt,
        },
        giverSignature: giverRole === 'driver' ? input.driverSignatureHex : challenge.otpHash,
      };

      (state.stopEvents ??= []).push({
        receipt,
        tripId: trip.id,
        event: challenge.event,
        stopId: challenge.stopId,
        planVersion: challenge.planVersion,
        attestation: 'sms_otp',
        givingActorId,
        receivingActorId,
        committedAt: nowIso,
        evidence: fallbackEvidence,
        updatedRiders: structuredClone(updatedRiders),
      });

      challenge.used = true;
      challenge.confirmedAt = nowIso;
      challenge.receiptHash = receipt;

      return {
        ok: true,
        receipt,
        tripId: trip.id,
        event: challenge.event,
        updatedRiders,
      };
    });

    if (!txRes.ok) return txRes;

    // Promote any downstream pending gate batches or offline handovers waiting on this receipt
    this.store.promotePendingGateParents(txRes.tripId, txRes.receipt, txRes.event);
    this.drainPendingQueues(txRes.tripId);

    try {
      this.alerts.notifyRoutineHandover({
        tripId: txRes.tripId,
        event: txRes.event,
        riderIds: txRes.updatedRiders.map((r) => r.riderId),
        summary: `${txRes.event} handover confirmed via SMS OTP fallback (weaker attestation) for ${txRes.updatedRiders.map((r) => r.riderId).join(', ')}`,
      });
    } catch {
      // Alert failure must never fail an already-committed handover.
    }

    return {
      ok: true,
      receiptHash: txRes.receipt,
      receipt: txRes.receipt,
      tripId: txRes.tripId,
      event: txRes.event,
      attestation: 'sms_otp',
      committedAt: nowIso,
      updatedRiders: txRes.updatedRiders,
    };
  }
}