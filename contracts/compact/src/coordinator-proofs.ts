import { randomBytes, type Hex, type WitnessUploadAuth } from '@proofpath/protocol';
import { LocalCollectorChain, type CollectorChain } from './chain.js';
import { PassProofService, type PassServiceError, type PickupSpend, type ReadyNotice, type RegisterPassInput } from './pass-service.js';

// Starts the pass proof service for the coordinator server and keeps its
// confirmation worker running. The server loads this module at start-up (it
// needs the compiled contract, which the API package does not build).
//
//   mode 'local'  LocalCollectorChain: the compiled contract in memory, mined on
//                 every worker tick; every result says `local_adapter`
//   mode 'live'   MidnightCollectorChain on Preprod; the wallet syncs first
//                 (about an hour), and until then the routes answer 503
//
// The returned port is what `buildApp({ passProofs })` takes. It answers
// "starting" until the chain is ready, then hands every call to the service.

export type ProofChainMode = 'local' | 'live';

export interface PassProofsOptions {
  mode: ProofChainMode;
  /** True if `guardianKey` is an active key of a guardian of every one of `childRefs`. */
  isGuardianOf: (guardianKey: Hex, childRefs: Hex[]) => boolean;
  /** How often the confirmation worker runs. Default 20 seconds. */
  workerIntervalMs?: number | undefined;
  onReady?: ((notice: ReadyNotice) => void) | undefined;
  log?: ((message: string) => void) | undefined;
}

export interface PassProofsPort {
  readonly mode: 'live' | 'local_adapter';
  acceptWitness(passId: string, auth: WitnessUploadAuth, secret: Uint8Array): ReturnType<PassProofService['acceptWitness']>;
  status(passId: string): ReturnType<PassProofService['status']>;
  registerPass(input: RegisterPassInput): ReturnType<PassProofService['registerPass']>;
  submitSpend(pickup: PickupSpend): ReturnType<PassProofService['submitSpend']>;
}

export interface PassProofsHandle {
  port: PassProofsPort;
  /** Resolves once the chain is connected and the worker is running. */
  ready: Promise<void>;
  stop(): Promise<void>;
}

export function startPassProofs(opts: PassProofsOptions): PassProofsHandle {
  const log = opts.log ?? (() => {});
  let service: PassProofService | null = null;
  let chain: CollectorChain | null = null;
  let closeChain: (() => Promise<void>) | null = null;
  let timer: ReturnType<typeof setInterval> | undefined;
  let startError: string | null = null;
  let stopped = false;

  const notReady = (): PassServiceError => ({
    ok: false,
    statusCode: 503,
    error: startError ? 'proof_service_failed' : 'proof_service_starting',
    message: startError
      ? `The pass proof service could not start: ${startError}`
      : 'The pass proof service is still connecting to Midnight. Try again shortly.',
  });

  const ready = (async () => {
    try {
      if (opts.mode === 'live') {
        // Loaded only in live mode: it pulls in the wallet and needs the full build with proving keys.
        const { MidnightCollectorChain } = await import('./midnight-chain.js');
        const live = await MidnightCollectorChain.connect();
        chain = live;
        closeChain = () => live.close();
      } else {
        chain = await LocalCollectorChain.create(randomBytes(32));
      }
      if (stopped) {
        await closeChain?.();
        return;
      }
      service = new PassProofService({ chain, isGuardianOf: opts.isGuardianOf, onReady: opts.onReady });

      let running = false;
      timer = setInterval(() => {
        if (running || !service) return;
        running = true;
        void (async () => {
          try {
            if (chain instanceof LocalCollectorChain) await chain.mine();
            const report = await service.runConfirmations();
            for (const e of report.errors) log(`pass proofs worker: ${e}`);
          } catch (e) {
            log(`pass proofs worker failed: ${e instanceof Error ? e.message : String(e)}`);
          } finally {
            running = false;
          }
        })();
      }, opts.workerIntervalMs ?? 20_000);
      timer.unref();
      log(`pass proofs ready on ${chain.mode === 'live' ? 'Midnight Preprod' : 'the local adapter (in-memory contract)'}`);
    } catch (e) {
      startError = e instanceof Error ? e.message : String(e);
      log(`pass proofs failed to start: ${startError}`);
      throw e;
    }
  })();
  // A failed start is reported through the port and the log, never as an unhandled rejection.
  ready.catch(() => {});

  const port: PassProofsPort = {
    mode: opts.mode === 'live' ? 'live' : 'local_adapter',
    acceptWitness: async (passId, auth, secret) => {
      if (!service) {
        secret.fill(0);
        return notReady();
      }
      return service.acceptWitness(passId, auth, secret);
    },
    status: (passId) => service?.status(passId) ?? null,
    registerPass: (input) => service?.registerPass(input) ?? notReady(),
    submitSpend: async (pickup) => (service ? service.submitSpend(pickup) : notReady()),
  };

  return {
    port,
    ready,
    stop: async () => {
      stopped = true;
      if (timer !== undefined) clearInterval(timer);
      await closeChain?.();
    },
  };
}
