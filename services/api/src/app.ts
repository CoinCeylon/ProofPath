import Fastify from 'fastify';
import { PHASE_RULES, PROTOCOL_VERSION } from '@proofpath/protocol';

// The coordinator API. Routes are added per the implementation plan:
// seed service and contracts (25 Nov), enrolment and handover commit (26 Nov),
// pickup and incidents (27 Nov), replay and seals (28 Nov).
export function buildApp(opts: { logger?: boolean } = {}) {
  const app = Fastify({ logger: opts.logger ?? false });

  app.get('/api/health', async () => ({
    ok: true,
    service: 'coordinator',
    protocolVersion: PROTOCOL_VERSION,
  }));

  app.get('/api/phases', async () => PHASE_RULES);

  return app;
}
