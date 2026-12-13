import { checkKey, PHASES, type Holder, type Phase } from '@proofpath/protocol';
import { closeAlertsForResolvedCase, type AlertService } from './alerts.js';
import { revokePassKeys } from './passes.js';
import {
  bulkScheduleEditDigest,
  planEditDigest,
  verifyBulkScheduleEdit,
  verifyCaseResolution,
  verifyPlanEdit,
  verifyRouteClose,
  type BulkScheduleEditPayload,
  type BulkScheduleEntry,
  type CaseResolutionPayload,
  type PlanEditPayload,
  type RouteClosePayload,
} from './signed-actions.js';
import type {
  Actor,
  CaseResolutionRecord,
  PlanChangeKind,
  PlanEditRecord,
  Rider,
  StoreErrorResult,
  StoreState,
  Trip,
  TripStore,
} from './store.js';

export interface SignedPlanEditRequest {
  tripId: string;
  riderIds: string[];
  expectedVersion: number;
  changeKind: PlanChangeKind;
  stopId?: string | undefined;
  collectorActorId?: string | undefined;
  collectorKeyHex?: string | undefined;
  note?: string | undefined;
  signedByActorId: string;
  signerPublicKeyHex: string;
  signedAt: number;
  signatureHex: string;
}

export interface BulkScheduleEditRequest {
  tripId: string;
  schoolId: string;
  changeKind: 'schedule_edit' | 'confirmed_absence';
  entries: BulkScheduleEntry[];
  note: string;
  /** Optional updated expected stages for schedule_edit (e.g. half-day / early dismissal). */
  expectedStages?: Phase[] | undefined;
  /** Optional updated school watchdog deadlines matching the schedule change. */
  watchdogWindows?: { phase: Phase; deadlineAtMs: number; nextContactPhone?: string | undefined }[] | undefined;
  signedByActorId: string;
  signerPublicKeyHex: string;
  signedAt: number;
  signatureHex: string;
}

export interface SweepStatus {
  tripId: string;
  status: 'open' | 'closed';
  canClose: boolean;
  blockedRiderIds: string[];
  blockedRiders: {
    riderId: string;
    displayName: string;
    grade: string;
    schoolId: string;
    currentHolder: Holder;
    lastReceiptHash: string | null;
  }[];
  closedAt: string | null;
}

export interface CloseRouteInput {
  tripId: string;
  driverKeyHex: string;
  requestedAt: number;
  driverSignatureHex: string;
}

export interface ResolveCaseInput {
  caseId: string;
  resolvedHolder: Holder;
  resolutionSummary: string;
  reviewerKeyHex: string;
  resolvedAt: number;
  reviewerSignatureHex: string;
}

const GUARDIAN_ALLOWED_CHANGES = new Set<PlanChangeKind>([
  'gate_pickup',
  'home_collector',
  'direct_dropoff',
  'self_release',
  'confirmed_absence',
]);

const SCHOOL_ALLOWED_CHANGES = new Set<PlanChangeKind>(['schedule_edit', 'confirmed_absence']);

function resolveActorIdForHolder(state: StoreState, trip: Trip, rider: Rider, holder: Holder): string | undefined {
  switch (holder) {
    case 'school':
      return state.actors.find((a) => a.role === 'gate_staff' && a.schoolId === rider.schoolId)?.id;
    case 'driver': {
      const activeDrivers = new Set<string>([trip.driverId, ...(trip.substituteDriverIds ?? [])]);
      if (rider.lastHolderActorId && activeDrivers.has(rider.lastHolderActorId)) {
        return rider.lastHolderActorId;
      }
      return trip.driverId;
    }
    case 'guardian':
      return rider.guardianIds[0];
    case 'collector':
      return rider.authorizedCollector?.collectorActorId;
    case 'released':
      return undefined;
  }
}

export class IncidentService {
  private readonly store: TripStore;
  private readonly alerts: AlertService;

  constructor(store: TripStore, alerts: AlertService) {
    this.store = store;
    this.alerts = alerts;
  }

  /**
   * Verifies a signed, role-authorised plan edit, increments `planVersion`,
   * updates expected stages, clears any superseded collector authorisation (and revokes stale pass keys),
   * and appends an immutable `PlanEditRecord`.
   */
  applySignedPlanEdit(
    caller: Actor,
    input: SignedPlanEditRequest,
  ):
    | {
        ok: true;
        edit: PlanEditRecord;
        updatedRiders: Rider[];
      }
    | StoreErrorResult {
    if (caller.id !== input.signedByActorId) {
      return {
        ok: false,
        statusCode: 403,
        error: 'signer_mismatch',
        message: 'Caller actor ID must match signedByActorId',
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

    if (caller.role === 'guardian') {
      if (!GUARDIAN_ALLOWED_CHANGES.has(input.changeKind)) {
        return {
          ok: false,
          statusCode: 403,
          error: 'unauthorized_plan_edit',
          message: `Guardians cannot apply ${input.changeKind}; only school staff may apply schedule edits`,
        };
      }
    } else if (caller.role === 'gate_staff' || caller.role === 'reviewer') {
      if (!SCHOOL_ALLOWED_CHANGES.has(input.changeKind)) {
        return {
          ok: false,
          statusCode: 403,
          error: 'unauthorized_plan_edit',
          message: `${caller.role} may only sign authorised schedule_edit or confirmed_absence changes (explicit guardian signature required for ${input.changeKind})`,
        };
      }
    } else {
      return {
        ok: false,
        statusCode: 403,
        error: 'unauthorized_plan_edit',
        message: `Role ${caller.role} is not authorised to edit trip plans`,
      };
    }

    if (!this.store.isActiveActorKey(caller.id, caller.role, input.signerPublicKeyHex)) {
      return {
        ok: false,
        statusCode: 403,
        error: 'signer_key_not_active',
        message: `Public key is not an active enrolled ${caller.role} key for ${caller.id}`,
      };
    }

    const payload: PlanEditPayload = {
      tripId: input.tripId,
      riderIds: input.riderIds,
      expectedVersion: input.expectedVersion,
      changeKind: input.changeKind,
      ...(input.stopId !== undefined ? { stopId: input.stopId } : {}),
      ...(input.collectorActorId !== undefined ? { collectorActorId: input.collectorActorId } : {}),
      ...(input.collectorKeyHex !== undefined ? { collectorKeyHex: input.collectorKeyHex } : {}),
      ...(input.note !== undefined ? { note: input.note } : {}),
      signedByActorId: input.signedByActorId,
      signedAt: input.signedAt,
    };

    if (!verifyPlanEdit(payload, input.signatureHex, input.signerPublicKeyHex)) {
      return {
        ok: false,
        statusCode: 401,
        error: 'invalid_signature',
        message: 'Ed25519 signature verification failed for plan edit',
      };
    }

    if (input.changeKind === 'gate_pickup') {
      if (!input.stopId || !input.stopId.startsWith('gate:')) {
        return {
          ok: false,
          statusCode: 400,
          error: 'invalid_stop_id',
          message: 'gate_pickup requires stopId starting with "gate:<schoolId>"',
        };
      }
    } else if (input.changeKind === 'home_collector') {
      if (!input.stopId || !input.stopId.startsWith('home:')) {
        return {
          ok: false,
          statusCode: 400,
          error: 'invalid_stop_id',
          message: 'home_collector requires stopId starting with "home:"',
        };
      }
      if (!input.collectorActorId || !input.collectorKeyHex) {
        return {
          ok: false,
          statusCode: 400,
          error: 'missing_collector',
          message: 'home_collector requires collectorActorId and collectorKeyHex',
        };
      }
    }

    const nowIso = new Date(this.store.now()).toISOString();

    return this.store.transact((state) => {
      const trip = state.trips.find((t) => t.id === input.tripId);
      if (!trip) {
        return { ok: false, statusCode: 404, error: 'trip_not_found', message: `Trip not found: ${input.tripId}` };
      }
      if (trip.status !== 'open') {
        return { ok: false, statusCode: 409, error: 'trip_closed', message: `Trip ${trip.id} is already closed` };
      }

      if (input.collectorActorId !== undefined) {
        const existingActor = state.actors.find((a) => a.id === input.collectorActorId);
        if (existingActor && existingActor.role !== 'collector') {
          return {
            ok: false,
            statusCode: 403,
            error: 'invalid_collector_actor',
            message: `Actor ${input.collectorActorId} is registered as ${existingActor.role}, not a collector`,
          };
        }
      }

      const riders: Rider[] = [];
      for (const rId of input.riderIds) {
        const r = trip.riders.find((x) => x.id === rId);
        if (!r) {
          return { ok: false, statusCode: 404, error: 'rider_not_found', message: `Rider not found: ${rId}` };
        }
        if (caller.role === 'guardian' && !r.guardianIds.includes(caller.id)) {
          return {
            ok: false,
            statusCode: 403,
            error: 'unauthorized_plan_edit',
            message: `Guardian ${caller.id} is not authorised for rider ${r.id}`,
          };
        }
        if (caller.role === 'gate_staff' && caller.schoolId !== r.schoolId) {
          return {
            ok: false,
            statusCode: 403,
            error: 'school_scope_mismatch',
            message: `Gate staff ${caller.id} cannot edit plans for school ${r.schoolId}`,
          };
        }
        if (input.changeKind === 'gate_pickup' && input.stopId !== `gate:${r.schoolId}`) {
          return {
            ok: false,
            statusCode: 400,
            error: 'wrong_pickup_location',
            message: `Rider ${r.id} belongs to ${r.schoolId}, so gate pickup stopId must be gate:${r.schoolId}`,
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

      const newVersion = input.expectedVersion + 1;
      for (const rider of riders) {
        rider.planVersion = newVersion;
        rider.planChangeKind = input.changeKind;

        // Every plan edit clears superseded collector & self-release authorisations first
        // so old collectors never remain authorised after self_release, direct_dropoff, schedule_edit, etc.
        delete rider.authorizedCollector;
        delete rider.selfReleasePermission;

        if (input.changeKind === 'gate_pickup') {
          rider.expectedStages = rider.expectedStages.filter((s) => s !== 'H3' && s !== 'H4');
          if (input.collectorActorId && input.collectorKeyHex && input.stopId) {
            rider.authorizedCollector = {
              collectorActorId: input.collectorActorId,
              collectorKeyHex: input.collectorKeyHex,
              stopId: input.stopId,
              authorizedByActorId: caller.id,
              authorizedAt: nowIso,
            };
          }
        } else if (input.changeKind === 'home_collector') {
          const stages = new Set<Phase>(rider.expectedStages);
          stages.add('H3');
          stages.add('H4');
          rider.expectedStages = (['H1', 'H2', 'H3', 'H4'] as const).filter((s) => stages.has(s));
          rider.authorizedCollector = {
            collectorActorId: input.collectorActorId!,
            collectorKeyHex: input.collectorKeyHex!,
            stopId: input.stopId!,
            authorizedByActorId: caller.id,
            authorizedAt: nowIso,
          };
        } else if (input.changeKind === 'direct_dropoff') {
          rider.expectedStages = rider.expectedStages.filter((s) => s !== 'H1' && s !== 'H2');
        } else if (input.changeKind === 'self_release') {
          rider.expectedStages = rider.expectedStages.filter((s) => s !== 'H4');
          rider.selfReleasePermission = {
            planVersion: newVersion,
            guardianActorId: caller.id,
            guardianKeyHex: input.signerPublicKeyHex,
            signatureHex: input.signatureHex,
            signedAt: nowIso,
          };
        } else if (input.changeKind === 'confirmed_absence') {
          rider.expectedStages = [];
        }
      }

      // Mark any collector passes from older plan versions stale AND revoke their pass-bound keys
      const affectedSet = new Set(input.riderIds);
      const stalePassIds: string[] = [];
      for (const pass of state.collectorPasses ?? []) {
        if (
          pass.tripId === trip.id &&
          pass.planVersion < newVersion &&
          (pass.status === 'pending' || pass.status === 'ready') &&
          pass.riderIds.some((id) => affectedSet.has(id))
        ) {
          pass.status = 'stale';
          stalePassIds.push(pass.passId);
        }
      }
      if (stalePassIds.length > 0) {
        revokePassKeys(state, stalePassIds, nowIso);
      }

      const planEdits = (state.planEdits ??= []);
      const edit: PlanEditRecord = {
        id: `plan-edit-${String(planEdits.length + 1).padStart(4, '0')}`,
        tripId: trip.id,
        riderIds: [...input.riderIds],
        fromVersion: input.expectedVersion,
        toVersion: newVersion,
        changeKind: input.changeKind,
        digest: planEditDigest(payload),
        ...(input.stopId !== undefined ? { stopId: input.stopId } : {}),
        ...(input.collectorActorId !== undefined ? { collectorActorId: input.collectorActorId } : {}),
        ...(input.collectorKeyHex !== undefined ? { collectorKeyHex: input.collectorKeyHex } : {}),
        ...(input.note !== undefined ? { note: input.note } : {}),
        signedByActorId: caller.id,
        signerRole: caller.role,
        signerPublicKeyHex: input.signerPublicKeyHex,
        signatureHex: input.signatureHex,
        signedAt: new Date(input.signedAt).toISOString(),
        recordedAt: nowIso,
      };
      planEdits.push(edit);

      return {
        ok: true,
        edit: structuredClone(edit),
        updatedRiders: structuredClone(riders),
      };
    });
  }

  /**
   * School-signed bulk schedule update (e.g. early dismissal, sports day, school-wide schedule edit).
   * Atomically increments each listed rider's `planVersion` (supporting mixed starting versions),
   * clears superseded collector authorisations & revokes stale pass keys, updates optional watchdog
   * deadlines for that school, and appends a signed `PlanEditRecord` bound into the Day Manifest.
   */
  applyBulkScheduleEdit(
    caller: Actor,
    input: BulkScheduleEditRequest,
  ):
    | {
        ok: true;
        edit: PlanEditRecord;
        updatedRiders: Rider[];
        revokedPassIds: string[];
      }
    | StoreErrorResult {
    if (caller.id !== input.signedByActorId) {
      return {
        ok: false,
        statusCode: 403,
        error: 'signer_mismatch',
        message: 'Caller actor ID must match signedByActorId',
      };
    }

    if (caller.role !== 'gate_staff' && caller.role !== 'reviewer') {
      return {
        ok: false,
        statusCode: 403,
        error: 'unauthorized_plan_edit',
        message: 'Only school gate staff or reviewers may sign bulk schedule edits',
      };
    }

    if (caller.role === 'gate_staff' && caller.schoolId !== input.schoolId) {
      return {
        ok: false,
        statusCode: 403,
        error: 'school_scope_mismatch',
        message: `Gate staff ${caller.id} cannot issue bulk schedules for school ${input.schoolId}`,
      };
    }

    if (!Array.isArray(input.entries) || input.entries.length === 0) {
      return {
        ok: false,
        statusCode: 400,
        error: 'malformed_request',
        message: 'entries must be a non-empty array of { riderId, expectedVersion }',
      };
    }

    if (!input.note || input.note.trim().length === 0) {
      return {
        ok: false,
        statusCode: 400,
        error: 'malformed_request',
        message: 'note explaining the schedule update is required',
      };
    }

    if (input.changeKind !== 'schedule_edit' && input.changeKind !== 'confirmed_absence') {
      return {
        ok: false,
        statusCode: 400,
        error: 'malformed_request',
        message: 'Bulk schedule changeKind must be "schedule_edit" or "confirmed_absence"',
      };
    }

    const seenRiders = new Set<string>();
    for (const entry of input.entries) {
      if (
        typeof entry.riderId !== 'string' ||
        entry.riderId.length === 0 ||
        typeof entry.expectedVersion !== 'number' ||
        !Number.isInteger(entry.expectedVersion) ||
        entry.expectedVersion < 1
      ) {
        return {
          ok: false,
          statusCode: 400,
          error: 'malformed_request',
          message: 'Each bulk schedule entry requires valid riderId and integer expectedVersion >= 1',
        };
      }
      if (seenRiders.has(entry.riderId)) {
        return {
          ok: false,
          statusCode: 400,
          error: 'duplicate_rider',
          message: `Duplicate riderId in bulk schedule entries: ${entry.riderId}`,
        };
      }
      seenRiders.add(entry.riderId);
    }

    if (input.expectedStages !== undefined) {
      if (
        !Array.isArray(input.expectedStages) ||
        input.expectedStages.some((s) => !(PHASES as readonly string[]).includes(s))
      ) {
        return {
          ok: false,
          statusCode: 400,
          error: 'malformed_request',
          message: 'expectedStages may only contain valid phases (H1, H2, H3, H4)',
        };
      }
    }

    if (input.watchdogWindows !== undefined) {
      if (
        !Array.isArray(input.watchdogWindows) ||
        input.watchdogWindows.some(
          (w) =>
            !w ||
            !(PHASES as readonly string[]).includes(w.phase) ||
            typeof w.deadlineAtMs !== 'number' ||
            !Number.isInteger(w.deadlineAtMs) ||
            w.deadlineAtMs < 0 ||
            w.deadlineAtMs > Number.MAX_SAFE_INTEGER ||
            (w.nextContactPhone !== undefined &&
              (typeof w.nextContactPhone !== 'string' || w.nextContactPhone.trim().length === 0)),
        )
      ) {
        return {
          ok: false,
          statusCode: 400,
          error: 'malformed_request',
          message:
            'watchdogWindows entries require valid phase (H1-H4), non-negative integer deadlineAtMs, and non-empty nextContactPhone when provided',
        };
      }
    }

    const now = this.store.now();
    if (!this.store.isActiveActorKey(caller.id, caller.role, input.signerPublicKeyHex)) {
      return {
        ok: false,
        statusCode: 403,
        error: 'signer_key_not_active',
        message: `Public key is not an active enrolled ${caller.role} key for ${caller.id}`,
      };
    }

    if (caller.role === 'gate_staff') {
      const snap = this.store.readState();
      if (snap.registry) {
        const verdict = checkKey(snap.registry, {
          publicKey: input.signerPublicKeyHex,
          role: 'gate_staff',
          schoolIds: [input.schoolId],
          at: now,
        });
        if (!verdict.ok) {
          return {
            ok: false,
            statusCode: 403,
            error: verdict.error === 'wrong_school' ? 'school_scope_mismatch' : verdict.error,
            message: `Gate staff credential rejected by registry: ${verdict.error}`,
          };
        }
      }
    }

    const normalizedWatchdogs = input.watchdogWindows?.map((w) => ({
      phase: w.phase,
      deadlineAtMs: w.deadlineAtMs,
      ...(w.nextContactPhone !== undefined ? { nextContactPhone: w.nextContactPhone.trim() } : {}),
    }));

    const payload: BulkScheduleEditPayload = {
      tripId: input.tripId,
      schoolId: input.schoolId,
      changeKind: input.changeKind,
      entries: input.entries,
      ...(input.expectedStages !== undefined ? { expectedStages: [...input.expectedStages] } : {}),
      ...(normalizedWatchdogs !== undefined ? { watchdogWindows: normalizedWatchdogs } : {}),
      note: input.note.trim(),
      signedByActorId: input.signedByActorId,
      signedAt: input.signedAt,
    };

    if (!verifyBulkScheduleEdit(payload, input.signatureHex, input.signerPublicKeyHex)) {
      return {
        ok: false,
        statusCode: 401,
        error: 'invalid_signature',
        message: 'Ed25519 signature verification failed for bulk schedule edit',
      };
    }

    const nowIso = new Date(now).toISOString();
    const res = this.store.transact<
      { ok: true; edit: PlanEditRecord; updatedRiders: Rider[]; revokedPassIds: string[] } | StoreErrorResult
    >((state) => {
      const trip = state.trips.find((t) => t.id === input.tripId);
      if (!trip) {
        return { ok: false, statusCode: 404, error: 'trip_not_found', message: `Trip not found: ${input.tripId}` };
      }
      if (trip.status !== 'open') {
        return { ok: false, statusCode: 409, error: 'trip_closed', message: `Trip ${trip.id} is already closed` };
      }
      if (!trip.schoolIds.includes(input.schoolId)) {
        return {
          ok: false,
          statusCode: 400,
          error: 'school_not_on_trip',
          message: `School ${input.schoolId} is not part of trip ${trip.id}`,
        };
      }

      const targets: { rider: Rider; fromVersion: number }[] = [];
      for (const entry of input.entries) {
        const rider = trip.riders.find((r) => r.id === entry.riderId);
        if (!rider) {
          return { ok: false, statusCode: 404, error: 'rider_not_found', message: `Rider not found: ${entry.riderId}` };
        }
        if (rider.schoolId !== input.schoolId) {
          return {
            ok: false,
            statusCode: 403,
            error: 'school_scope_mismatch',
            message: `Rider ${rider.id} belongs to ${rider.schoolId}, not ${input.schoolId}`,
          };
        }
        if (rider.planVersion !== entry.expectedVersion) {
          return {
            ok: false,
            statusCode: 409,
            error: 'version_conflict',
            message: `Expected plan v${entry.expectedVersion} for ${rider.id}, found v${rider.planVersion}`,
          };
        }
        targets.push({ rider, fromVersion: entry.expectedVersion });
      }

      const riderVersionAfter = new Map<string, number>();
      let minFrom = Infinity;
      let maxTo = 0;

      for (const { rider, fromVersion } of targets) {
        const nextVersion = fromVersion + 1;
        rider.planVersion = nextVersion;
        rider.planChangeKind = input.changeKind;
        delete rider.authorizedCollector;
        delete rider.selfReleasePermission;
        if (input.changeKind === 'confirmed_absence') {
          rider.expectedStages = [];
        } else if (input.expectedStages !== undefined) {
          rider.expectedStages = (['H1', 'H2', 'H3', 'H4'] as const).filter((s) =>
            input.expectedStages!.includes(s),
          );
        }
        riderVersionAfter.set(rider.id, nextVersion);
        if (fromVersion < minFrom) minFrom = fromVersion;
        if (nextVersion > maxTo) maxTo = nextVersion;
      }

      // Mark older passes stale and revoke their pass-bound keys
      const stalePassIds: string[] = [];
      for (const pass of state.collectorPasses ?? []) {
        if (
          pass.tripId === trip.id &&
          (pass.status === 'pending' || pass.status === 'ready') &&
          pass.riderIds.some((id) => {
            const nextVer = riderVersionAfter.get(id);
            return nextVer !== undefined && pass.planVersion < nextVer;
          })
        ) {
          pass.status = 'stale';
          stalePassIds.push(pass.passId);
        }
      }
      if (stalePassIds.length > 0) {
        revokePassKeys(state, stalePassIds, nowIso);
      }

      if (input.watchdogWindows !== undefined) {
        const kept = (state.watchdogWindows ??= []).filter(
          (w) => !(w.tripId === trip.id && w.schoolId === input.schoolId),
        );
        const added = input.watchdogWindows.map((w, idx) => ({
          id: `wd-${trip.id}-${input.schoolId}-${w.phase.toLowerCase()}-${idx + 1}`,
          tripId: trip.id,
          phase: w.phase,
          schoolId: input.schoolId,
          deadlineAtMs: w.deadlineAtMs,
          ...(w.nextContactPhone !== undefined ? { nextContactPhone: w.nextContactPhone } : {}),
          triggered: false,
        }));
        state.watchdogWindows = [...kept, ...added];
      }

      const planEdits = (state.planEdits ??= []);
      const edit: PlanEditRecord = {
        id: `plan-edit-${String(planEdits.length + 1).padStart(4, '0')}`,
        tripId: trip.id,
        riderIds: targets.map((t) => t.rider.id),
        fromVersion: minFrom,
        toVersion: maxTo,
        changeKind: input.changeKind,
        digest: bulkScheduleEditDigest(payload),
        note: input.note.trim(),
        signedByActorId: caller.id,
        signerRole: caller.role,
        signerPublicKeyHex: input.signerPublicKeyHex,
        signatureHex: input.signatureHex,
        signedAt: new Date(input.signedAt).toISOString(),
        recordedAt: nowIso,
      };
      planEdits.push(edit);

      return {
        ok: true,
        edit: structuredClone(edit),
        updatedRiders: structuredClone(targets.map((t) => t.rider)),
        revokedPassIds: stalePassIds,
      };
    });

    if (res.ok) {
      try {
        this.alerts.notifyRoutineHandover({
          tripId: input.tripId,
          event: 'H3',
          riderIds: res.updatedRiders.map((r) => r.id),
          summary: `School ${input.schoolId} schedule update (${input.changeKind}): ${input.note.trim()}`,
        });
      } catch {
        // Alert failure must never fail an already-committed schedule edit.
      }
    }

    return res;
  }

  /** Returns riders currently still held by the driver (end-of-route sweep preview). */
  getSweepStatus(tripId: string, actor: Actor): { ok: true; sweep: SweepStatus } | StoreErrorResult {
    const snap = this.store.readState();
    const trip = snap.trips.find((t) => t.id === tripId);
    if (!trip) {
      return { ok: false, statusCode: 404, error: 'trip_not_found', message: `Trip not found: ${tripId}` };
    }
    if (actor.role === 'driver' && !this.store.isTripDriver(trip, actor.id)) {
      return { ok: false, statusCode: 403, error: 'forbidden', message: 'Driver is not assigned to this trip' };
    }
    if (actor.role === 'guardian' || actor.role === 'collector') {
      return {
        ok: false,
        statusCode: 403,
        error: 'forbidden',
        message: 'Route sweep status is restricted to drivers, gate staff and reviewers',
      };
    }

    const relevantRiders =
      actor.role === 'gate_staff' && actor.schoolId
        ? trip.riders.filter((r) => r.schoolId === actor.schoolId)
        : trip.riders;

    const driverHeld = relevantRiders.filter((r) => r.currentHolder === 'driver');
    return {
      ok: true,
      sweep: {
        tripId: trip.id,
        status: trip.status,
        canClose: trip.status === 'open' && driverHeld.length === 0,
        blockedRiderIds: driverHeld.map((r) => r.id),
        blockedRiders: driverHeld.map((r) => ({
          riderId: r.id,
          displayName: r.displayName,
          grade: r.grade,
          schoolId: r.schoolId,
          currentHolder: r.currentHolder,
          lastReceiptHash: r.lastReceiptHash,
        })),
        closedAt: trip.closedAt ?? null,
      },
    };
  }

  /**
   * Attempts to close a route after verifying the driver's signature (Invariant I3).
   * If any child's last confirmed holder is still `driver`, blocks close (`409`),
   * opens a `sweep_blocked` case (idempotent per rider), and raises a Tier 2 sweep alarm
   * ONLY if an active sweep alarm covering those riders is not already open.
   */
  closeRoute(
    caller: Actor,
    input: CloseRouteInput,
  ):
    | {
        ok: true;
        tripId: string;
        closed: true;
        blockedRiderIds: [];
        sweepAlarmTriggered: false;
        closedAt: string;
      }
    | StoreErrorResult {
    if (caller.role !== 'driver') {
      return {
        ok: false,
        statusCode: 403,
        error: 'driver_role_required',
        message: 'Only the trip’s assigned driver may close the route',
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
    if (trip.status === 'closed') {
      return {
        ok: true,
        tripId: trip.id,
        closed: true,
        blockedRiderIds: [],
        sweepAlarmTriggered: false,
        closedAt: trip.closedAt ?? new Date(this.store.now()).toISOString(),
      };
    }

    const now = this.store.now();
    if (!this.store.isActiveActorKey(caller.id, 'driver', input.driverKeyHex)) {
      return {
        ok: false,
        statusCode: 403,
        error: 'driver_key_not_active',
        message: 'Driver key is disabled, revoked or not enrolled for this driver',
      };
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

    const closePayload: RouteClosePayload = {
      tripId: trip.id,
      driverActorId: caller.id,
      driverKeyHex: input.driverKeyHex,
      requestedAt: input.requestedAt,
    };
    if (!verifyRouteClose(closePayload, input.driverSignatureHex)) {
      return {
        ok: false,
        statusCode: 401,
        error: 'invalid_signature',
        message: 'Invalid driver Ed25519 signature on route-close request',
      };
    }

    const driverHeld = trip.riders.filter((r) => r.currentHolder === 'driver');
    if (driverHeld.length > 0) {
      const nowIso = new Date(now).toISOString();
      const blockedRiderIds = driverHeld.map((r) => r.id);
      const createdCaseIds = this.store.transact((state) => {
        const cases = (state.cases ??= []);
        const ids: string[] = [];
        for (const r of driverHeld) {
          const existing = cases.find(
            (c) => c.tripId === trip.id && c.riderId === r.id && c.kind === 'sweep_blocked' && c.status === 'open',
          );
          if (existing) {
            ids.push(existing.id);
            continue;
          }
          const created = {
            id: `case-${String(cases.length + 1).padStart(4, '0')}`,
            tripId: trip.id,
            schoolId: r.schoolId,
            riderId: r.id,
            childRef: r.saltedRef,
            phase: 'H4' as const,
            kind: 'sweep_blocked' as const,
            status: 'open' as const,
            batchReceipt: r.lastReceiptHash ?? `sweep:${trip.id}:${r.id}`,
            giverKey: input.driverKeyHex,
            giverActorId: caller.id,
            receiverKey: input.driverKeyHex,
            receiverActorId: null,
            summary: `End-of-route sweep blocked: ${r.displayName} (${r.id}) is still held by driver ${caller.id}`,
            createdAt: nowIso,
          };
          cases.push(created);
          ids.push(created.id);
        }
        return ids;
      });

      // Deduplicate: do NOT raise a second Tier 2 alarm when an active sweep alert already covers these riders
      const activeSweepAlert = (this.store.readState().alerts ?? []).find(
        (a) =>
          a.tripId === trip.id &&
          a.kind === 'sweep_failure' &&
          (a.status === 'open' || a.status === 'escalated') &&
          blockedRiderIds.every((id) => a.riderIds.includes(id)),
      );

      let alertId: string;
      let sweepAlarmTriggered: boolean;

      if (activeSweepAlert) {
        alertId = activeSweepAlert.id;
        sweepAlarmTriggered = false;
      } else {
        const expectedReceivers = [
          ...new Set(
            driverHeld.flatMap((r) =>
              r.authorizedCollector ? [r.authorizedCollector.collectorActorId] : r.guardianIds,
            ),
          ),
        ];
        const alert = this.alerts.raiseCriticalAlert({
          tripId: trip.id,
          kind: 'sweep_failure',
          event: 'H4',
          riderIds: blockedRiderIds,
          schoolIds: [...new Set(driverHeld.map((r) => r.schoolId))],
          holderActorIds: [caller.id],
          expectedReceiverActorIds: expectedReceivers,
          summary: `End-of-route sweep failed on ${trip.vanLabel}: ${blockedRiderIds.join(', ')} still with driver`,
          caseId: createdCaseIds[0],
        });
        alertId = alert.id;
        sweepAlarmTriggered = true;
      }

      return {
        ok: false,
        statusCode: 409,
        error: 'end_of_route_sweep_blocked',
        message: 'Trip cannot close while one or more riders are still held by the driver',
        details: {
          tripId: trip.id,
          closed: false,
          blockedRiderIds,
          blockedRiders: driverHeld.map((r) => ({
            riderId: r.id,
            displayName: r.displayName,
            grade: r.grade,
            schoolId: r.schoolId,
            currentHolder: r.currentHolder,
            lastReceiptHash: r.lastReceiptHash,
          })),
          sweepAlarmTriggered,
          alertId,
          caseIds: createdCaseIds,
        },
      };
    }

    const closedAt = new Date(now).toISOString();
    this.store.transact((state) => {
      const target = state.trips.find((t) => t.id === trip.id);
      if (target) {
        target.status = 'closed';
        target.closedAt = closedAt;
        target.closedByDriverKeyHex = input.driverKeyHex;
        target.closeSignatureHex = input.driverSignatureHex;
      }
    });

    return {
      ok: true,
      tripId: trip.id,
      closed: true,
      blockedRiderIds: [],
      sweepAlarmTriggered: false,
      closedAt,
    };
  }

  /**
   * Appends a reviewer-signed resolution record (Invariant I6: never alters original claims),
   * exposes it on the guardian's timeline, AND closes linked open alert(s) so they cannot escalate to Tier 3.
   */
  resolveCase(
    caller: Actor,
    input: ResolveCaseInput,
  ):
    | {
        ok: true;
        resolution: CaseResolutionRecord;
        closedAlertIds: string[];
      }
    | StoreErrorResult {
    if (caller.role !== 'reviewer') {
      return {
        ok: false,
        statusCode: 403,
        error: 'reviewer_role_required',
        message: 'Only a safeguarding reviewer may resolve cases',
      };
    }

    if (!input.resolutionSummary || input.resolutionSummary.trim().length === 0) {
      return {
        ok: false,
        statusCode: 400,
        error: 'malformed_request',
        message: 'resolutionSummary is required',
      };
    }

    if (!this.store.isActiveActorKey(caller.id, 'reviewer', input.reviewerKeyHex)) {
      return {
        ok: false,
        statusCode: 403,
        error: 'reviewer_key_not_active',
        message: `Public key is not an active enrolled reviewer key for ${caller.id}`,
      };
    }

    const snap = this.store.readState();
    const targetCase = (snap.cases ?? []).find((c) => c.id === input.caseId);
    if (!targetCase) {
      return { ok: false, statusCode: 404, error: 'case_not_found', message: `Case not found: ${input.caseId}` };
    }
    if (targetCase.status === 'resolved') {
      return {
        ok: false,
        statusCode: 409,
        error: 'case_already_resolved',
        message: `Case ${input.caseId} is already resolved`,
      };
    }

    const payload: CaseResolutionPayload = {
      caseId: targetCase.id,
      tripId: targetCase.tripId,
      resolvedHolder: input.resolvedHolder,
      resolutionSummary: input.resolutionSummary.trim(),
      reviewerActorId: caller.id,
      reviewerKeyHex: input.reviewerKeyHex,
      resolvedAt: input.resolvedAt,
    };

    if (!verifyCaseResolution(payload, input.reviewerSignatureHex)) {
      return {
        ok: false,
        statusCode: 401,
        error: 'invalid_signature',
        message: 'Invalid reviewer Ed25519 signature on case resolution',
      };
    }

    const nowIso = new Date(this.store.now()).toISOString();
    const committed = this.store.transact((state) => {
      const storedCase = (state.cases ?? []).find((c) => c.id === input.caseId)!;
      const resolutions = (state.caseResolutions ??= []);

      const record: CaseResolutionRecord = {
        resolutionId: `res-${String(resolutions.length + 1).padStart(4, '0')}`,
        caseId: storedCase.id,
        tripId: storedCase.tripId,
        schoolId: storedCase.schoolId,
        riderId: storedCase.riderId,
        resolvedHolder: input.resolvedHolder,
        resolutionSummary: input.resolutionSummary.trim(),
        reviewerActorId: caller.id,
        reviewerKeyHex: input.reviewerKeyHex,
        reviewerSignatureHex: input.reviewerSignatureHex,
        visibleToGuardian: true,
        resolvedAt: new Date(input.resolvedAt).toISOString(),
        recordedAt: nowIso,
      };

      resolutions.push(record);
      storedCase.status = 'resolved';
      storedCase.resolution = structuredClone(record);

      if (storedCase.riderId) {
        const trip = state.trips.find((t) => t.id === storedCase.tripId);
        const rider = trip?.riders.find((r) => r.id === storedCase.riderId);
        if (rider && trip) {
          rider.currentHolder = input.resolvedHolder;
          const resolvedActorId = resolveActorIdForHolder(state, trip, rider, input.resolvedHolder);
          if (resolvedActorId) {
            rider.lastHolderActorId = resolvedActorId;
          } else {
            delete rider.lastHolderActorId;
          }
        }
      }

      // Close linked open alert(s) atomically so resolving a case stops Tier 3 escalation
      const closedAlertIds = closeAlertsForResolvedCase(state, {
        caseId: storedCase.id,
        tripId: storedCase.tripId,
        riderId: storedCase.riderId,
        caseKind: storedCase.kind,
        resolvedBy: caller.id,
        nowIso,
      });

      return { resolution: structuredClone(record), closedAlertIds };
    });

    return { ok: true, resolution: committed.resolution, closedAlertIds: committed.closedAlertIds };
  }
}
