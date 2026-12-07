import type { FastifyInstance } from 'fastify';
import type { GateEvidence, StopEvidence } from '@proofpath/protocol';
import type { TripStore } from '../store.js';
import { authenticateActor, sendAuthError } from './roster.js';

// Live handover commit & gate claim intake routes:
//   - POST /api/handovers                 (commit live two-witness stop handover; refuses collector pickups -> use /api/passes/redeem)
//   - GET  /api/trips/:tripId/handovers   (read role-scoped committed stop handovers on a trip)
//   - POST /api/gate-claims               (verify dual gate roots & parent map, move intersection, open cases)
//   - GET  /api/trips/:tripId/gate-claims (read role-scoped committed gate batches on a trip)

function extractStopEvidence(body: unknown): StopEvidence | null {
  if (!body || typeof body !== 'object') return null;
  const candidate = (
    'evidence' in body && body.evidence && typeof body.evidence === 'object'
      ? body.evidence
      : body
  ) as Partial<StopEvidence>;

  if (
    !candidate.offer ||
    typeof candidate.receiverSignature !== 'string' ||
    !candidate.ret ||
    typeof candidate.giverSignature !== 'string'
  ) {
    return null;
  }
  return candidate as StopEvidence;
}

function extractGateEvidence(body: unknown): GateEvidence | null {
  if (!body || typeof body !== 'object') return null;
  const candidate = (
    'evidence' in body && body.evidence && typeof body.evidence === 'object'
      ? body.evidence
      : body
  ) as Partial<GateEvidence>;

  if (
    !candidate.offer ||
    typeof candidate.receiverSignature !== 'string' ||
    !candidate.ret ||
    typeof candidate.giverSignature !== 'string' ||
    !Array.isArray(candidate.roster) ||
    !Array.isArray(candidate.receiverObserved) ||
    !Array.isArray(candidate.giverObserved) ||
    !Array.isArray(candidate.parents)
  ) {
    return null;
  }
  return candidate as GateEvidence;
}

export function registerCustodyRoutes(app: FastifyInstance, store: TripStore): void {
  // Live two-witness stop handover commit (H1, guardian H4, direct_dropoff, driver_transfer).
  // Collector pickups MUST go through POST /api/passes/redeem so the Midnight proof is checked and the one-time tag is spent.
  app.post('/api/handovers', async (req, reply) => {
    const auth = authenticateActor(req, store);
    if (!auth.ok) return sendAuthError(reply, auth);

    const evidence = extractStopEvidence(req.body);
    if (!evidence) {
      const maybeOffer =
        req.body && typeof req.body === 'object' && 'offer' in req.body && req.body.offer && typeof req.body.offer === 'object'
          ? (req.body.offer as Partial<StopEvidence['offer']>)
          : null;
      if (typeof maybeOffer?.tripId === 'string') {
        store.recordRejectedEvent({
          tripId: maybeOffer.tripId,
          source: 'handover',
          event: maybeOffer.event ?? 'unknown',
          actorId: auth.actor.id,
          error: 'malformed_request',
          message: 'Incomplete or unscanned handover offer (missing return claim or signatures)',
          statusCode: 400,
          childRefs: Array.isArray(maybeOffer.children) ? maybeOffer.children.map((c) => c.childRef) : [],
        });
      }
      return reply.code(400).send({
        error: 'malformed_request',
        message: 'Expected StopEvidence ({ offer, receiverSignature, ret, giverSignature })',
      });
    }

    if (evidence.offer.receiverRole === 'collector' || evidence.offer.giverRole === 'collector') {
      store.recordRejectedEvent({
        tripId: evidence.offer.tripId ?? null,
        source: 'handover',
        event: evidence.offer.event ?? 'unknown',
        actorId: auth.actor.id,
        error: 'collector_redemption_required',
        message: 'Collector pickups must be redeemed via POST /api/passes/redeem so the one-time credential tag is verified and spent',
        statusCode: 403,
        childRefs: evidence.offer.children.map((c) => c.childRef),
      });
      return reply.code(403).send({
        error: 'collector_redemption_required',
        message: 'Collector pickups must be redeemed via POST /api/passes/redeem so the one-time credential tag is verified and spent',
      });
    }

    const result = store.commitStopHandover(evidence);
    if (!result.ok) {
      store.recordRejectedEvent({
        tripId: evidence.offer.tripId ?? null,
        source: 'handover',
        event: evidence.offer.event ?? 'unknown',
        actorId: auth.actor.id,
        error: result.error,
        message: result.message,
        statusCode: result.statusCode,
        childRefs: evidence.offer.children.map((c) => c.childRef),
      });
      return reply.code(result.statusCode).send({
        error: result.error,
        message: result.message,
        ...(result.details !== undefined ? { details: result.details } : {}),
      });
    }

    return reply.code(200).send({
      receiptHash: result.receiptHash,
      receipt: result.receipt,
      tripId: result.tripId,
      phase: result.event,
      event: result.event,
      committedAt: result.committedAt,
      givingActorId: result.givingActorId,
      receivingActorId: result.receivingActorId,
      updatedRiders: result.updatedRiders,
      idempotentReplay: result.idempotentReplay,
    });
  });

  app.get<{ Params: { tripId: string } }>('/api/trips/:tripId/handovers', async (req, reply) => {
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

    const scopedRefs = new Set(roster.riders.map((r) => r.saltedRef));
    const handovers = store
      .listStopHandoversForTrip(req.params.tripId)
      .filter(
        (h) =>
          auth.actor.role === 'reviewer' ||
          (h.evidence.offer.children.length > 0 &&
            h.evidence.offer.children.every((c) => scopedRefs.has(c.childRef))),
      );

    return { handovers };
  });

  // Batched school gate root & parent-map intake (H2 school arrival & H3 afternoon boarding)
  app.post('/api/gate-claims', async (req, reply) => {
    const auth = authenticateActor(req, store);
    if (!auth.ok) return sendAuthError(reply, auth);

    if (auth.actor.role !== 'driver' && auth.actor.role !== 'gate_staff') {
      return reply.code(403).send({
        error: 'forbidden',
        message: 'Only drivers and gate staff may submit gate batch claims',
      });
    }

    const evidence = extractGateEvidence(req.body);
    if (!evidence) {
      return reply.code(400).send({
        error: 'malformed_request',
        message:
          'Expected GateEvidence ({ offer, receiverSignature, ret, giverSignature, roster, receiverObserved, giverObserved, parents })',
      });
    }

    if (auth.actor.role === 'gate_staff' && auth.actor.schoolId !== evidence.offer.scope.schoolId) {
      store.recordRejectedEvent({
        tripId: evidence.offer.scope.tripId ?? null,
        source: 'gate_claim',
        event: evidence.offer.scope.phase ?? 'unknown',
        actorId: auth.actor.id,
        error: 'school_scope_mismatch',
        message: 'Gate staff may only submit gate claims for their own school',
        statusCode: 403,
        schoolIds: evidence.offer.scope.schoolId ? [evidence.offer.scope.schoolId] : [],
      });
      return reply.code(403).send({
        error: 'school_scope_mismatch',
        message: 'Gate staff may only submit gate claims for their own school',
      });
    }

    const result = store.submitGateClaim(evidence);
    if (!result.ok) {
      store.recordRejectedEvent({
        tripId: evidence.offer.scope.tripId ?? null,
        source: 'gate_claim',
        event: evidence.offer.scope.phase ?? 'unknown',
        actorId: auth.actor.id,
        error: result.error,
        message: result.message,
        statusCode: result.statusCode,
        schoolIds: evidence.offer.scope.schoolId ? [evidence.offer.scope.schoolId] : [],
      });
      return reply.code(result.statusCode).send({
        error: result.error,
        message: result.message,
        ...(result.details !== undefined ? { details: result.details } : {}),
      });
    }

    return reply.code(200).send(result);
  });

  // School-wide gate batch records contain full school child refs and receipts, so reads are
  // strictly restricted to reviewers, the assigned van driver, and school-scoped gate staff.
  // Guardians and collectors read their child-scoped gate steps via GET /api/trips/:tripId/plans.
  app.get<{ Params: { tripId: string } }>('/api/trips/:tripId/gate-claims', async (req, reply) => {
    const auth = authenticateActor(req, store);
    if (!auth.ok) return sendAuthError(reply, auth);

    const roster = store.getRosterForActor(req.params.tripId, auth.actor);
    if (!roster) {
      return reply.code(404).send({
        error: 'trip_not_found',
        message: `Trip not found: ${req.params.tripId}`,
      });
    }

    if (auth.actor.role === 'guardian' || auth.actor.role === 'collector') {
      return reply.code(403).send({
        error: 'forbidden',
        message:
          'Gate batch claims are restricted to the assigned driver, school gate staff, and reviewers',
      });
    }

    if (auth.actor.role === 'driver' && !store.isDriverOnTrip(req.params.tripId, auth.actor.id)) {
      return reply.code(403).send({
        error: 'forbidden',
        message: 'Driver is not assigned to this trip',
      });
    }

    const allClaims = store.listGateClaimsForTrip(req.params.tripId);
    const gateClaims =
      auth.actor.role === 'gate_staff'
        ? allClaims.filter((c) => c.schoolId === auth.actor.schoolId)
        : allClaims;

    return { gateClaims };
  });
}
