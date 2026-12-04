import type { FastifyInstance } from 'fastify';
import type { SealService } from '../seals.js';
import type { TripStore } from '../store.js';
import { authenticateActor, sendAuthError } from './roster.js';

// 28 Nov Day Manifest Export, Trip Seal Audit & Family Merkle Inclusion Proof Routes:
//   - POST /api/vans/:vanId/manifest                       (export coordinator-signed DayManifest + TripDayEvidence[] after cutoff)
//   - POST /api/vans/:vanId/day-export                     (alias returning { signed, evidence })
//   - GET  /api/vans/:vanId/manifest                       (read latest exported DayManifest + TripDayEvidence[] for a van)
//   - GET  /api/vans/:vanId/day-export                     (alias returning { signed, evidence })
//   - GET  /api/trips/:tripId/seals                        (role-scoped seal outcome, faults, Cardano+Midnight receipts & Merkle proofs)
//   - GET  /api/trips/:tripId/seal                         (singular alias)
//   - GET  /api/trips/:tripId/receipts/:receiptHash/inclusion (role-scoped single-receipt Merkle inclusion proof)
//   - POST /api/trips/:tripId/seals/record                 (reviewer/relayer records published Cardano + Midnight seal tx hashes)
//   - GET  /api/seals/preprod                              (live Cardano Preprod + Midnight rehearsal seal run receipt)

interface ExportManifestBody {
  dayStart?: number;
  cutoff?: number;
  tripIds?: string[];
}

interface RecordSealBody {
  cardanoTxHash?: string;
  cardanoPolicyId?: string;
  cardanoAddress?: string;
  cardanoUnit?: string;
  midnightContractAddress?: string;
  midnightIssueTxIds?: string[];
  midnightSpendTxIds?: string[];
}

export function registerSealRoutes(
  app: FastifyInstance,
  store: TripStore,
  seals: SealService,
): void {
  const handlePostDayExport = async (
    vanId: string,
    body: ExportManifestBody | undefined,
    req: Parameters<typeof authenticateActor>[0],
    reply: Parameters<typeof sendAuthError>[0],
  ) => {
    const auth = authenticateActor(req, store);
    if (!auth.ok) return sendAuthError(reply, auth);

    const b = body ?? {};
    const res = seals.exportDayManifest(auth.actor, {
      vanId,
      ...(typeof b.dayStart === 'number' ? { dayStart: b.dayStart } : {}),
      ...(typeof b.cutoff === 'number' ? { cutoff: b.cutoff } : {}),
      ...(Array.isArray(b.tripIds) ? { tripIds: b.tripIds } : {}),
    });

    if (!res.ok) {
      return reply.code(res.statusCode).send({
        error: res.error,
        message: res.message,
        ...(res.details !== undefined ? { details: res.details } : {}),
      });
    }

    return reply.code(201).send({
      ok: true,
      manifestDigest: res.record.manifestDigest,
      vanId: res.record.vanId,
      dayStart: res.record.dayStart,
      cutoff: res.record.cutoff,
      issuedAt: res.record.issuedAt,
      signed: res.signed,
      evidence: res.evidence,
    });
  };

  app.post<{ Params: { vanId: string }; Body: ExportManifestBody }>(
    '/api/vans/:vanId/manifest',
    async (req, reply) => handlePostDayExport(req.params.vanId, req.body, req, reply),
  );

  app.post<{ Params: { vanId: string }; Body: ExportManifestBody }>(
    '/api/vans/:vanId/day-export',
    async (req, reply) => handlePostDayExport(req.params.vanId, req.body, req, reply),
  );

  const handleGetDayExport = async (
    vanId: string,
    req: Parameters<typeof authenticateActor>[0],
    reply: Parameters<typeof sendAuthError>[0],
  ) => {
    const auth = authenticateActor(req, store);
    if (!auth.ok) return sendAuthError(reply, auth);

    const res = seals.getLatestDayManifest(auth.actor, vanId);
    if (!res.ok) {
      return reply.code(res.statusCode).send({ error: res.error, message: res.message });
    }

    return {
      manifestDigest: res.record.manifestDigest,
      vanId: res.record.vanId,
      dayStart: res.record.dayStart,
      cutoff: res.record.cutoff,
      issuedAt: res.record.issuedAt,
      createdAt: res.record.createdAt,
      signed: res.signed,
      evidence: res.evidence,
    };
  };

  app.get<{ Params: { vanId: string } }>('/api/vans/:vanId/manifest', async (req, reply) =>
    handleGetDayExport(req.params.vanId, req, reply),
  );

  app.get<{ Params: { vanId: string } }>('/api/vans/:vanId/day-export', async (req, reply) =>
    handleGetDayExport(req.params.vanId, req, reply),
  );

  const handleGetSeal = async (
    tripId: string,
    req: Parameters<typeof authenticateActor>[0],
    reply: Parameters<typeof sendAuthError>[0],
  ) => {
    const auth = authenticateActor(req, store);
    if (!auth.ok) return sendAuthError(reply, auth);

    const res = seals.getTripSealView(auth.actor, tripId);
    if (!res.ok) {
      return reply.code(res.statusCode).send({ error: res.error, message: res.message });
    }

    return res.seal;
  };

  app.get<{ Params: { tripId: string } }>('/api/trips/:tripId/seals', async (req, reply) =>
    handleGetSeal(req.params.tripId, req, reply),
  );

  app.get<{ Params: { tripId: string } }>('/api/trips/:tripId/seal', async (req, reply) =>
    handleGetSeal(req.params.tripId, req, reply),
  );

  app.get<{ Params: { tripId: string; receiptHash: string } }>(
    '/api/trips/:tripId/receipts/:receiptHash/inclusion',
    async (req, reply) => {
      const auth = authenticateActor(req, store);
      if (!auth.ok) return sendAuthError(reply, auth);

      const res = seals.getReceiptInclusionProof(auth.actor, req.params.tripId, req.params.receiptHash);
      if (!res.ok) {
        return reply.code(res.statusCode).send({ error: res.error, message: res.message });
      }
      return res.proof;
    },
  );

  app.post<{ Params: { tripId: string }; Body: RecordSealBody }>(
    '/api/trips/:tripId/seals/record',
    async (req, reply) => {
      const auth = authenticateActor(req, store);
      if (!auth.ok) return sendAuthError(reply, auth);

      const body = req.body ?? {};
      if (typeof body.cardanoTxHash !== 'string') {
        return reply.code(400).send({
          error: 'malformed_request',
          message: 'cardanoTxHash is required',
        });
      }

      const res = seals.recordPublishedSeal(auth.actor, {
        tripId: req.params.tripId,
        cardanoTxHash: body.cardanoTxHash,
        ...(typeof body.cardanoPolicyId === 'string' ? { cardanoPolicyId: body.cardanoPolicyId } : {}),
        ...(typeof body.cardanoAddress === 'string' ? { cardanoAddress: body.cardanoAddress } : {}),
        ...(typeof body.cardanoUnit === 'string' ? { cardanoUnit: body.cardanoUnit } : {}),
        ...(typeof body.midnightContractAddress === 'string'
          ? { midnightContractAddress: body.midnightContractAddress }
          : {}),
        ...(Array.isArray(body.midnightIssueTxIds) ? { midnightIssueTxIds: body.midnightIssueTxIds } : {}),
        ...(Array.isArray(body.midnightSpendTxIds) ? { midnightSpendTxIds: body.midnightSpendTxIds } : {}),
      });

      if (!res.ok) {
        return reply.code(res.statusCode).send({ error: res.error, message: res.message });
      }

      return reply.code(201).send({ ok: true, seal: res.record });
    },
  );

  app.get('/api/seals/preprod', async (req, reply) => {
    const auth = authenticateActor(req, store);
    if (!auth.ok) return sendAuthError(reply, auth);

    const run = seals.getPreprodSealRun();
    if (!run) {
      return reply.code(404).send({
        error: 'preprod_seal_run_not_found',
        message: 'No live Preprod seal run record found (contracts/deploy/preprod-seal-run.json)',
      });
    }
    return run;
  });
}
