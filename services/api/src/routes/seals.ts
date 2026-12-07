import type { FastifyInstance } from 'fastify';
import type { ReplayService } from '../replay.js';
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
  replay?: ReplayService,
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

  const handleAuditEvents = (
    tripId: string | undefined,
    actor: Extract<ReturnType<typeof authenticateActor>, { ok: true }>['actor'],
  ) => {
    const snap = store.readState();
    const rejectedEvents = store.listRejectedEventsForActor(actor, {
      ...(tripId !== undefined ? { tripId } : {}),
    });
    const openCases = store.listCasesForActor(actor, {
      ...(tripId !== undefined ? { tripId } : {}),
      status: 'open',
    });
    const pending = replay
      ? replay.listPendingSyncForActor(actor, tripId)
      : { pendingGateParents: [], pendingStopParents: [], pendingReleaseParents: [] };

    const scopedTrips = tripId ? snap.trips.filter((t) => t.id === tripId) : snap.trips;
    const refusedBatches: { tripId: string; batchId: string; phase: 'H2' | 'H3'; schoolId: string; reasons: string[] }[] = [];
    for (const t of scopedTrips) {
      const view = seals.getTripSealView(actor, t.id);
      if (view.ok) {
        for (const rb of view.seal.mismatches.refusedBatches) {
          refusedBatches.push({ tripId: t.id, ...rb });
        }
      }
    }

    const pendingSpends = (snap.preparedSpends ?? []).filter((job) => {
      if (tripId !== undefined && job.tripId !== tripId) return false;
      if (job.status === 'confirmed' || job.status === 'submitted') return false;
      if (actor.role === 'reviewer') return true;
      const trip = snap.trips.find((t) => t.id === job.tripId);
      const pass = (snap.collectorPasses ?? []).find((p) => p.passId === job.passId);
      if (actor.role === 'driver') return trip !== undefined && store.isTripDriver(trip, actor.id);
      if (actor.role === 'guardian') return pass?.guardianActorId === actor.id;
      if (actor.role === 'collector') return pass?.collectorActorId === actor.id;
      if (actor.role === 'gate_staff') {
        return Boolean(
          actor.schoolId &&
            trip &&
            pass?.riderIds.some((rId) => trip.riders.find((r) => r.id === rId)?.schoolId === actor.schoolId),
        );
      }
      return false;
    });

    const totalUnresolved =
      openCases.length +
      pending.pendingGateParents.length +
      pending.pendingStopParents.length +
      pending.pendingReleaseParents.length +
      refusedBatches.length +
      pendingSpends.length;

    return {
      ...(tripId !== undefined ? { tripId } : {}),
      rejectedEvents,
      unresolved: {
        openCases,
        pendingGateParents: pending.pendingGateParents,
        pendingStopParents: pending.pendingStopParents,
        pendingReleaseParents: pending.pendingReleaseParents,
        refusedBatches,
        pendingSpends,
      },
      counts: {
        rejected: rejectedEvents.length,
        openCases: openCases.length,
        pendingGateParents: pending.pendingGateParents.length,
        pendingStopParents: pending.pendingStopParents.length,
        pendingReleaseParents: pending.pendingReleaseParents.length,
        refusedBatches: refusedBatches.length,
        pendingSpends: pendingSpends.length,
        totalUnresolved,
      },
    };
  };

  app.get<{ Params: { tripId: string } }>('/api/trips/:tripId/audit/events', async (req, reply) => {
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

    return handleAuditEvents(req.params.tripId, auth.actor);
  });

  app.get<{ Querystring: { tripId?: string } }>('/api/audit/events', async (req, reply) => {
    const auth = authenticateActor(req, store);
    if (!auth.ok) return sendAuthError(reply, auth);

    return handleAuditEvents(req.query.tripId, auth.actor);
  });
}
