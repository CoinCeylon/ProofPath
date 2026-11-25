import type { FastifyInstance } from 'fastify';
import { getPublicStagingStatus, type StagingConfig } from '../config.js';
import type { TripStore } from '../store.js';

interface TextLkResponse {
  status?: string;
  message?: string;
}

export function registerStagingRoutes(app: FastifyInstance, store: TripStore, config: StagingConfig): void {
  // Public staging capabilities (exposes VAPID public key + readiness; never exposes secrets).
  app.get('/api/staging/config', async () => getPublicStagingStatus(config));

  // Smoke-test endpoint for the configured outbound SMS test recipient (25 Nov Task C).
  app.post('/api/staging/sms-test', async (req, reply) => {
    const actorId = req.headers['x-actor-id'];
    if (typeof actorId !== 'string' || !store.getActor(actorId.trim())) {
      return reply.code(401).send({
        error: 'unauthorized',
        message: 'Valid x-actor-id header required to trigger SMS test',
      });
    }

    if (!config.smsTestRecipient) {
      return reply.code(400).send({
        error: 'sms_recipient_not_configured',
        message: 'Set SMS_TEST_RECIPIENT in .env before running an SMS test',
      });
    }

    const message = 'ProofPath staging test: outbound SMS channel verified (testnet demo).';

    if (config.smsProvider === 'textlk' && config.smsApiKey) {
      const res = await fetch('https://app.text.lk/api/v3/sms/send', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${config.smsApiKey}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          recipient: config.smsTestRecipient,
          sender_id: config.smsSenderId,
          type: 'plain',
          message,
        }),
      });

      const body = (await res.json().catch(() => ({}))) as TextLkResponse;
      if (!res.ok) {
        return reply.code(502).send({
          error: 'sms_gateway_error',
          message: body.message ?? `SMS gateway returned HTTP ${res.status}`,
        });
      }

      return {
        sent: true,
        mode: 'live',
        provider: 'textlk',
        status: body.status ?? 'ok',
      };
    }

    app.log.info({ mode: 'mock', message }, 'Mock outbound SMS recorded (live gateway not configured)');
    return {
      sent: true,
      mode: 'mock',
      provider: 'mock',
      note: 'Logged locally; configure SMS_PROVIDER=textlk and SMS_API_KEY for live delivery.',
    };
  });
}