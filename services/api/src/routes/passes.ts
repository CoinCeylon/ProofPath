import type { FastifyInstance } from 'fastify';
import type { StopEvidence } from '@proofpath/protocol';
import type { PassService } from '../passes.js';
import type { PassLocation, TripStore } from '../store.js';
import { authenticateActor, sendAuthError } from './roster.js';

// 27 Nov Collector invite, guardian approval, readiness & atomic redemption routes:
//   - POST /api/passes/invites                 (guardian creates single-use collector invite)
//   - POST /api/passes/invites/:token/claim    (collector redeems invite once with key + commitment)
//   - POST /api/passes/:passId/approve         (guardian approves binding & bumps planVersion)
//   - POST /api/passes/:passId/ready           (proof worker marks pass ready; leaves tag unused)
//   - GET  /api/passes/:passId                 (live pass readiness check; never spends tag)
//   - GET  /api/trips/:tripId/passes           (role-scoped list of passes on a trip)
//   - POST /api/passes/redeem                  (atomic one-time pickup redemption & spend queue)

interface CreateInviteBody {
  tripId?: string;
  riderIds?: string[];
  location?: PassLocation;
  stopId?: string;
  collectorName?: string;
  collectorActorId?: string;
  expiresInMs?: number;
}

interface ClaimInviteBody {
  collectorActorId?: string;
  collectorKeyHex?: string;
  passCommitmentHex?: string;
  claimedAt?: number;
  signatureHex?: string;
}

interface ApprovePassBody {
  expectedVersion?: number;
  guardianKeyHex?: string;
  approvedAt?: number;
  guardianSignatureHex?: string;
}

interface MarkReadyBody {
  tagHex?: string;
  proofHash?: string;
  preparedSpendPayload?: string;
}

interface RedeemPassBody {
  passId?: string;
  tagHex?: string;
  evidence?: StopEvidence;
}

export function registerPassRoutes(
  app: FastifyInstance,
  store: TripStore,
  passes: PassService,
): void {
  app.post<{ Body: CreateInviteBody }>('/api/passes/invites', async (req, reply) => {
    const auth = authenticateActor(req, store);
    if (!auth.ok) return sendAuthError(reply, auth);

    const body = req.body ?? {};
    if (
      typeof body.tripId !== 'string' ||
      !Array.isArray(body.riderIds) ||
      (body.location !== 'school_gate' && body.location !== 'home_stop') ||
      typeof body.stopId !== 'string' ||
      typeof body.collectorName !== 'string'
    ) {
      return reply.code(400).send({
        error: 'malformed_request',
        message: 'tripId, riderIds, location ("school_gate" | "home_stop"), stopId and collectorName are required',
      });
    }

    const res = passes.createInvite(auth.actor, {
      tripId: body.tripId,
      riderIds: body.riderIds,
      location: body.location,
      stopId: body.stopId,
      collectorName: body.collectorName,
      ...(body.collectorActorId !== undefined ? { collectorActorId: body.collectorActorId } : {}),
      ...(body.expiresInMs !== undefined ? { expiresInMs: body.expiresInMs } : {}),
    });

    if (!res.ok) {
      return reply.code(res.statusCode).send({ error: res.error, message: res.message });
    }
    return reply.code(201).send(res);
  });

  // Public single-use token endpoint (collector proves key possession via Ed25519 signature).
  app.post<{ Params: { token: string }; Body: ClaimInviteBody }>(
    '/api/passes/invites/:token/claim',
    async (req, reply) => {
      const body = req.body ?? {};
      if (
        typeof body.collectorKeyHex !== 'string' ||
        typeof body.passCommitmentHex !== 'string' ||
        typeof body.claimedAt !== 'number' ||
        typeof body.signatureHex !== 'string'
      ) {
        return reply.code(400).send({
          error: 'malformed_request',
          message: 'collectorKeyHex, passCommitmentHex, claimedAt and signatureHex are required',
        });
      }

      const res = passes.claimInvite({
        inviteToken: req.params.token,
        ...(body.collectorActorId !== undefined ? { collectorActorId: body.collectorActorId } : {}),
        collectorKeyHex: body.collectorKeyHex,
        passCommitmentHex: body.passCommitmentHex,
        claimedAt: body.claimedAt,
        signatureHex: body.signatureHex,
      });

      if (!res.ok) {
        return reply.code(res.statusCode).send({ error: res.error, message: res.message });
      }
      return reply.code(201).send(res);
    },
  );

  app.post<{ Params: { passId: string }; Body: ApprovePassBody }>(
    '/api/passes/:passId/approve',
    async (req, reply) => {
      const auth = authenticateActor(req, store);
      if (!auth.ok) return sendAuthError(reply, auth);

      const body = req.body ?? {};
      if (
        typeof body.expectedVersion !== 'number' ||
        typeof body.guardianKeyHex !== 'string' ||
        typeof body.approvedAt !== 'number' ||
        typeof body.guardianSignatureHex !== 'string'
      ) {
        return reply.code(400).send({
          error: 'malformed_request',
          message: 'expectedVersion, guardianKeyHex, approvedAt and guardianSignatureHex are required',
        });
      }

      const res = passes.approvePass(auth.actor, {
        passId: req.params.passId,
        expectedVersion: body.expectedVersion,
        guardianKeyHex: body.guardianKeyHex,
        approvedAt: body.approvedAt,
        guardianSignatureHex: body.guardianSignatureHex,
      });

      if (!res.ok) {
        return reply.code(res.statusCode).send({ error: res.error, message: res.message });
      }
      return reply.code(200).send(res);
    },
  );

  app.post<{ Params: { passId: string }; Body: MarkReadyBody }>(
    '/api/passes/:passId/ready',
    async (req, reply) => {
      const auth = authenticateActor(req, store);
      if (!auth.ok) return sendAuthError(reply, auth);
      if (auth.actor.role !== 'reviewer' && auth.actor.role !== 'collector') {
        return reply.code(403).send({
          error: 'forbidden',
          message: 'Only the proof coordinator/reviewer or bound collector session may post pass readiness',
        });
      }
      if (auth.actor.role === 'collector') {
        const existing = passes.getPassStatus(auth.actor, req.params.passId);
        if (!existing.ok) {
          return reply.code(existing.statusCode).send({ error: existing.error, message: existing.message });
        }
      }

      const body = req.body ?? {};
      if (typeof body.tagHex !== 'string' || typeof body.proofHash !== 'string') {
        return reply.code(400).send({
          error: 'malformed_request',
          message: 'tagHex and proofHash are required',
        });
      }

      const res = passes.markPassReady({
        passId: req.params.passId,
        tagHex: body.tagHex,
        proofHash: body.proofHash,
        ...(body.preparedSpendPayload !== undefined ? { preparedSpendPayload: body.preparedSpendPayload } : {}),
      });

      if (!res.ok) {
        return reply.code(res.statusCode).send({ error: res.error, message: res.message });
      }
      return reply.code(200).send(res);
    },
  );

  app.get<{ Params: { passId: string } }>('/api/passes/:passId', async (req, reply) => {
    const auth = authenticateActor(req, store);
    if (!auth.ok) return sendAuthError(reply, auth);

    const res = passes.getPassStatus(auth.actor, req.params.passId);
    if (!res.ok) {
      return reply.code(res.statusCode).send({ error: res.error, message: res.message });
    }
    return reply.code(200).send(res);
  });

  app.get<{ Params: { tripId: string } }>('/api/trips/:tripId/passes', async (req, reply) => {
    const auth = authenticateActor(req, store);
    if (!auth.ok) return sendAuthError(reply, auth);

    return {
      passes: passes.listPassesForTrip(auth.actor, req.params.tripId),
    };
  });

  app.post<{ Body: RedeemPassBody }>('/api/passes/redeem', async (req, reply) => {
    const auth = authenticateActor(req, store);
    if (!auth.ok) return sendAuthError(reply, auth);

    const body = req.body ?? {};
    if (
      typeof body.passId !== 'string' ||
      typeof body.tagHex !== 'string' ||
      !body.evidence ||
      !body.evidence.offer ||
      !body.evidence.ret ||
      typeof body.evidence.receiverSignature !== 'string' ||
      typeof body.evidence.giverSignature !== 'string'
    ) {
      return reply.code(400).send({
        error: 'malformed_request',
        message: 'passId, tagHex and full signed StopEvidence are required',
      });
    }

    const res = await passes.redeemPass(auth.actor, {
      passId: body.passId,
      tagHex: body.tagHex,
      evidence: body.evidence,
    });

    if (!res.ok) {
      return reply.code(res.statusCode).send({
        error: res.error,
        message: res.message,
        ...(res.details !== undefined ? { details: res.details } : {}),
      });
    }
    return reply.code(200).send(res);
  });
}
