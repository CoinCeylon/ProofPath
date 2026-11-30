import Fastify, { type FastifyServerOptions } from 'fastify';
import { PHASE_RULES, PROTOCOL_VERSION } from '@proofpath/protocol';
import { AlertService, type PushDispatcher, type SmsDispatcher } from './alerts.js';
import { loadStagingConfig, type StagingConfig } from './config.js';
import { IncidentService } from './incidents.js';
import { PassService, type CoordinatorPassProofPort } from './passes.js';
import { registerAlertRoutes } from './routes/alerts.js';
import { registerContractRoutes } from './routes/contracts.js';
import { registerCustodyRoutes } from './routes/custody.js';
import { registerEnrolmentRoutes } from './routes/enrolment.js';
import { registerIncidentRoutes } from './routes/incidents.js';
import { registerPassProofRoutes } from './routes/pass-proof.js';
import { registerPassRoutes } from './routes/passes.js';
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
  /** The pass proof service (contracts/compact). Without it pass proof & redeem routes answer 503. */
  passProofs?: CoordinatorPassProofPort | undefined;
  smsDispatcher?: SmsDispatcher | undefined;
  pushDispatcher?: PushDispatcher | undefined;
  alertEscalationMs?: number | undefined;
  ackTokenTtlMs?: number | undefined;
  /** Periodic interval (ms) for server-side watchdog & Tier 3 escalation timer. Set `false` to disable. Default 15000ms. */
  watchdogIntervalMs?: number | false | undefined;
  /** Optional override for AlertService (used in tests to inject fault scenarios). */
  alertService?: AlertService | undefined;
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

  const alerts =
    opts.alertService ??
    new AlertService(store, {
      stagingConfig,
      escalationTimeoutMs: opts.alertEscalationMs,
      ackTokenTtlMs: opts.ackTokenTtlMs,
      smsDispatcher: opts.smsDispatcher,
      pushDispatcher: opts.pushDispatcher,
      onError: (err) => app.log.error({ err }, 'Alert service background error'),
    });

  const incidents = new IncidentService(store, alerts);
  const passes = new PassService(store, opts.passProofs);

  // Wire custody commits into Tier 1 routine pushes and Tier 2 mismatch alerts.
  // Wrapped so an alert failure NEVER fails an already-committed handover or gate claim (no 500).
  store.setEventHook({
    onStopCommitted: ({ tripId, event, riderIds }) => {
      try {
        alerts.notifyRoutineHandover({
          tripId,
          event,
          riderIds,
          summary: `${event} handover confirmed for ${riderIds.join(', ')}`,
        });
      } catch (err) {
        app.log.error({ err, tripId, event }, 'Failed to emit routine handover alert after commit');
      }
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
      try {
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
      } catch (err) {
        app.log.error({ err, tripId, schoolId, phase }, 'Failed to emit gate claim alert after commit');
      }
    },
    onHookError: (err) => {
      app.log.error({ err }, 'Custody event hook failed after commit');
    },
  });

  // Start automatic server-side watchdog & Tier 3 escalation timer and stop cleanly on shutdown.
  if (opts.watchdogIntervalMs !== false) {
    alerts.startWatchdogTimer(opts.watchdogIntervalMs ?? 15_000);
  }
  app.addHook('onClose', async () => {
    alerts.stopWatchdogTimer();
    await alerts.flushPendingDeliveries();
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
  registerPassProofRoutes(app, opts.passProofs);
  registerPassRoutes(app, store, passes);
  registerContractRoutes(app);
  registerStagingRoutes(app, store, stagingConfig);

  return app;
}
