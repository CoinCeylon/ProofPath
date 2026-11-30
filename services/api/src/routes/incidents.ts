import type { FastifyInstance } from 'fastify';
import type { Holder } from '@proofpath/protocol';
import type { IncidentService } from '../incidents.js';
import type { PlanChangeKind, TripStore } from '../store.js';
import { authenticateActor, sendAuthError } from './roster.js';

// 27 Nov Plan & claim + Case & close endpoints:
//   - POST /api/plans                     (signed, role-authorised plan edit & version bump)
//   - POST /api/trips/:tripId/plans       (trip-scoped alias for signed plan edit)
//   - GET  /api/trips/:tripId/sweep       (list riders still held by driver)
//   - POST /api/trips/:tripId/close       (end-of-route sweep enforcement & signed trip close)
//   - POST /api/cases/:caseId/resolve     (append-only reviewer-signed case resolution)
//   - POST /api/cases/resolve             (body-caseId alias matching API contract)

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
