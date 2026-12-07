import type { FastifyInstance } from 'fastify';
import { PHASES, type Holder, type Phase } from '@proofpath/protocol';
import type { IncidentService } from '../incidents.js';
import type { BulkScheduleEntry } from '../signed-actions.js';
import type { PlanChangeKind, TripStore } from '../store.js';
import { authenticateActor, sendAuthError } from './roster.js';

// 27–28 Nov Plan & claim + Case & close + Bulk schedule endpoints:
//   - POST /api/plans                       (signed, role-authorised plan edit & version bump)
//   - POST /api/trips/:tripId/plans         (trip-scoped alias for signed plan edit)
//   - POST /api/trips/:tripId/schedules/bulk (school-signed bulk schedule update across mixed plan versions)
//   - POST /api/schedules/bulk              (body-tripId alias for bulk schedule update)
//   - GET  /api/trips/:tripId/sweep         (list riders still held by driver)
//   - POST /api/trips/:tripId/close         (end-of-route sweep enforcement & signed trip close)
//   - POST /api/cases/:caseId/resolve       (append-only reviewer-signed case resolution)
//   - POST /api/cases/resolve               (body-caseId alias matching API contract)

interface PlanEditBody {
  tripId?: string;
  riderIds?: string[];
  expectedVersion?: number;
  changeKind?: PlanChangeKind;
  stopId?: string;
  collectorActorId?: string;
  collectorKeyHex?: string;
  note?: string;
  signedByActorId?: string;
  signerPublicKeyHex?: string;
  signedAt?: number;
  signatureHex?: string;
}

interface BulkScheduleEditBody {
  tripId?: string;
  schoolId?: string;
  changeKind?: 'schedule_edit' | 'confirmed_absence';
  entries?: BulkScheduleEntry[];
  note?: string;
  expectedStages?: Phase[];
  watchdogWindows?: { phase?: Phase; deadlineAtMs?: number; nextContactPhone?: string }[];
  signedByActorId?: string;
  signerPublicKeyHex?: string;
  signedAt?: number;
  signatureHex?: string;
}

interface CloseRouteBody {
  driverKeyHex?: string;
  requestedAt?: number;
  driverSignatureHex?: string;
}

interface ResolveCaseBody {
  caseId?: string;
  resolvedHolder?: Holder;
  resolutionSummary?: string;
  reviewerKeyHex?: string;
  resolvedAt?: number;
  reviewerSignatureHex?: string;
}

const VALID_CHANGE_KINDS = new Set<PlanChangeKind>([
  'gate_pickup',
  'home_collector',
  'direct_dropoff',
  'self_release',
  'confirmed_absence',
  'schedule_edit',
]);

const VALID_HOLDERS = new Set<Holder>(['guardian', 'driver', 'school', 'collector', 'released']);

export function registerIncidentRoutes(
  app: FastifyInstance,
  store: TripStore,
  incidents: IncidentService,
): void {
  const handlePlanEdit = async (
    tripId: string | undefined,
    body: PlanEditBody,
    req: Parameters<typeof authenticateActor>[0],
    reply: Parameters<typeof sendAuthError>[0],
  ) => {
    const auth = authenticateActor(req, store);
    if (!auth.ok) return sendAuthError(reply, auth);

    const resolvedTripId = tripId ?? body.tripId;
    if (
      typeof resolvedTripId !== 'string' ||
      !Array.isArray(body.riderIds) ||
      typeof body.expectedVersion !== 'number' ||
      typeof body.changeKind !== 'string' ||
      !VALID_CHANGE_KINDS.has(body.changeKind as PlanChangeKind) ||
      typeof body.signedByActorId !== 'string' ||
      typeof body.signerPublicKeyHex !== 'string' ||
      typeof body.signedAt !== 'number' ||
      typeof body.signatureHex !== 'string'
    ) {
      return reply.code(400).send({
        error: 'malformed_request',
        message:
          'tripId, riderIds, expectedVersion, changeKind, signedByActorId, signerPublicKeyHex, signedAt and signatureHex are required',
      });
    }

    const result = incidents.applySignedPlanEdit(auth.actor, {
      tripId: resolvedTripId,
      riderIds: body.riderIds,
      expectedVersion: body.expectedVersion,
      changeKind: body.changeKind as PlanChangeKind,
      ...(body.stopId !== undefined ? { stopId: body.stopId } : {}),
      ...(body.collectorActorId !== undefined ? { collectorActorId: body.collectorActorId } : {}),
      ...(body.collectorKeyHex !== undefined ? { collectorKeyHex: body.collectorKeyHex } : {}),
      ...(body.note !== undefined ? { note: body.note } : {}),
      signedByActorId: body.signedByActorId,
      signerPublicKeyHex: body.signerPublicKeyHex,
      signedAt: body.signedAt,
      signatureHex: body.signatureHex,
    });

    if (!result.ok) {
      return reply.code(result.statusCode).send({
        error: result.error,
        message: result.message,
        ...(result.details !== undefined ? { details: result.details } : {}),
      });
    }

    return reply.code(200).send({
      ok: true,
      edit: result.edit,
      updatedRiders: result.updatedRiders,
    });
  };

  app.post<{ Body: PlanEditBody }>('/api/plans', async (req, reply) =>
    handlePlanEdit(undefined, req.body ?? {}, req, reply),
  );

  app.post<{ Params: { tripId: string }; Body: PlanEditBody }>(
    '/api/trips/:tripId/plans',
    async (req, reply) => handlePlanEdit(req.params.tripId, req.body ?? {}, req, reply),
  );

  const handleBulkScheduleEdit = async (
    tripId: string | undefined,
    body: BulkScheduleEditBody,
    req: Parameters<typeof authenticateActor>[0],
    reply: Parameters<typeof sendAuthError>[0],
  ) => {
    const auth = authenticateActor(req, store);
    if (!auth.ok) return sendAuthError(reply, auth);

    const resolvedTripId = tripId ?? body.tripId;
    if (
      typeof resolvedTripId !== 'string' ||
      typeof body.schoolId !== 'string' ||
      (body.changeKind !== 'schedule_edit' && body.changeKind !== 'confirmed_absence') ||
      !Array.isArray(body.entries) ||
      body.entries.length === 0 ||
      typeof body.note !== 'string' ||
      typeof body.signedByActorId !== 'string' ||
      typeof body.signerPublicKeyHex !== 'string' ||
      typeof body.signedAt !== 'number' ||
      typeof body.signatureHex !== 'string'
    ) {
      return reply.code(400).send({
        error: 'malformed_request',
        message:
          'tripId, schoolId, changeKind, entries, note, signedByActorId, signerPublicKeyHex, signedAt and signatureHex are required',
      });
    }

    let validWatchdogs:
      | { phase: Phase; deadlineAtMs: number; nextContactPhone?: string | undefined }[]
      | undefined;
    if (body.watchdogWindows !== undefined) {
      if (!Array.isArray(body.watchdogWindows)) {
        return reply.code(400).send({
          error: 'malformed_request',
          message: 'watchdogWindows must be an array when provided',
        });
      }
      validWatchdogs = [];
      for (const w of body.watchdogWindows) {
        if (
          !w ||
          typeof w.phase !== 'string' ||
          !(PHASES as readonly string[]).includes(w.phase) ||
          typeof w.deadlineAtMs !== 'number' ||
          !Number.isInteger(w.deadlineAtMs) ||
          w.deadlineAtMs < 0 ||
          w.deadlineAtMs > Number.MAX_SAFE_INTEGER ||
          (w.nextContactPhone !== undefined &&
            (typeof w.nextContactPhone !== 'string' || w.nextContactPhone.trim().length === 0))
        ) {
          return reply.code(400).send({
            error: 'malformed_request',
            message:
              'Each watchdog window requires valid phase (H1-H4), non-negative integer deadlineAtMs, and non-empty string nextContactPhone when provided',
          });
        }
        validWatchdogs.push({
          phase: w.phase as Phase,
          deadlineAtMs: w.deadlineAtMs,
          ...(w.nextContactPhone !== undefined ? { nextContactPhone: w.nextContactPhone.trim() } : {}),
        });
      }
    }

    const result = incidents.applyBulkScheduleEdit(auth.actor, {
      tripId: resolvedTripId,
      schoolId: body.schoolId,
      changeKind: body.changeKind,
      entries: body.entries,
      note: body.note,
      ...(body.expectedStages !== undefined ? { expectedStages: body.expectedStages } : {}),
      ...(validWatchdogs !== undefined ? { watchdogWindows: validWatchdogs } : {}),
      signedByActorId: body.signedByActorId,
      signerPublicKeyHex: body.signerPublicKeyHex,
      signedAt: body.signedAt,
      signatureHex: body.signatureHex,
    });

    if (!result.ok) {
      return reply.code(result.statusCode).send({
        error: result.error,
        message: result.message,
        ...(result.details !== undefined ? { details: result.details } : {}),
      });
    }

    return reply.code(200).send({
      ok: true,
      edit: result.edit,
      updatedRiders: result.updatedRiders,
      revokedPassIds: result.revokedPassIds,
    });
  };

  app.post<{ Params: { tripId: string }; Body: BulkScheduleEditBody }>(
    '/api/trips/:tripId/schedules/bulk',
    async (req, reply) => handleBulkScheduleEdit(req.params.tripId, req.body ?? {}, req, reply),
  );

  app.post<{ Body: BulkScheduleEditBody }>('/api/schedules/bulk', async (req, reply) =>
    handleBulkScheduleEdit(undefined, req.body ?? {}, req, reply),
  );

  app.get<{ Params: { tripId: string } }>('/api/trips/:tripId/sweep', async (req, reply) => {
    const auth = authenticateActor(req, store);
    if (!auth.ok) return sendAuthError(reply, auth);

    const res = incidents.getSweepStatus(req.params.tripId, auth.actor);
    if (!res.ok) {
      return reply.code(res.statusCode).send({ error: res.error, message: res.message });
    }
    return res.sweep;
  });

  app.post<{ Params: { tripId: string }; Body: CloseRouteBody }>(
    '/api/trips/:tripId/close',
    async (req, reply) => {
      const auth = authenticateActor(req, store);
      if (!auth.ok) return sendAuthError(reply, auth);

      const body = req.body ?? {};
      if (
        typeof body.driverKeyHex !== 'string' ||
        typeof body.requestedAt !== 'number' ||
        typeof body.driverSignatureHex !== 'string'
      ) {
        return reply.code(400).send({
          error: 'malformed_request',
          message: 'driverKeyHex, requestedAt and driverSignatureHex are required',
        });
      }

      const res = incidents.closeRoute(auth.actor, {
        tripId: req.params.tripId,
        driverKeyHex: body.driverKeyHex,
        requestedAt: body.requestedAt,
        driverSignatureHex: body.driverSignatureHex,
      });

      if (!res.ok) {
        const blockedIds = Array.isArray(res.details?.blockedRiderIds)
          ? (res.details.blockedRiderIds as string[])
          : undefined;
        store.recordRejectedEvent({
          tripId: req.params.tripId,
          source: 'route_close',
          event: 'route_close',
          actorId: auth.actor.id,
          error: res.error,
          message: res.message,
          statusCode: res.statusCode,
          riderIds: blockedIds,
        });
        return reply.code(res.statusCode).send({
          error: res.error,
          message: res.message,
          ...(res.details !== undefined ? { details: res.details } : {}),
        });
      }

      return reply.code(200).send(res);
    },
  );

  const handleResolveCase = async (
    paramCaseId: string | undefined,
    body: ResolveCaseBody,
    req: Parameters<typeof authenticateActor>[0],
    reply: Parameters<typeof sendAuthError>[0],
  ) => {
    const auth = authenticateActor(req, store);
    if (!auth.ok) return sendAuthError(reply, auth);

    const caseId = paramCaseId ?? body.caseId;
    if (
      typeof caseId !== 'string' ||
      typeof body.resolvedHolder !== 'string' ||
      !VALID_HOLDERS.has(body.resolvedHolder as Holder) ||
      typeof body.resolutionSummary !== 'string' ||
      typeof body.reviewerKeyHex !== 'string' ||
      typeof body.resolvedAt !== 'number' ||
      typeof body.reviewerSignatureHex !== 'string'
    ) {
      return reply.code(400).send({
        error: 'malformed_request',
        message:
          'caseId, resolvedHolder, resolutionSummary, reviewerKeyHex, resolvedAt and reviewerSignatureHex are required',
      });
    }

    const res = incidents.resolveCase(auth.actor, {
      caseId,
      resolvedHolder: body.resolvedHolder as Holder,
      resolutionSummary: body.resolutionSummary,
      reviewerKeyHex: body.reviewerKeyHex,
      resolvedAt: body.resolvedAt,
      reviewerSignatureHex: body.reviewerSignatureHex,
    });

    if (!res.ok) {
      return reply.code(res.statusCode).send({
        error: res.error,
        message: res.message,
      });
    }

    return reply.code(201).send({
      resolutionId: res.resolution.resolutionId,
      caseId: res.resolution.caseId,
      status: 'resolved',
      visibleToGuardian: true,
      recordedAt: res.resolution.recordedAt,
      closedAlertIds: res.closedAlertIds,
      resolution: res.resolution,
    });
  };

  app.post<{ Params: { caseId: string }; Body: ResolveCaseBody }>(
    '/api/cases/:caseId/resolve',
    async (req, reply) => handleResolveCase(req.params.caseId, req.body ?? {}, req, reply),
  );

  app.post<{ Body: ResolveCaseBody }>('/api/cases/resolve', async (req, reply) =>
    handleResolveCase(undefined, req.body ?? {}, req, reply),
  );
}
