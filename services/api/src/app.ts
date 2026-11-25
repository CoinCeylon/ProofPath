import Fastify from 'fastify';
import { PHASE_RULES, PROTOCOL_VERSION } from '@proofpath/protocol';
import { loadStagingConfig, type StagingConfig } from './config.js';
import { registerContractRoutes } from './routes/contracts.js';
import { registerRosterRoutes } from './routes/roster.js';
import { registerStagingRoutes } from './routes/staging.js';
import { loadSeedDataset } from './seed.js';
import { TripStore } from './store.js';

export interface BuildAppOptions {
  logger?: boolean | undefined;
  store?: TripStore | undefined;
  storeFilePath?: string | undefined;
  storeSecret?: string | undefined;
  fixturesPath?: string | undefined;
  stagingConfig?: StagingConfig | undefined;
}

// The coordinator API. Routes are added per the implementation plan:
// seed service and contracts (25 Nov), enrolment and handover commit (26 Nov),
// pickup and incidents (27 Nov), replay and seals (28 Nov).
export function buildApp(opts: BuildAppOptions = {}) {
  const app = Fastify({ logger: opts.logger ?? false });

  const store =
    opts.store ??
    new TripStore({
      filePath: opts.storeFilePath,
      secret: opts.storeSecret,
    });

  if (store.isEmpty()) {
    store.seed(loadSeedDataset(opts.fixturesPath));
  }

  const stagingConfig = opts.stagingConfig ?? loadStagingConfig();

  app.get('/api/health', async () => ({
    ok: true,
    service: 'coordinator',
    protocolVersion: PROTOCOL_VERSION,
  }));

  app.get('/api/phases', async () => PHASE_RULES);

  registerRosterRoutes(app, store);
  registerContractRoutes(app);
  registerStagingRoutes(app, store, stagingConfig);

  return app;
}