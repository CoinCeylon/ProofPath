import type { FastifyInstance } from 'fastify';
import type { GateEvidence, ReleaseStatement, StopEvidence } from '@proofpath/protocol';
import type { OfflineSyncItem, ReplayService } from '../replay.js';
import {
  extractSafeChildRefs,
  extractSafeString,
  type TripStore,
} from '../store.js';
import { authenticateActor, sendAuthError } from './roster.js';

// 28 Nov Offline Sync, Dependency Replay & Exceptional Handover Routes:
//   - POST /api/sync                              (offline queue sync: capture-time checks, clock-skew flagging, dependency replay)
//   - GET  /api/sync/pending                      (role-scoped buffered offline items awaiting exact parent receipts)
//   - POST /api/handovers/self-release            (driver-signed self_release under guardian-signed permission)
//   - POST /api/handovers/sms-fallback/request    (driver-signed SMS OTP fallback challenge; raw OTP sent via SMS only)
//   - POST /api/handovers/sms-fallback/confirm    (driver-signed OTP confirmation committing weaker `sms_otp` attestation)

interface SyncQueueBody {
  deviceClockMs?: number;
  items?: {
    clientItemId?: string;
    kind?: string;
    evidence?: StopEvidence | GateEvidence;
    statement?: ReleaseStatement;
    driverSignature?: string;
    deviceClockMs?: number;
  }[];
}

interface SelfReleaseBody {
  statement?: ReleaseStatement;
  driverSignature?: string;
}

interface SmsFallbackRequestBody {
  tripId?: string;
  event?: 'H1' | 'H4';
  stopId?: string;
  planVersion?: number;
  riderIds?: string[];
  guardianActorId?: string;
  driverKeyHex?: string;
  requestedAt?: number;
  driverSignatureHex?: string;
}

interface SmsFallbackConfirmBody {
  challengeId?: string;
  otpCode?: string;
  driverKeyHex?: string;
  confirmedAt?: number;
  driverSignatureHex?: string;
}

export function registerSyncRoutes(
  app: FastifyInstance,
  store: TripStore,
  replay: ReplayService,
): void {
  app.post<{ Body: SyncQueueBody }>('/api/sync', async (req, reply) => {
    const auth = authenticateActor(req, store);
    if (!auth.ok) return sendAuthError(reply, auth);

    const body = req.body ?? {};
    if (!Array.isArray(body.items) || body.items.length === 0) {
      return reply.code(400).send({
        error: 'malformed_request',
        message: 'items must be a non-empty array of offline stop, gate, or release records',
      });
    }

    const parsedItems: OfflineSyncItem[] = [];
    for (let i = 0; i < body.items.length; i++) {
      const raw = body.items[i];
      if (!raw || typeof raw !== 'object') {
        return reply.code(400).send({
          error: 'malformed_request',
          message: `Sync item at index ${i} must be an object`,
        });
      }
      if (raw.kind === 'stop') {
        const ev = raw.evidence as Partial<StopEvidence> | undefined;
        if (
          !ev ||
          typeof ev !== 'object' ||
          !ev.offer ||
          typeof ev.offer !== 'object' ||
          !ev.ret ||
          typeof ev.ret !== 'object' ||
          typeof ev.receiverSignature !== 'string' ||
          typeof ev.giverSignature !== 'string'
        ) {
          return reply.code(400).send({
            error: 'malformed_request',
            message: `Stop sync item at index ${i} requires evidence ({ offer, receiverSignature, ret, giverSignature })`,
          });
        }
        parsedItems.push({
          ...(typeof raw.clientItemId === 'string' ? { clientItemId: raw.clientItemId } : {}),
          kind: 'stop',
          evidence: ev as StopEvidence,
          ...(typeof raw.deviceClockMs === 'number' ? { deviceClockMs: raw.deviceClockMs } : {}),
        });
      } else if (raw.kind === 'gate') {
        const ev = raw.evidence as Partial<GateEvidence> | undefined;
        if (
          !ev ||
          typeof ev !== 'object' ||
          !ev.offer ||
          typeof ev.offer !== 'object' ||
          !ev.ret ||
          typeof ev.ret !== 'object' ||
          typeof ev.receiverSignature !== 'string' ||
          typeof ev.giverSignature !== 'string' ||
          !Array.isArray(ev.roster) ||
          !Array.isArray(ev.receiverObserved) ||
          !Array.isArray(ev.giverObserved) ||
          !Array.isArray(ev.parents)
        ) {
          return reply.code(400).send({
            error: 'malformed_request',
            message: `Gate sync item at index ${i} requires full GateEvidence`,
          });
        }
        parsedItems.push({
          ...(typeof raw.clientItemId === 'string' ? { clientItemId: raw.clientItemId } : {}),
          kind: 'gate',
          evidence: ev as GateEvidence,
          ...(typeof raw.deviceClockMs === 'number' ? { deviceClockMs: raw.deviceClockMs } : {}),
        });
      } else if (raw.kind === 'release') {
        if (!raw.statement || typeof raw.statement !== 'object' || typeof raw.driverSignature !== 'string') {
          return reply.code(400).send({
            error: 'malformed_request',
            message: `Release sync item at index ${i} requires statement and driverSignature`,
          });
        }
        parsedItems.push({
          ...(typeof raw.clientItemId === 'string' ? { clientItemId: raw.clientItemId } : {}),
          kind: 'release',
          statement: raw.statement,
          driverSignature: raw.driverSignature,
          ...(typeof raw.deviceClockMs === 'number' ? { deviceClockMs: raw.deviceClockMs } : {}),
        });
      } else {
        return reply.code(400).send({
          error: 'malformed_request',
          message: `Sync item at index ${i} must have kind "stop", "gate", or "release"`,
        });
      }
    }

    const result = replay.syncOfflineQueue(auth.actor, {
      ...(typeof body.deviceClockMs === 'number' ? { deviceClockMs: body.deviceClockMs } : {}),
      items: parsedItems,
    });
    return reply.code(200).send(result);
  });

  app.get<{ Querystring: { tripId?: string } }>('/api/sync/pending', async (req, reply) => {
    const auth = authenticateActor(req, store);
    if (!auth.ok) return sendAuthError(reply, auth);

    return replay.listPendingSyncForActor(auth.actor, req.query.tripId);
  });

  app.post<{ Body: SelfReleaseBody }>('/api/handovers/self-release', async (req, reply) => {
    const auth = authenticateActor(req, store);
    if (!auth.ok) return sendAuthError(reply, auth);

    const body = req.body ?? {};
    if (!body.statement || typeof body.statement !== 'object' || typeof body.driverSignature !== 'string') {
      return reply.code(400).send({
        error: 'malformed_request',
        message: 'statement and driverSignature are required',
      });
    }

    const result = replay.commitSelfRelease(auth.actor, {
      statement: body.statement,
      driverSignature: body.driverSignature,
    });

    if (!result.ok) {
      store.recordRejectedEvent({
        tripId: extractSafeString(body.statement.tripId),
        source: 'self_release',
        event: 'self_release',
        actorId: auth.actor.id,
        error: result.error,
        message: result.message,
        statusCode: result.statusCode,
        childRefs: extractSafeChildRefs(body.statement.children),
      });
      return reply.code(result.statusCode).send({
        error: result.error,
        message: result.message,
        ...(result.details !== undefined ? { details: result.details } : {}),
      });
    }

    return reply.code(200).send(result);
  });

  app.post<{ Body: SmsFallbackRequestBody }>('/api/handovers/sms-fallback/request', async (req, reply) => {
    const auth = authenticateActor(req, store);
    if (!auth.ok) return sendAuthError(reply, auth);

    const body = req.body ?? {};
    if (
      typeof body.tripId !== 'string' ||
      (body.event !== 'H1' && body.event !== 'H4') ||
      typeof body.stopId !== 'string' ||
      typeof body.planVersion !== 'number' ||
      !Array.isArray(body.riderIds) ||
      body.riderIds.length === 0 ||
      typeof body.driverKeyHex !== 'string' ||
      typeof body.requestedAt !== 'number' ||
      typeof body.driverSignatureHex !== 'string'
    ) {
      return reply.code(400).send({
        error: 'malformed_request',
        message:
          'tripId, event ("H1" | "H4"), stopId, planVersion, riderIds, driverKeyHex, requestedAt and driverSignatureHex are required',
      });
    }

    const result = await replay.requestSmsFallback(auth.actor, {
      tripId: body.tripId,
      event: body.event,
      stopId: body.stopId,
      planVersion: body.planVersion,
      riderIds: body.riderIds,
      ...(typeof body.guardianActorId === 'string' ? { guardianActorId: body.guardianActorId } : {}),
      driverKeyHex: body.driverKeyHex,
      requestedAt: body.requestedAt,
      driverSignatureHex: body.driverSignatureHex,
    });

    if (!result.ok) {
      store.recordRejectedEvent({
        tripId: body.tripId,
        source: 'sms_fallback',
        event: body.event,
        actorId: auth.actor.id,
        error: result.error,
        message: result.message,
        statusCode: result.statusCode,
        riderIds: body.riderIds,
      });
      return reply.code(result.statusCode).send({
        error: result.error,
        message: result.message,
        ...(result.details !== undefined ? { details: result.details } : {}),
      });
    }

    return reply.code(201).send(result);
  });

  app.post<{ Body: SmsFallbackConfirmBody }>('/api/handovers/sms-fallback/confirm', async (req, reply) => {
    const auth = authenticateActor(req, store);
    if (!auth.ok) return sendAuthError(reply, auth);

    const body = req.body ?? {};
    if (
      typeof body.challengeId !== 'string' ||
      typeof body.otpCode !== 'string' ||
      typeof body.driverKeyHex !== 'string' ||
      typeof body.confirmedAt !== 'number' ||
      typeof body.driverSignatureHex !== 'string'
    ) {
      return reply.code(400).send({
        error: 'malformed_request',
        message: 'challengeId, otpCode, driverKeyHex, confirmedAt and driverSignatureHex are required',
      });
    }

    const result = replay.confirmSmsFallback(auth.actor, {
      challengeId: body.challengeId,
      otpCode: body.otpCode,
      driverKeyHex: body.driverKeyHex,
      confirmedAt: body.confirmedAt,
      driverSignatureHex: body.driverSignatureHex,
    });

    if (!result.ok) {
      const challenge = (store.readState().smsOtpChallenges ?? []).find((c) => c.challengeId === body.challengeId);
      store.recordRejectedEvent({
        tripId: challenge?.tripId ?? null,
        source: 'sms_fallback',
        event: challenge?.event ?? 'unknown',
        actorId: auth.actor.id,
        error: result.error,
        message: result.message,
        statusCode: result.statusCode,
        riderIds: challenge?.riderIds,
      });
      return reply.code(result.statusCode).send({
        error: result.error,
        message: result.message,
        ...(result.details !== undefined ? { details: result.details } : {}),
      });
    }

    return reply.code(200).send(result);
  });
}