import Fastify from 'fastify';
import { PHASE_RULES, PROTOCOL_VERSION } from '@proofpath/protocol';
import { AlertService, type SmsDispatcher } from './alerts.js';
import { loadStagingConfig, type StagingConfig } from './config.js';
import { IncidentService } from './incidents.js';
import { PassService, type PassProofAdapter } from './passes.js';
import { registerAlertRoutes } from './routes/alerts.js';
import { registerContractRoutes } from './routes/contracts.js';
import { registerCustodyRoutes } from './routes/custody.js';
import { registerEnrolmentRoutes } from './routes/enrolment.js';
import { registerIncidentRoutes } from './routes/incidents.js';
import { registerPassRoutes } from './routes/passes.js';
import { registerPlanAndCaseRoutes } from './routes/plans-cases.js';
import { registerRosterRoutes } from './routes/roster.js';
import { registerStagingRoutes } from './routes/staging.js';
import { loadRegistryDataset, loadSeedDataset } from './seed.js';
import { TripStore } from './store.js';

export interface BuildAppOptions {
  logger?: boolean | undefined;
  store?: TripStore | undefined;
  storeFilePath?: string | undefined;
  storeSecret?: string | undefined;
  fixturesPath?: string | undefined;
  registryFixturePath?: string | undefined;
  stagingConfig?: StagingConfig | undefined;
  clock?: (() => number) | undefined;
  passProofAdapter?: PassProofAdapter | undefined;
  smsDispatcher?: SmsDispatcher | undefined;
  alertEscalationMs?: number | undefined;
  ackTokenTtlMs?: number | undefined;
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

  const alerts = new AlertService(store, {
    stagingConfig,
    escalationTimeoutMs: opts.alertEscalationMs,
    ackTokenTtlMs: opts.ackTokenTtlMs,
    smsDispatcher: opts.smsDispatcher,
  });
  const incidents = new IncidentService(store, alerts);
  const passes = new PassService(store, opts.passProofAdapter);

  // Wire custody commits into Tier 1 routine pushes and Tier 2 critical mismatch alerts
  store.setEventHook({
    onStopCommitted: ({ tripId, event, riderIds }) => {
      alerts.notifyRoutineHandover({
        tripId,
        event,
        riderIds,
        summary: `${event} handover confirmed for ${riderIds.join(', ')}`,
      });
    },
    onGateClaimCommitted: ({
      tripId,
      schoolId,
      phase,
      matchedRiderIds,
      mismatchRiderIds,
      conflictRiderIds,
      givingActorId,
      receivingActorId,
      caseIds,
    }) => {
      if (matchedRiderIds.length > 0) {
        alerts.notifyRoutineHandover({
          tripId,
          event: phase,
          riderIds: matchedRiderIds,
          summary: `${phase} gate batch confirmed at ${schoolId} for ${matchedRiderIds.join(', ')}`,
        });
      }
      const flagged = [...new Set([...mismatchRiderIds, ...conflictRiderIds])];
      if (flagged.length > 0) {
        alerts.raiseCriticalAlert({
          tripId,
          kind: conflictRiderIds.length > 0 && mismatchRiderIds.length === 0 ? 'parent_conflict' : 'gate_mismatch',
          event: phase,
          riderIds: flagged,
          schoolIds: [schoolId],
          holderActorIds: givingActorId ? [givingActorId] : [],
          expectedReceiverActorIds: receivingActorId ? [receivingActorId] : [],
          summary: `Gate mismatch/conflict at ${phase} (${schoolId}) for ${flagged.join(', ')}`,
          caseId: caseIds[0],
        });
      }
    },
  });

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
  registerIncidentRoutes(app, store, incidents);
  registerAlertRoutes(app, store, alerts);
  registerPassRoutes(app, store, passes);
  registerContractRoutes(app);
  registerStagingRoutes(app, store, stagingConfig);

  return app;
}
