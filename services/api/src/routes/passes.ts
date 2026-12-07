import type { FastifyInstance } from 'fastify';
import type { StopEvidence } from '@proofpath/protocol';
import type { PassService } from '../passes.js';
import {
  extractSafeChildRefs,
  extractSafeEventKind,
  extractSafeString,
  type PassLocation,
  type TripStore,
} from '../store.js';
import { authenticateActor, sendAuthError } from './roster.js';

// 27 Nov Collector invite, guardian approval, live status & atomic redemption routes:
//   - POST /api/passes/invites                 (guardian creates single-use collector invite)
//   - POST /api/passes/invites/:token/claim    (collector redeems invite once with key + commitment)
//   - POST /api/passes/:passId/approve         (guardian approves binding & bumps planVersion)
//   - GET  /api/passes/:passId                 (live pass status from Midnight PassProofService; never spends tag)
//   - GET  /api/trips/:tripId/passes           (role-scoped list of passes on a trip)
//   - POST /api/passes/redeem                  (atomic one-time pickup redemption verified against Midnight proof)
//
// NOTE: There is intentionally NO HTTP `/ready` endpoint — pass readiness comes ONLY from the
// Midnight PassProofService (`POST /api/passes/:passId/witness` in routes/pass-proof.ts).

interface CreateInviteBody {
  tripId?: string;
  riderIds?: string[];
  location?: PassLocation;
  stopId?: string;
  collectorName?: string;
  collectorActorId?: unknown;
  expiresInMs?: number;
}

interface ClaimInviteBody {
  collectorActorId?: string;
  collectorKeyHex?: string;
  passCommitmentHex?: string;
  claimedAt?: number;
  signatureHex?: string;
  collectorBindingSignature?: string;
}

interface ApprovePassBody {
  expectedVersion?: number;
  guardianKeyHex?: string;
  approvedAt?: number;
  guardianSignatureHex?: string;
  collectorBindingSignature?: string;
  guardianBindingSignature?: string;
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
    if (body.collectorActorId !== undefined) {
      return reply.code(400).send({
        error: 'collector_id_not_allowed',
        message: 'Collector account IDs are generated per invite by the coordinator and cannot be specified by callers',
      });
    }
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
        ...(typeof body.collectorBindingSignature === 'string'
          ? { collectorBindingSignature: body.collectorBindingSignature }
          : {}),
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
        typeof body.approvedAt !== 'number'
      ) {
        return reply.code(400).send({
          error: 'malformed_request',
          message: 'expectedVersion, guardianKeyHex and approvedAt are required',
        });
      }
      if (typeof body.guardianBindingSignature !== 'string' || body.guardianBindingSignature.length === 0) {
        return reply.code(400).send({
          error: 'missing_binding_signatures',
          message: 'Both collectorBindingSignature and guardianBindingSignature are required to register the pass with the proof service',
        });
      }

      const res = passes.approvePass(auth.actor, {
        passId: req.params.passId,
        expectedVersion: body.expectedVersion,
        guardianKeyHex: body.guardianKeyHex,
        approvedAt: body.approvedAt,
        ...(typeof body.guardianSignatureHex === 'string' ? { guardianSignatureHex: body.guardianSignatureHex } : {}),
        ...(typeof body.collectorBindingSignature === 'string'
          ? { collectorBindingSignature: body.collectorBindingSignature }
          : {}),
        guardianBindingSignature: body.guardianBindingSignature,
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
      typeof body.evidence !== 'object' ||
      !body.evidence.offer ||
      typeof body.evidence.offer !== 'object' ||
      !body.evidence.ret ||
      typeof body.evidence.ret !== 'object' ||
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
      const snap = store.readState();
      const matchedPass = (snap.collectorPasses ?? []).find(
        (p) => p.passId === body.passId || p.proofPassId === body.passId,
      );
      store.recordRejectedEvent({
        tripId: extractSafeString(body.evidence.offer.tripId) ?? matchedPass?.tripId ?? null,
        source: 'pass_redeem',
        event: extractSafeEventKind(body.evidence.offer.event),
        actorId: auth.actor.id,
        error: res.error,
        message: res.message,
        statusCode: res.statusCode,
        riderIds: matchedPass?.riderIds,
        childRefs: extractSafeChildRefs(body.evidence.offer.children),
      });
      return reply.code(res.statusCode).send({
        error: res.error,
        message: res.message,
        ...(res.details !== undefined ? { details: res.details } : {}),
      });
    }
    return reply.code(200).send(res);
  });
}
