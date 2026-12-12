import Fastify, { type FastifyServerOptions } from 'fastify';
import { PHASE_RULES, PROTOCOL_VERSION } from '@proofpath/protocol';
import { AlertService, type PushDispatcher, type SmsDispatcher } from './alerts.js';
import { loadStagingConfig, type StagingConfig } from './config.js';
import { IncidentService } from './incidents.js';
import { PassService, type CoordinatorPassProofPort } from './passes.js';
import { ReplayService } from './replay.js';
import { registerAlertRoutes } from './routes/alerts.js';
import { registerContractRoutes } from './routes/contracts.js';
import { registerCustodyRoutes } from './routes/custody.js';
import { registerEnrolmentRoutes } from './routes/enrolment.js';
import { registerIncidentRoutes } from './routes/incidents.js';
import { registerPassProofRoutes } from './routes/pass-proof.js';
import { registerPassRoutes } from './routes/passes.js';
import { registerPlanAndCaseRoutes } from './routes/plans-cases.js';
import { registerRosterRoutes } from './routes/roster.js';
import { registerSealRoutes } from './routes/seals.js';
import { registerStagingRoutes } from './routes/staging.js';
import { registerSyncRoutes } from './routes/sync.js';
import { registerChainForward, registerWebRoutes } from './routes/web.js';
import { SealService, type CoordinatorKeyPair } from './seals.js';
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
  /** Coordinator Ed25519 keypair for signing Day Manifests (defaults to fixtures/keys.json). */
  coordinatorKey?: CoordinatorKeyPair | undefined;
  /** School policy IDs for Day Manifests (defaults to contracts/deploy/preprod-plan.json). */
  schoolPolicyIds?: Record<string, string> | undefined;
  /** Path to recorded Preprod seal run JSON (defaults to contracts/deploy/preprod-seal-run.json). */
  preprodSealRunPath?: string | undefined;
  /** The built PWA (apps/web/dist) to serve on this origin, with its Koios chain reader. Off unless given. */
  web?: { distPath: string; chainFetch?: typeof fetch | undefined } | undefined;
}

const SECURITY_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' https://fonts.googleapis.com",
  "style-src-attr 'unsafe-inline'",
  "font-src 'self' https://fonts.gstatic.com",
  "img-src 'self' data: blob:",
  "connect-src 'self'",
  "manifest-src 'self'",
  "worker-src 'self'",
  "media-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

// The coordinator API: seed data and contracts, enrolment and handover commits,
// pickups and incidents, offline replay, and daily seals.
export function buildApp(opts: BuildAppOptions = {}) {
  const app = Fastify({ logger: opts.logger ?? false });

  // Harden all HTTP responses (HTML, assets, JSON, and 4xx/5xx errors) with defense-in-depth headers.
  app.addHook('onSend', async (req, reply, payload) => {
    reply.header('x-content-type-options', 'nosniff');
    reply.header('x-frame-options', 'DENY');
    reply.header('referrer-policy', 'no-referrer');
    reply.header('permissions-policy', 'camera=(self), microphone=(), geolocation=()');
    reply.header('cross-origin-opener-policy', 'same-origin');
    reply.header('cross-origin-resource-policy', 'same-origin');
    reply.header('cross-origin-embedder-policy', 'credentialless');
    reply.header('content-security-policy', SECURITY_CSP);

    const forwardedProto = req.headers['x-forwarded-proto'];
    const isHttps =
      req.protocol === 'https' ||
      (typeof forwardedProto === 'string' && forwardedProto.split(',')[0]?.trim().toLowerCase() === 'https');
    if (isHttps) {
      reply.header('strict-transport-security', 'max-age=31536000; includeSubDomains');
    }

    if (!reply.getHeader('cache-control')) {
      reply.header('cache-control', 'no-store');
    }

    return payload;
  });
export function buildApp(opts: BuildAppOptions = {}) {
  const app = Fastify({ logger: opts.logger ?? false });

  // Harden all HTTP responses (HTML, assets, JSON, and 4xx/5xx errors) with defense-in-depth headers.
  app.addHook('onSend', async (req, reply, payload) => {
    reply.header('x-content-type-options', 'nosniff');
    reply.header('x-frame-options', 'DENY');
    reply.header('referrer-policy', 'no-referrer');
    reply.header('permissions-policy', 'camera=(self), microphone=(), geolocation=()');
    reply.header('cross-origin-opener-policy', 'same-origin');
    reply.header('cross-origin-resource-policy', 'same-origin');
    reply.header('cross-origin-embedder-policy', 'credentialless');
    reply.header('content-security-policy', SECURITY_CSP);

    const forwardedProto = req.headers['x-forwarded-proto'];
    const isHttps =
      req.protocol === 'https' ||
      (typeof forwardedProto === 'string' && forwardedProto.split(',')[0]?.trim().toLowerCase() === 'https');
    if (isHttps) {
      reply.header('strict-transport-security', 'max-age=31536000; includeSubDomains');
    }

    if (!reply.getHeader('cache-control')) {
      reply.header('cache-control', 'no-store');
    }

    return payload;
  });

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
  const replay = new ReplayService(store, alerts);
  const seals = new SealService(store, {
    coordinatorKey: opts.coordinatorKey,
    schoolPolicyIds: opts.schoolPolicyIds,
    preprodSealRunPath: opts.preprodSealRunPath,
  });

  // Wire custody commits into Tier 1 routine pushes, substitute driver alerts, Tier 2 mismatch alerts,
  // and automatic promotion of any buffered offline stop/release handovers.
  // Wrapped so an alert failure NEVER fails an already-committed handover or gate claim (no 500).
  store.setEventHook({
    onStopCommitted: ({ tripId, event, riderIds, givingActorId, receivingActorId }) => {
      try {
        if (event === 'driver_transfer' && receivingActorId) {
          alerts.notifySubstituteDriver({
            tripId,
            riderIds,
            fromDriverId: givingActorId,
            toDriverId: receivingActorId,
            summary: `Substitute driver ${receivingActorId} took custody from ${givingActorId ?? 'previous driver'} for ${riderIds.join(', ')}`,
          });
        } else {
          alerts.notifyRoutineHandover({
            tripId,
            event,
            riderIds,
            summary: `${event} handover confirmed for ${riderIds.join(', ')}`,
          });
        }
      } catch (err) {
        app.log.error({ err, tripId, event }, 'Failed to emit handover alert after commit');
      }
      try {
        replay.drainPendingQueues(tripId);
      } catch (err) {
        app.log.error({ err, tripId, event }, 'Failed to drain buffered offline queue after stop commit');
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
      try {
        replay.drainPendingQueues(tripId);
      } catch (err) {
        app.log.error({ err, tripId, schoolId, phase }, 'Failed to drain buffered offline queue after gate commit');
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
  registerSyncRoutes(app, store, replay);
  registerSealRoutes(app, store, seals, replay);
  registerContractRoutes(app);
  registerStagingRoutes(app, store, stagingConfig);
  if (opts.web) {
    registerWebRoutes(app, opts.web.distPath);
    registerChainForward(app, opts.web.chainFetch);
  }

  return app;
}