import type { FastifyInstance } from 'fastify';
import type { GateEvidence, GateOffer, GateReturn } from '@proofpath/protocol';
import type { CreateCaseInput, TripStore } from '../store.js';
import { authenticateActor, sendAuthError } from './roster.js';

// Plan & case read / mismatched-claim case creation routes:
//   - GET  /api/trips/:tripId/plans             (child-specific expected stages, holder & witness accounts)
//   - POST /api/trips/:tripId/plans/collector   (guardian collector designation for gate/home pickup)
//   - GET  /api/trips/:tripId/cases             (role-scoped open/resolved cases for a trip)
//   - GET  /api/cases                           (role-scoped cases with optional ?tripId=&status= filters)
//   - POST /api/cases                           (role-scoped case creation from mismatched gate claims)

interface AuthorizeCollectorBody {
  riderIds?: string[];
  collectorActorId?: string;
  collectorKeyHex?: string;
  stopId?: string;
  expectedVersion?: number;
}

interface CreateCaseBody {
  evidence?: GateEvidence;
  offer?: GateOffer;
  receiverSignature?: string;
  ret?: GateReturn;
  giverSignature?: string;
  riderId?: string;
}

export function registerPlanAndCaseRoutes(app: FastifyInstance, store: TripStore): void {
  app.get<{ Params: { tripId: string } }>('/api/trips/:tripId/plans', async (req, reply) => {
    const auth = authenticateActor(req, store);
    if (!auth.ok) return sendAuthError(reply, auth);

    const view = store.getPlansForActor(req.params.tripId, auth.actor);
    if (!view) {
      return reply.code(404).send({
        error: 'trip_not_found',
        message: `Trip not found: ${req.params.tripId}`,
      });
    }

    if (auth.actor.role === 'driver' && !store.isDriverOnTrip(req.params.tripId, auth.actor.id)) {
      return reply.code(403).send({
        error: 'forbidden',
        message: 'Driver is not assigned to this trip',
      });
    }

    return {
      actor: auth.actor,
      trip: view.trip,
      schools: view.schools,
      plans: view.plans,
    };
  });

  app.post<{ Params: { tripId: string }; Body: AuthorizeCollectorBody }>(
    '/api/trips/:tripId/plans/collector',
    async (req, reply) => {
      const auth = authenticateActor(req, store);
      if (!auth.ok) return sendAuthError(reply, auth);

      const body = req.body ?? {};
      if (
        !Array.isArray(body.riderIds) ||
        body.riderIds.length === 0 ||
        typeof body.collectorActorId !== 'string' ||
        typeof body.collectorKeyHex !== 'string' ||
        typeof body.stopId !== 'string' ||
        typeof body.expectedVersion !== 'number'
      ) {
        return reply.code(400).send({
          error: 'malformed_request',
          message:
            'riderIds, collectorActorId, collectorKeyHex, stopId and expectedVersion are required',
        });
      }

      const result = store.authorizeCollectorOnPlan(auth.actor, {
        tripId: req.params.tripId,
        riderIds: body.riderIds,
        collectorActorId: body.collectorActorId,
        collectorKeyHex: body.collectorKeyHex,
        stopId: body.stopId,
        expectedVersion: body.expectedVersion,
      });

      if (!result.ok) {
        return reply.code(result.statusCode).send({
          error: result.error,
          message: result.message,
        });
      }

      return reply.code(200).send({
        ok: true,
        updatedRiders: result.updatedRiders,
      });
    },
  );

  app.get<{
    Params: { tripId: string };
    Querystring: { status?: 'open' | 'resolved' };
  }>('/api/trips/:tripId/cases', async (req, reply) => {
    const auth = authenticateActor(req, store);
    if (!auth.ok) return sendAuthError(reply, auth);

    const roster = store.getRosterForActor(req.params.tripId, auth.actor);
    if (!roster) {
      return reply.code(404).send({
        error: 'trip_not_found',
        message: `Trip not found: ${req.params.tripId}`,
      });
    }

    if (auth.actor.role === 'driver' && !store.isDriverOnTrip(req.params.tripId, auth.actor.id)) {
      return reply.code(403).send({
        error: 'forbidden',
        message: 'Driver is not assigned to this trip',
      });
    }

    const status =
      req.query.status === 'open' || req.query.status === 'resolved'
        ? req.query.status
        : undefined;

    return {
      cases: store.listCasesForActor(auth.actor, {
        tripId: req.params.tripId,
        ...(status !== undefined ? { status } : {}),
      }),
    };
  });

  app.get<{
    Querystring: { tripId?: string; status?: 'open' | 'resolved' };
  }>('/api/cases', async (req, reply) => {
    const auth = authenticateActor(req, store);
    if (!auth.ok) return sendAuthError(reply, auth);

    const status =
      req.query.status === 'open' || req.query.status === 'resolved'
        ? req.query.status
        : undefined;

    return {
      cases: store.listCasesForActor(auth.actor, {
        ...(req.query.tripId !== undefined ? { tripId: req.query.tripId } : {}),
        ...(status !== undefined ? { status } : {}),
      }),
    };
  });

  app.post<{ Body: CreateCaseBody }>('/api/cases', async (req, reply) => {
    const auth = authenticateActor(req, store);
    if (!auth.ok) return sendAuthError(reply, auth);

    const body = req.body ?? {};
    let input: CreateCaseInput | null = null;

    if (body.evidence && Array.isArray(body.evidence.roster)) {
      input = { kind: 'gate_evidence', evidence: body.evidence };
    } else if (
      'roster' in body &&
      Array.isArray((body as unknown as GateEvidence).roster) &&
      body.offer &&
      body.ret &&
      typeof body.receiverSignature === 'string' &&
      typeof body.giverSignature === 'string'
    ) {
      input = { kind: 'gate_evidence', evidence: body as unknown as GateEvidence };
    } else if (
      body.offer &&
      body.ret &&
      typeof body.receiverSignature === 'string' &&
      typeof body.giverSignature === 'string'
    ) {
      input = {
        kind: 'gate_qr_pair',
        offer: body.offer,
        receiverSignature: body.receiverSignature,
        ret: body.ret,
        giverSignature: body.giverSignature,
        ...(body.riderId !== undefined ? { riderId: body.riderId } : {}),
      };
    }

    if (!input) {
      return reply.code(400).send({
        error: 'malformed_request',
        message:
          'Expected either full GateEvidence or a signed gate QR pair ({ offer, receiverSignature, ret, giverSignature })',
      });
    }

    const result = store.createCaseFromClaims(auth.actor, input);
    if (!result.ok) {
      return reply.code(result.statusCode).send({
        error: result.error,
        message: result.message,
      });
    }

    return reply.code(201).send({
      cases: result.cases,
    });
  });
}
