import Fastify, { type FastifyServerOptions } from 'fastify';
import { PHASE_RULES, PROTOCOL_VERSION } from '@proofpath/protocol';
import { loadStagingConfig, type StagingConfig } from './config.js';
import { registerContractRoutes } from './routes/contracts.js';
import { registerCustodyRoutes } from './routes/custody.js';
import { registerEnrolmentRoutes } from './routes/enrolment.js';
import { registerPassProofRoutes, type PassProofPort } from './routes/pass-proof.js';
import { registerPlanAndCaseRoutes } from './routes/plans-cases.js';
import { registerRosterRoutes } from './routes/roster.js';
import { registerStagingRoutes } from './routes/staging.js';
import { loadRegistryDataset, loadSeedDataset } from './seed.js';
import { TripStore } from './store.js';

export interface BuildAppOptions {
  logger?: FastifyServerOptions['logger'] | undefined;
  store?: TripStore | undefined;
  storeFilePath?: string | undefined;
  storeSecret?: string | undefined;
  fixturesPath?: string | undefined;
  registryFixturePath?: string | undefined;
  stagingConfig?: StagingConfig | undefined;
  clock?: (() => number) | undefined;
  /** The pass proof service (contracts/compact). Without it the pass proof routes answer 503. */
  passProofs?: PassProofPort | undefined;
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
      clock: opts.clock,
    });

  if (opts.clock && opts.store) {
    store.setClock(opts.clock);
  }

  if (store.isEmpty()) {
    store.seed(loadSeedDataset(opts.fixturesPath), loadRegistryDataset(opts.registryFixturePath));
  }

  const stagingConfig = opts.stagingConfig ?? loadStagingConfig();

  app.get('/api/health', async () => ({
    ok: true,
    service: 'coordinator',
    protocolVersion: PROTOCOL_VERSION,
  }));

  app.get('/api/phases', async () => PHASE_RULES);

  registerRosterRoutes(app, store);
  registerEnrolmentRoutes(app, store);
  registerCustodyRoutes(app, store);
  registerPlanAndCaseRoutes(app, store);
  registerPassProofRoutes(app, opts.passProofs);
  registerContractRoutes(app);
  registerStagingRoutes(app, store, stagingConfig);

  return app;
}
