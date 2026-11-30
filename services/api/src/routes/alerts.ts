import type { FastifyInstance } from 'fastify';
import { PHASES, type Phase } from '@proofpath/protocol';
import type { AlertService } from '../alerts.js';
import type { TripStore } from '../store.js';
import { authenticateActor, sendAuthError } from './roster.js';

// 27 Nov Watchdog, tiered alerts & single-use acknowledgement routes:
//   - POST /api/alerts/subscribe          (register Web Push subscription)
//   - PUT  /api/alerts/contacts           (configure actor phone / Tier 3 next-contact phone)
//   - GET  /api/alerts                    (role-scoped alerts feed; never exposes ack tokens)
//   - GET  /api/trips/:tripId/alerts      (role-scoped alerts for one trip)
//   - POST /api/alerts/ack                (SMS link via secret ackToken OR in-app tap via actor auth)
//   - POST /api/alerts/:alertId/ack       (alert-scoped alias)
//   - POST /api/trips/:tripId/watchdogs   (configure expected handover deadline windows)
//   - POST /api/alerts/watchdog/tick      (manual trigger alongside the automatic server timer)

interface SubscribeBody {
  endpoint?: string;
  keys?: { p256dh?: string; auth?: string };
  p256dh?: string;
  auth?: string;
  deviceLabel?: string;
}

interface ContactBody {
  actorId?: string;
  phone?: string;
  nextContactPhone?: string;
}

interface AckBody {
  alertId?: string;
  ackToken?: string;
  channel?: 'in_app' | 'sms_link';
}

interface WatchdogBody {
  windows?: {
    phase?: Phase;
    schoolId?: string;
    deadlineAtMs?: number;
    nextContactPhone?: string;
  }[];
}

export function registerAlertRoutes(
  app: FastifyInstance,
  store: TripStore,
  alerts: AlertService,
): void {
  app.post<{ Body: SubscribeBody }>('/api/alerts/subscribe', async (req, reply) => {
    const auth = authenticateActor(req, store);
    if (!auth.ok) return sendAuthError(reply, auth);

    const body = req.body ?? {};
    const endpoint = body.endpoint;
    const p256dh = body.keys?.p256dh ?? body.p256dh;
    const authSecret = body.keys?.auth ?? body.auth;

    if (
      typeof endpoint !== 'string' ||
      !endpoint.startsWith('https://') ||
      typeof p256dh !== 'string' ||
      p256dh.length === 0 ||
      typeof authSecret !== 'string' ||
      authSecret.length === 0
    ) {
      return reply.code(400).send({
        error: 'malformed_request',
        message: 'https:// endpoint, keys.p256dh and keys.auth are required',
      });
    }

    const subscription = alerts.registerPushSubscription(auth.actor, {
      endpoint,
      p256dh,
      auth: authSecret,
      ...(body.deviceLabel !== undefined ? { deviceLabel: body.deviceLabel } : {}),
    });

    return reply.code(201).send({ subscription });
  });

  app.put<{ Body: ContactBody }>('/api/alerts/contacts', async (req, reply) => {
    const auth = authenticateActor(req, store);
    if (!auth.ok) return sendAuthError(reply, auth);

    const body = req.body ?? {};
    const actorId = typeof body.actorId === 'string' ? body.actorId : auth.actor.id;
    if (body.phone === undefined && body.nextContactPhone === undefined) {
      return reply.code(400).send({
        error: 'malformed_request',
        message: 'Provide phone and/or nextContactPhone',
      });
    }

    const res = alerts.updateActorContact(auth.actor, {
      actorId,
      ...(typeof body.phone === 'string' ? { phone: body.phone } : {}),
      ...(typeof body.nextContactPhone === 'string' ? { nextContactPhone: body.nextContactPhone } : {}),
    });
    if (!res.ok) return reply.code(res.statusCode).send({ error: res.error, message: res.message });
    return reply.code(200).send({ actor: res.actor });
  });

  app.get<{ Querystring: { tripId?: string; tier?: string; status?: string } }>(
    '/api/alerts',
    async (req, reply) => {
      const auth = authenticateActor(req, store);
      if (!auth.ok) return sendAuthError(reply, auth);

      const parsedTier =
        req.query.tier === '1' ? 1 : req.query.tier === '2' ? 2 : req.query.tier === '3' ? 3 : undefined;

      return {
        alerts: alerts.listAlertsForActor(auth.actor, {
          ...(req.query.tripId !== undefined ? { tripId: req.query.tripId } : {}),
          ...(parsedTier !== undefined ? { tier: parsedTier } : {}),
          ...(req.query.status !== undefined ? { status: req.query.status } : {}),
        }),
      };
    },
  );

  app.get<{ Params: { tripId: string }; Querystring: { tier?: string; status?: string } }>(
    '/api/trips/:tripId/alerts',
    async (req, reply) => {
      const auth = authenticateActor(req, store);
      if (!auth.ok) return sendAuthError(reply, auth);

      const parsedTier =
        req.query.tier === '1' ? 1 : req.query.tier === '2' ? 2 : req.query.tier === '3' ? 3 : undefined;

      return {
        alerts: alerts.listAlertsForActor(auth.actor, {
          tripId: req.params.tripId,
          ...(parsedTier !== undefined ? { tier: parsedTier } : {}),
          ...(req.query.status !== undefined ? { status: req.query.status } : {}),
        }),
      };
    },
  );

  // Same endpoint serves both SMS-link confirmation (authenticated via secret per-recipient ackToken)
  // and in-app taps (authenticated via caller headers & recipient eligibility).
  const handleAck = async (
    paramAlertId: string | undefined,
    body: AckBody,
    req: Parameters<typeof authenticateActor>[0],
    reply: Parameters<typeof sendAuthError>[0],
  ) => {
    const alertId = paramAlertId ?? body.alertId;
    const channel = body.channel === 'in_app' || body.channel === 'sms_link' ? body.channel : undefined;

    if (typeof alertId !== 'string' || !channel) {
      return reply.code(400).send({
        error: 'malformed_request',
        message: 'alertId and channel ("in_app" | "sms_link") are required',
      });
    }

    if (channel === 'sms_link' && (typeof body.ackToken !== 'string' || body.ackToken.length === 0)) {
      return reply.code(400).send({
        error: 'malformed_request',
        message: 'ackToken is required when channel is "sms_link"',
      });
    }

    let actor = undefined;
    if (channel === 'in_app') {
      const auth = authenticateActor(req, store);
      if (!auth.ok) return sendAuthError(reply, auth);
      actor = auth.actor;
    }

    const res = alerts.acknowledgeAlert({
      alertId,
      ...(typeof body.ackToken === 'string' ? { ackToken: body.ackToken } : {}),
      channel,
      actor,
    });

    if (!res.ok) {
      return reply.code(res.statusCode).send({
        error: res.error,
        message: res.message,
      });
    }

    return reply.code(200).send(res);
  };

  app.post<{ Body: AckBody }>('/api/alerts/ack', async (req, reply) =>
    handleAck(undefined, req.body ?? {}, req, reply),
  );

  app.post<{ Params: { alertId: string }; Body: AckBody }>(
    '/api/alerts/:alertId/ack',
    async (req, reply) => handleAck(req.params.alertId, req.body ?? {}, req, reply),
  );

  app.post<{ Params: { tripId: string }; Body: WatchdogBody }>(
    '/api/trips/:tripId/watchdogs',
    async (req, reply) => {
      const auth = authenticateActor(req, store);
      if (!auth.ok) return sendAuthError(reply, auth);

      const raw = req.body?.windows;
      if (!Array.isArray(raw)) {
        return reply.code(400).send({ error: 'malformed_request', message: 'windows array is required' });
      }

      const validWindows: {
        phase: Phase;
        schoolId?: string | undefined;
        deadlineAtMs: number;
        nextContactPhone?: string | undefined;
      }[] = [];

      for (const w of raw) {
        if (
          !w ||
          typeof w.phase !== 'string' ||
          !(PHASES as readonly string[]).includes(w.phase) ||
          typeof w.deadlineAtMs !== 'number'
        ) {
          return reply.code(400).send({
            error: 'malformed_request',
            message: 'Each watchdog window requires valid phase (H1-H4) and numeric deadlineAtMs',
          });
        }
        validWindows.push({
          phase: w.phase as Phase,
          ...(w.schoolId !== undefined ? { schoolId: w.schoolId } : {}),
          deadlineAtMs: w.deadlineAtMs,
          ...(w.nextContactPhone !== undefined ? { nextContactPhone: w.nextContactPhone } : {}),
        });
      }

      const res = alerts.setWatchdogWindows(auth.actor, req.params.tripId, validWindows);
      if (!res.ok) {
        return reply.code(res.statusCode).send({ error: res.error, message: res.message });
      }
      return reply.code(200).send({ windows: res.windows });
    },
  );

  app.post('/api/alerts/watchdog/tick', async (req, reply) => {
    const auth = authenticateActor(req, store);
    if (!auth.ok) return sendAuthError(reply, auth);
    if (auth.actor.role !== 'reviewer' && auth.actor.role !== 'gate_staff' && auth.actor.role !== 'driver') {
      return reply.code(403).send({ error: 'forbidden', message: 'Insufficient role to trigger watchdog tick' });
    }

    const result = alerts.evaluateWatchdogsAndEscalations();
    return reply.code(200).send(result);
  });
}
